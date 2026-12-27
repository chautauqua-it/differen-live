// Tela, passi, marchio e file: stato della sessione, HTTP e link personale.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';

import { AccessLog } from '../src/accessLog.ts';
import { createHttpServer } from '../src/httpServer.ts';
import { createSignedLink } from '../src/links.ts';
import { applyLiveCommand, creaAlleggeritore, LiveRegistry, LiveSession } from '../src/live.ts';
import { FilePresentationSource, InMemoryPresentationSource, loadParsedPresentation } from '../src/presentationContent.ts';
import { generateCopyMark, renderMarkedPdf } from '../src/pdf.ts';
import { RevocationStore } from '../src/store.ts';

const ESEMPI = join(import.meta.dirname, '..', '..', 'examples');
const parsed = loadParsedPresentation(new FilePresentationSource(ESEMPI), 'parco-fiumelento')!;
const sessione = () => new LiveSession({ presentationId: 'p', slides: parsed.slides, title: parsed.title, regiaToken: 't', colori: parsed.colori, marchio: parsed.marchio });

test('esempio: marchio caricato, una vista per slide, nessun avviso', () => {
  assert.equal(parsed.avvisi, undefined);
  assert.equal(parsed.marchio?.id, 'fiumelento');
  assert.deepEqual(parsed.slides.map((s) => s.vista?.layout), ['copertina', 'testo', 'tela', 'figura', 'dati', 'dati', 'dati', 'codice', 'dati', 'dati', 'dati', 'immagine', 'citazione', 'copertina']);
});

test('passi: «Avanti» apre le voci prima di cambiare slide, «Indietro» le richiude e ritrova la slide completa', () => {
  const s = sessione();
  s.next();
  assert.deepEqual([s.viewerSnapshot().currentIndex, s.viewerSnapshot().passo], [1, 0]);
  s.next(); s.next(); s.next();
  assert.deepEqual([s.viewerSnapshot().currentIndex, s.viewerSnapshot().passo], [1, 3]);
  s.next();
  assert.deepEqual([s.viewerSnapshot().currentIndex, s.viewerSnapshot().passo], [2, 0]);
  s.prev();
  assert.deepEqual([s.viewerSnapshot().currentIndex, s.viewerSnapshot().passo], [1, 3]);
  s.prev();
  assert.equal(s.viewerSnapshot().passo, 2);
});

test('tela: insieme, luoghi, deviazione e ritorno al filo, uguali per regia e pubblico', () => {
  const s = sessione();
  assert.equal(s.viewerSnapshot().tela, undefined, 'fuori dalla tela non c\'è tela');
  assert.equal(s.mostraInsieme(true).ok, false);
  s.goTo(2);
  assert.equal(s.viewerSnapshot().tela?.corrente, null);
  assert.equal(s.viewerSnapshot().tela?.luoghi.length, 5);
  s.next(); s.next();
  assert.equal(s.viewerSnapshot().tela?.corrente, 5);
  assert.deepEqual(s.viewerSnapshot().tela?.luoghi.map((l) => l.visto), [true, true, false, false, false]);

  assert.deepEqual(applyLiveCommand(s, { azione: 'vista-insieme', attiva: true }), { ok: true });
  assert.equal(s.viewerSnapshot().tela?.corrente, null);
  assert.equal(s.viewerSnapshot().currentIndex, 4, 'la slide non cambia');
  assert.equal(s.presenterSnapshot().filo, 5);
  s.tornaAlFilo();
  assert.equal(s.viewerSnapshot().tela?.corrente, 5);

  assert.deepEqual(applyLiveCommand(s, { azione: 'vai-a-luogo', numero: 8 }), { ok: true });
  assert.equal(s.presenterSnapshot().filo, 5);
  assert.deepEqual(applyLiveCommand(s, { azione: 'vai-a-luogo', numero: 7 }), { ok: true });
  assert.equal(s.presenterSnapshot().filo, 5, 'il filo resta quello di partenza');
  assert.deepEqual(applyLiveCommand(s, { azione: 'torna-al-filo' }), { ok: true });
  assert.equal(s.viewerSnapshot().currentIndex, 4);
  assert.equal(s.presenterSnapshot().filo, null);
  applyLiveCommand(s, { azione: 'vai-a-luogo', numero: 6 });
  assert.equal(s.presenterSnapshot().filo, null, 'il luogo successivo non è una deviazione');

  for (const numero of [1, 3, 9, 99, 0, 1.5]) assert.equal(applyLiveCommand(s, { azione: 'vai-a-luogo', numero }).ok, false, String(numero));
  assert.equal(applyLiveCommand(s, { azione: 'vista-insieme' }).ok, false);
});

test('pubblico: mai note, mai il contenuto di un luogo non ancora aperto', () => {
  const s = sessione();
  s.goTo(2);
  const j = JSON.stringify(s.viewerSnapshot());
  assert.doesNotMatch(j, /48\.200|stazione\.ossigeno|chiosco|seguendo la corrente/);
  assert.match(j, /Il mulino è la porta più usata/, 'i titoli dei luoghi si vedono sulla mappa');
  assert.equal('next' in s.viewerSnapshot() || 'notes' in s.viewerSnapshot(), false);
});

test('alleggeritore: ogni HTML una volta per connessione, lo stato originale non si tocca', () => {
  const s = sessione();
  s.goTo(3);
  const a = creaAlleggeritore();
  const uno = a(s.viewerSnapshot());
  const due = a(s.viewerSnapshot());
  assert.ok(uno.slide.vista.html && uno.tela?.sfondo);
  assert.equal(due.slide.vista.html, undefined);
  assert.equal(due.tela?.sfondo, undefined);
  assert.equal(due.slide.vista.chiave, uno.slide.vista.chiave);
  assert.ok(s.viewerSnapshot().slide.vista.html);
  assert.ok(creaAlleggeritore()(s.viewerSnapshot()).slide.vista.html, 'una connessione nuova riceve tutto');
});

test('un file che il parser a blocchi rifiuta si presenta lo stesso, come testo, con un avviso', () => {
  const p = loadParsedPresentation(new InMemoryPresentationSource({ x: '# T\n\n![](a.png)\n\n![](b.png)\n\nTesto.' }), 'x')!;
  assert.match(p.avvisi?.[0] ?? '', /Resa solo testuale: .*media/);
  assert.match(new LiveSession({ presentationId: 'x', slides: p.slides, regiaToken: 't' }).viewerSnapshot().slide.vista.html ?? '', /Testo\./);
  const m = loadParsedPresentation(new InMemoryPresentationSource({ x: '# T\n\n<!-- differen-live:marchio {"id":"../../etc"} -->' }), 'x')!;
  assert.equal(m.marchio, undefined);
  assert.match(m.avvisi?.[0] ?? '', /non disponibile/);
});

test('pdf: tabelle in colonne, luoghi della tela e titolo dei disegni; nessuna nota', () => {
  const pdf = renderMarkedPdf({ presentation: parsed, recipientLabel: 'X', downloadedAt: new Date(), mark: generateCopyMark() }).toString('latin1');
  assert.match(pdf, /\(Mulino\) Tj\n\d+ 0 Td\n\(48\.200\) Tj/);
  assert.match(pdf, /\(5\. I sensori li legge chiunque\) Tj/);
  assert.match(pdf, /\[Disegno: Sezione del ponte/);
  assert.doesNotMatch(pdf, /differen-live:(tela|barre)|\| ---|chiosco|\*\*Totale/);
});

async function conServer(fn: (base: string, dir: string, store: RevocationStore) => Promise<void>) {
  const dir = mkdtempSync(join(tmpdir(), 'dl-tela-'));
  const pres = join(dir, 'pres');
  mkdirSync(join(pres, 'images'), { recursive: true });
  mkdirSync(join(pres, 'videos'));
  copyFileSync(join(ESEMPI, 'parco-fiumelento.hype.md'), join(pres, 'parco.hype.md'));
  copyFileSync(join(ESEMPI, 'images', 'alba-sul-fiume.svg'), join(pres, 'images', 'alba-sul-fiume.svg'));
  cpSync(join(ESEMPI, 'marchi'), join(pres, 'marchi'), { recursive: true });
  writeFileSync(join(dir, 'segreto.png'), 'SEGRETO');
  writeFileSync(join(pres, 'images', 'altro.png'), 'non citato');
  symlinkSync(join(dir, 'segreto.png'), join(pres, 'images', 'fuga.png'));
  writeFileSync(join(pres, 'videos', 'v.mp4'), '0123456789');
  // Seconda presentazione nella disposizione di Hype.
  mkdirSync(join(pres, 'talk', 'images'), { recursive: true });
  writeFileSync(join(pres, 'talk', 'presentation.md'), '# Uno\n\n![](v.mp4)\n\n<!-- NOTA -->\n\n---\n\n## Due\n\n![fit](fuga.png)');
  mkdirSync(join(pres, 'talk', 'videos'));
  copyFileSync(join(pres, 'videos', 'v.mp4'), join(pres, 'talk', 'videos', 'v.mp4'));
  symlinkSync(join(dir, 'segreto.png'), join(pres, 'talk', 'images', 'fuga.png'));
  const store = new RevocationStore(join(dir, 'r.json'));
  const server = createHttpServer({
    secret: 'segreto-di-prova', adminKey: 'admin', store, log: new AccessLog(join(dir, 'a.jsonl')),
    presentations: new FilePresentationSource(pres), liveRegistry: new LiveRegistry(),
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    await fn(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, dir, store);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(dir, { recursive: true, force: true });
  }
}
const apri = async (base: string, id: string) =>
  (await (await fetch(`${base}/live/${id}/sessione`, { method: 'POST', headers: { 'x-admin-key': 'admin' } })).json()) as { regiaToken: string; avvisi?: string[] };

test('HTTP: media solo se citati e già mostrati (o con il token di regia), confinati, con Range e CSP', async () => {
  await conServer(async (base) => {
    const { regiaToken } = await apri(base, 'parco');
    const media = (n: string, q = '', h = {}) => fetch(`${base}/live/parco/media/${n}${q}`, { headers: h });
    assert.equal((await media('alba-sul-fiume.svg')).status, 404, 'non ancora mostrata');
    assert.equal((await media('alba-sul-fiume.svg', '?token=sbagliato')).status, 404);
    const ok = await media('alba-sul-fiume.svg', `?token=${regiaToken}`);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get('content-type'), 'image/svg+xml');
    assert.match(ok.headers.get('content-security-policy') ?? '', /default-src 'none'/);
    await ok.arrayBuffer();
    for (const n of ['altro.png', '..%2f..%2fsegreto.png', '%2e%2e%2fparco.hype.md', 'fuga.png', '%E0%A4%A']) {
      assert.equal((await media(n, `?token=${regiaToken}`)).status, 404, n);
    }
    await fetch(`${base}/live/parco/comando`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-regia-token': regiaToken }, body: '{"azione":"vai-a-slide","numero":12}' });
    assert.equal((await media('alba-sul-fiume.svg')).status, 200, 'mostrata: ora è pubblica');

    const t2 = (await apri(base, 'talk')).regiaToken;
    const r = await fetch(`${base}/live/talk/media/v.mp4`, { headers: { range: 'bytes=2-4' } });
    assert.deepEqual([r.status, r.headers.get('content-range'), await r.text()], [206, 'bytes 2-4/10', '234']);
    assert.equal(await (await fetch(`${base}/live/talk/media/v.mp4`, { headers: { range: 'bytes=-3' } })).text(), '789');
    assert.equal((await fetch(`${base}/live/talk/media/v.mp4`, { headers: { range: 'bytes=50-' } })).status, 416);
    assert.equal((await fetch(`${base}/live/talk/media/fuga.png?token=${t2}`)).status, 404, 'citata, ma il link esce dalla cartella');

    assert.equal((await fetch(`${base}/live/parco/marchio/fiumelento.svg`)).status, 200);
    for (const n of ['marchio.json', '..%2f..%2fparco.hype.md', 'x.svg']) assert.equal((await fetch(`${base}/live/parco/marchio/${n}`)).status, 404, n);
    assert.equal((await fetch(`${base}/live/..%2fpres%2fparco/sessione`, { method: 'POST', headers: { 'x-admin-key': 'admin' } })).status, 404);
  });
});

test('HTTP: link personale, il browser vede la presentazione senza note; dopo la revoca 410, file compresi', async () => {
  await conServer(async (base, _dir, store) => {
    const link = (id: string) => `${base}/p/${createSignedLink('segreto-di-prova', { presentationId: id, recipientId: 'r1', issuedAt: new Date().toISOString() })}`;
    const url = link('parco');
    const comeBrowser = { headers: { accept: 'text/html,application/xhtml+xml' } };
    const res = await fetch(url, comeBrowser);
    const html = await res.text();
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type') ?? '', /text\/html/);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.doesNotMatch(res.headers.get('content-security-policy') ?? '', /unsafe/);
    const mazzo = JSON.parse(html.match(/id="dl-config">([\s\S]*?)<\/script>/)![1]);
    assert.equal(mazzo.slides.length, 14);
    assert.equal(mazzo.tele.parco.luoghi.length, 5);
    assert.match(mazzo.slides[4].vista.html, /48\.200/);
    // Nessuna nota, di nessuna slide.
    for (const s of parsed.slides) for (const n of s.notes) assert.ok(!html.includes(n.slice(0, 20)), n);
    assert.doesNotMatch(html, /"notes?"|<script>/);

    assert.equal((await (await fetch(url)).json()).ok, true, 'un programma riceve ancora JSON');
    assert.equal((await fetch(`${url}/media/alba-sul-fiume.svg`)).status, 200);
    assert.equal((await fetch(`${url}/media/altro.png`)).status, 404);
    assert.equal((await fetch(`${url}/marchio/fiumelento.svg`)).status, 200);
    assert.equal((await fetch(link('manca'), comeBrowser)).status, 404);
    assert.equal((await fetch(`${base}/p/falso.falso`, comeBrowser)).status, 403);
    assert.equal((await fetch(`${base}/p/falso.falso/media/alba-sul-fiume.svg`)).status, 404);

    store.revoke('parco', 'r1');
    const dopo = await fetch(url, comeBrowser);
    const testo = await dopo.text();
    assert.equal(dopo.status, 410);
    assert.match(testo, /ha chiuso l’accesso/);
    assert.doesNotMatch(testo, /Fiumelento|dl-config/);
    assert.equal((await fetch(`${url}/media/alba-sul-fiume.svg`)).status, 404);
  });
});
