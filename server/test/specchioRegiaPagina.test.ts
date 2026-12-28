// La pagina di chi trasmette la «Demo» (specchioRegia.js), con browser e rete
// finti: che cosa esce davvero quando si tocca «Pausa», e che cosa si legge.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

class Traccia {
  ferma = false;
  contentHint = '';
  copie: Traccia[] = [];
  readonly kind: string;
  constructor(kind: string) { this.kind = kind; }
  clone() { const c = new Traccia(this.kind); this.copie.push(c); return c; }
  stop() { this.ferma = true; }
  addEventListener() {}
  getSettings() { return { displaySurface: 'browser' }; }
}

function elemento(tag = 'div'): any {
  const e: any = {
    tag, id: '', hidden: false, textContent: '', dataset: {}, checked: false, value: 'fermo', figli: [] as any[], ascolta: {} as Record<string, (e: unknown) => void>,
    classList: { toggle() {} },
    addEventListener(n: string, f: (e: unknown) => void) { e.ascolta[n] = f; },
    appendChild(x: any) { e.figli.push(x); return x; },
    insertBefore(x: any) { e.figli.unshift(x); return x; },
    focus() {}, play: () => Promise.resolve(),
    get firstChild() { return e.figli[0]; },
  };
  return e;
}

async function regia() {
  const elementi: Record<string, any> = {};
  const el = (id: string) => (elementi[id] ??= Object.assign(elemento(), { id }));
  el('dl-config').textContent = JSON.stringify({ presentationId: 'alfa', regiaToken: 't' });
  el('sp-audio').checked = true;
  const documento: Record<string, (e: unknown) => void> = {};
  const [video, audio] = [new Traccia('video'), new Traccia('audio')];
  const mandati: any[] = [];
  const pc: any[] = [];
  let scrivi!: (b: Uint8Array) => void;
  const corpo = new ReadableStream<Uint8Array>({ start(c) { scrivi = (b) => c.enqueue(b); } });
  class RTCPeerConnection {
    connectionState = 'new';
    localDescription = { sdp: 'v=0' };
    mandanti: { kind: string; traccia: Traccia | null; in: Traccia | null }[] = [];
    config: any;
    constructor(config: any) { this.config = config; pc.push(this); }
    addTransceiver(kind: string) {
      const s = {
        kind, traccia: null as Traccia | null, in: null as Traccia | null, primo: true,
        // La prima volta subito; poi resta in fila per sempre, come può fare un browser occupato.
        replaceTrack(t: Traccia | null) { s.in = t; if (s.primo) { s.traccia = t; s.primo = false; return Promise.resolve(); } return new Promise(() => {}); },
        getParameters: () => ({}), setParameters: () => Promise.resolve(),
      };
      this.mandanti.push(s);
      return { sender: s };
    }
    createOffer() { return Promise.resolve({}); }
    setLocalDescription() { return Promise.resolve(); }
    close() { this.connectionState = 'closed'; }
  }
  const navigator = { userAgent: 'prova', maxTouchPoints: 0, mediaDevices: { getDisplayMedia: () => Promise.resolve({ getVideoTracks: () => [video], getAudioTracks: () => [audio], getTracks: () => [video, audio] }) } };
  runInNewContext(readFileSync(new URL('../src/specchioRegia.js', import.meta.url), 'utf8'), {
    document: {
      getElementById: el, createElement: elemento, body: elemento(), dispatchEvent() {}, querySelector: () => ({ value: 'fermo' }),
      addEventListener: (n: string, f: (e: unknown) => void) => { documento[n] = f; },
    },
    window: { isSecureContext: true, RTCPeerConnection, addEventListener() {} }, navigator, RTCPeerConnection, location: { origin: 'https://x' },
    fetch: (url: string, o: { body?: string }) => {
      if (url.endsWith('/eventi')) return Promise.resolve({ ok: true, status: 200, body: corpo });
      mandati.push(JSON.parse(o.body!));
      return Promise.resolve({ json: () => Promise.resolve({ ok: true, id: 'demo', relay: true }) });
    },
    setInterval: () => 0, setTimeout: () => 0, clearTimeout() {}, Date, JSON, Promise, AbortController, TextDecoder, CustomEvent: class {}, encodeURIComponent,
  });
  const giro = () => new Promise((r) => setTimeout(r, 5));
  let n = 0;
  const stato = async (stato: string, extra: object = {}, pronto = false) => {
    n += 1;
    const dati = { id: 'demo', pausa: null, n, schermi: [{ id: 's1', nome: 'Palco', stato, ...extra }], messaggi: pronto ? [{ n, schermo: 's1', tratta: `t${n}`, tipo: 'pronto', ice: [] }] : [] };
    scrivi(new TextEncoder().encode(`data: ${JSON.stringify(dati)}\n\n`));
    await giro();
  };
  documento['dl-schermi']({ detail: [{ id: 's1', nome: 'Palco', collegato: true }] });
  el('sp-scegli').ascolta.click({});
  await giro();
  await stato('collegamento', {}, true);
  const tutto = (e: any): string => [e.textContent, ...e.figli.map(tutto)].join(' ');
  const testi = () => tutto(el('sp-stati').figli.at(-1));
  return { pc, video, audio, stato, mandati, giro, testi, pausa: () => el('sp-barra-pausa').ascolta.click({}), ferma: () => el('sp-barra-ferma').ascolta.click({}) };
}

test('pausa: ciò che va agli schermi si ferma nello stesso istante, anche se il browser tiene in fila replaceTrack', async () => {
  const r = await regia();
  const partite = r.pc[0].mandanti.map((s: any) => s.traccia as Traccia);
  assert.deepEqual(partite.map((t: Traccia) => [t.kind, t.ferma]), [['video', false], ['audio', false]]);
  assert.ok(!partite.includes(r.video) && !partite.includes(r.audio), 'mai la cattura originale, che in pausa resta viva');
  assert.equal(partite[0].contentHint, 'detail');
  r.pausa();
  // Nessuna attesa fra il tocco e questo controllo.
  assert.deepEqual(partite.map((t: Traccia) => t.ferma), [true, true]);
  assert.ok(!r.video.ferma && !r.audio.ferma, 'per riprendere non serve scegliere di nuovo');
});

test('pausa: uno schermo che si ricollega non riceve nulla; alla ripresa parte una copia nuova; «Ferma» le ferma tutte', async () => {
  const r = await regia();
  r.pausa();
  await r.stato('collegamento', {}, true);
  assert.equal(r.pc.length, 2);
  assert.deepEqual(r.pc[1].mandanti.map((s: any) => s.in), [null, null]);
  r.pausa();
  assert.deepEqual(r.pc[1].mandanti.map((s: any) => s.in.ferma), [false, false]);
  r.ferma();
  assert.ok([r.video, r.audio, ...r.video.copie, ...r.audio.copie].every((t) => t.ferma));
  assert.ok(r.pc.every((p) => p.connectionState === 'closed'));
});

test('server TURN al completo: la regia lo dice; uno schermo perso non tiene aperto il collegamento', async () => {
  const r = await regia();
  assert.equal(r.pc[0].config.bundlePolicy, 'max-bundle', 'audio e video su una porta sola del server TURN');
  await r.stato('collegamento', { relay: false });
  assert.match(r.testi(), /server di appoggio è al completo: provo solo la strada diretta/);
  await r.stato('collegamento', { relay: true });
  assert.doesNotMatch(r.testi(), /al completo/);
  r.pc[0].connectionState = 'connected';
  r.pc[0].onconnectionstatechange();
  await r.stato('in-onda', { relay: false });
  assert.match(r.testi(), /In onda per la strada diretta: il server di appoggio è al completo/);
  await r.stato('attesa');
  assert.equal(r.pc[0].connectionState, 'closed');
});
