import test from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { TrascrizioneError, WhisperLocale, trascrittoreDaAmbiente, wav } from '../src/trascrittore.ts';

/** Un whisper-cli finto: riceve gli stessi argomenti e lo stesso standard input. */
async function conFinto(corpo: string, fn: (o: { comando: string; modello: string; dir: string }) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'whisper-finto-'));
  try {
    const comando = join(dir, 'whisper-cli');
    writeFileSync(comando, `#!/bin/sh\nDIR='${dir}'\n${corpo}\n`);
    chmodSync(comando, 0o700);
    const modello = join(dir, 'modello con spazi; $(touch iniettato).bin');
    writeFileSync(modello, '');
    await fn({ comando, modello, dir });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
const vivo = () => new AbortController().signal;
const PCM = Buffer.from([1, 0, 2, 0, 3, 0]);

test('Whisper: audio solo dallo standard input, argomenti in array, ambiente senza segreti', async () => {
  await conFinto('for a in "$@"; do echo "$a" >> "$DIR/arg"; done; env > "$DIR/env"; pwd > "$DIR/pwd"; cat > "$DIR/wav"; echo "ciao a tutti"', async ({ comando, modello, dir }) => {
    process.env.DIFFEREN_LIVE_HMAC_SECRET = 'segreto-del-servizio';
    const temporanei = process.env.TMPDIR;
    try {
      const vuota = join(dir, 'temporanei');
      mkdirSync(vuota);
      process.env.TMPDIR = vuota;
      assert.equal((await new WhisperLocale({ comando, modello, thread: 3 }).trascrivi(PCM, { lingua: 'it', segnale: vivo() })).trim(), 'ciao a tutti');
      assert.deepEqual(readdirSync(vuota), [], 'nessun file temporaneo');
    } finally {
      delete process.env.DIFFEREN_LIVE_HMAC_SECRET;
      if (temporanei === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = temporanei;
    }
    const argomenti = readFileSync(join(dir, 'arg'), 'utf8').trim().split('\n');
    assert.equal(argomenti[argomenti.indexOf('-m') + 1], modello, 'percorso intero, mai interpretato');
    assert.equal(argomenti[argomenti.indexOf('-l') + 1], 'it');
    assert.equal(argomenti.at(-1), '-', 'legge dallo standard input');
    assert.equal(existsSync(join(dir, 'iniettato')), false);
    assert.doesNotMatch(readFileSync(join(dir, 'env'), 'utf8'), /segreto-del-servizio|DIFFEREN/);
    assert.equal(readFileSync(join(dir, 'pwd'), 'utf8').trim(), '/');
    assert.deepEqual(readFileSync(join(dir, 'wav')), wav(PCM));
  });
});

test('Whisper: WAV PCM 16 bit mono a 16 kHz', () => {
  const w = wav(PCM);
  assert.equal(w.toString('latin1', 0, 4) + w.toString('latin1', 8, 16), 'RIFFWAVEfmt ');
  assert.equal(w.readUInt16LE(22), 1);
  assert.equal(w.readUInt32LE(24), 16000);
  assert.equal(w.readUInt32LE(40), PCM.length);
  assert.deepEqual(w.subarray(44), PCM);
});

test('Whisper: errore, tempo scaduto e uscita vuota sono messaggi puliti, senza testo né percorsi', async () => {
  const errore = async (corpo: string, timeoutMs?: number): Promise<string> => {
    let messaggio = '';
    await conFinto(corpo, async ({ comando, modello, dir }) => {
      await assert.rejects(new WhisperLocale({ comando, modello, ...(timeoutMs ? { timeoutMs } : {}) }).trascrivi(PCM, { lingua: 'it', segnale: vivo() }), (e: Error) => {
        assert.ok(e instanceof TrascrizioneError);
        assert.ok(!e.message.includes(dir));
        messaggio = e.message;
        return true;
      });
    });
    return messaggio;
  };
  assert.doesNotMatch(await errore('cat >/dev/null; echo parole dette; echo parole dette >&2; exit 3'), /parole/);
  assert.match(await errore('exec sleep 30', 100), /troppo lenta/);
  assert.match(await errore('cat >/dev/null'), /1\.9\.5/, 'una versione che non scrive sullo standard output');
  assert.match(await errore('exit 1'), /errore/, 'uscita prima di leggere l’audio');
});

test('Whisper: interrompere uccide il processo e libera il posto; mai più processi del previsto', async () => {
  await conFinto('echo $$ >> "$DIR/pid"; cat >/dev/null; if [ -e "$DIR/svelto" ]; then echo fatto; else exec sleep 30; fi', async ({ comando, modello, dir }) => {
    const w = new WhisperLocale({ comando, modello, insieme: 1 });
    const primo = new AbortController();
    const inAttesa = new AbortController();
    const a = assert.rejects(w.trascrivi(PCM, { lingua: 'it', segnale: primo.signal }));
    const b = assert.rejects(w.trascrivi(PCM, { lingua: 'it', segnale: inAttesa.signal }));
    const c = w.trascrivi(PCM, { lingua: 'it', segnale: vivo() });
    while (!existsSync(join(dir, 'pid')) || !readFileSync(join(dir, 'pid'), 'utf8').includes('\n')) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 50));
    const pid = Number(readFileSync(join(dir, 'pid'), 'utf8').trim());
    assert.ok(Number.isInteger(pid), 'uno solo in corso');
    inAttesa.abort();
    await b;
    writeFileSync(join(dir, 'svelto'), '');
    primo.abort();
    await a;
    assert.equal((await c).trim(), 'fatto', 'chi era in fila dopo chi ha rinunciato passa');
    assert.throws(() => process.kill(pid, 0), 'il processo interrotto non resta vivo');
  });
});

test('Whisper: comando o modello mancanti, detti con chiarezza', async () => {
  await conFinto('true', async ({ comando, modello, dir }) => {
    assert.equal(await new WhisperLocale({ comando, modello }).problema(), undefined);
    assert.match((await new WhisperLocale({ comando: join(dir, 'no'), modello }).problema())!, /motore/);
    assert.match((await new WhisperLocale({ comando, modello: join(dir, 'no') }).problema())!, /modello/);
  });
});

test('Configurazione: solo dall’ambiente, percorsi assoluti, tutto o niente', () => {
  assert.equal(trascrittoreDaAmbiente({}), undefined);
  assert.ok(trascrittoreDaAmbiente({ DIFFEREN_LIVE_WHISPER_CMD: '/opt/w', DIFFEREN_LIVE_WHISPER_MODEL: '/opt/m' }));
  assert.throws(() => trascrittoreDaAmbiente({ DIFFEREN_LIVE_WHISPER_CMD: '/opt/w' }), /insieme/);
  assert.throws(() => trascrittoreDaAmbiente({ DIFFEREN_LIVE_WHISPER_CMD: 'whisper-cli', DIFFEREN_LIVE_WHISPER_MODEL: '/opt/m' }), /assoluti/);
  assert.throws(() => trascrittoreDaAmbiente({ DIFFEREN_LIVE_WHISPER_CMD: '/opt/w', DIFFEREN_LIVE_WHISPER_MODEL: '/opt/m', DIFFEREN_LIVE_WHISPER_THREADS: 'x' }), /THREADS/);
});
