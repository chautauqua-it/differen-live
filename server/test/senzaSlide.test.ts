// «Senza slide»: validazione, Markdown generato, archivio su disco e
// percorso HTTP intero (creazione dalla pagina di gestione, avvio della
// sala, e la prova che lo schermo non mostra mai gli appunti).

import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';

import { ArchivioAppunti, MAX_PUNTI, RifiutoAppunti, markdownDiIncontro, validaIncontro } from '../src/senzaSlide.ts';
import { buildDeps } from '../src/serve.ts';
import { createHttpServer } from '../src/httpServer.ts';
import { loadParsedPresentation } from '../src/presentationContent.ts';

test('validaIncontro: titolo e almeno un punto obbligatori, limiti rispettati', () => {
  assert.throws(() => validaIncontro({}), RifiutoAppunti);
  assert.throws(() => validaIncontro({ titolo: 'Riunione' }), RifiutoAppunti);
  assert.throws(() => validaIncontro({ titolo: 'Riunione', punti: ['  ', ''] }), RifiutoAppunti);
  const ok = validaIncontro({ titolo: ' Riunione ', punti: [' Primo punto ', 'Secondo'] });
  assert.deepEqual(ok, { titolo: 'Riunione', punti: ['Primo punto', 'Secondo'], sondaggi: [], domandeAperteAllAvvio: false });
  assert.throws(() => validaIncontro({ titolo: 'x'.repeat(200), punti: ['a'] }), RifiutoAppunti);
  assert.throws(() => validaIncontro({ titolo: 'Riunione', punti: Array.from({ length: MAX_PUNTI + 1 }, () => 'p') }), RifiutoAppunti);
});

test('validaIncontro: un sondaggio con meno di due opzioni è rifiutato', () => {
  assert.throws(() => validaIncontro({ titolo: 'R', punti: ['p'], sondaggi: [{ domanda: 'Continuiamo?', opzioni: ['Sì'] }] }), RifiutoAppunti);
  const ok = validaIncontro({ titolo: 'R', punti: ['p'], sondaggi: [{ domanda: 'Continuiamo?', opzioni: ['Sì', 'No'] }] });
  assert.deepEqual(ok.sondaggi, [{ domanda: 'Continuiamo?', opzioni: ['Sì', 'No'] }]);
});

test('markdownDiIncontro: testo pubblico vuoto, l’appunto solo nel commento (nota)', () => {
  const md = markdownDiIncontro({ titolo: 'Riunione <script>', punti: ['Primo punto segreto', 'Secondo\ncon due righe'] });
  assert.match(md, /title: "Riunione <script>"/);
  const parsed = loadParsedPresentation({ load: () => md }, 'x')!;
  assert.equal(parsed.slides.length, 2);
  for (const s of parsed.slides) {
    assert.equal(s.title, undefined);
    assert.equal(s.text, '', 'nessun testo pubblico: niente da mostrare allo schermo');
  }
  assert.deepEqual(parsed.slides[0].notes, ['Primo punto segreto']);
  assert.deepEqual(parsed.slides[1].notes, ['Secondo', 'con due righe']);
});

test('markdownDiIncontro: un appunto non può chiudere il commento e aprirne uno finto', () => {
  const md = markdownDiIncontro({ titolo: 'R', punti: ['prima --> <!-- iniettato --> dopo'] });
  const parsed = loadParsedPresentation({ load: () => md }, 'x')!;
  assert.equal(parsed.slides.length, 1);
  // Resta UNA nota sola: nessun "-->" superstite ha chiuso il commento a metà, facendo scappare un pezzo come testo pubblico o una seconda nota finta.
  assert.equal(parsed.slides[0].notes.length, 1);
  assert.doesNotMatch(parsed.slides[0].notes[0], /-->/);
  assert.equal(parsed.slides[0].text, '');
});

test('ArchivioAppunti: crea, modifica, limiti, elimina (anche il Markdown)', (t: TestContext) => {
  const dir = mkdtempSync(join(tmpdir(), 'differen-live-appunti-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const arch = new ArchivioAppunti(dir);
  assert.deepEqual(arch.elenco(), []);
  const creato = arch.salva({ titolo: 'Riunione', punti: ['Uno'] });
  assert.equal(arch.eAppunti(creato.id), true);
  assert.ok(existsSync(join(dir, `${creato.id}.hype.md`)));
  assert.equal(arch.elenco().length, 1);
  const modificato = arch.salva({ titolo: 'Riunione 2', punti: ['Uno', 'Due'] }, creato.id);
  assert.equal(modificato.id, creato.id);
  assert.equal(modificato.creato, creato.creato, 'la data di creazione non cambia con una modifica');
  assert.equal(arch.leggi(creato.id)!.titolo, 'Riunione 2');
  assert.throws(() => arch.salva({ titolo: 'x', punti: ['x'] }, 'id-che-non-esiste'), RifiutoAppunti);
  assert.equal(arch.elimina(creato.id), true);
  assert.equal(arch.eAppunti(creato.id), false);
  assert.ok(!existsSync(join(dir, `${creato.id}.hype.md`)), 'niente file orfano dopo l’eliminazione');
  assert.equal(arch.elimina(creato.id), false, 'eliminare due volte non è un errore');
});

test('ArchivioAppunti: un id che non è il suo formato non è mai riconosciuto come appunti (niente path traversal)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'differen-live-appunti-'));
  const arch = new ArchivioAppunti(dir);
  for (const id of ['../../etc/passwd', '..', '', 'non-esadecimale', 'A'.repeat(16)]) assert.equal(arch.eAppunti(id), false, id);
  rmSync(dir, { recursive: true, force: true });
});

// --- HTTP: dalla pagina di gestione alla sala -----------------------------

async function avvia(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'gestione-senzaslide-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const CHIAVE = 'c4'.repeat(24);
  const server = createHttpServer(buildDeps({ DIFFEREN_LIVE_HMAC_SECRET: 'a2'.repeat(32), DIFFEREN_LIVE_ADMIN_KEY: CHIAVE, DIFFEREN_LIVE_DATA_DIR: dir }));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const api = (azione: string, corpo: unknown = {}) => fetch(`${base}/gestione/api/${azione}`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-admin-key': CHIAVE }, body: JSON.stringify(corpo) }).then((r) => r.json());
  const statoAttuale = () => fetch(`${base}/gestione/api/stato`, { headers: { 'x-admin-key': CHIAVE } }).then((r) => r.json());
  return { dir, base, api, statoAttuale };
}

test('HTTP: creare un incontro senza slide dalla pagina di gestione, poi aprirlo come una sala normale', async (t) => {
  const { base, api } = await avvia(t);
  const creato = await api('appunti/salva', { titolo: 'Stand-up', punti: ['Primo punto', 'Secondo punto'], domandeAperteAllAvvio: true });
  assert.ok(creato.ok, JSON.stringify(creato));
  const voce = creato.appunti.find((a: { titolo: string }) => a.titolo === 'Stand-up');
  assert.ok(voce);
  const presenza = creato.presentazioni.find((p: { id: string }) => p.id === voce.id);
  assert.equal(presenza.senzaSlide, true);

  const avviata = await api(`${voce.id}/avvia`);
  assert.ok(avviata.ok, JSON.stringify(avviata));
  const schermo = await fetch(`${base}/live/${voce.id}/schermo`);
  assert.equal(schermo.status, 200);
  const regia = avviata.presentazioni.find((p: { id: string }) => p.id === voce.id).live.relatore as string;
  assert.ok(regia, 'la regia deve poter guidare la sala senza slide come una normale');

  // Lo schermo di sala non riceve mai gli appunti, nemmeno nel primo evento SSE pubblico.
  const eventi = await fetch(`${base}/live/${voce.id}/eventi`);
  const reader = eventi.body!.getReader();
  const { value } = await reader.read();
  await reader.cancel();
  const testo = new TextDecoder().decode(value);
  assert.doesNotMatch(testo, /Primo punto/);
  assert.doesNotMatch(testo, /Secondo punto/);
});

test('HTTP: eliminare un incontro senza slide chiude anche la sala se era aperta', async (t) => {
  const { api, statoAttuale } = await avvia(t);
  const creato = await api('appunti/salva', { titolo: 'Da buttare', punti: ['p'] });
  const id = creato.appunti[0].id;
  await api(`${id}/avvia`);
  const dopoApertura = await statoAttuale();
  assert.ok(dopoApertura.presentazioni.find((p: { id: string }) => p.id === id).live);
  const dopoElimina = await api('appunti/elimina', { id });
  assert.ok(dopoElimina.ok);
  assert.equal(dopoElimina.presentazioni.find((p: { id: string }) => p.id === id), undefined, 'la presentazione sparisce con gli appunti');
});

test('HTTP: senza chiave di amministrazione non si crea né elimina nulla', async (t) => {
  const { base } = await avvia(t);
  const r = await fetch(`${base}/gestione/api/appunti/salva`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ titolo: 'x', punti: ['x'] }) });
  assert.equal(r.status, 401);
});
