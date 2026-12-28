// La sala «senza slide» dal vivo: che cosa è in onda, chi lo decide, e che cosa
// non esce mai (appunti, numero del punto, sondaggi preparati, domande non
// approvate). Logica pura e percorso HTTP intero, schermi col codice compresi.

import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';

import { createHttpServer } from '../src/httpServer.ts';
import { LiveSession, applyLiveCommand, type LiveCommand } from '../src/live.ts';
import { renderPresenterPage } from '../src/livePages.ts';
import { GestoreSchermi, type Schermo } from '../src/schermi.ts';
import { buildDeps } from '../src/serve.ts';
import { slideDiIncontro, type IncontroSenzaSlide } from '../src/senzaSlide.ts';
import { MAX_MESSAGGIO } from '../src/senzaSlideSala.ts';

const INCONTRO: IncontroSenzaSlide = {
  id: 'a'.repeat(16), titolo: 'Assemblea', punti: ['APPUNTO-SEGRETO uno\nseconda riga', 'APPUNTO-SEGRETO due', 'APPUNTO-SEGRETO tre'],
  sondaggi: [{ domanda: 'PREPARATO Continuiamo?', opzioni: ['Sì', 'No'] }], domandeAperteAllAvvio: true, creato: '', modificato: '',
};
const sala = (incontro = INCONTRO) => new LiveSession({ presentationId: incontro.id, slides: slideDiIncontro(incontro), title: incontro.titolo, regiaToken: 't', senzaSlide: incontro });
const fai = (s: LiveSession, c: Record<string, unknown>) => applyLiveCommand(s, c as unknown as LiveCommand);
const onda = (s: LiveSession) => s.viewerSnapshot().senza!;

function domanda(s: LiveSession, testo: string, approvata = true): string {
  const esito = s.domande.aggiungi(testo, 'persona');
  assert.ok(esito.ok);
  if (approvata) s.domande.approva(esito.id);
  return esito.id;
}

test('all’inizio lo schermo ha titolo e QR; appunti, numero del punto e sondaggi preparati non sono nello stato pubblico', () => {
  const s = sala();
  assert.deepEqual(onda(s), { titolo: 'Assemblea', mostra: 'titolo' });
  const prima = JSON.stringify(s.viewerSnapshot());
  assert.doesNotMatch(prima, /SEGRETO|PREPARATO/);
  s.next();
  s.next();
  assert.equal(JSON.stringify(s.viewerSnapshot()), prima, 'andare avanti negli appunti non cambia nulla per il pubblico');
  const regia = s.presenterSnapshot();
  assert.deepEqual([regia.currentIndex, regia.totalSlides, regia.notes], [2, 3, ['APPUNTO-SEGRETO tre']]);
  assert.equal(regia.senza!.prossimo, null);
  s.prev();
  assert.deepEqual([s.presenterSnapshot().senza!.punto, s.presenterSnapshot().senza!.prossimo], [2, 'APPUNTO-SEGRETO tre']);
});

test('sondaggio preparato: un comando lo apre e lo manda in onda; chiuso resta con i risultati; si toglie e si rimette', () => {
  const s = sala();
  assert.equal(fai(s, { azione: 'schermo-sondaggio' }).ok, false, 'non c’è ancora nulla da mostrare');
  assert.ok(fai(s, { azione: 'sondaggio-preparato', numero: 1 }).ok);
  assert.equal(onda(s).mostra, 'sondaggio');
  assert.equal(s.vote('a', 0), 'ok');
  assert.deepEqual(s.viewerSnapshot().poll!.votes, [1, 0]);
  fai(s, { azione: 'chiudi-sondaggio' });
  assert.equal(onda(s).mostra, 'sondaggio');
  assert.equal(s.vote('b', 0), 'no-open-poll');
  fai(s, { azione: 'schermo-titolo' });
  assert.equal(onda(s).mostra, 'titolo');
  assert.ok(fai(s, { azione: 'schermo-sondaggio' }).ok);
  assert.equal(onda(s).mostra, 'sondaggio');
});

test('lo stesso sondaggio rilanciato è un lancio nuovo già dal primo avviso, così i telefoni fanno rivotare', () => {
  const s = sala();
  fai(s, { azione: 'sondaggio-preparato', numero: 1 });
  s.vote('a', 0);
  const primo = onda(s).lancio;
  const visti = new Set<string | undefined>();
  s.on('change', () => visti.add(onda(s).lancio));
  fai(s, { azione: 'sondaggio-preparato', numero: 1 });
  assert.equal(visti.has(primo), false);
  assert.equal(s.vote('a', 1), 'ok');
});

test('sondaggio scritto al momento: ripulito e con i limiti; uno rifiutato non tocca ciò che è in onda', () => {
  const s = sala();
  fai(s, { azione: 'schermo-messaggio', testo: 'Pausa' });
  for (const c of [
    { domanda: '', opzioni: ['a', 'b'] }, { domanda: 'x', opzioni: ['a'] }, { domanda: 'x', opzioni: ['a', ' '] }, { domanda: 'x', opzioni: ['a', 'a '] },
    { domanda: 'x', opzioni: [{}, 7] }, { domanda: 'x', opzioni: 'ab' }, { domanda: {}, opzioni: ['a', 'b'] },
    { domanda: 'x'.repeat(301), opzioni: ['a', 'b'] }, { domanda: 'x', opzioni: ['a', 'b'.repeat(121)] }, { domanda: 'x', opzioni: Array.from({ length: 11 }, (_, i) => `o${i}`) },
  ]) assert.equal(fai(s, { azione: 'apri-sondaggio', ...c }).ok, false, JSON.stringify(c).slice(0, 60));
  for (const numero of [0, 2, 1.5, '1', undefined]) assert.equal(fai(s, { azione: 'sondaggio-preparato', numero }).ok, false);
  assert.deepEqual([onda(s).mostra, onda(s).testo, s.viewerSnapshot().poll], ['messaggio', 'Pausa', undefined]);
  assert.ok(fai(s, { azione: 'apri-sondaggio', domanda: ' Che\nora? ', opzioni: ['le 9', '\u202ele 10', ''] }).ok);
  assert.deepEqual([s.viewerSnapshot().poll!.question, s.viewerSnapshot().poll!.options], ['Che ora?', ['le 9', 'le 10']]);
});

test('domanda sullo schermo: solo se approvata; scartarla la toglie subito', () => {
  const s = sala();
  const attesa = domanda(s, 'DA-MODERARE quando si mangia?', false);
  assert.equal(fai(s, { azione: 'schermo-domanda', id: attesa }).ok, false);
  assert.equal(fai(s, { azione: 'schermo-domanda' }).ok, false);
  assert.equal(onda(s).mostra, 'titolo');
  fai(s, { azione: 'domanda-approva', id: attesa });
  assert.ok(fai(s, { azione: 'schermo-domanda', id: attesa }).ok);
  assert.equal(onda(s).testo, 'DA-MODERARE quando si mangia?');
  assert.equal(s.presenterSnapshot().senza!.domanda, attesa);
  assert.equal(Object.hasOwn(onda(s), 'domanda'), false);
  fai(s, { azione: 'domanda-scarta', id: attesa });
  assert.deepEqual(onda(s), { titolo: 'Assemblea', mostra: 'titolo' });
});

test('messaggio: breve, su una riga, senza caratteri che ingannano; vuoto o lungo si rifiuta', () => {
  const s = sala();
  for (const testo of [undefined, 7, '', ' \n ', 'x'.repeat(MAX_MESSAGGIO + 1), 'x'.repeat(100_000)]) assert.equal(fai(s, { azione: 'schermo-messaggio', testo }).ok, false);
  assert.equal(onda(s).mostra, 'titolo');
  assert.ok(fai(s, { azione: 'schermo-messaggio', testo: ' Pausa\n\u202efino alle <b>11</b> ' }).ok);
  assert.equal(onda(s).testo, 'Pausa fino alle <b>11</b>');
});

test('nero: si toglie ritrovando ciò che c’era; una cosa nuova lo sostituisce', () => {
  const s = sala();
  fai(s, { azione: 'schermo-messaggio', testo: 'Pausa' });
  fai(s, { azione: 'schermo-nero', attiva: true });
  fai(s, { azione: 'schermo-nero', attiva: true });
  assert.deepEqual(onda(s), { titolo: 'Assemblea', mostra: 'nero' }, 'il testo sotto il nero non parte nemmeno');
  fai(s, { azione: 'schermo-nero', attiva: false });
  assert.equal(onda(s).testo, 'Pausa');
  fai(s, { azione: 'schermo-nero' });
  fai(s, { azione: 'sondaggio-preparato', numero: 1 });
  assert.equal(onda(s).mostra, 'sondaggio');
});

test('questi comandi non esistono per una presentazione, e qui non si preparano slide', () => {
  const normale = new LiveSession({ presentationId: 'n', slides: [{ index: 0, text: 'x', notes: [] }], regiaToken: 't' });
  for (const azione of ['schermo-titolo', 'schermo-nero', 'schermo-messaggio', 'schermo-domanda', 'schermo-sondaggio', 'sondaggio-preparato']) {
    assert.equal(fai(normale, { azione, testo: 'x', numero: 1 }).ok, false, azione);
  }
  assert.equal(Object.hasOwn(normale.viewerSnapshot(), 'senza'), false);
  const s = sala();
  for (const azione of ['slide-prepara', 'slide-rifai', 'slide-mostra']) assert.equal(fai(s, { azione, id: domanda(s, `domanda ${azione}`) }).ok, false, azione);
});

// --- Schermi col codice -------------------------------------------------------

function abbinato(g: GestoreSchermi, s: LiveSession): Schermo {
  const { schermo } = g.nuovo('ip')!;
  assert.ok(g.abbina(s, schermo.codice).ok);
  return schermo;
}
const vede = (x: Schermo) => {
  const st = x.stato() as { mostra: string; scena?: { senza?: { mostra: string } } };
  return st.mostra === 'scena' ? st.scena!.senza!.mostra : st.mostra;
};

test('schermi col codice: seguono la sala, chi ha una scelta sua la tiene, e gli appunti non ci arrivano', () => {
  const s = sala();
  const g = new GestoreSchermi();
  const [segue, nero, qr, fermo] = [abbinato(g, s), abbinato(g, s), abbinato(g, s), abbinato(g, s)];
  g.comanda(s, { azione: 'mostra', id: nero.id, modo: 'nero' });
  g.comanda(s, { azione: 'mostra', id: qr.id, modo: 'qr' });
  g.comanda(s, { azione: 'blocca', id: fermo.id });
  const id = domanda(s, 'Domanda buona');
  for (const [c, atteso] of [
    [{ azione: 'sondaggio-preparato', numero: 1 }, 'sondaggio'], [{ azione: 'schermo-domanda', id }, 'domanda'], [{ azione: 'schermo-messaggio', testo: 'Pausa' }, 'messaggio'],
    [{ azione: 'schermo-nero' }, 'nero'], [{ azione: 'schermo-titolo' }, 'titolo'], [{ azione: 'avanti' }, 'titolo'],
  ] as const) {
    let avvisi = 0;
    const conta = () => { avvisi += 1; };
    segue.on('change', conta);
    assert.ok(fai(s, c).ok);
    segue.off('change', conta);
    assert.ok(avvisi > 0, 'lo schermo viene avvisato');
    assert.deepEqual([vede(segue), vede(nero), vede(qr), vede(fermo)], [atteso, 'nero', 'qr', 'titolo'], c.azione);
    for (const x of [segue, nero, qr, fermo]) assert.doesNotMatch(JSON.stringify(x.stato()), /APPUNTO|totalSlides":[^1]|currentIndex":[^0]/);
  }
  assert.deepEqual(s.elencoSlide(), []);
  assert.equal(g.comanda(s, { azione: 'mostra', id: segue.id, modo: 'slide', numero: 2 }).ok, false, 'un punto degli appunti non si manda su uno schermo');
  g.comanda(s, { azione: 'mostra', id: nero.id, modo: 'segui' });
  assert.equal(vede(nero), 'titolo');
});

// --- Percorso HTTP ---------------------------------------------------------------

async function banco(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'senzaslide-sala-'));
  const CHIAVE = 'c4'.repeat(24);
  const server = createHttpServer(buildDeps({ DIFFEREN_LIVE_HMAC_SECRET: 'a2'.repeat(32), DIFFEREN_LIVE_ADMIN_KEY: CHIAVE, DIFFEREN_LIVE_DATA_DIR: dir }));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); rmSync(dir, { recursive: true, force: true }); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const posta = (percorso: string, corpo: unknown, headers: Record<string, string> = {}) =>
    fetch(base + percorso, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(corpo) });
  const gestione = async (azione: string, corpo: unknown = {}) => (await posta(`/gestione/api/${azione}`, corpo, { 'x-admin-key': CHIAVE })).json();
  const apri = async (dati: Partial<IncontroSenzaSlide> = {}) => {
    const creato = await gestione('appunti/salva', { ...INCONTRO, id: undefined, ...dati });
    const id: string = creato.appunti[0].id;
    const aperta = await gestione(`${id}/avvia`);
    const regia: string = aperta.presentazioni.find((p: { id: string }) => p.id === id).live.relatore;
    const token = new URL(regia).searchParams.get('token')!;
    return { id, regia, token, comando: (c: unknown) => posta(`/live/${id}/comando`, c, { 'x-regia-token': token }) };
  };
  const primo = async (percorso: string, headers: Record<string, string> = {}) => {
    const r = (await fetch(base + percorso, { headers })).body!.getReader();
    const testo = new TextDecoder().decode((await r.read()).value);
    await r.cancel();
    return JSON.parse(/^data: (.*)$/m.exec(testo)![1]);
  };
  return { base, posta, gestione, apri, primo };
}

test('HTTP: messaggi e sondaggi partono solo dalla regia', async (t) => {
  const { posta, apri, primo } = await banco(t);
  const s = await apri();
  for (const headers of [{}, { 'x-regia-token': 'inventato' }]) {
    for (const c of [{ azione: 'schermo-messaggio', testo: 'intruso' }, { azione: 'sondaggio-preparato', numero: 1 }, { azione: 'schermo-nero' }]) {
      assert.equal((await posta(`/live/${s.id}/comando`, c, headers)).status, 403);
    }
  }
  assert.equal((await primo(`/live/${s.id}/eventi`)).senza.mostra, 'titolo');
  assert.equal((await s.comando({ azione: 'schermo-messaggio', testo: 'x'.repeat(MAX_MESSAGGIO + 1) })).status, 400);
  assert.equal((await s.comando({ azione: 'schermo-messaggio', testo: 'Pausa' })).status, 200);
  assert.equal((await primo(`/live/${s.id}/eventi`)).senza.testo, 'Pausa');
});

test('HTTP: gli appunti non stanno in nessuna pagina o flusso pubblico; la regia li ha, con i comandi giusti', async (t) => {
  const { base, apri, primo } = await banco(t);
  const s = await apri({ titolo: 'Titolo </script><b>x' });
  await s.comando({ azione: 'avanti' });
  for (const p of [`/live/${s.id}/schermo`, `/live/${s.id}/vota`, `/live/${s.id}/qr-voto.svg`, `/p/${s.id}`, '/schermo', '/lenti']) {
    assert.doesNotMatch(await (await fetch(base + p, { headers: { accept: 'text/html' } })).text(), /APPUNTO|PREPARATO/, p);
  }
  const pubblico = await primo(`/live/${s.id}/eventi`);
  assert.doesNotMatch(JSON.stringify(pubblico), /APPUNTO|PREPARATO/);
  assert.deepEqual([pubblico.currentIndex, pubblico.totalSlides], [0, 1]);
  assert.equal((await primo(`/live/${s.id}/regia?token=${s.token}`)).notes[0], 'APPUNTO-SEGRETO due');
  const regia = await (await fetch(s.regia)).text();
  for (const id of ['sz-onda', 'sz-poi', 'sz-sondaggio', 'dl-domande-toggle', 'sz-messaggio', 'sz-titolo', 'sz-nero', 'dl-segna-promessa', 'dl-segna-decisione', 'sc-apri', 'ln-apri']) {
    assert.equal(regia.split(`id="${id}"`).length, 2, id);
  }
  assert.doesNotMatch(renderPresenterPage('x', 't'), /sz-|dl-senza/, 'una presentazione resta com’era');
});

test('HTTP: «domande aperte fin dall’avvio» vale davvero, in un senso e nell’altro', async (t) => {
  const { posta, apri } = await banco(t);
  const chiusa = await apri({ domandeAperteAllAvvio: false });
  assert.equal((await posta(`/live/${chiusa.id}/domanda`, { testo: 'Si può?' })).status, 409);
  assert.equal((await chiusa.comando({ azione: 'domande-aperte', attiva: true })).status, 200);
  assert.equal((await posta(`/live/${chiusa.id}/domanda`, { testo: 'Si può?' })).status, 200);
});

test('HTTP: alla chiusura il seguito ha sondaggio e promessa, senza il numero del punto', async (t) => {
  const { base, posta, gestione, apri } = await banco(t);
  const s = await apri();
  await s.comando({ azione: 'avanti' });
  await s.comando({ azione: 'sondaggio-preparato', numero: 1 });
  assert.equal((await posta(`/live/${s.id}/voto`, { opzione: 0 })).status, 200);
  await s.comando({ azione: 'schermo-titolo' });
  const segnata = await (await posta(`/live/${s.id}/seguito`, { azione: 'segna', tipo: 'promessa', testo: 'Mando il verbale' }, { 'x-regia-token': s.token })).json();
  assert.equal(segnata.voce.slide, undefined);
  await gestione(`${s.id}/chiudi`);
  const { sessione, titolo } = await (await fetch(`${base}/seguito/api/${s.id}/stato`, { headers: { 'x-admin-key': 'c4'.repeat(24) } })).json();
  assert.equal(titolo, 'Assemblea');
  assert.deepEqual(sessione.voci.map((v: { tipo: string }) => v.tipo).sort(), ['promessa', 'sondaggio']);
  assert.doesNotMatch(JSON.stringify(sessione), /APPUNTO|"slide"/);
});
