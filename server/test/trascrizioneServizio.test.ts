// Il servizio vero di deploy/trascrizione/servizio.py, con un modello finto al
// posto di faster-whisper: niente GPU e nessun pacchetto da installare.

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { BYTE_AL_SECONDO, TrascrizioneInterrotta } from '../src/trascrittore.ts';
import { TrascrittoreRemoto } from '../src/trascrittoreRemoto.ts';

const CARTELLA = join(import.meta.dirname, '../../deploy/trascrizione');
const TOKEN = 'token-di-prova-che-non-deve-uscire-mai';

const python = (() => {
  try {
    execFileSync('python3', ['-c', 'import sys; sys.exit(sys.version_info < (3, 9))'], { stdio: 'ignore' });
    return 'python3';
  } catch {
    return undefined;
  }
})();
const opzioni = { skip: python ? false : 'serve python3 3.9 o successivo' };

/** Il primo byte dell'audio decide che cosa fa il modello finto. */
const AVVIO = `
import json, sys, time, types
sys.dont_write_bytecode = True
sys.path.insert(0, ${JSON.stringify(CARTELLA)})
import servizio
def seg(text, no_speech_prob=0.1, avg_logprob=-0.2, compression_ratio=1.2):
    return types.SimpleNamespace(text=text, no_speech_prob=no_speech_prob, avg_logprob=avg_logprob, compression_ratio=compression_ratio)
class Finto:
    def transcribe(self, audio, **k):
        if audio[0] == 1: time.sleep(0.6)
        if audio[0] == 2: raise RuntimeError("xilofono detto dal relatore")
        if audio[0] == 3: return iter([seg(" Buongiorno."), seg(" Sottotitoli creati dalla comunità Amara.org"), seg(" grazie", 0.9, -0.8), seg(" sì sì sì", 0.1, -0.2, 5.0)]), None
        if audio[0] == 4: return iter([seg(json.dumps(k))]), None
        return iter([seg(" xilofono " + k["language"])]), None
def carica(imp):
    if imp.modello == "rotto": raise RuntimeError("memoria finita")
    return Finto()
servizio.carica_modello = carica
servizio.campioni = lambda pcm: pcm
servizio.MAX_ATTESA = 5.0
servizio.TEMPO_CORPO = 0.5
servizio.Gestore.timeout = 0.5
def sorveglia(self):
    if imp_test_svelto:
        def giro():
            while True:
                time.sleep(0.05); self.scarica_se_fermo(0.2)
        servizio.threading.Thread(target=giro, daemon=True).start()
imp_test_svelto = "--svelto" in sys.argv
servizio.Motore.sorveglia = sorveglia
servizio.main()
`;

interface Avviato {
  porta: number;
  dir: string;
  registro(): string;
  chiedi(dove: string, corpo?: Buffer, headers?: Record<string, string>): Promise<Response>;
  remoto: TrascrittoreRemoto;
}

async function conServizio(fn: (s: Avviato) => Promise<void>, env: Record<string, string> = {}, argomenti: string[] = []) {
  const dir = mkdtempSync(join(tmpdir(), 'trascrizione-'));
  const figlio = spawn(python!, ['-c', AVVIO, ...argomenti], { cwd: dir, env: { PATH: process.env.PATH, TMPDIR: dir, TRASCRIZIONE_TOKEN: TOKEN, TRASCRIZIONE_PORTA: '0', ...env } });
  let registro = '';
  figlio.stderr.on('data', (b) => { registro += b; });
  figlio.stdout.on('data', (b) => { registro += b; });
  try {
    const porta = await new Promise<number>((ok, no) => {
      figlio.stderr.on('data', () => { const m = registro.match(/in ascolto su 127\.0\.0\.1:(\d+)/); if (m) ok(Number(m[1])); });
      figlio.on('exit', () => no(new Error(registro)));
    });
    await fn({
      porta, dir, registro: () => registro,
      chiedi: (dove, corpo, headers = {}) => fetch(`http://127.0.0.1:${porta}${dove}`, { method: 'POST', body: corpo, headers: { authorization: `Bearer ${TOKEN}`, ...headers } }),
      remoto: new TrascrittoreRemoto({ url: new URL(`http://127.0.0.1:${porta}/`), token: TOKEN, pausaMs: 0 }),
    });
    assert.deepEqual(readdirSync(dir), [], 'niente su disco');
    assert.doesNotMatch(registro, /xilofono|token-di-prova|Traceback/);
  } finally {
    const uscito = new Promise((r) => figlio.once('exit', r));
    if (figlio.exitCode === null) { figlio.kill('SIGKILL'); await uscito; }
    rmSync(dir, { recursive: true, force: true });
  }
}
const audio = (primo = 0, secondi = 1) => { const b = Buffer.alloc(BYTE_AL_SECONDO * secondi); b[0] = primo; return b; };
const vivo = () => new AbortController().signal;
const attesa = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('Servizio: Live lo prepara e trascrive, in italiano e in inglese; niente nei registri né su disco', opzioni, async () => {
  await conServizio(async (s) => {
    assert.equal(await s.remoto.problema(), undefined);
    assert.equal(await s.remoto.trascrivi(audio(), { lingua: 'it', segnale: vivo() }), 'xilofono it');
    assert.equal(await s.remoto.trascrivi(audio(0, 8), { lingua: 'en', segnale: vivo() }), 'xilofono en');
    await assert.rejects(s.remoto.trascrivi(audio(2), { lingua: 'it', segnale: vivo() }), TrascrizioneInterrotta);
    assert.match(s.registro(), /Modello caricato[^]*non riuscita: RuntimeError/);
  });
});

test('Servizio: contro le frasi inventate, opzioni e segmenti scartati', opzioni, async () => {
  await conServizio(async (s) => {
    assert.equal(await s.remoto.trascrivi(audio(3), { lingua: 'it', segnale: vivo() }), 'Buongiorno.');
    const k = JSON.parse(await s.remoto.trascrivi(audio(4), { lingua: 'it', segnale: vivo() }));
    assert.deepEqual([k.vad_filter, k.condition_on_previous_text, k.no_speech_threshold, k.temperature, k.language], [true, false, 0.6, 0, 'it']);
  });
});

test('Servizio: token, dimensione, lingua e forma controllati', opzioni, async () => {
  await conServizio(async (s) => {
    const stato = async (...a: Parameters<Avviato['chiedi']>) => (await s.chiedi(...a)).status;
    for (const authorization of ['', 'Bearer ', `Bearer ${TOKEN}x`, `Bearer ${TOKEN.slice(1)}`, TOKEN, 'Bearer è']) {
      assert.equal(await stato('/trascrivi?lingua=it', audio(0, 8), { authorization }), 401);
      assert.equal(await stato('/prepara', undefined, { authorization }), 401);
    }
    assert.doesNotMatch(s.registro(), /Modello/, 'senza token non si carica nulla');
    assert.equal(await stato('/trascrivi?lingua=it', audio(0, 1).subarray(0, 100)), 400);
    assert.equal(await stato('/trascrivi?lingua=it', audio().subarray(1)), 400);
    assert.equal(await stato('/trascrivi?lingua=fr', audio()), 400);
    assert.equal(await stato('/trascrivi', audio()), 400);
    assert.equal(await stato('/altro', audio()), 404);
    const risposta = await new Promise<string>((ok) => {
      let testo = '';
      // Solo le intestazioni: il rifiuto non aspetta il corpo.
      const c = connect(s.porta, '127.0.0.1', () => c.write(`POST /trascrivi?lingua=it HTTP/1.1\r\nAuthorization: Bearer ${TOKEN}\r\nContent-Length: ${BYTE_AL_SECONDO * 8 + 1}\r\n\r\n`));
      c.on('data', (d) => { testo += d; }).on('close', () => ok(testo));
    });
    assert.match(risposta, /^HTTP\/1\.0 413 /);
    assert.equal((await fetch(`http://127.0.0.1:${s.porta}/prepara`)).status, 501, 'solo POST');
  });
});

test('Servizio: coda corta, poi 503; chi rinuncia mentre è in coda non viene trascritto', opzioni, async () => {
  await conServizio(async (s) => {
    await s.remoto.trascrivi(audio(), { lingua: 'it', segnale: vivo() });
    const primo = s.chiedi('/trascrivi?lingua=it', audio(1));
    await attesa(150);
    const via = new AbortController();
    const secondo = s.remoto.trascrivi(audio(2), { lingua: 'it', segnale: via.signal });
    secondo.catch(() => {});
    await attesa(150);
    const terzo = await s.chiedi('/trascrivi?lingua=it', audio());
    assert.deepEqual([terzo.status, await terzo.json()], [503, { errore: 'occupato' }]);
    assert.match((await s.remoto.problema())!, /occupato/);
    via.abort();
    assert.equal((await primo).status, 200);
    await attesa(100);
    assert.doesNotMatch(s.registro(), /RuntimeError/, 'il pezzo abbandonato non è arrivato al modello');
    assert.equal((await s.chiedi('/trascrivi?lingua=it', audio())).status, 200, 'il posto è tornato');
  }, { TRASCRIZIONE_CODA: '1' });
});

test('Servizio: chi manda a metà o resta muto viene chiuso, e gli altri passano', opzioni, async () => {
  await conServizio(async (s) => {
    const chiusi = Array.from({ length: 12 }, (_, i) => new Promise<void>((ok) => {
      const c = connect(s.porta, '127.0.0.1', () => { if (i % 2) c.write(`POST /trascrivi?lingua=it HTTP/1.1\r\nAuthorization: Bearer ${TOKEN}\r\nContent-Length: 32000\r\n\r\nabc`); });
      c.on('error', () => {}).on('close', () => ok()).resume();
    }));
    assert.equal(await s.remoto.trascrivi(audio(), { lingua: 'it', segnale: vivo() }), 'xilofono it');
    await Promise.all(chiusi);
  });
});

test('Servizio: modello scaricato quando non serve e ricaricato da solo', opzioni, async () => {
  await conServizio(async (s) => {
    await s.remoto.trascrivi(audio(), { lingua: 'it', segnale: vivo() });
    const t = Date.now();
    while (!s.registro().includes('scaricato')) { assert.ok(Date.now() - t < 5_000); await attesa(20); }
    assert.equal(await s.remoto.trascrivi(audio(), { lingua: 'it', segnale: vivo() }), 'xilofono it');
    assert.equal(s.registro().match(/Modello caricato/g)!.length, 2);
  }, {}, ['--svelto']);
});

test('Servizio: modello che non si carica, detto al relatore senza riprovare a ogni pezzo', opzioni, async () => {
  await conServizio(async (s) => {
    await s.remoto.problema();
    await assert.rejects(s.remoto.trascrivi(audio(), { lingua: 'it', segnale: vivo() }), /non riesce a caricare il modello/);
    assert.match((await s.remoto.problema())!, /non riesce a caricare il modello/);
    assert.equal(s.registro().match(/non caricato/g)!.length, 1);
  }, { TRASCRIZIONE_MODELLO: 'rotto' });
});

test('Servizio: non parte senza un token buono o con impostazioni sbagliate', opzioni, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'trascrizione-'));
  try {
    const file = join(dir, 'token');
    writeFileSync(file, `${TOKEN}\n`);
    await conServizio(async (s) => { assert.equal((await s.chiedi('/prepara')).status, 200); }, { TRASCRIZIONE_TOKEN: '', TRASCRIZIONE_TOKEN_FILE: file });
    for (const env of [{ TRASCRIZIONE_TOKEN: '' }, { TRASCRIZIONE_TOKEN: 'corto' }, { TRASCRIZIONE_TOKEN_FILE: file }, { TRASCRIZIONE_TOKEN: '', TRASCRIZIONE_TOKEN_FILE: join(dir, 'no') }, { TRASCRIZIONE_PORTA: '99999' }, { TRASCRIZIONE_CODA: '-1' }, { TRASCRIZIONE_GPU: 'x' }, { TRASCRIZIONE_DISPOSITIVO: 'nuvola' }]) {
      await assert.rejects(conServizio(async () => {}, env), (e: Error) => /Token obbligatorio|non entrambi|non leggibile|atteso/.test(e.message) && !/Traceback|token-di/.test(e.message), JSON.stringify(env));
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
