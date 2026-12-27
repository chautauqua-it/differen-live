#!/usr/bin/env node
// Avvia il server in locale (127.0.0.1) con la presentazione d'esempio e
// una sessione Live già pronta, stampando i 3 URL da provare dal vivo:
// schermo pubblico, vista relatore (con token) e pagina di voto.
//
// Uso: node scripts/demo.ts [porta] [esempio]   (default: 4173, parco-fiumelento)
//
// Per provare «dalla domanda alla slide»:
//   COPIONE_LLM_CMD=$PWD/copione/scripts/llm-claude.sh node scripts/demo.ts 4173 biblioteca-quartiere
// Senza COPIONE_LLM_CMD le domande funzionano, «Prepara slide» resta spento.

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { RevocationStore } from '../server/src/store.ts';
import { AccessLog } from '../server/src/accessLog.ts';
import { FilePresentationSource, loadParsedPresentation } from '../server/src/presentationContent.ts';
import { LiveRegistry, generateRegiaToken } from '../server/src/live.ts';
import { createSignedLink } from '../server/src/links.ts';
import { createHttpServer } from '../server/src/httpServer.ts';
import { createProviderFromEnv } from '../copione/src/provider.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const examplesDir = join(__dirname, '..', 'examples');

const port = Number(process.argv[2] ?? process.env.PORT ?? 4173);
const host = '127.0.0.1';
const esempio = process.argv[3] ?? 'parco-fiumelento';
const presentationId = esempio;

const dir = mkdtempSync(join(tmpdir(), 'differen-live-demo-'));
const store = new RevocationStore(join(dir, 'revoche.json'));
const log = new AccessLog(join(dir, 'aperture.jsonl'));
// examples/<esempio>.hype.md -> presentazione <esempio>, per questa prova locale.
const presentations = new FilePresentationSource(examplesDir);
const liveRegistry = new LiveRegistry();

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
  domandaProvider: process.env.COPIONE_LLM_CMD ? createProviderFromEnv() : undefined,
});

// Chiave di amministrazione SOLO per questa demo locale (non la stessa logica
// di produzione: vedi server/src/serve.ts e server/src/security.ts per i
// requisiti reali su segreto HMAC e chiave admin quando esposto in pubblico).
const server = createHttpServer({
  secret: 'solo-demo-locale',
  adminKey: 'solo-demo-locale-chiave-admin',
  store,
  log,
  presentations,
  liveRegistry,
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
  console.log('');
  console.log('Ctrl+C per fermare. Dati temporanei in:', dir);
});
