// «Dalla sala al progetto»: dal vivo chi presenta segna promesse e decisioni
// (token di regia, sulla sala aperta); dopo, la pagina /seguito/<id> raccoglie
// anche domande senza risposta ed esiti dei sondaggi (chiave di
// amministrazione, stesso schema cookie+CSRF delle altre pagine).
//
// Nulla di tutto questo passa da ViewerSnapshot, dagli eventi della sala o dai
// link personali: ciò che si segna vive solo in SeguitoStore. All'esterno va
// solo ciò che passa da `documentoSeguito`, cioè le voci approvate.

import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';

import { importHype } from '../../client/src/hype/hype.ts';
import type { GestoreModelli } from '../../copione/src/modelli/gestore.ts';
import type { LlmProvider } from '../../copione/src/provider.ts';
import { componiEmail, riscriviEmail, type DatiEmail } from '../../copione/src/seguito.ts';
import { linguaDi } from '../../copione/src/versioni.ts';
import { richiestaDaStessaOrigine } from './continuaApi.ts';
import { parseCookies, sendHtml, sendJson, withSecurity } from './httpServer.ts';
import type { LivePollSnapshot, LiveRegistry, LiveSession } from './live.ts';
import { loadParsedPresentation, type PresentationSource } from './presentationContent.ts';
import { NON_HTML_CSP, RateLimiter, clientIpFrom, readJsonBodyLimited, safeEqual } from './security.ts';
import { documentoSeguito, giornoLocale, inCsv, inMarkdown, type ConnettoreSeguito } from './seguitoEsporta.ts';
import {
  MAX_TESTO_VOCE,
  MAX_VOCI_SEGNATE,
  RifiutoSeguito,
  applicaCampi,
  leggiCampi,
  nuovaVoce,
  type SeguitoStore,
  type SessioneSeguito,
  type VoceSeguito,
} from './seguitoStore.ts';

const COOKIE = 'differen_live_seguito';
const INATTIVITA_MS = 30 * 60 * 1000;
const DURATA_MASSIMA_MS = 8 * 60 * 60 * 1000;
const MAX_SESSIONI = 50;
const PULIZIA_OGNI_MS = 6 * 60 * 60 * 1000;
const RISCRITTURA_TIMEOUT_MS = 120_000;
const CONSEGNA_TIMEOUT_MS = 30_000;

export interface SeguitoDeps {
  store: SeguitoStore;
  liveRegistry: LiveRegistry;
  presentations: PresentationSource;
  adminKey: string;
  modelli?: GestoreModelli;
  seguitoProvider?: LlmProvider;
  connettoreSeguito?: ConnettoreSeguito;
}

export interface Seguito {
  /** /live/<id>/seguito: chi ha il token di regia, a sala aperta. */
  dalVivo(req: IncomingMessage, res: ServerResponse, presentationId: string): Promise<void>;
  /** /seguito/*: chi ha la chiave di amministrazione. */
  pagina(req: IncomingMessage, res: ServerResponse, percorso: string): Promise<void>;
}

type Dati = Record<string, unknown>;
type Slide = NonNullable<VoceSeguito['slide']>;
interface Sondaggio { poll: LivePollSnapshot; quando: string; slide: Slide | undefined }

const risorsa = (nome: string): string => readFileSync(new URL(`./${nome}`, import.meta.url), 'utf8');

function slideAperta(s: LiveSession): Slide | undefined {
  // Senza slide non c'è un numero da riferire: direbbe solo come sono divisi gli appunti.
  if (s.senza) return undefined;
  const { currentIndex, slide } = s.viewerSnapshot();
  return { numero: currentIndex + 1, ...(slide.title ? { titolo: slide.title } : {}) };
}

/** Il sondaggio è un altro, anche se la domanda è la stessa: i voti ripartono da zero. */
function altroSondaggio(a: LivePollSnapshot, b: LivePollSnapshot): boolean {
  return a.question !== b.question || a.options.join('\n') !== b.options.join('\n') || b.totalVotes < a.totalVotes || (b.open && !a.open);
}

/** Tiene il filo di ogni sala aperta e, alla chiusura, salva domande senza risposta ed esiti dei sondaggi. */
class Raccolta {
  private readonly store: SeguitoStore;
  private readonly sale = new WeakMap<LiveSession, { id: string; sondaggi: Sondaggio[] }>();

  constructor(store: SeguitoStore) {
    this.store = store;
  }

  aperta(s: LiveSession): void {
    const sala = { id: randomUUID(), sondaggi: [] as Sondaggio[] };
    this.sale.set(s, sala);
    s.on('change', () => {
      const { poll } = s.viewerSnapshot();
      if (!poll) return;
      const ultimo = sala.sondaggi.at(-1);
      if (ultimo && !altroSondaggio(ultimo.poll, poll)) ultimo.poll = poll;
      else sala.sondaggi.push({ poll, quando: new Date().toISOString(), slide: slideAperta(s) });
    });
  }

  idDi(s: LiveSession): string {
    return this.sale.get(s)!.id;
  }

  chiusa(s: LiveSession): void {
    try {
      const sala = this.sale.get(s)!;
      const segnate = this.store.sessione(s.presentationId, sala.id)?.voci ?? [];
      const promesse = new Set(segnate.map((v) => v.domandaId));
      const raccolte = [
        ...s.domande.vistaRelatore().elenco.filter((d) => !d.risposta && !promesse.has(d.id)).map((d) => nuovaVoce('domanda', { testo: d.testo, domandaId: d.id })),
        ...sala.sondaggi.filter(({ poll }) => poll.totalVotes > 0).map(({ poll, quando, slide }) =>
          nuovaVoce('sondaggio', { testo: poll.question, quando, slide, opzioni: poll.options.map((testo, i) => ({ testo, voti: poll.votes[i] })) })),
      ];
      if (segnate.length + raccolte.length === 0) return;
      this.store.aggiorna(s.presentationId, sala.id, (x) => ({ ...x, chiusa: new Date().toISOString(), voci: [...x.voci, ...raccolte] }), { iniziata: s.startedAt.toISOString() });
    } catch (err) {
      // La sala si chiude comunque. Nel registro mai il contenuto.
      console.error('[differen-live] raccolta del seguito non riuscita:', (err as NodeJS.ErrnoException).code ?? 'errore');
    }
  }
}

export function creaSeguito(deps: SeguitoDeps): Seguito {
  const { store, liveRegistry } = deps;
  const raccolta = new Raccolta(store);
  liveRegistry.osserva(raccolta);

  const pulisci = () => {
    try {
      store.pulisciTutto();
    } catch (err) {
      console.error('[differen-live] pulizia del seguito non riuscita:', (err as NodeJS.ErrnoException).code ?? 'errore');
    }
  };
  pulisci();
  setInterval(pulisci, PULIZIA_OGNI_MS).unref();

  const segnature = new RateLimiter(60, 10_000);

  /** Corpo JSON, o undefined se la risposta di errore è già partita. */
  async function corpo(req: IncomingMessage, res: ServerResponse): Promise<Dati | undefined> {
    const no = (stato: number, message: string) => { sendJson(res, stato, { ok: false, message }); return undefined; };
    if (!richiestaDaStessaOrigine(req)) return no(403, 'richiesta da un altro sito');
    if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) return no(415, 'atteso JSON');
    const letto = await readJsonBodyLimited(req);
    if (letto.ok) return letto.body;
    return letto.reason === 'too-large' ? no(413, 'corpo della richiesta troppo grande') : no(400, 'JSON non valido');
  }

  function rispondiErrore(res: ServerResponse, err: unknown): void {
    if (err instanceof RifiutoSeguito) return sendJson(res, err.stato, { ok: false, message: err.message });
    // Un errore del disco contiene il percorso sul server: nel registro va il codice, alla pagina niente.
    console.error('[differen-live] seguito:', (err as NodeJS.ErrnoException).code ?? 'errore');
    sendJson(res, 500, { ok: false, message: 'operazione non riuscita: riprova' });
  }

  // --- Dal vivo --------------------------------------------------------------

  function eseguiDalVivo(sala: LiveSession, dati: Dati): VoceSeguito | undefined {
    const id = raccolta.idDi(sala);
    const { presentationId } = sala;
    const aggiorna = (fn: (s: SessioneSeguito) => SessioneSeguito) => store.aggiorna(presentationId, id, fn, { iniziata: sala.startedAt.toISOString() });
    const voci = store.sessione(presentationId, id)?.voci ?? [];

    if (dati.azione === 'segna' || dati.azione === 'prometti') {
      let testo = '';
      let domandaId: string | undefined;
      if (dati.azione === 'prometti') {
        const domanda = sala.domande.vistaRelatore().elenco.find((d) => d.id === dati.domanda);
        if (!domanda) throw new RifiutoSeguito('domanda non trovata', 404);
        const gia = voci.find((v) => v.domandaId === domanda.id);
        if (gia) return gia;
        domandaId = domanda.id;
        testo = `Rispondere alla domanda: «${domanda.testo}»`;
      } else if (dati.tipo !== 'promessa' && dati.tipo !== 'decisione') throw new RifiutoSeguito('serve "tipo": promessa o decisione');
      if (voci.length >= MAX_VOCI_SEGNATE) throw new RifiutoSeguito(`al massimo ${MAX_VOCI_SEGNATE} voci per sessione`);
      const tipo = dati.azione === 'prometti' ? 'promessa' : dati.tipo as 'promessa' | 'decisione';
      const voce = applicaCampi(nuovaVoce(tipo, { testo, slide: slideAperta(sala), ...(domandaId ? { domandaId } : {}) }), leggiCampi(dati));
      aggiorna((s) => ({ ...s, voci: [...s.voci, voce] }));
      return voce;
    }

    const voce = voci.find((v) => v.id === dati.id);
    if (!voce) throw new RifiutoSeguito('voce non trovata', 404);
    if (voce.stato !== 'da-rivedere') throw new RifiutoSeguito('questa voce è già stata rivista nella pagina Seguito', 409);
    if (dati.azione === 'completa') {
      const nuova = applicaCampi(voce, leggiCampi(dati));
      aggiorna((s) => ({ ...s, voci: s.voci.map((v) => (v.id === voce.id ? nuova : v)) }));
      return nuova;
    }
    if (dati.azione === 'togli') {
      aggiorna((s) => ({ ...s, voci: s.voci.filter((v) => v.id !== voce.id) }));
      return undefined;
    }
    throw new RifiutoSeguito('azione sconosciuta');
  }

  async function dalVivo(req: IncomingMessage, res: ServerResponse, presentationId: string): Promise<void> {
    res.setHeader('cache-control', 'no-store');
    const no = (stato: number, message: string) => sendJson(res, stato, { ok: false, message });
    const sala = liveRegistry.get(presentationId);
    if (!sala) return no(404, 'nessuna sessione Live per questa presentazione');
    // Solo intestazione: nell'indirizzo finirebbe nei registri, e un altro sito non può aggiungerla.
    const token = req.headers['x-regia-token'];
    if (typeof token !== 'string' || !sala.isRegiaToken(token)) return no(403, 'token di regia mancante, scaduto, revocato o non valido');
    if (!segnature.check(clientIpFrom(req)).allowed) return no(429, 'troppe richieste, riprovare tra poco');
    if (req.method !== 'GET' && req.method !== 'POST') return no(405, 'metodo non ammesso');
    try {
      let voce: VoceSeguito | undefined;
      if (req.method === 'POST') {
        const dati = await corpo(req, res);
        if (!dati) return;
        if (liveRegistry.get(presentationId) !== sala) return no(409, 'la sala è stata chiusa');
        if (!sala.isRegiaToken(token)) return no(403, 'token di regia scaduto o revocato');
        voce = eseguiDalVivo(sala, dati);
      }
      const voci = (store.sessione(presentationId, raccolta.idDi(sala))?.voci ?? []).filter((v) => v.stato !== 'scartata');
      sendJson(res, 200, { ok: true, voce: voce ?? null, voci });
    } catch (err) {
      rispondiErrore(res, err);
    }
  }

  // --- Pagina di chi presenta --------------------------------------------------

  const html = risorsa('seguitoPagina.html');
  const risorse: Record<string, { tipo: string; corpo: string }> = {
    'seguito.js': { tipo: 'text/javascript; charset=utf-8', corpo: risorsa('seguitoPagina.js') },
    'seguito.css': { tipo: 'text/css; charset=utf-8', corpo: risorsa('continuaPagina.css') + risorsa('seguitoPagina.css') },
  };
  const sessioni = new Map<string, { csrf: string; creata: number; vista: number }>();
  const accessiPerIp = new RateLimiter(5, 60_000);
  const richieste = new RateLimiter(120, 60_000);
  let riscritturaInCorso = false;

  const chiaveValida = (v: unknown): boolean => typeof v === 'string' && v.length > 0 && safeEqual(v, deps.adminKey);
  const cookie = (req: IncomingMessage, valore: string, durata?: number): string =>
    `${COOKIE}=${valore}; Path=/seguito; HttpOnly; SameSite=Strict` +
    (req.headers['x-forwarded-proto'] === 'https' ? '; Secure' : '') +
    (durata === undefined ? '' : `; Max-Age=${durata}`);

  const titoloDi = (presentationId: string): string => loadParsedPresentation(deps.presentations, presentationId)?.title ?? presentationId;
  const documento = (presentationId: string, s: SessioneSeguito) => documentoSeguito({ id: presentationId, titolo: titoloDi(presentationId) }, s);

  /** Costruita dal documento esportabile: una voce non approvata non ha modo di arrivarci. */
  function datiEmail(presentationId: string, s: SessioneSeguito): DatiEmail {
    const d = documento(presentationId, s);
    let lingua: DatiEmail['lingua'] = 'it';
    try {
      lingua = linguaDi(importHype(deps.presentations.load(presentationId) ?? '', presentationId, d.presentazione.titolo));
    } catch {
      // Un file che il lettore a blocchi rifiuta non deve togliere l'email: resta l'italiano.
    }
    return { titolo: d.presentazione.titolo, iniziata: d.sessione.iniziata, lingua, voci: d.voci };
  }

  function modello(presentationId: string): LlmProvider | undefined {
    const p = deps.modelli?.fornitore('seguito', presentationId) ?? deps.seguitoProvider;
    return p && (p.disponibile?.() ?? true) ? p : undefined;
  }

  function stato(presentationId: string, sessioneId?: string) {
    const dati = store.leggi(presentationId);
    if (dati.sessioni.length === 0 && deps.presentations.load(presentationId) === undefined) throw new RifiutoSeguito('presentazione sconosciuta', 404);
    const sala = liveRegistry.get(presentationId);
    const elenco = [...dati.sessioni].sort((a, b) => b.iniziata.localeCompare(a.iniziata));
    const scelta = elenco.find((s) => s.id === sessioneId) ?? elenco[0];
    const email = scelta && datiEmail(presentationId, scelta);
    return {
      titolo: titoloDi(presentationId),
      salaAperta: sala ? raccolta.idDi(sala) : null,
      conservazioneGiorni: dati.conservazioneGiorni,
      sessioni: elenco.map(({ id, iniziata, voci }) => ({ id, iniziata, voci: voci.length })),
      sessione: scelta ?? null,
      bozza: email && email.voci.length > 0 ? componiEmail(email) : null,
      modello: modello(presentationId) ? { destinazioni: deps.modelli?.destinazioni('seguito').map((d) => d.etichetta) ?? ['va dove decide il comando configurato sul server'] } : null,
      connettore: deps.connettoreSeguito?.nome ?? null,
    };
  }

  function soloApprovate(presentationId: string, sessioneId: string) {
    const s = store.sessione(presentationId, sessioneId);
    if (!s) throw new RifiutoSeguito('sessione non trovata: forse è scaduta o è stata eliminata', 404);
    if (!s.voci.some((v) => v.stato === 'approvata')) throw new RifiutoSeguito('approva almeno una voce: esce solo ciò che è approvato', 409);
    return s;
  }

  /** La voce che la pagina ha mostrato; se nel frattempo è cambiata, si rifiuta. */
  function voceLetta(s: SessioneSeguito, id: unknown, rev: unknown): VoceSeguito {
    const v = s.voci.find((x) => x.id === id);
    if (!v) throw new RifiutoSeguito('voce non trovata: ricarica la pagina', 404);
    if (v.rev !== rev) throw new RifiutoSeguito('questa voce è cambiata nel frattempo: rileggila e riprova', 409);
    return v;
  }

  function approvata(v: VoceSeguito): VoceSeguito {
    if (!v.testo) throw new RifiutoSeguito('scrivi il testo prima di approvare');
    return { ...v, stato: 'approvata' };
  }

  function modificaVoce(s: SessioneSeguito, azione: string, dati: Dati): SessioneSeguito {
    if (azione === 'unisci') {
      const scelte = Array.isArray(dati.voci) ? (dati.voci as Dati[]).map((x) => voceLetta(s, x?.id, x?.rev)) : [];
      if (new Set(scelte).size < 2 || new Set(scelte).size !== scelte.length) throw new RifiutoSeguito('scegli almeno due voci da unire');
      if (scelte.some((v) => v.tipo === 'sondaggio' || v.stato === 'scartata')) throw new RifiutoSeguito('i sondaggi e le voci scartate non si uniscono');
      const testo = scelte.map((v) => v.testo).filter(Boolean).join('; ');
      if (testo.length > MAX_TESTO_VOCE) throw new RifiutoSeguito(`unite superano ${MAX_TESTO_VOCE} caratteri: accorciane una prima`);
      const responsabile = [...new Set(scelte.map((v) => v.responsabile).filter(Boolean))].join(', ');
      const scadenza = scelte.map((v) => v.scadenza).filter((x) => x !== undefined).sort()[0];
      const [prima] = scelte;
      const unita = nuovaVoce(prima.tipo, { quando: prima.quando, ...(prima.slide ? { slide: prima.slide } : {}), testo, ...(responsabile ? { responsabile } : {}), ...(scadenza ? { scadenza } : {}) });
      return {
        ...s,
        voci: s.voci.flatMap((v) => (scelte.includes(v)
          ? [...(v === prima ? [unita] : []), { ...v, rev: v.rev + 1, stato: 'scartata' as const, unitaIn: unita.id }]
          : [v])),
      };
    }
    const v = voceLetta(s, dati.voce, dati.rev);
    if (azione === 'elimina-voce') {
      if (v.stato !== 'scartata') throw new RifiutoSeguito('si elimina solo una voce già scartata');
      return { ...s, voci: s.voci.filter((x) => x !== v) };
    }
    let nuova: VoceSeguito = { ...v, rev: v.rev + 1 };
    if (azione === 'modifica') {
      // Un testo cambiato torna da rivedere, salvo «Salva e approva».
      nuova = { ...applicaCampi(v, leggiCampi(dati)), stato: 'da-rivedere' };
      if (dati.approva === true) nuova = approvata(nuova);
    } else if (azione === 'approva') nuova = approvata(nuova);
    else if (azione === 'scarta') nuova.stato = 'scartata';
    else {
      nuova.stato = 'da-rivedere';
      delete nuova.unitaIn;
    }
    return { ...s, voci: s.voci.map((x) => (x === v ? nuova : x)) };
  }

  async function esegui(presentationId: string, azione: string, dati: Dati): Promise<Record<string, unknown>> {
    const sid = typeof dati.sessione === 'string' ? dati.sessione : '';
    switch (azione) {
      case 'chiudi-sala':
        liveRegistry.delete(presentationId);
        return {};
      case 'conservazione':
        store.impostaConservazione(presentationId, Number(dati.giorni));
        return {};
      case 'elimina-sessione':
        store.eliminaSessione(presentationId, sid);
        return {};
      case 'riscrivi': {
        const s = soloApprovate(presentationId, sid);
        const p = modello(presentationId);
        if (!p) throw new RifiutoSeguito('nessun modello collegato per questo compito', 409);
        if (riscritturaInCorso) throw new RifiutoSeguito('c’è già una riscrittura in corso su questo servizio: riprova tra poco', 409);
        riscritturaInCorso = true;
        try {
          return { riscrittura: await riscriviEmail(datiEmail(presentationId, s), p, AbortSignal.timeout(RISCRITTURA_TIMEOUT_MS)) };
        } catch {
          throw new RifiutoSeguito('il modello non ha risposto in modo utilizzabile: resta il testo di partenza', 502);
        } finally {
          riscritturaInCorso = false;
        }
      }
      case 'consegna': {
        const s = soloApprovate(presentationId, sid);
        if (!deps.connettoreSeguito) throw new RifiutoSeguito('nessun connettore configurato', 409);
        try {
          await deps.connettoreSeguito.consegna(documento(presentationId, s), { signal: AbortSignal.timeout(CONSEGNA_TIMEOUT_MS) });
        } catch (err) {
          console.error('[differen-live] consegna del seguito non riuscita:', (err as NodeJS.ErrnoException)?.code ?? 'errore');
          throw new RifiutoSeguito('consegna non riuscita: riprova o scarica il file', 502);
        }
        return { consegnata: true };
      }
      default:
        store.aggiorna(presentationId, sid, (s) => modificaVoce(s, azione, dati));
        return {};
    }
  }

  function esporta(res: ServerResponse, presentationId: string, sessioneId: string, tipo: string): void {
    const d = documento(presentationId, soloApprovate(presentationId, sessioneId));
    const [contentType, testo] = tipo === 'json'
      ? ['application/json; charset=utf-8', `${JSON.stringify(d, null, 2)}\n`]
      : tipo === 'csv' ? ['text/csv; charset=utf-8', inCsv(d)] : ['text/markdown; charset=utf-8', inMarkdown(d)];
    res.writeHead(200, withSecurity(NON_HTML_CSP, { 'content-type': contentType, 'content-disposition': `attachment; filename="seguito-${giornoLocale(d.sessione.iniziata)}.${tipo}"` }));
    res.end(testo);
  }

  async function pagina(req: IncomingMessage, res: ServerResponse, percorso: string): Promise<void> {
    const metodo = req.method ?? 'GET';
    res.setHeader('cache-control', 'no-store');
    const no = (codice: number, message: string) => sendJson(res, codice, { ok: false, message });

    if (metodo === 'GET') {
      const m = /^\/seguito\/([^/]+)$/.exec(percorso);
      if (m) {
        const idJson = JSON.stringify(decodeURIComponent(m[1])).replace(/</g, '\\u003c');
        return sendHtml(res, 200, html.replace('__PRESENTATION_ID__', () => idJson), { 'x-robots-tag': 'noindex' });
      }
      const nome = percorso.startsWith('/seguito/assets/') ? percorso.slice('/seguito/assets/'.length) : '';
      if (Object.hasOwn(risorse, nome)) {
        res.writeHead(200, withSecurity(NON_HTML_CSP, { 'content-type': risorse[nome].tipo }));
        res.end(risorse[nome].corpo);
        return;
      }
    }
    if (!percorso.startsWith('/seguito/api/')) return no(404, 'non trovato');
    if (metodo !== 'GET' && metodo !== 'POST') return no(405, 'metodo non ammesso');
    const azione = percorso.slice('/seguito/api/'.length);

    if (metodo === 'POST' && azione === 'accesso') {
      if (!accessiPerIp.check(clientIpFrom(req)).allowed) return no(429, 'Troppi tentativi: riprova tra un minuto.');
      const dati = await corpo(req, res);
      if (!dati) return;
      if (!chiaveValida(dati.chiave)) return no(403, 'La chiave di amministrazione non è giusta.');
      if (sessioni.size >= MAX_SESSIONI) sessioni.delete(sessioni.keys().next().value!);
      const id = randomBytes(32).toString('base64url');
      const ora = Date.now();
      sessioni.set(id, { csrf: randomBytes(32).toString('base64url'), creata: ora, vista: ora });
      res.setHeader('set-cookie', cookie(req, id));
      return sendJson(res, 200, { ok: true });
    }

    if (!richieste.check(clientIpFrom(req)).allowed) return no(429, 'Troppe richieste: riprova tra poco.');
    const idSessione = parseCookies(req.headers.cookie)[COOKIE] ?? '';
    const accesso = sessioni.get(idSessione);
    if (!chiaveValida(req.headers['x-admin-key'])) {
      const ora = Date.now();
      if (!accesso || ora - accesso.vista > INATTIVITA_MS || ora - accesso.creata > DURATA_MASSIMA_MS) {
        sessioni.delete(idSessione);
        return no(401, 'Serve l’accesso di amministrazione.');
      }
      accesso.vista = ora;
      const csrf = req.headers['x-csrf-token'];
      if (metodo === 'POST' && (typeof csrf !== 'string' || !safeEqual(csrf, accesso.csrf))) return no(403, 'La pagina è scaduta: ricaricala e riprova.');
    }

    let dati: Dati = {};
    if (metodo === 'POST') {
      const letto = await corpo(req, res);
      if (!letto) return;
      dati = letto;
      if (azione === 'uscita') {
        sessioni.delete(idSessione);
        res.setHeader('set-cookie', cookie(req, '', 0));
        return sendJson(res, 200, { ok: true });
      }
    }

    const extraCsrf = accesso ? { csrf: accesso.csrf } : {};
    try {
      const lettura = /^([^/]+)\/(?:stato(?:\/([\w-]+))?|esporta\/([\w-]+)\.(json|md|csv))$/.exec(azione);
      if (metodo === 'GET' && lettura) {
        const id = decodeURIComponent(lettura[1]);
        if (lettura[4]) return esporta(res, id, lettura[3], lettura[4]);
        return sendJson(res, 200, { ok: true, ...extraCsrf, ...stato(id, lettura[2]) });
      }
      const scrittura = /^([^/]+)\/(modifica|approva|scarta|ripristina|elimina-voce|unisci|riscrivi|consegna|chiudi-sala|elimina-sessione|conservazione)$/.exec(azione);
      if (metodo !== 'POST' || !scrittura) return no(404, 'non trovato');
      const id = decodeURIComponent(scrittura[1]);
      const esito = await esegui(id, scrittura[2], dati);
      return sendJson(res, 200, { ok: true, ...extraCsrf, ...stato(id, typeof dati.sessione === 'string' ? dati.sessione : undefined), ...esito });
    } catch (err) {
      rispondiErrore(res, err);
    }
  }

  return { dalVivo, pagina };
}
