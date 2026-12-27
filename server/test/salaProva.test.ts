// Sala di prova: sessione, comandi e percorso HTTP reale, con provider
// finto (nessuna rete). Privacy: le note del relatore (e la parola
// d'ordine nascosta in examples/biblioteca-quartiere.hype.md) non devono
// mai arrivare al pubblico finto né al resoconto.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { setTimeout as attesa } from 'node:timers/promises';

import type { GenerateOptions, LlmProvider } from '../../copione/src/provider.ts';
import { ModelloError } from '../../copione/src/modelli/rete.ts';
import { RevocationStore } from '../src/store.ts';
import { AccessLog } from '../src/accessLog.ts';
import { InMemoryPresentationSource, parsePresentationMarkdown } from '../src/presentationContent.ts';
import { LiveRegistry } from '../src/live.ts';
import {
  SalaProvaSession,
  SalaProvaRegistry,
  applySalaProvaCommand,
  generateProvaToken,
  materialeProvaDa,
  type SalaProvaCommand,
} from '../src/salaProva.ts';
import { createHttpServer, type HttpServerDeps } from '../src/httpServer.ts';
import { provaAssets, renderProvaPage, renderProvaErrorPage } from '../src/provaPages.ts';

const MARKDOWN = readFileSync(new URL('../../examples/biblioteca-quartiere.hype.md', import.meta.url), 'utf8');
const SEGRETI = /GIRASOLE|direttore|dubbi/;

class ProviderFinto implements LlmProvider {
  readonly name = 'finto';
  chiamate: GenerateOptions[] = [];
  blocco: Promise<void> | undefined;
  async generate(opts: GenerateOptions): Promise<string> {
    this.chiamate.push(opts);
    await this.blocco;
    if (opts.system.startsWith('Sei il pubblico di una sala di prova')) {
      return JSON.stringify({
        interrompe: true,
        persona: 'scettico',
        slide: 3,
        punto: 'Ogni prestito dura 30 giorni e si può rinnovare una volta.',
        domanda: 'Perché solo 30 giorni e non di più?',
        modifica: 'Spiegare il motivo della durata.',
      });
    }
    return JSON.stringify({ reazione: 'Capito, ha senso.' });
  }
}

function sessione(provider: LlmProvider | undefined = new ProviderFinto(), timeoutMs?: number, reazioneTimeoutMs?: number) {
  const parsed = parsePresentationMarkdown(MARKDOWN);
  const s = new SalaProvaSession({ presentationId: 'p', slides: parsed.slides, title: parsed.title, token: 't', provider, timeoutMs, reazioneTimeoutMs });
  return { s, parsed, cmd: (c: SalaProvaCommand) => applySalaProvaCommand(s, c) };
}

async function finche(condizione: () => boolean): Promise<void> {
  for (let i = 0; i < 400; i += 1) {
    if (condizione()) return;
    await attesa(5);
  }
  assert.fail('condizione non raggiunta in tempo');
}

test('JavaScript della pagina sala di prova: sintassi valida (asset come stringa, nessuno la controlla prima del browser)', () => {
  for (const [nome, asset] of Object.entries(provaAssets())) {
    if (nome.endsWith('.js')) assert.doesNotThrow(() => new Function(asset.body), nome);
  }
});

test('pagine sala di prova: niente stile né script inline (CSP senza unsafe-inline)', () => {
  const pagina = renderProvaPage('p', 'tok');
  assert.doesNotMatch(pagina, /\sstyle="/, 'nessun attributo style inline');
  assert.doesNotMatch(pagina, /<script(?![^>]*\bsrc=|[^>]*type="application\/json")[^>]*>[^<]/, 'nessuno script inline con contenuto eseguibile');
  const errore = renderProvaErrorPage('messaggio di prova');
  assert.doesNotMatch(errore, /\sstyle="/);
});

test('materialeProvaDa: solo titolo e testo pubblico, mai le note (la parola d\'ordine non esce mai)', () => {
  const parsed = parsePresentationMarkdown(MARKDOWN);
  const materiale = materialeProvaDa(parsed.title, parsed.slides);
  assert.doesNotMatch(JSON.stringify(materiale), SEGRETI);
  assert.equal(materiale.slide.length, parsed.slides.length);
  assert.ok(materiale.slide.some((s) => s.testo.includes('12.000 libri')));
});

test('navigazione: avanti/indietro/vai-a-slide restano entro i limiti e sono bloccati mentre c\'è qualcosa in corso', () => {
  const { s, cmd } = sessione();
  assert.equal(s.snapshot().currentIndex, 0);
  assert.ok(cmd({ azione: 'avanti' }).ok);
  assert.equal(s.snapshot().currentIndex, 1);
  assert.ok(cmd({ azione: 'vai-a-slide', numero: 99 }).ok, 'oltre il fondo si aggancia all\'ultima slide');
  assert.equal(s.snapshot().currentIndex, s.totalSlides - 1);
  assert.ok(cmd({ azione: 'indietro' }).ok);

  cmd({ azione: 'chiedi-interruzione' });
  assert.ok(!cmd({ azione: 'avanti' }).ok, 'non si cambia slide con una richiesta in corso');
  assert.ok(!cmd({ azione: 'concludi' }).ok, 'non si conclude con una richiesta in corso');
});

test('al massimo un\'interruzione per slide: una già risolta (anche in silenzio) non si ripete', async () => {
  const silenzioso: LlmProvider = { name: 'silenzioso', generate: async () => JSON.stringify({ interrompe: false }) };
  const { s, cmd } = sessione(silenzioso);
  assert.ok(cmd({ azione: 'chiedi-interruzione' }).ok);
  await finche(() => s.snapshot().fase === null);
  assert.equal(s.snapshot().tentata, true);
  const esito = cmd({ azione: 'chiedi-interruzione' });
  assert.ok(!esito.ok);
  assert.match((esito as { message: string }).message, /già espresso/);
});

test('ciclo completo: interruzione -> risposta -> reazione -> registro -> resoconto', async () => {
  const provider = new ProviderFinto();
  const { s, cmd } = sessione(provider);
  cmd({ azione: 'vai-a-slide', numero: 3 });
  cmd({ azione: 'narra', testo: 'Qui parlo degli orari di prestito.' });
  assert.ok(cmd({ azione: 'chiedi-interruzione' }).ok);
  await finche(() => s.snapshot().fase?.stato === 'in-attesa-risposta');
  const fase = s.snapshot().fase!;
  assert.equal(fase.interruzione!.persona, 'scettico');
  assert.equal(fase.interruzione!.slide, 3);

  assert.ok(cmd({ azione: 'rispondi', testo: 'Perché è lo standard del nostro regolamento.' }).ok);
  await finche(() => s.snapshot().fase === null);
  const snap = s.snapshot();
  assert.equal(snap.registro.length, 1);
  assert.equal(snap.registro[0].risposta, 'Perché è lo standard del nostro regolamento.');
  assert.equal(snap.registro[0].reazione, 'Capito, ha senso.');

  assert.ok(cmd({ azione: 'concludi' }).ok);
  const md = s.esportaRapporto();
  assert.match(md, /## Slide 3/);
  assert.match(md, /Capito, ha senso\./);
  assert.doesNotMatch(md, SEGRETI);
});

test('salta-interruzione: chiude senza chiamare il modello per la reazione', async () => {
  const provider = new ProviderFinto();
  const { s, cmd } = sessione(provider);
  cmd({ azione: 'vai-a-slide', numero: 3 });
  cmd({ azione: 'chiedi-interruzione' });
  await finche(() => s.snapshot().fase?.stato === 'in-attesa-risposta');
  const chiamatePrimaDellaRisposta = provider.chiamate.length;
  assert.ok(cmd({ azione: 'salta-interruzione' }).ok);
  assert.equal(s.snapshot().fase, null);
  assert.equal(provider.chiamate.length, chiamatePrimaDellaRisposta, 'salta non chiama il modello');
  assert.equal(s.snapshot().registro[0].risposta, undefined);
  assert.match(s.snapshot().registro[0].reazione, /a voce|non data/);
});

test('rispondi con testo vuoto equivale a saltare', async () => {
  const { s, cmd } = sessione();
  cmd({ azione: 'vai-a-slide', numero: 3 });
  cmd({ azione: 'chiedi-interruzione' });
  await finche(() => s.snapshot().fase?.stato === 'in-attesa-risposta');
  assert.ok(cmd({ azione: 'rispondi', testo: '   ' }).ok);
  assert.equal(s.snapshot().registro[0].risposta, undefined);
});

test('annulla-interruzione: durante la ricerca si può riprovare; non si può durante l\'attesa di risposta', async () => {
  const provider = new ProviderFinto();
  let sblocca = () => {};
  provider.blocco = new Promise((r) => { sblocca = r; });
  const { s, cmd } = sessione(provider);
  cmd({ azione: 'vai-a-slide', numero: 3 });
  cmd({ azione: 'chiedi-interruzione' });
  assert.equal(s.snapshot().fase?.stato, 'cercando');
  assert.ok(cmd({ azione: 'annulla-interruzione' }).ok);
  assert.equal(s.snapshot().fase, null);
  assert.equal(s.snapshot().tentata, false, 'annullando una ricerca si può riprovare');
  sblocca();

  assert.ok(cmd({ azione: 'chiedi-interruzione' }).ok);
  await finche(() => s.snapshot().fase?.stato === 'in-attesa-risposta');
  assert.ok(!cmd({ azione: 'annulla-interruzione' }).ok, 'una domanda già trovata non si "disfa"');
});

test('tempo massimo: errore leggibile, poi annulla-interruzione libera la slide per un nuovo tentativo', async () => {
  const muto: LlmProvider = { name: 'muto', generate: () => new Promise(() => {}) };
  const { s, cmd } = sessione(muto, 20);
  cmd({ azione: 'chiedi-interruzione' });
  await finche(() => s.snapshot().fase?.stato === 'errore');
  assert.match(s.snapshot().fase!.errore!, /Tempo massimo/);
  assert.ok(cmd({ azione: 'annulla-interruzione' }).ok);
  assert.equal(s.snapshot().fase, null);
  assert.equal(s.snapshot().tentata, false);
});

test('errore del modello: messaggio leggibile, nessun dettaglio tecnico', async () => {
  const rotto: LlmProvider = { name: 'rotto', generate: async () => { throw new ModelloError('servizio', 'Il fornitore non risponde.'); } };
  const { s, cmd } = sessione(rotto);
  cmd({ azione: 'chiedi-interruzione' });
  await finche(() => s.snapshot().fase?.stato === 'errore');
  assert.equal(s.snapshot().fase!.errore, 'Il fornitore non risponde.');
});

test('senza modello configurato la funzione resta spenta con una spiegazione, mai un errore muto', () => {
  const parsed = parsePresentationMarkdown(MARKDOWN);
  const s = new SalaProvaSession({ presentationId: 'p', slides: parsed.slides, title: parsed.title, token: 't' }); // nessun `provider`
  const cmd = (c: SalaProvaCommand) => applySalaProvaCommand(s, c);
  const esito = cmd({ azione: 'chiedi-interruzione' });
  assert.ok(!esito.ok);
  assert.match((esito as { message: string }).message, /nessun modello configurato/);
  assert.equal(s.snapshot().modelloDisponibile, false);
});

test('token: scade con il tempo, si revoca, e dopo la revoca nessun nuovo comando è accettato', () => {
  const now = new Date('2026-01-01T00:00:00Z');
  const s = new SalaProvaSession({
    presentationId: 'p',
    slides: parsePresentationMarkdown(MARKDOWN).slides,
    token: 'tok',
    now,
    tokenTtlMs: 1000,
  });
  assert.equal(s.isToken('tok', now), true);
  assert.equal(s.isToken('sbagliato', now), false);
  assert.equal(s.isToken('tok', new Date(now.getTime() + 2000)), false, 'scaduto');
  s.revoca();
  assert.equal(s.isToken('tok', now), false);
});

test('SalaProvaRegistry: ricreare sulla stessa presentazione chiude la precedente', () => {
  const parsed = parsePresentationMarkdown(MARKDOWN);
  const reg = new SalaProvaRegistry();
  const prima = reg.create({ presentationId: 'p', slides: parsed.slides, token: 'a', provider: new ProviderFinto() });
  const seconda = reg.create({ presentationId: 'p', slides: parsed.slides, token: 'b' });
  assert.equal(reg.get('p'), seconda, 'solo la sessione nuova è raggiungibile dal registro');
  assert.notEqual(prima, seconda);
  const esito = applySalaProvaCommand(prima, { azione: 'chiedi-interruzione' });
  assert.ok(!esito.ok);
  assert.match((esito as { message: string }).message, /chiusa/, 'la sessione sostituita è chiusa, anche se qualcuno la tiene ancora in mano');
});

// --- Percorso HTTP ---------------------------------------------------------

async function conServer(extra: Partial<HttpServerDeps>, fn: (base: string, token: string) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'differen-live-sala-prova-'));
  const adminKey = 'chiave-admin-di-prova-non-reale';
  const server = createHttpServer({
    secret: 'irrilevante',
    adminKey,
    store: new RevocationStore(join(dir, 'revoche.json')),
    log: new AccessLog(join(dir, 'aperture.jsonl')),
    presentations: new InMemoryPresentationSource({ p: MARKDOWN }),
    liveRegistry: new LiveRegistry(),
    salaProvaRegistry: new SalaProvaRegistry(),
    salaProvaProvider: new ProviderFinto(),
    ...extra,
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/prova/p`;
  try {
    const res = await fetch(`${base}/sessione`, { method: 'POST', headers: { 'x-admin-key': adminKey } });
    await fn(base, (await res.json()).token);
  } finally {
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    rmSync(dir, { recursive: true, force: true });
  }
}

function posta(url: string, corpo: unknown, headers: Record<string, string> = {}) {
  return fetch(url, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(corpo) });
}

async function ascolta(url: string) {
  const controller = new AbortController();
  const res = await fetch(url, { signal: controller.signal });
  assert.equal(res.status, 200);
  const stream = { testo: '', chiudi: () => controller.abort() };
  (async () => {
    const decoder = new TextDecoder();
    for await (const pezzo of res.body!) stream.testo += decoder.decode(pezzo as Uint8Array, { stream: true });
  })().catch(() => {});
  return stream;
}

test('HTTP: creare una sessione richiede la chiave di amministrazione', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'differen-live-sala-prova-'));
  try {
    const server = createHttpServer({
      secret: 'irrilevante',
      adminKey: 'chiave-vera',
      store: new RevocationStore(join(dir, 'revoche.json')),
      log: new AccessLog(join(dir, 'aperture.jsonl')),
      presentations: new InMemoryPresentationSource({ p: MARKDOWN }),
      liveRegistry: new LiveRegistry(),
      salaProvaRegistry: new SalaProvaRegistry(),
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/prova/p`;
    const senzaChiave = await fetch(`${base}/sessione`, { method: 'POST' });
    assert.equal(senzaChiave.status, 403);
    const conChiave = await fetch(`${base}/sessione`, { method: 'POST', headers: { 'x-admin-key': 'chiave-vera' } });
    assert.equal(conChiave.status, 200);
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('HTTP: relatore e comando richiedono il token; il canale Live resta indipendente', async () => {
  await conServer({}, async (base, token) => {
    assert.equal((await fetch(`${base}/relatore`)).status, 403);
    assert.equal((await fetch(`${base}/relatore?token=sbagliato`)).status, 403);
    assert.equal((await fetch(`${base}/relatore?token=${token}`)).status, 200);
    assert.equal((await posta(`${base}/comando`, { azione: 'avanti' })).status, 403);
    assert.equal((await posta(`${base}/comando`, { azione: 'avanti' }, { 'x-regia-token': token })).status, 200);
    // Nessuna sessione Live creata da queste chiamate: /live/p/schermo non ha nulla da mostrare in più del vuoto.
    const live = await fetch(base.replace('/prova/', '/live/') + '/schermo');
    assert.equal(live.status, 200);
  });
});

test('HTTP: ciclo completo via rete, resoconto scaricabile in Markdown, segreto mai esposto', async () => {
  await conServer({}, async (base, token) => {
    const regia = await ascolta(`${base}/eventi?token=${token}`);
    const cmd = (c: object) => posta(`${base}/comando`, c, { 'x-regia-token': token });
    await finche(() => regia.testo.includes('\n\n'));

    assert.equal((await cmd({ azione: 'vai-a-slide', numero: 3 })).status, 200);
    assert.equal((await cmd({ azione: 'chiedi-interruzione' })).status, 200);
    await finche(() => regia.testo.includes('"in-attesa-risposta"'));
    assert.doesNotMatch(regia.testo, SEGRETI);

    assert.equal((await cmd({ azione: 'rispondi', testo: 'È lo standard del regolamento.' })).status, 200);
    await finche(() => regia.testo.includes('"reazione"'));
    assert.doesNotMatch(regia.testo, SEGRETI);
    regia.chiudi();

    assert.equal((await cmd({ azione: 'concludi' })).status, 200);
    const rapporto = await fetch(`${base}/rapporto.md?token=${token}`);
    assert.equal(rapporto.status, 200);
    assert.equal(rapporto.headers.get('content-type'), 'text/markdown; charset=utf-8');
    assert.match(rapporto.headers.get('content-disposition') ?? '', /attachment/);
    const testo = await rapporto.text();
    assert.match(testo, /## Slide 3/);
    assert.doesNotMatch(testo, SEGRETI);
  });
});

test('HTTP: /revoca richiede la chiave di amministrazione e invalida il token subito', async () => {
  await conServer({}, async (base, token) => {
    assert.equal((await posta(`${base}/revoca`, {})).status, 403);
    assert.equal((await posta(`${base}/revoca`, {}, { 'x-admin-key': 'chiave-admin-di-prova-non-reale' })).status, 200);
    assert.equal((await fetch(`${base}/relatore?token=${token}`)).status, 403);
  });
});

test('HTTP: senza modelli collegati al servizio, chiedere un\'interruzione dice perché, non fallisce muto', async () => {
  await conServer({ salaProvaProvider: undefined }, async (base, token) => {
    const esito = await posta(`${base}/comando`, { azione: 'chiedi-interruzione' }, { 'x-regia-token': token });
    const corpo = await esito.json();
    assert.equal(corpo.ok, false);
    assert.match(corpo.message, /nessun modello configurato/);
  });
});
