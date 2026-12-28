#!/usr/bin/env node
// Avvia il server in locale (127.0.0.1) con la presentazione d'esempio e
// una sessione Live già pronta, stampando i 3 URL da provare dal vivo:
// schermo pubblico, vista relatore (con token) e pagina di voto.
//
// Uso: node scripts/demo.ts [porta] [esempio]   (default: 4173, parco-fiumelento)
//
// I modelli si collegano dal pannello Impostazioni › Modelli, stampato all'avvio.
// Con DIFFEREN_LIVE_MODELLI_SECRET e DIFFEREN_LIVE_DATA_DIR le chiavi restano
// anche al riavvio; senza, valgono solo per questa prova. In alternativa:
//   COPIONE_LLM_CMD=$PWD/copione/scripts/llm-claude.sh node scripts/demo.ts 4173 biblioteca-quartiere
// Senza alcun modello le domande funzionano, «Prepara slide» resta spento.

import { randomBytes } from 'node:crypto';
import { cpSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { RevocationStore } from '../server/src/store.ts';
import { AccessLog } from '../server/src/accessLog.ts';
import { FilePresentationSource, loadParsedPresentation } from '../server/src/presentationContent.ts';
import { LiveRegistry, generateRegiaToken } from '../server/src/live.ts';
import { SalaProvaRegistry, generateProvaToken } from '../server/src/salaProva.ts';
import { createSignedLink } from '../server/src/links.ts';
import { createHttpServer } from '../server/src/httpServer.ts';
import { gestoreDaAmbiente } from '../copione/src/modelli/gestore.ts';
import { ArchivioLink } from '../server/src/gestioneApi.ts';
import { ContinuaStore } from '../server/src/continuaStore.ts';
import { SeguitoStore } from '../server/src/seguitoStore.ts';
import { ConnettoreFile } from '../server/src/seguitoEsporta.ts';
import { iceDaAmbiente } from '../server/src/ice.ts';
import { trascrittoreDaAmbiente } from '../server/src/trascrittore.ts';
import { improntaOriginale } from '../copione/src/versioni.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const examplesDir = join(__dirname, '..', 'examples');

const port = Number(process.argv[2] ?? process.env.PORT ?? 4173);
const host = '127.0.0.1';
const esempio = process.argv[3] ?? 'parco-fiumelento';
const presentationId = esempio;

const dir = mkdtempSync(join(tmpdir(), 'differen-live-demo-'));
// Solo sul proprio computer: qui la rete locale è ammessa.
const modelli = gestoreDaAmbiente(
  // Il segreto casuale vale solo con la cartella temporanea: altrove renderebbe illeggibili le chiavi al riavvio.
  process.env.DIFFEREN_LIVE_DATA_DIR ? process.env : { DIFFEREN_LIVE_MODELLI_SECRET: randomBytes(32).toString('hex'), ...process.env },
  'locale',
  process.env.DIFFEREN_LIVE_DATA_DIR ?? dir,
)!;
const store = new RevocationStore(join(dir, 'revoche.json'));
const log = new AccessLog(join(dir, 'aperture.jsonl'));
// examples/<esempio>.hype.md -> presentazione <esempio>, per questa prova locale.
// Su una copia: le versioni nascono accanto all'originale e non devono finire negli esempi.
const cartellaPresentazioni = join(dir, 'presentazioni');
cpSync(examplesDir, cartellaPresentazioni, { recursive: true });
const presentations = new FilePresentationSource(cartellaPresentazioni);
const liveRegistry = new LiveRegistry();
const salaProvaRegistry = new SalaProvaRegistry();

const parsed = loadParsedPresentation(presentations, esempio);
if (!parsed || parsed.slides.length === 0) {
  console.error(
    `Impossibile caricare la presentazione d'esempio da ${examplesDir}/${esempio}.hype.md`,
  );
  process.exit(1);
}

for (const avviso of parsed.avvisi ?? []) console.warn(`Avviso: ${avviso}`);

const regiaToken = generateRegiaToken();
liveRegistry.create({
  presentationId,
  slides: parsed.slides,
  title: parsed.title,
  colori: parsed.colori,
  marchio: parsed.marchio,
  regiaToken,
  domandaProvider: modelli.fornitore('dal-vivo', presentationId),
});

// Sala di prova: indipendente dalla sessione Live appena creata sopra.
const provaToken = generateProvaToken();
salaProvaRegistry.create({
  presentationId,
  slides: parsed.slides,
  title: parsed.title,
  token: provaToken,
  provider: modelli.fornitore('sala-prova', presentationId),
});

// «La presentazione che continua da sola»: accesa e già approvata, così la
// prova (anche dal link personale stampato sotto) funziona subito.
const continuaStore = new ContinuaStore(dir);
await continuaStore.abilita(presentationId, true);
await continuaStore.approva(presentationId, improntaOriginale(presentations.load(presentationId)!));

// Segreto dei link SOLO per questa demo locale; la chiave di amministrazione
// cambia a ogni avvio, perché apre anche il pannello dei modelli. Requisiti
// reali in pubblico: server/src/serve.ts e server/src/security.ts.
const adminKey = randomBytes(12).toString('base64url');
const server = createHttpServer({
  secret: 'solo-demo-locale',
  adminKey,
  modelli,
  store,
  log,
  presentations,
  liveRegistry,
  salaProvaRegistry,
  cartellaPresentazioni,
  continuaStore,
  archivioLink: new ArchivioLink(join(dir, 'link.json')),
  seguitoStore: new SeguitoStore(dir),
  connettoreSeguito: new ConnettoreFile(join(dir, 'consegne')),
  trascrittore: trascrittoreDaAmbiente(),
  ice: iceDaAmbiente(),
});

server.listen(port, host, () => {
  const base = `http://${host}:${port}`;
  console.log('differen live! — demo in locale, presentazione d\'esempio neutra pronta.');
  console.log('');
  console.log(`  Schermo pubblico:  ${base}/live/${presentationId}/schermo`);
  console.log(`  Vista relatore:    ${base}/live/${presentationId}/relatore?token=${regiaToken}`);
  console.log(`  Voto e domande:    ${base}/live/${presentationId}/vota`);
  const link = createSignedLink('solo-demo-locale', { presentationId, recipientId: 'prova', recipientName: 'Persona di prova', issuedAt: new Date().toISOString() });
  console.log(`  Link personale:    ${base}/p/${link}`);
  // Un secondo destinatario dello stesso link/presentazione: comodo per provare l'isolamento e il riuso
  // delle risposte approvate («la presentazione che continua da sola») senza rifare il conto della firma a mano.
  const link2 = createSignedLink('solo-demo-locale', { presentationId, recipientId: 'prova-2', recipientName: 'Seconda persona di prova', issuedAt: new Date().toISOString() });
  console.log(`  Link personale 2:  ${base}/p/${link2}`);
  console.log(`  Gestione:          ${base}/gestione   (chiave: ${adminKey})`);
  console.log(`  Sala di prova:     ${base}/prova/${presentationId}/relatore?token=${provaToken}`);
  console.log(`  Versioni:          ${base}/versioni/${presentationId}   (chiave: ${adminKey})`);
  console.log(`  Continua da sola:  ${base}/continua/${presentationId}   (chiave: ${adminKey})`);
  console.log(`  Seguito:           ${base}/seguito/${presentationId}   (chiave: ${adminKey})`);
  console.log(`  Modelli:           ${base}/impostazioni/modelli   (chiave: ${adminKey})`);
  console.log('');
  console.log('Ctrl+C per fermare. Dati temporanei in:', dir);
});
