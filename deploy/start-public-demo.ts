#!/usr/bin/env node
// Avvia il servizio di PRODUZIONE (server/src/serve.ts, lo stesso entrypoint
// usato da systemd) con la presentazione d'esempio NEUTRA, per provare dal
// vivo — in locale, nessuna modifica a il server, nessun accesso di rete —
// il comportamento reale: ascolto solo 127.0.0.1, chiave admin obbligatoria,
// intestazioni di sicurezza, limiti, ecc. Stampa sia gli URL locali (da
// aprire subito) sia quelli pubblici che funzioneranno una volta collegati
// nginx + DNS (deploy/nginx-live.example.org.conf).
//
// Uso: node deploy/start-public-demo.ts [porta]   (porta di default: 4173)
// Differenza con scripts/demo.ts: quello usa l'HTTP server "nudo" con un
// segreto fisso, pensato per lo sviluppo quotidiano; questo usa l'ESATTO
// percorso di avvio di produzione (serve.ts → buildDeps → requireHmacSecret/
// requireAdminKey), per collaudarlo prima del deploy reale.

import { randomBytes } from 'node:crypto';
import { mkdtempSync, mkdirSync, copyFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import { startProductionServer, PRODUCTION_HOST } from '../server/src/serve.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));
const examplesDir = join(__dirname, '..', 'examples');
const PUBLIC_DOMAIN = 'live.example.org';
const presentationId = 'demo';

const port = Number(process.argv[2] ?? process.env.DIFFEREN_LIVE_PORT ?? 4173);

const dataDir = mkdtempSync(join(tmpdir(), 'differen-live-public-demo-'));
const presentationsDir = join(dataDir, 'presentazioni');
mkdirSync(presentationsDir, { recursive: true });
copyFileSync(join(examplesDir, 'neutral-presentation.hype.md'), join(presentationsDir, `${presentationId}.hype.md`));

// Segreti generati al volo, solo per questa prova: mai persistiti, validi
// solo finché questo processo resta in esecuzione. In produzione vera i
// segreti vengono da /etc/differen-live/env (vedi differen-live.env.example),
// mai generati automaticamente a ogni avvio.
const hmacSecret = randomBytes(32).toString('base64');
const adminKey = randomBytes(16).toString('base64');

const env: NodeJS.ProcessEnv = {
  DIFFEREN_LIVE_HMAC_SECRET: hmacSecret,
  DIFFEREN_LIVE_ADMIN_KEY: adminKey,
  DIFFEREN_LIVE_PORT: String(port),
  DIFFEREN_LIVE_DATA_DIR: dataDir,
  DIFFEREN_LIVE_PRESENTATIONS_DIR: presentationsDir,
};

function cleanup(): void {
  rmSync(dataDir, { recursive: true, force: true });
}
process.on('exit', cleanup);
process.on('SIGINT', () => process.exit(0));
process.on('SIGTERM', () => process.exit(0));

const { server } = startProductionServer(env);

server.once('listening', () => {
  void (async () => {
    const localBase = `http://${PRODUCTION_HOST}:${port}`;
    const publicBase = `https://${PUBLIC_DOMAIN}`;

    const res = await fetch(`${localBase}/live/${presentationId}/sessione`, {
      method: 'POST',
      headers: { 'x-admin-key': adminKey },
    });
    if (!res.ok) {
      console.error('Impossibile creare la sessione Live di prova:', res.status);
      process.exit(1);
    }
    const body = (await res.json()) as { regiaToken: string };
    const regiaToken = body.regiaToken;

    console.log("differen live! — prova del servizio di PRODUZIONE, presentazione d'esempio neutra.");
    console.log('');
    console.log(`Servizio reale in ascolto SOLO su ${localBase}.`);
    console.log('');
    console.log('URL pubblici (funzioneranno una volta collegati nginx + DNS per live.example.org):');
    console.log(`  Schermo pubblico:  ${publicBase}/live/${presentationId}/schermo`);
    console.log(`  Vista relatore:    ${publicBase}/live/${presentationId}/relatore?token=${regiaToken}`);
    console.log(`  Pagina di voto:    ${publicBase}/live/${presentationId}/vota`);
    console.log('');
    console.log('URL locali da aprire SUBITO per questa prova:');
    console.log(`  Schermo pubblico:  ${localBase}/live/${presentationId}/schermo`);
    console.log(`  Vista relatore:    ${localBase}/live/${presentationId}/relatore?token=${regiaToken}`);
    console.log(`  Pagina di voto:    ${localBase}/live/${presentationId}/vota`);
    console.log('');
    console.log(`Chiave di amministrazione di questa prova (solo per revoca-regia/verifica-copia): ${adminKey}`);
    console.log(`Il token di regia scade alle: ${new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString()} (TTL default 8h)`);
    console.log('');
    console.log('Ctrl+C per fermare. Dati temporanei (cancellati all\'uscita):', dataDir);
  })();
});

server.on('error', (err: unknown) => {
  console.error('Errore del server HTTP:', err instanceof Error ? err.message : 'errore sconosciuto');
  process.exit(1);
});
