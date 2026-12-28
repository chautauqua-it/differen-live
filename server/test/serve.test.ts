// Test dell'entrypoint di produzione (server/src/serve.ts): ascolto fisso
// su 127.0.0.1, rifiuto di partire senza segreti validi.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';

import {
  PRODUCTION_HOST,
  DEFAULT_PORT,
  loadServeConfig,
  buildDeps,
  startProductionServer,
} from '../src/serve.ts';
import { ConfigError } from '../src/security.ts';

function validEnv(dataDir: string): NodeJS.ProcessEnv {
  return {
    DIFFEREN_LIVE_HMAC_SECRET: 'a'.repeat(32),
    DIFFEREN_LIVE_ADMIN_KEY: 'b'.repeat(16),
    DIFFEREN_LIVE_DATA_DIR: dataDir,
    DIFFEREN_LIVE_PORT: '0', // porta effimera per il test
  };
}

test('PRODUCTION_HOST è 127.0.0.1: ascolto solo loopback, mai configurabile', () => {
  assert.equal(PRODUCTION_HOST, '127.0.0.1');
});

test('loadServeConfig: porta di default e percorsi dati ragionevoli se non specificati', () => {
  const config = loadServeConfig({});
  assert.equal(config.port, DEFAULT_PORT);
  assert.equal(config.dataDir, '/var/lib/differen-live');
  assert.equal(config.presentationsDir, '/var/lib/differen-live/presentazioni');
});

test('loadServeConfig: rifiuta una porta non valida (non numerica, fuori range); 0 (porta effimera) è valida', () => {
  assert.throws(() => loadServeConfig({ DIFFEREN_LIVE_PORT: 'non-un-numero' }), ConfigError);
  assert.throws(() => loadServeConfig({ DIFFEREN_LIVE_PORT: '-1' }), ConfigError);
  assert.throws(() => loadServeConfig({ DIFFEREN_LIVE_PORT: '70000' }), ConfigError);
  assert.doesNotThrow(() => loadServeConfig({ DIFFEREN_LIVE_PORT: '0' }));
  assert.doesNotThrow(() => loadServeConfig({ DIFFEREN_LIVE_PORT: '4173' }));
});

test('buildDeps: rifiuta di costruire le dipendenze senza segreto HMAC o chiave admin validi', () => {
  const dir = mkdtempSync(join(tmpdir(), 'differen-live-serve-test-'));
  try {
    assert.throws(() => buildDeps({ DIFFEREN_LIVE_DATA_DIR: dir }), ConfigError, 'nessun segreto: deve rifiutare');
    assert.throws(
      () => buildDeps({ DIFFEREN_LIVE_HMAC_SECRET: 'a'.repeat(32), DIFFEREN_LIVE_DATA_DIR: dir }),
      ConfigError,
      'segreto ok ma chiave admin assente: deve rifiutare',
    );
    assert.throws(
      () =>
        buildDeps({
          DIFFEREN_LIVE_HMAC_SECRET: 'troppo-corto',
          DIFFEREN_LIVE_ADMIN_KEY: 'b'.repeat(16),
          DIFFEREN_LIVE_DATA_DIR: dir,
        }),
      ConfigError,
      'segreto troppo corto: deve rifiutare',
    );
    assert.doesNotThrow(() => buildDeps(validEnv(dir)));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('startProductionServer: con segreti validi ascolta davvero solo su 127.0.0.1', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'differen-live-serve-listen-test-'));
  try {
    const { server } = startProductionServer(validEnv(dir));
    await new Promise<void>((resolve) => server.once('listening', resolve));
    const address = server.address() as AddressInfo;
    assert.equal(address.address, '127.0.0.1', 'non deve mai ascoltare su 0.0.0.0 o altre interfacce');

    // il server funziona davvero (non solo il bind): una richiesta reale al servizio appena avviato
    const res = await fetch(`http://127.0.0.1:${address.port}/live/non-esiste/eventi`);
    assert.equal(res.status, 404);

    await new Promise<void>((resolve) => server.close(() => resolve()));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('startProductionServer: senza segreti validi lancia ConfigError e non apre alcuna porta', () => {
  assert.throws(() => startProductionServer({}), ConfigError);
});

test('fermare il servizio con una sala aperta salva domande senza risposta e sondaggi nel seguito', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'differen-live-serve-stop-test-'));
  const env = { ...validEnv(dir), DIFFEREN_LIVE_PRESENTATIONS_DIR: new URL('../../examples/', import.meta.url).pathname };
  const figlio = spawn(process.execPath, [new URL('../src/serve.ts', import.meta.url).pathname], { env: { PATH: process.env.PATH, ...env }, stdio: ['ignore', 'pipe', 'inherit'] });
  try {
    // La riga d'avvio dice la porta chiesta (0): qui serve quella vera.
    const porta = await new Promise<string>((ok, no) => {
      figlio.stdout.on('data', (d) => { const m = /127\.0\.0\.1:([1-9]\d*)/.exec(String(d)); if (m) ok(m[1]); });
      figlio.once('exit', () => no(new Error('servizio non partito')));
      setTimeout(() => no(new Error('porta non dichiarata')), 5000).unref();
    });
    const live = `http://127.0.0.1:${porta}/live/parco-fiumelento`;
    assert.equal((await fetch(`${live}/sessione`, { method: 'POST', headers: { 'x-admin-key': env.DIFFEREN_LIVE_ADMIN_KEY! } })).status, 200);
    assert.equal((await fetch(`${live}/domanda`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ testo: 'Quando riapre il ponte?' }) })).status, 200);
    // Uno spettatore collegato non deve tenere in vita il processo.
    await fetch(`${live}/eventi`);
    const uscita = new Promise((ok) => figlio.once('exit', (codice, segnale) => ok({ codice, segnale })));
    figlio.kill('SIGTERM');
    assert.deepEqual(await uscita, { codice: 0, segnale: null });
    const [sessione] = JSON.parse(readFileSync(join(dir, 'seguito', 'parco-fiumelento.json'), 'utf8')).sessioni;
    assert.ok(sessione.chiusa);
    assert.deepEqual(sessione.voci.map((v: { testo: string }) => v.testo), ['Quando riapre il ponte?']);
  } finally {
    figlio.kill('SIGKILL');
    rmSync(dir, { recursive: true, force: true });
  }
});
