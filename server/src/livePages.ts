// Pagine HTML del canale Live: schermo pubblico, vista relatore (telefono),
// pagina di voto (telefono). Zero dipendenze, zero framework, zero build —
// stesso principio di httpServer.ts.
//
// Esposizione pubblica (vedi THREAT-MODEL.md): CSP stretta senza 'unsafe-
// inline'. Niente <script>/<style> inline nell'HTML — CSS e JS sono file
// propri serviti da /live/assets/<nome>, referenziati con <link>/<script
// src>. I dati per-richiesta (presentationId, token di regia) passano in
// un <script type="application/json"> (non eseguibile: CSP non lo tocca),
// letto dal JS esterno con JSON.parse.
//
// Le slide arrivano come HTML già pulito, preparato dal client
// (`client/src/viewer/vista.ts`), e le mostra il palco (`palco.js`,
// `palco.css`), uguale per le tre pagine. `escapeHtml` si riusa prendendone il
// sorgente con `.toString()`: niente copie a mano, niente bundler.

import { SEGUITO_RELATORE_CORPO, SEGUITO_RELATORE_SCRIPT, SEGUITO_RELATORE_TESTA, seguitoLiveAssets } from './seguitoRelatore.ts';
import { readFileSync } from 'node:fs';
import { SCHERMI_REGIA_CORPO, SCHERMI_REGIA_PULSANTE, SCHERMI_REGIA_SCRIPT, SCHERMI_REGIA_TESTA } from './schermiPagine.ts';
import { MANO_REGIA_BARRA, MANO_REGIA_CORPO, MANO_REGIA_SCRIPT, MANO_REGIA_TESTA, MANO_SCRIPT, MANO_TESTA, manoAssets } from './manoPagine.ts';
import { LENTI_REGIA_CORPO, LENTI_REGIA_PULSANTE, LENTI_REGIA_SCRIPT, LENTI_REGIA_TESTA } from './lentiPagina.ts';
import {
  SENZA_REGIA_COMANDI, SENZA_REGIA_ONDA, SENZA_REGIA_PANNELLI, SENZA_REGIA_POI, SENZA_REGIA_SCRIPT, SENZA_REGIA_TESTA, SENZA_SCHERMO_SCRIPT, SENZA_SCHERMO_TESTA, senzaSlideAssets,
} from './senzaSlidePagine.ts';

import { escapeHtml } from '../../client/src/renderer/render.ts';
import type { MazzoPubblico } from './live.ts';
import type { InformativaContinua } from './continuaApi.ts';
import { MAX_DOMANDA_LENGTH } from './security.ts';

/** Incorpora JSON in uno <script type="application/json"> in sicurezza (niente chiusura prematura del tag). */
function embedJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

export const BASE_CSS = `
  :root {
    color-scheme: dark;
    --bg: #111317;
    --panel: #1b1e24;
    --fg: #eef0f3;
    --muted: #9aa3af;
    --accent: #7aa2f7;
    --accent-dark: #3f5a9e;
    --danger: #e06c75;
    --ok: #7fbf7f;
    --su-accent: #111;
  }
  * { box-sizing: border-box; min-width: 0; }
  html, body {
    margin: 0;
    height: 100%;
    max-width: 100vw;
    overflow-x: hidden;
    background: var(--bg);
    color: var(--fg);
    font-family: system-ui, -apple-system, 'Segoe UI', sans-serif;
    overflow-wrap: anywhere;
  }
  button { font-family: inherit; cursor: pointer; }
  [hidden] { display: none !important; }
  /*
   * Indicatore di connessione: un pallino discreto + etichetta, mai un
   * blocco di testo fisso che possa sovrapporsi ai contenuti (correzione
   * 26/12/2026 dopo revisione: "connesso" copriva la scheda "In corso" sul
   * relatore). Riusato da solo (senza badge fisso) dove non c'è un angolo
   * libero, es. inline nella riga del timer del relatore.
   */
  .dl-status-dot {
    display: inline-block;
    width: 0.55rem;
    height: 0.55rem;
    border-radius: 50%;
    background: var(--muted);
    flex-shrink: 0;
  }
  .dl-status-dot[data-state="connesso"] { background: var(--ok); }
  .dl-status-dot[data-state="riconnessione..."] { background: var(--danger); }
  .dl-status-badge {
    position: fixed;
    top: 0.6rem;
    left: 0.6rem;
    display: flex;
    align-items: center;
    gap: 0.4rem;
    font-size: 0.7rem;
    color: var(--muted);
    opacity: 0.85;
    z-index: 10;
    pointer-events: none;
  }
`;

const STATUS_BADGE_HTML =
  '<div class="dl-status-badge"><span class="dl-status-dot" id="dl-status-dot"></span><span id="dl-status-text">connessione...</span></div>';

// --- Asset condivisi (JS) --------------------------------------------------
const SHARED_ESCAPE_HTML_JS = escapeHtml.toString();
const PALCO = (nome: string): string => readFileSync(new URL(`../../client/src/viewer/${nome}`, import.meta.url), 'utf8');

/** I colori della presentazione valgono anche per ciò che sta attorno al palco. */
const COLORI_PAGINA_JS = `(function (c) {
      var r = document.documentElement.style;
      r.setProperty('--bg', c.background);
      r.setProperty('--fg', c.foreground);
      r.setProperty('--accent', c.accent);
      r.setProperty('--muted', c.dark_foreground);
      r.setProperty('--ok', c.green);
      r.setProperty('--su-accent', c.background);
      r.setProperty('--accent-dark', 'color-mix(in srgb, ' + c.accent + ' 55%, ' + c.background + ')');
      r.setProperty('--panel', 'color-mix(in srgb, ' + c.foreground + ' 8%, ' + c.background + ')');
    })(snapshot.aspetto.colori);`;

function readConfigJs(): string {
  return `var cfg = JSON.parse(document.getElementById('dl-config').textContent);`;
}

function sseConnectSnippet(pathExpr: string, onEventFnName: string, heartbeatComment = ''): string {
  return `
  function connect() {
    setStatus('connessione...');
    var es = new EventSource(${pathExpr});
    es.onopen = function () { setStatus('connesso'); };
    es.onmessage = function (ev) {
      try { ${onEventFnName}(DifferenPalco.completa(JSON.parse(ev.data))); } catch (e) { /* evento malformato, ignorato */ if (window.console) console.error(e); }
    };
    es.addEventListener('mano', function (ev) { document.dispatchEvent(new CustomEvent('dl-mano', { detail: JSON.parse(ev.data) })); });
    // EventSource riconnette da solo sugli errori di rete (comportamento nativo del browser).${heartbeatComment}
    es.onerror = function () { setStatus('riconnessione...'); };
    window.addEventListener('beforeunload', function () { es.close(); });
  }
  connect();
`;
}

// --- Schermo pubblico ------------------------------------------------------

export function getScreenCss(): string {
  return `${BASE_CSS}
  body { overflow: hidden; }
  /* In sala lo stato si vede solo se qualcosa non va. */
  .dl-status-badge { transition: opacity 0.4s; }
  .dl-status-badge:has([data-state="connesso"]) { opacity: 0; }
  .dl-screen-slide { position: fixed; inset: 0; }
  .dl-counter { position: fixed; bottom: 1rem; right: 1.2rem; font-size: 1rem; color: var(--muted); }
  .dl-poll-overlay {
    position: fixed; inset: 0; z-index: 5; background: var(--bg);
    display: none; flex-direction: row; align-items: center; justify-content: center;
    gap: 6vw; padding: 4vw;
  }
  .dl-poll-overlay.dl-visible { display: flex; }
  .dl-poll-question { flex: 1; font-size: clamp(1.6rem, 3.4vw, 5rem); font-weight: 700; line-height: 1.15; text-wrap: balance; }
  .dl-poll-qr {
    background: #fff; padding: 1rem; border-radius: 0.8rem; flex-shrink: 0;
    display: flex; align-items: center; justify-content: center;
    width: 22vw; height: 22vw;
  }
  .dl-poll-qr img { display: block; width: 100%; height: 100%; }
  .dl-poll-results { flex: 1; font-size: clamp(1rem, 1.7vw, 2.4rem); display: flex; flex-direction: column; gap: 1.2em; }
  .dl-bar-row { display: flex; flex-direction: column; gap: 0.3rem; }
  .dl-bar-label { display: flex; justify-content: space-between; }
  .dl-bar-track { background: var(--panel); border-radius: 0.4rem; overflow: hidden; height: 1.1em; }
  .dl-bar-fill { background: var(--accent); height: 100%; width: 0%; transition: width 0.4s ease; }
  .dl-poll-closed-note { color: var(--muted); font-size: 1rem; margin-top: 0.4rem; }
  .dl-waiting { font-size: 1.4rem; color: var(--muted); }
  /* Grande in copertina, piccolo nella fascia del piede altrove: mai sopra il contenuto. */
  .dl-domande-qr {
    position: fixed; right: 4vw; bottom: 9vh; z-index: 4; display: flex; align-items: center; gap: 1vw;
    color: var(--muted); font-size: clamp(0.8rem, 1.2vw, 1.5rem); text-align: right;
  }
  .dl-domande-qr img { display: block; width: clamp(80px, 9vw, 190px); background: #fff; padding: 0.5vw; border-radius: 0.4rem; }
  .dl-domande-qr.dl-piccolo { left: 50%; right: auto; translate: -50% 0; bottom: 1vh; font-size: clamp(0.6rem, 0.95vw, 1.1rem); }
  .dl-domande-qr.dl-piccolo br { display: none; }
  .dl-domande-qr.dl-piccolo img { width: 8.6vh; padding: 0.3vh; }
  .dl-domande-qr.dl-sulla-mappa { background: var(--bg); padding: 0.4vh 0.8vw; border-radius: 0.4rem; }
`;
}

export function getScreenJs(): string {
  return `(function () {
  ${SHARED_ESCAPE_HTML_JS}
  ${readConfigJs()}
  var eventsPath = '/live/' + encodeURIComponent(cfg.presentationId) + '/eventi';
  var qrPath = '/live/' + encodeURIComponent(cfg.presentationId) + '/qr-voto.svg';

  var statusDotEl = document.getElementById('dl-status-dot');
  var statusTextEl = document.getElementById('dl-status-text');
  function setStatus(s) {
    if (statusDotEl) statusDotEl.dataset.state = s;
    if (statusTextEl) statusTextEl.textContent = s;
  }

  var base = '/live/' + encodeURIComponent(cfg.presentationId);
  var palco = null;
  var mano = null;
  document.addEventListener('dl-mano', function (e) { if (mano) mano.evento(e.detail); });

  function onEvent(snapshot) {
    var slideEl = document.getElementById('dl-slide');
    if (!palco) { slideEl.textContent = ''; palco = DifferenPalco.crea(slideEl, { base: base, audio: true }); }
    ${COLORI_PAGINA_JS}
    if (snapshot.senza) {
      DifferenSenza.mostra(snapshot.senza, { poll: snapshot.poll, domandeAperte: snapshot.domande.aperte, qr: qrPath });
      return;
    }
    palco.mostra(snapshot);
    if (!mano) mano = DifferenMano.crea(slideEl, { sala: true });
    var counterEl = document.getElementById('dl-counter');
    counterEl.textContent = (snapshot.currentIndex + 1) + ' / ' + snapshot.totalSlides;
    counterEl.hidden = !!snapshot.aspetto.piede;

    var domandeQr = document.getElementById('dl-domande-qr');
    domandeQr.hidden = !snapshot.domande.aperte;
    domandeQr.classList.toggle('dl-piccolo', snapshot.slide.vista.layout !== 'copertina' || !!snapshot.tela);
    domandeQr.classList.toggle('dl-sulla-mappa', (!!snapshot.tela && snapshot.tela.corrente === null) || snapshot.slide.vista.layout === 'immagine');
    var domandeImg = document.getElementById('dl-domande-qr-img');
    if (snapshot.domande.aperte && !domandeImg.src) domandeImg.src = qrPath;

    var overlay = document.getElementById('dl-poll-overlay');
    var poll = snapshot.poll;
    if (!poll) { overlay.classList.remove('dl-visible'); return; }
    overlay.classList.add('dl-visible');
    document.getElementById('dl-poll-question').textContent = poll.question;
    var qrImg = document.getElementById('dl-poll-qr-img');
    var qrBox = document.getElementById('dl-poll-qr');
    qrBox.style.display = poll.open ? '' : 'none';
    if (poll.open && !qrImg.src) qrImg.src = qrPath;
    var resultsEl = document.getElementById('dl-poll-results');
    var total = poll.totalVotes || 0;
    var rows = poll.options.map(function (opt, i) {
      var votes = poll.votes[i] || 0;
      var pct = total > 0 ? Math.round((votes / total) * 100) : 0;
      return '<div class="dl-bar-row">' +
        '<div class="dl-bar-label"><span>' + escapeHtml(opt) + '</span><span>' + votes + ' (' + pct + '%)</span></div>' +
        '<div class="dl-bar-track"><div class="dl-bar-fill" data-larghezza="' + pct + '"></div></div>' +
      '</div>';
    }).join('');
    if (!poll.open) rows += '<div class="dl-poll-closed-note">Sondaggio chiuso — risultati finali.</div>';
    resultsEl.innerHTML = rows;
    DifferenPalco.misure(resultsEl);
  }
  ${sseConnectSnippet("eventsPath + '?punta=1'", 'onEvent')}
})();
`;
}

export function renderScreenPage(presentationId: string): string {
  const config = embedJson({ presentationId });
  return `<!DOCTYPE html>
<html lang="it">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>differen live! — schermo</title>
<link rel="stylesheet" href="/live/assets/palco.css">
<link rel="stylesheet" href="/live/assets/schermo.css">
${MANO_TESTA}${SENZA_SCHERMO_TESTA}</head>
<body>
${STATUS_BADGE_HTML}
<div class="dl-screen-slide" id="dl-slide"><p class="dl-waiting">In attesa della presentazione…</p></div>
<div class="dl-counter" id="dl-counter"></div>
<div class="dl-domande-qr" id="dl-domande-qr" hidden><span>Hai una domanda? <br>Scrivila dal telefono</span><img id="dl-domande-qr-img" alt="QR per fare domande e votare"></div>
<div class="dl-poll-overlay" id="dl-poll-overlay">
  <div class="dl-poll-question" id="dl-poll-question"></div>
  <div class="dl-poll-qr" id="dl-poll-qr"><img id="dl-poll-qr-img" alt="QR per votare"></div>
  <div class="dl-poll-results" id="dl-poll-results"></div>
</div>
<script type="application/json" id="dl-config">${config}</script>
<script src="/live/assets/palco.js"></script>
${SENZA_SCHERMO_SCRIPT}${MANO_SCRIPT}<script src="/live/assets/schermo.js"></script>
</body>
</html>
`;
}

// --- Vista relatore ----------------------------------------------------

export function getRelatoreCss(): string {
  return `${BASE_CSS}
  body { display: flex; flex-direction: column; height: 100vh; padding: 0.6rem; gap: 0.6rem; user-select: none; }
  .dl-top-row { display: flex; gap: 0.6rem; }
  .dl-mini-slide {
    flex: 1; background: var(--panel); border-radius: 0.6rem; padding: 0.5rem;
    font-size: 0.85rem; overflow: hidden;
  }
  .dl-mini-label { color: var(--muted); font-size: 0.75rem; margin-bottom: 0.3rem; }
  .dl-mini-palco { aspect-ratio: 16 / 9; border-radius: 0.35rem; }
  .dl-mini-palco:empty { background: var(--bg); }
  .dl-tela-riga { display: flex; flex-direction: column; gap: 0.5rem; }
  .dl-tela-riga .dl-luoghi { display: flex; gap: 0.4rem; overflow-x: auto; }
  .dl-luogo-btn { flex: 0 0 auto; min-height: 2.6rem; padding: 0.4rem 0.8rem; font-size: 0.9rem; border-radius: 0.5rem; border: 1px solid var(--accent-dark); background: transparent; color: var(--fg); }
  .dl-luogo-btn[aria-current="true"] { background: var(--accent-dark); }
  @media (min-width: 900px) {
    body { display: grid; grid-template-columns: 3fr 2fr; grid-template-rows: auto auto 1fr auto auto auto auto; gap: 0.8rem 1.2rem; padding: 1.2rem; }
    .dl-top-row { grid-row: 1 / -1; flex-direction: column; }
    .dl-top-row .dl-mini-slide { flex: 0 0 auto; } .dl-top-row #dl-next { width: 55%; }
    body > :not(.dl-top-row):not(.dl-domande-panel) { grid-column: 2; }
    .dl-notes { grid-row: 3; font-size: 1.35rem; } .dl-timer { font-size: 2rem; }
    .dl-domande-panel { left: auto; width: 40%; border-left: 1px solid var(--panel); }
  }
  .dl-notes {
    flex: 1; background: var(--panel); border-radius: 0.6rem; padding: 1rem;
    font-size: clamp(1.3rem, 5vw, 1.8rem); line-height: 1.45; overflow-y: auto;
  }
  .dl-notes p { margin: 0 0 0.8em; }
  .dl-notes .dl-note-empty { color: var(--muted); font-size: 1rem; }
  .dl-timer-row { display: flex; align-items: center; justify-content: center; gap: 0.5rem; }
  .dl-timer { font-size: 1.4rem; color: var(--accent); font-variant-numeric: tabular-nums; }
  .dl-nav-row { display: flex; gap: 0.6rem; }
  .dl-nav-btn {
    flex: 1; padding: 1.2rem 0; font-size: 1.3rem; border-radius: 0.6rem; border: none;
    background: var(--accent-dark); color: var(--fg);
  }
  .dl-nav-btn:active { background: var(--accent); }
  .dl-poll-row { display: flex; gap: 0.6rem; }
  .dl-poll-toggle {
    flex: 1; padding: 0.9rem; font-size: 1rem; border-radius: 0.6rem; border: 1px solid var(--accent-dark);
    background: transparent; color: var(--fg);
  }
  .dl-poll-panel {
    display: none; background: var(--panel); border-radius: 0.6rem; padding: 0.8rem; gap: 0.5rem; flex-direction: column;
  }
  .dl-poll-panel.dl-open { display: flex; }
  .dl-poll-panel input { padding: 0.6rem; border-radius: 0.4rem; border: 1px solid var(--accent-dark); background: var(--bg); color: var(--fg); font-size: 1rem; }
  .dl-poll-panel button { padding: 0.7rem; border-radius: 0.4rem; border: none; background: var(--accent); color: #111; font-weight: bold; }
  .dl-bar-row { display: flex; flex-direction: column; gap: 0.2rem; font-size: 0.85rem; }
  .dl-bar-track { background: var(--bg); border-radius: 0.3rem; overflow: hidden; height: 0.9rem; }
  .dl-bar-fill { background: var(--accent); height: 100%; width: 0%; }
  .dl-filo { flex: 1; padding: 0.9rem; font-size: 1rem; font-weight: bold; border-radius: 0.6rem; border: none; background: var(--accent); color: #111; }
  .dl-poll-toggle[data-stato="in-corso"] { border-color: var(--accent); }
  .dl-poll-toggle[data-stato="pronta"] { background: var(--ok); color: #111; font-weight: bold; }
  .dl-poll-toggle[data-stato="errore"] { border-color: var(--danger); }
  .dl-domande-panel {
    position: fixed; inset: 0; z-index: 20; background: var(--bg); padding: 0.8rem; overflow-y: auto;
    display: flex; flex-direction: column; gap: 0.8rem;
  }
  .dl-domande-head { display: flex; justify-content: space-between; align-items: center; }
  .dl-domande-head h1 { font-size: 1.2rem; margin: 0; }
  .dl-domande-panel h2 { font-size: 0.85rem; color: var(--muted); margin: 0.4rem 0 0; font-weight: normal; }
  .dl-azioni { display: flex; gap: 0.5rem; margin-top: 0.7rem; }
  .dl-azione { flex: 1; min-height: 2.9rem; padding: 0.5rem; font-size: 1rem; border-radius: 0.5rem; border: 1px solid var(--accent-dark); background: transparent; color: var(--fg); }
  .dl-azione.dl-primaria { background: var(--accent); border-color: var(--accent); color: #111; font-weight: bold; }
  .dl-azione:disabled { opacity: 0.4; }
  .dl-domande-head .dl-azione { flex: 0 0 auto; padding: 0.5rem 1rem; }
  .dl-scheda { background: var(--panel); border-radius: 0.6rem; padding: 0.8rem; margin-top: 0.5rem; }
  .dl-scheda p { margin: 0; line-height: 1.35; }
  .dl-meta { color: var(--muted); font-size: 0.85rem; margin-top: 0.3rem; }
  .dl-anteprima { border: 2px solid var(--accent); }
  .dl-anteprima h3 { margin: 0.6rem 0 0.4rem; font-size: 1.3rem; }
  .dl-anteprima .dl-slide-testo { white-space: pre-line; font-size: 1.05rem; }
  .dl-anteprima .dl-note-rel { margin-top: 0.7rem; padding-top: 0.6rem; border-top: 1px solid var(--accent-dark); color: var(--muted); font-size: 0.95rem; }
  .dl-avviso { color: var(--danger); margin-top: 0.5rem; }
  .dl-nuova { display: flex; gap: 0.5rem; }
  .dl-nuova input { flex: 1; padding: 0.7rem; font-size: 1rem; border-radius: 0.5rem; border: 1px solid var(--accent-dark); background: var(--panel); color: var(--fg); }
  .dl-nuova .dl-azione { flex: 0 0 auto; }
  .dl-opzioni { display: flex; flex-direction: column; gap: 0.6rem; font-size: 0.95rem; }
  .dl-opzioni input { width: 1.2rem; height: 1.2rem; vertical-align: middle; margin-right: 0.4rem; }
  .dl-opzioni a { color: var(--accent); }
  .dl-error-page { display: flex; align-items: center; justify-content: center; padding: 2rem; text-align: center; height: 100vh; }
  .dl-error { max-width: 28rem; }
  .dl-error h1 { color: var(--danger); font-size: 1.6rem; }
`;
}

export function getRelatoreJs(): string {
  return `(function () {
  ${SHARED_ESCAPE_HTML_JS}
  ${readConfigJs()}
  var comandoUrl = '/live/' + encodeURIComponent(cfg.presentationId) + '/comando';
  var regiaPath = '/live/' + encodeURIComponent(cfg.presentationId) + '/regia?token=' + encodeURIComponent(cfg.regiaToken);

  function invia(azione, extra) {
    var body = Object.assign({ azione: azione }, extra || {});
    fetch(comandoUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-regia-token': cfg.regiaToken },
      body: JSON.stringify(body),
    }).catch(function () { /* la prossima pressione riprova; stato reale arriva via SSE */ });
  }

  document.getElementById('dl-prev').addEventListener('click', function () { invia('indietro'); });
  document.getElementById('dl-next-btn').addEventListener('click', function () { invia('avanti'); });

  var touchStartX = null;
  document.addEventListener('touchstart', function (e) {
    // Nel pannello delle domande si scorre e si tocca: mai cambiare slide per sbaglio.
    touchStartX = e.target.closest('#dl-domande-panel, .dl-luoghi') ? null : e.touches[0].clientX;
  }, { passive: true });
  document.addEventListener('touchend', function (e) {
    if (touchStartX === null) return;
    var dx = e.changedTouches[0].clientX - touchStartX;
    touchStartX = null;
    if (Math.abs(dx) < 60) return;
    if (dx < 0) invia('avanti'); else invia('indietro');
  }, { passive: true });

  var pollPanel = document.getElementById('dl-poll-panel');
  document.getElementById('dl-poll-toggle').addEventListener('click', function () {
    pollPanel.classList.toggle('dl-open');
  });
  document.getElementById('dl-poll-apri').addEventListener('click', function () {
    var domanda = document.getElementById('dl-poll-domanda').value.trim();
    var opzioni = document.getElementById('dl-poll-opzioni').value.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
    if (!domanda || opzioni.length < 2) { alert('Serve una domanda e almeno due opzioni.'); return; }
    invia('apri-sondaggio', { domanda: domanda, opzioni: opzioni });
  });
  document.getElementById('dl-poll-chiudi').addEventListener('click', function () { invia('chiudi-sondaggio'); });

  // --- Domande e slide preparate dal vivo ---
  var domandePanel = document.getElementById('dl-domande-panel');
  var domandeToggle = document.getElementById('dl-domande-toggle');
  var filoBtn = document.getElementById('dl-filo');
  var domande = null;
  var inOnda = null;
  var domandeRicevute = 0;

  function comanda(azione, extra) {
    var messaggio = document.getElementById('dl-domande-messaggio');
    messaggio.textContent = '';
    return fetch(comandoUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-regia-token': cfg.regiaToken },
      body: JSON.stringify(Object.assign({ azione: azione }, extra || {})),
    }).then(function (res) { return res.json(); }).then(function (esito) {
      if (!esito.ok) messaggio.textContent = esito.message;
      return esito.ok;
    }).catch(function () { messaggio.textContent = 'Connessione assente, riprova.'; return false; });
  }

  // Ridisegna solo se cambia: un aggiornamento a metà di un tocco non deve far perdere il tocco.
  function scrivi(el, html) { if (el.dlHtml !== html) { el.dlHtml = html; el.innerHTML = html; } }
  function bottone(azione, id, testo, primaria, spento) {
    return '<button class="dl-azione' + (primaria ? ' dl-primaria' : '') + '" data-azione="' + azione + '" data-id="' + escapeHtml(id || '') + '"' +
      (spento ? ' disabled' : '') + '>' + testo + '</button>';
  }

  function schedaDomanda(d) {
    var inCorso = domande.proposta && domande.proposta.stato === 'in-corso';
    var meta = [d.voti + (d.voti === 1 ? ' voto' : ' voti')];
    if (d.delRelatore) meta.push('tua');
    if (d.risposta) meta.push('risposta mostrata');
    return '<div class="dl-scheda"><p>' + escapeHtml(d.testo) + '</p><div class="dl-meta">' + meta.join(' · ') + '</div><div class="dl-azioni">' +
      (d.approvata ? '' : bottone('domanda-approva', d.id, 'Approva', true)) +
      bottone('slide-prepara', d.id, 'Prepara slide', d.approvata, inCorso || !domande.preparazioneDisponibile) +
      (cfg.seguito ? bottone('seguito-prometti', d.id, 'Rispondo dopo') : '') +
      (cfg.senzaSlide && d.approvata ? bottone('schermo-domanda', d.id, inOnda === d.id ? 'Sullo schermo ✓' : 'Mostra sullo schermo', true) : '') +
      bottone('domanda-scarta', d.id, 'Scarta') + '</div></div>';
  }

  function schedaProposta(p) {
    var testa = '<div class="dl-meta">Domanda: ' + escapeHtml(p.domanda) + '</div>';
    if (p.stato === 'in-corso') {
      return '<div class="dl-scheda dl-anteprima">' + testa + '<p>' + (p.fase === 'verifica' ? 'Il Verificatore controlla' : 'Scrivo la slide') +
        '… <span id="dl-prep-secondi"></span></p><div class="dl-azioni">' + bottone('slide-annulla', '', 'Annulla') + '</div></div>';
    }
    if (p.stato === 'pronta') {
      return '<div class="dl-scheda dl-anteprima"><div class="dl-meta">Anteprima: la vedi solo tu · ' + p.secondi + ' s</div>' + testa +
        (p.slide.avviso ? '<div class="dl-avviso">' + escapeHtml(p.slide.avviso) + '</div>' : '') +
        '<h3>' + escapeHtml(p.slide.titolo) + '</h3><div class="dl-slide-testo">' + escapeHtml(p.slide.testo) + '</div>' +
        '<div class="dl-note-rel">Note: ' + escapeHtml(p.slide.note) + '</div><div class="dl-azioni">' +
        bottone('slide-mostra', p.id, 'Mostra', !p.slide.avviso) + bottone('slide-rifai', '', 'Rifai') + bottone('slide-scarta', '', 'Scarta', !!p.slide.avviso) + '</div></div>';
    }
    return '<div class="dl-scheda dl-anteprima">' + testa + '<div class="dl-avviso">' + escapeHtml(p.stato === 'annullata' ? 'Preparazione annullata.' : p.errore) +
      '</div><div class="dl-azioni">' + bottone('slide-rifai', '', 'Riprova', true) + bottone('slide-scarta', '', 'Chiudi') + '</div></div>';
  }

  function aggiornaSecondi() {
    var p = domande && domande.proposta;
    var testo = 'Domande';
    if (p && p.stato === 'in-corso') {
      var s = Math.floor(p.secondi + (Date.now() - domandeRicevute) / 1000);
      var el = document.getElementById('dl-prep-secondi');
      if (el) el.textContent = s + ' s (massimo ' + p.tempoMassimoSecondi + ')';
      testo = 'Preparo la slide… ' + s + ' s';
    } else if (p && p.stato === 'pronta') {
      testo = 'Slide pronta: guarda';
    } else if (p && p.stato === 'errore') {
      testo = 'Slide non riuscita';
    } else if (domande && domande.elenco.length > 0) {
      var attesa = domande.elenco.filter(function (d) { return !d.approvata; }).length;
      testo = cfg.senzaSlide ? 'Domande' + (attesa ? ': ' + attesa + (attesa === 1 ? ' nuova' : ' nuove') : '')
        : 'Domande (' + domande.elenco.length + (attesa ? ', ' + attesa + ' da approvare' : '') + ')';
    }
    domandeToggle.textContent = testo;
    domandeToggle.dataset.stato = p ? p.stato : '';
  }
  setInterval(aggiornaSecondi, 500);

  function renderDomande(snap) {
    domande = snap.domande;
    inOnda = snap.senza ? snap.senza.domanda : null;
    domandeRicevute = Date.now();
    filoBtn.hidden = !snap.filo;
    if (snap.filo) filoBtn.textContent = '↩ Torna al filo (slide ' + snap.filo + ')';
    scrivi(document.getElementById('dl-proposta'), domande.proposta ? schedaProposta(domande.proposta) : '');
    var attesa = domande.elenco.filter(function (d) { return !d.approvata; });
    var visibili = domande.elenco.filter(function (d) { return d.approvata; });
    scrivi(document.getElementById('dl-domande-elenco'),
      (domande.preparazioneDisponibile || cfg.senzaSlide ? '' : '<div class="dl-meta">Preparazione delle slide non disponibile su questo servizio.</div>') +
      '<h2>Visibili al pubblico, in ordine di voti</h2>' + (visibili.map(schedaDomanda).join('') || '<div class="dl-meta">Nessuna.</div>') +
      '<h2>Da approvare: le vedi solo tu</h2>' + (attesa.map(schedaDomanda).join('') || '<div class="dl-meta">Nessuna.</div>'));
    document.getElementById('dl-opt-aperte').checked = domande.aperte;
    document.getElementById('dl-opt-moderazione').checked = domande.moderazione;
    document.getElementById('dl-esporta').hidden = !snap.slideDalVivo;
    aggiornaSecondi();
  }

  domandeToggle.addEventListener('click', function () { domandePanel.hidden = false; });
  document.getElementById('dl-domande-chiudi').addEventListener('click', function () { domandePanel.hidden = true; });
  filoBtn.addEventListener('click', function () { invia('torna-al-filo'); });

  // --- «Mi restano N minuti»: percorso più corto, calcolato dal server, da confermare o annullare ---
  var tempoPanel = document.getElementById('dl-tempo-panel');
  var tempoToggle = document.getElementById('dl-tempo-toggle');
  document.getElementById('dl-tempo-toggle').addEventListener('click', function () { tempoPanel.hidden = false; });
  document.getElementById('dl-tempo-chiudi').addEventListener('click', function () { tempoPanel.hidden = true; });
  document.getElementById('dl-tempo-form').addEventListener('submit', function (e) {
    e.preventDefault();
    var campo = document.getElementById('dl-tempo-minuti');
    var minuti = Number(campo.value);
    var msg = document.getElementById('dl-tempo-messaggio');
    if (!minuti || minuti <= 0) { msg.textContent = 'Scrivi un numero di minuti maggiore di zero.'; return; }
    comanda('tempo-proponi', { minuti: minuti });
  });
  tempoPanel.addEventListener('click', function (e) {
    var btn = e.target.closest('[data-azione]');
    if (!btn || btn.disabled) return;
    comanda(btn.dataset.azione, {});
  });

  function schedaSalto(d) {
    return '<li>' + (cfg.senzaSlide ? 'Punto ' : 'Slide ') + d.numero + (d.titolo ? ': ' + escapeHtml(d.titolo) : '') + '</li>';
  }

  function renderTempo(snap) {
    var p = snap.percorsoResiduo;
    tempoToggle.textContent = p && p.confermato ? '⏱ Percorso ridotto attivo' : '⏱ Tempo residuo';
    tempoToggle.dataset.attivo = p && p.confermato ? 'si' : 'no';
    var html;
    if (!p) {
      html = '';
    } else {
      var avviso = p.raggiungibile ? '' : '<div class="dl-avviso">Anche saltando tutto il possibile, la chiusura da sola supera il tempo richiesto: qui sotto il massimo che si può togliere.</div>';
      var righe = p.daSaltare.length > 0 ? '<ul>' + p.daSaltare.map(schedaSalto).join('') + '</ul>' : '<p>Nessuna slide da saltare: si arriva alla chiusura in tempo.</p>';
      if (p.confermato) {
        html = avviso + '<p>Percorso ridotto attivo: ' + p.daSaltare.length + ' slide saltate.</p>' + (p.daSaltare.length > 0 ? righe : '') +
          '<div class="dl-azioni">' + bottone('tempo-annulla', '', 'Torna al percorso completo', true) + '</div>';
      } else {
        html = avviso + '<p>Con ' + p.minuti + ' minuti, salterei:</p>' + righe +
          '<div class="dl-azioni">' + bottone('tempo-conferma', '', 'Conferma', true) + bottone('tempo-annulla', '', 'Annulla') + '</div>';
      }
    }
    scrivi(document.getElementById('dl-tempo-proposta'), html);
  }

  domandePanel.addEventListener('click', function (e) {
    var btn = e.target.closest('[data-azione]');
    if (!btn || btn.disabled) return;
    comanda(btn.dataset.azione, { id: btn.dataset.id }).then(function (ok) {
      if (ok && (btn.dataset.azione === 'slide-mostra' || btn.dataset.azione === 'schermo-domanda')) domandePanel.hidden = true;
      if (ok && btn.dataset.azione === 'slide-prepara') domandePanel.scrollTop = 0;
    });
  });
  document.getElementById('dl-nuova').addEventListener('submit', function (e) {
    e.preventDefault();
    var campo = document.getElementById('dl-nuova-testo');
    comanda('domanda-aggiungi', { domanda: campo.value }).then(function (ok) { if (ok) campo.value = ''; });
  });
  document.getElementById('dl-opt-aperte').addEventListener('change', function (e) { comanda('domande-aperte', { attiva: e.target.checked }); });
  document.getElementById('dl-opt-moderazione').addEventListener('change', function (e) { comanda('domande-moderazione', { attiva: e.target.checked }); });
  document.getElementById('dl-esporta').href = '/live/' + encodeURIComponent(cfg.presentationId) + '/slide-dal-vivo.md?token=' + encodeURIComponent(cfg.regiaToken);

  var statusDotEl = document.getElementById('dl-status-dot');
  function setStatus(s) { if (statusDotEl) { statusDotEl.dataset.state = s; statusDotEl.title = s; } }

  var baseElapsed = 0;
  var receivedAt = Date.now();
  function formatTime(total) {
    var m = Math.floor(total / 60);
    var s = total % 60;
    return (m < 10 ? '0' : '') + m + ':' + (s < 10 ? '0' : '') + s;
  }
  setInterval(function () {
    var elapsed = baseElapsed + Math.floor((Date.now() - receivedAt) / 1000);
    document.getElementById('dl-timer').textContent = formatTime(elapsed);
  }, 1000);

  var base = '/live/' + encodeURIComponent(cfg.presentationId);
  var opzPalco = { base: base, token: cfg.regiaToken };
  var palcoOra = DifferenPalco.crea(document.getElementById('dl-current-palco'), opzPalco);
  var palcoPoi = DifferenPalco.crea(document.getElementById('dl-next-palco'), Object.assign({ fermo: true }, opzPalco));

  function renderPalchi(snap) {
    document.getElementById('dl-current-label').textContent = 'In corso, ' + (snap.currentIndex + 1) + ' di ' + snap.totalSlides +
      (snap.slide.vista.passi ? ' (voce ' + snap.passo + ' di ' + snap.slide.vista.passi + ')' : '');
    palcoOra.mostra(snap);
    document.getElementById('dl-next-label').textContent = snap.next ? 'Successiva' : 'Fine';
    document.getElementById('dl-next-palco').hidden = !snap.next;
    if (snap.next) palcoPoi.mostra({ aspetto: snap.aspetto, slide: snap.next, passo: snap.next.vista.passi });
  }

  // --- Tela: vista d'insieme e luoghi ---
  var telaRiga = document.getElementById('dl-tela-riga');
  var insiemeBtn = document.getElementById('dl-insieme');
  var ultimo = null;
  function renderTela(snap) {
    ultimo = snap;
    telaRiga.hidden = !snap.tela;
    if (!snap.tela) return;
    insiemeBtn.hidden = snap.tela.corrente === null && !snap.insieme;
    insiemeBtn.textContent = snap.insieme ? 'Rientra nella slide' : 'Vista d’insieme';
    scrivi(document.getElementById('dl-luoghi'), snap.tela.luoghi.map(function (l, i) {
      return '<button class="dl-luogo-btn" data-numero="' + l.numero + '"' + (l.numero === snap.currentIndex + 1 ? ' aria-current="true"' : '') + '>' +
        (i + 1) + '. ' + escapeHtml(l.titolo) + (l.visto ? ' ✓' : '') + '</button>';
    }).join(''));
    var qui = document.querySelector('.dl-luogo-btn[aria-current]');
    if (qui) qui.parentNode.scrollLeft = qui.offsetLeft - qui.parentNode.offsetLeft - 16;
  }
  function cambiaInsieme() { if (ultimo && ultimo.tela) invia('vista-insieme', { attiva: !ultimo.insieme }); }
  insiemeBtn.addEventListener('click', cambiaInsieme);
  document.getElementById('dl-luoghi').addEventListener('click', function (e) {
    var btn = e.target.closest('[data-numero]');
    if (btn) invia('vai-a-luogo', { numero: Number(btn.dataset.numero) });
  });
  document.addEventListener('keydown', function (e) {
    if (e.target.closest('input, textarea, button') || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') invia('avanti');
    else if (e.key === 'ArrowLeft' || e.key === 'PageUp') invia('indietro');
    else if (e.key === 'o') cambiaInsieme();
    else return;
    e.preventDefault();
  });

  function renderPollLive(poll) {
    var el = document.getElementById('dl-poll-live-results');
    if (!poll) { el.innerHTML = ''; return; }
    var total = poll.totalVotes || 0;
    el.innerHTML = '<strong>' + escapeHtml(poll.question) + '</strong> (' + (poll.open ? 'aperto' : 'chiuso') + ')' +
      poll.options.map(function (opt, i) {
        var votes = poll.votes[i] || 0;
        var pct = total > 0 ? Math.round((votes / total) * 100) : 0;
        return '<div class="dl-bar-row"><span>' + escapeHtml(opt) + ': ' + votes + ' (' + pct + '%)</span>' +
          '<div class="dl-bar-track"><div class="dl-bar-fill" data-larghezza="' + pct + '"></div></div></div>';
      }).join('');
    DifferenPalco.misure(el);
  }

  function onEvent(snap) {
    renderPalchi(snap);
    renderTela(snap);
    var notesEl = document.getElementById('dl-notes');
    if (snap.notes && snap.notes.length > 0) {
      notesEl.innerHTML = snap.notes.map(function (n) { return '<p>' + escapeHtml(n) + '</p>'; }).join('');
    } else {
      notesEl.innerHTML = '<span class="dl-note-empty">Nessuna nota per questa slide.</span>';
    }
    baseElapsed = snap.elapsedSeconds || 0;
    receivedAt = Date.now();
    renderPollLive(snap.poll);
    renderDomande(snap);
    renderTempo(snap);
    document.dispatchEvent(new CustomEvent('dl-regia', { detail: snap }));
  }
  ${sseConnectSnippet(
    'regiaPath',
    'onEvent',
    ' Se il token viene revocato o scade, il server chiude questo stream entro il prossimo heartbeat.',
  )}
})();
`;
}

export function renderPresenterErrorPage(message: string): string {
  return `<!DOCTYPE html>
<html lang="it">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>differen live! — relatore</title>
<link rel="stylesheet" href="/live/assets/relatore.css">
</head>
<body>
<div class="dl-error-page">
  <div class="dl-error">
    <h1>Accesso non consentito</h1>
    <p>${escapeHtml(message)}</p>
  </div>
</div>
</body>
</html>
`;
}

export function renderPresenterPage(presentationId: string, regiaToken: string, opzioni: { seguito?: boolean; senzaSlide?: boolean } = {}): string {
  const senza = opzioni.senzaSlide === true;
  const config = embedJson({ presentationId, regiaToken, ...(opzioni.seguito ? { seguito: true } : {}), ...(senza ? { senzaSlide: true } : {}) });
  return `<!DOCTYPE html>
<html lang="it">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
<title>differen live! — relatore</title>
<link rel="stylesheet" href="/live/assets/palco.css">
<link rel="stylesheet" href="/live/assets/relatore.css">
<link rel="stylesheet" href="/live/assets/ascolto.css">
${senza ? '' : MANO_REGIA_TESTA}${SCHERMI_REGIA_TESTA}${LENTI_REGIA_TESTA}${opzioni.seguito ? SEGUITO_RELATORE_TESTA : ''}${senza ? SENZA_REGIA_TESTA : ''}</head>
<body${senza ? ' class="dl-senza"' : ''}>
<div class="dl-top-row">
  <div class="dl-mini-slide" id="dl-current"><div class="dl-mini-label" id="dl-current-label">In corso</div><div class="dl-mini-palco" id="dl-current-palco"></div></div>
  <div class="dl-mini-slide" id="dl-next"><div class="dl-mini-label" id="dl-next-label">Successiva</div><div class="dl-mini-palco" id="dl-next-palco"></div></div>
</div>
<div class="dl-timer-row">
  <span class="dl-status-dot" id="dl-status-dot" title="connessione..."></span>
  <span class="dl-timer" id="dl-timer">00:00</span>
  <div class="ln-riga">${SCHERMI_REGIA_PULSANTE}${LENTI_REGIA_PULSANTE}</div>
</div>
${senza ? SENZA_REGIA_ONDA : MANO_REGIA_BARRA}<div class="dl-notes" id="dl-notes"><span class="dl-note-empty">Nessuna nota per questa slide.</span></div>
${senza ? SENZA_REGIA_POI : ''}<div class="dl-nav-row">
  <button class="dl-nav-btn" id="dl-prev">⟵ Indietro</button>
  <button class="dl-nav-btn" id="dl-next-btn">Avanti ⟶</button>
</div>
<div class="dl-tela-riga" id="dl-tela-riga" hidden>
  <div class="dl-luoghi" id="dl-luoghi" aria-label="Luoghi della mappa"></div>
  <div class="dl-poll-row"><button class="dl-poll-toggle" id="dl-insieme">Vista d’insieme</button></div>
</div>
<div class="dl-poll-row">
  <button class="dl-filo" id="dl-filo" hidden>↩ Torna al filo</button>
</div>
${senza ? SENZA_REGIA_COMANDI : ''}<div class="dl-poll-row">
${senza ? '' : '  <button class="dl-poll-toggle" id="dl-domande-toggle">Domande</button>\n'}  <button class="dl-poll-toggle" id="dl-poll-toggle">Sondaggio</button>
  <button class="dl-poll-toggle" id="dl-tempo-toggle">⏱ Tempo residuo</button>
</div>
${opzioni.seguito ? SEGUITO_RELATORE_CORPO : ''}<div class="dl-domande-panel" id="dl-tempo-panel" hidden>
  <div class="dl-domande-head"><h1>Quanti minuti restano?</h1><button class="dl-azione" id="dl-tempo-chiudi">Torna alle note</button></div>
  <div class="dl-avviso" id="dl-tempo-messaggio" role="status"></div>
  <form class="dl-nuova" id="dl-tempo-form">
    <input type="number" min="1" step="1" inputmode="numeric" id="dl-tempo-minuti" placeholder="Minuti" aria-label="Minuti rimasti" required>
    <button class="dl-azione" type="submit">Calcola</button>
  </form>
  <div id="dl-tempo-proposta"></div>
</div>
<div class="dl-domande-panel" id="dl-domande-panel" hidden>
  <div class="dl-domande-head"><h1>Domande</h1><button class="dl-azione" id="dl-domande-chiudi">Torna alle note</button></div>
  <div class="dl-avviso" id="dl-domande-messaggio" role="status"></div>
  <div id="dl-proposta"></div>
  <div id="dl-domande-elenco"></div>
  <form class="dl-nuova" id="dl-nuova">
    <input type="text" id="dl-nuova-testo" maxlength="${MAX_DOMANDA_LENGTH}" placeholder="Aggiungi una domanda" aria-label="Aggiungi una domanda">
    <button class="dl-azione" type="submit">Aggiungi</button>
  </form>
  <div class="dl-opzioni">
    <label><input type="checkbox" id="dl-opt-aperte">Il pubblico può fare domande</label>
    <label><input type="checkbox" id="dl-opt-moderazione">Approvo io prima che si vedano</label>
    <a id="dl-esporta" hidden download>Scarica le slide nate dal vivo (con note)</a>
  </div>
</div>
${senza ? '' : MANO_REGIA_CORPO}${SCHERMI_REGIA_CORPO}${LENTI_REGIA_CORPO}${senza ? SENZA_REGIA_PANNELLI : ''}<div class="dl-poll-panel" id="dl-poll-panel">
  <input type="text" id="dl-poll-domanda" placeholder="Domanda del sondaggio">
  <input type="text" id="dl-poll-opzioni" placeholder="Opzioni separate da virgola">
  <button id="dl-poll-apri">Apri sondaggio</button>
  <button id="dl-poll-chiudi">Chiudi sondaggio</button>
  <div id="dl-poll-live-results"></div>
</div>
<script type="application/json" id="dl-config">${config}</script>
<script src="/live/assets/palco.js"></script>
<script src="/live/assets/ascolto.js"></script>
${senza ? '' : MANO_SCRIPT}<script src="/live/assets/relatore.js"></script>
${senza ? SENZA_REGIA_SCRIPT : MANO_REGIA_SCRIPT}${SCHERMI_REGIA_SCRIPT}${LENTI_REGIA_SCRIPT}${opzioni.seguito ? SEGUITO_RELATORE_SCRIPT : ''}</body>
</html>
`;
}

// --- Pagina di voto ------------------------------------------------------

export function getVotaCss(): string {
  return `${BASE_CSS}
  body { display: flex; flex-direction: column; min-height: 100vh; padding: 1.2rem; align-items: stretch; gap: 1.6rem; height: auto; padding-top: 2.4rem; }
  #dl-vote-area:empty { display: none; }
  .dl-titolo { margin: 0; font-size: 1.7rem; line-height: 1.2; }
  .dl-pubblico { display: flex; flex-direction: column; gap: 0.7rem; }
  .dl-pubblico-palco { aspect-ratio: 16 / 9; width: min(100%, (100vh - 5.5rem) * 16 / 9); align-self: center; border-radius: 0.6rem; border: 1px solid var(--panel); }
  .dl-pubblico-palco > div { height: 100%; border-radius: inherit; }
  .dl-pubblico .dl-lettura { background: var(--panel); }
  .dl-scelta { display: flex; gap: 0.4rem; }
  .dl-scelta button { flex: 1; min-height: 2.6rem; border-radius: 0.5rem; border: 1px solid var(--accent-dark); background: transparent; color: var(--fg); font-size: 0.95rem; }
  .dl-scelta button[aria-pressed="true"] { background: var(--accent); color: var(--su-accent); border-color: var(--accent); font-weight: 600; }
  @media (orientation: portrait) { .dl-pubblico-palco { width: 100%; } }
  @media (min-width: 900px) { body { max-width: 1100px !important; margin: 0 auto; } }
  #dl-vote-area { display: flex; flex-direction: column; gap: 1.6rem; width: 100%; }
  .dl-vote-question { font-size: clamp(1.4rem, 6vw, 2rem); text-align: center; margin: 0; }
  .dl-vote-options { display: flex; flex-direction: column; gap: 0.8rem; }
  .dl-vote-btn {
    padding: 1.3rem; font-size: 1.2rem; border-radius: 0.8rem; border: 2px solid var(--accent-dark);
    background: var(--panel); color: var(--fg); text-align: left;
  }
  .dl-vote-btn:active { background: var(--accent-dark); }
  .dl-domande { display: flex; flex-direction: column; gap: 0.8rem; }
  .dl-domande h1 { font-size: 1.3rem; margin: 0; }
  .dl-domande textarea {
    width: 100%; min-height: 5.5rem; padding: 0.8rem; font: inherit; font-size: 1.05rem; resize: vertical;
    border-radius: 0.6rem; border: 2px solid var(--accent-dark); background: var(--panel); color: var(--fg);
  }
  .dl-domande-invia { width: 100%; min-height: 3rem; font-size: 1.1rem; font-weight: bold; border: none; border-radius: 0.6rem; background: var(--accent); color: var(--su-accent); }
  .dl-domande-messaggio { min-height: 1.3em; margin: 0.5rem 0 0; color: var(--muted); }
  .dl-domanda { display: flex; align-items: center; gap: 0.8rem; background: var(--panel); border-radius: 0.6rem; padding: 0.8rem; margin-top: 0.6rem; }
  .dl-domanda-testo { flex: 1; line-height: 1.35; }
  .dl-domanda-risposta { display: block; color: var(--ok); font-size: 0.85rem; margin-top: 0.2rem; }
  .dl-domanda-voto { flex-shrink: 0; min-width: 4.6rem; min-height: 2.9rem; font-size: 1rem; border-radius: 0.5rem; border: 2px solid var(--accent-dark); background: transparent; color: var(--fg); }
  .dl-domanda-voto:disabled { color: var(--ok); border-color: var(--ok); }
  .dl-vote-confirm { text-align: center; font-size: 1.3rem; color: var(--ok); }
  .dl-waiting { text-align: center; font-size: 1.2rem; color: var(--muted); }
  .dl-bar-row { display: flex; flex-direction: column; gap: 0.3rem; }
  .dl-bar-label { display: flex; justify-content: space-between; font-size: 1rem; }
  .dl-bar-track { background: var(--panel); border-radius: 0.4rem; overflow: hidden; height: 1.2rem; }
  .dl-bar-fill { background: var(--accent); height: 100%; width: 0%; transition: width 0.4s ease; }
`;
}

export function getVotaJs(): string {
  return `(function () {
  ${SHARED_ESCAPE_HTML_JS}
  ${readConfigJs()}
  var eventsPath = '/live/' + encodeURIComponent(cfg.presentationId) + '/eventi';
  var votoUrl = '/live/' + encodeURIComponent(cfg.presentationId) + '/voto';
  var area = document.getElementById('dl-vote-area');
  var statusDotEl = document.getElementById('dl-status-dot');
  var statusTextEl = document.getElementById('dl-status-text');
  function setStatus(s) {
    if (statusDotEl) statusDotEl.dataset.state = s;
    if (statusTextEl) statusTextEl.textContent = s;
  }
  // storageKey ricorda l'ultimo sondaggio per cui questo telefono ha già votato
  // (chiave domanda+opzioni), per non rimostrare i pulsanti dopo un refresh.
  var storageKey = 'dl-voted-' + cfg.presentationId;

  // Senza slide lo stesso sondaggio si può rilanciare: ogni lancio si vota di nuovo.
  var lancio = '';
  function pollKey(poll) { return poll.question + '|' + poll.options.join(',') + lancio; }

  function renderResults(poll, note) {
    scheda = '';
    var total = poll.totalVotes || 0;
    var bars = poll.options.map(function (opt, i) {
      var votes = poll.votes[i] || 0;
      var pct = total > 0 ? Math.round((votes / total) * 100) : 0;
      return '<div class="dl-bar-row">' +
        '<div class="dl-bar-label"><span>' + escapeHtml(opt) + '</span><span>' + votes + ' (' + pct + '%)</span></div>' +
        '<div class="dl-bar-track"><div class="dl-bar-fill" data-larghezza="' + pct + '"></div></div>' +
      '</div>';
    }).join('');
    area.innerHTML = '<p class="dl-vote-question">' + escapeHtml(poll.question) + '</p>' +
      (note ? '<p class="dl-vote-confirm">' + note + '</p>' : '') + bars;
    DifferenPalco.misure(area);
  }

  // Finché la scheda è la stessa non si rifà: il voto di un altro, a metà di un tocco, non deve far perdere il proprio.
  var scheda = '';
  function renderBallot(poll) {
    if (scheda === pollKey(poll)) return;
    scheda = pollKey(poll);
    var buttons = poll.options.map(function (opt, i) {
      return '<button class="dl-vote-btn" data-i="' + i + '">' + escapeHtml(opt) + '</button>';
    }).join('');
    area.innerHTML = '<p class="dl-vote-question">' + escapeHtml(poll.question) + '</p>' +
      '<div class="dl-vote-options">' + buttons + '</div>';
    Array.prototype.forEach.call(area.querySelectorAll('.dl-vote-btn'), function (btn) {
      btn.addEventListener('click', function () {
        var i = Number(btn.dataset.i);
        fetch(votoUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ opzione: i }),
        }).then(function (res) {
          if (res.status === 200) {
            try { localStorage.setItem(storageKey, pollKey(poll)); } catch (e) {}
            renderResults(poll, 'Voto registrato ✓');
          } else if (res.status === 409) {
            try { localStorage.setItem(storageKey, pollKey(poll)); } catch (e) {}
            renderResults(poll, 'Hai già votato in questo sondaggio.');
          } else {
            renderResults(poll, 'Voto non valido, riprova.');
          }
        }).catch(function () {
          scheda = '';
          renderBallot(poll);
          area.insertAdjacentHTML('beforeend', '<p class="dl-waiting" role="alert">Connessione assente: il voto non è partito, riprova.</p>');
        });
      });
    });
  }

  // --- Domande ---
  var domandeEl = document.getElementById('dl-domande');
  var formEl = document.getElementById('dl-domanda-form');
  var testoEl = document.getElementById('dl-domanda-testo');
  var messaggioEl = document.getElementById('dl-domanda-messaggio');
  var elencoEl = document.getElementById('dl-domande-elenco');
  var domandaUrl = '/live/' + encodeURIComponent(cfg.presentationId) + '/domanda';
  var votateKey = 'dl-domande-votate-' + cfg.presentationId;
  var votate = [];
  try { votate = JSON.parse(localStorage.getItem(votateKey)) || []; } catch (e) {}
  var ultimeDomande = null;
  var ultimoElenco = '';

  function posta(url, corpo) {
    return fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(corpo),
    }).then(function (res) { return res.json(); });
  }

  function renderDomande(d) {
    ultimeDomande = d;
    domandeEl.hidden = !d.aperte && d.elenco.length === 0;
    formEl.hidden = !d.aperte;
    var html = d.elenco.map(function (q) {
      var votata = votate.indexOf(q.id) !== -1;
      return '<div class="dl-domanda"><span class="dl-domanda-testo">' + escapeHtml(q.testo) +
        (q.risposta ? '<span class="dl-domanda-risposta">Risposta mostrata</span>' : '') + '</span>' +
        '<button class="dl-domanda-voto" data-id="' + escapeHtml(q.id) + '" aria-label="Vota questa domanda"' + (votata || !d.aperte ? ' disabled' : '') + '>' +
        (votata ? '✓ ' : '▲ ') + q.voti + '</button></div>';
    }).join('');
    // Il campo di testo è fuori da qui: un aggiornamento non cancella ciò che si sta scrivendo.
    if (html !== ultimoElenco) { ultimoElenco = html; elencoEl.innerHTML = html; }
  }

  formEl.addEventListener('submit', function (e) {
    e.preventDefault();
    var testo = testoEl.value.trim();
    if (!testo) return;
    posta(domandaUrl, { testo: testo }).then(function (r) {
      if (!r.ok) { messaggioEl.textContent = 'Non inviata: ' + r.message + '.'; return; }
      testoEl.value = '';
      messaggioEl.textContent = r.inAttesa ? 'Inviata ✓ Gli altri la vedranno dopo l’approvazione del relatore.' : 'Inviata ✓';
    }).catch(function () { messaggioEl.textContent = 'Connessione assente, riprova.'; });
  });

  elencoEl.addEventListener('click', function (e) {
    var btn = e.target.closest('.dl-domanda-voto');
    if (!btn || btn.disabled) return;
    var id = btn.dataset.id;
    posta(domandaUrl + '-voto', { id: id }).then(function (r) {
      if (!r.ok && !r.giaVotata) { messaggioEl.textContent = 'Voto non registrato: ' + r.message + '.'; return; }
      if (votate.indexOf(id) === -1) votate.push(id);
      try { localStorage.setItem(votateKey, JSON.stringify(votate)); } catch (err) {}
      renderDomande(ultimeDomande);
    }).catch(function () { messaggioEl.textContent = 'Connessione assente, riprova.'; });
  });

  // --- La slide sul telefono: da leggere, oppure come in sala ---
  var base = '/live/' + encodeURIComponent(cfg.presentationId);
  var palcoEl = document.getElementById('dl-pubblico-palco');
  var letturaEl = document.getElementById('dl-lettura');
  var comeInSala = window.matchMedia('(min-width: 900px), (orientation: landscape)').matches;
  var palchi = {};
  var mano = null;
  var tutto = { tratti: [], sipario: null };
  // Il sipario è per la sala: a chi segue dal telefono la slide resta.
  function segni(m) { if (mano) mano.evento(m.tutto ? { tutto: { tratti: m.tutto.tratti, sipario: null } } : m); }
  document.addEventListener('dl-mano', function (e) {
    var m = e.detail;
    if (m.tutto) tutto = m.tutto;
    else if (m.tratto) {
      var v = tutto.tratti.filter(function (t) { return t.id === m.tratto.id; })[0];
      if (!v) tutto.tratti.push(v = { id: m.tratto.id, penna: m.tratto.penna, punti: [] });
      v.punti = v.punti.slice(0, m.tratto.da).concat(m.tratto.punti);
    }
    segni(m);
  });
  var ultimoStato = null;
  function renderSlide(snapshot) {
    ultimoStato = snapshot;
    document.getElementById('dl-pubblico').hidden = false;
    // Da leggere, su una tela: la mappa resta ferma e dice dove siamo, il testo sta sotto.
    var mappa = !comeInSala && !!snapshot.tela;
    var insieme = !!snapshot.tela && snapshot.tela.corrente === null;
    palcoEl.hidden = !comeInSala && !mappa;
    letturaEl.hidden = comeInSala || insieme;
    if (!palcoEl.hidden) {
      var nome = mappa ? 'mappa' : 'sala';
      if (!palchi[nome]) {
        palcoEl.appendChild(document.createElement('div')).id = 'dl-palco-' + nome;
        palchi[nome] = DifferenPalco.crea(document.getElementById('dl-palco-' + nome), { base: base, soloMappa: mappa });
        // I segni di chi presenta si vedono solo «come in sala»: sul testo da leggere non cadrebbero al posto giusto.
        if (!mappa) { mano = DifferenMano.crea(document.getElementById('dl-palco-sala')); segni({ tutto: tutto }); }
      }
      Object.keys(palchi).forEach(function (k) { document.getElementById('dl-palco-' + k).hidden = k !== nome; });
      palchi[nome].mostra(snapshot);
    }
    if (!letturaEl.hidden) DifferenPalco.lettura(letturaEl, snapshot, { base: base, fermo: true });
    document.getElementById('dl-leggi').setAttribute('aria-pressed', String(!comeInSala));
    document.getElementById('dl-sala').setAttribute('aria-pressed', String(comeInSala));
  }
  document.getElementById('dl-leggi').addEventListener('click', function () { comeInSala = false; if (ultimoStato) renderSlide(ultimoStato); });
  document.getElementById('dl-sala').addEventListener('click', function () { comeInSala = true; if (ultimoStato) renderSlide(ultimoStato); });

  function onEvent(snapshot) {
    ${COLORI_PAGINA_JS}
    var senza = snapshot.senza;
    var poll = snapshot.poll;
    if (senza) {
      lancio = '|' + senza.lancio;
      // Un sondaggio chiuso resta finché è sullo schermo, poi lascia il posto.
      if (poll && !poll.open && senza.mostra !== 'sondaggio') poll = null;
      var titoloEl = document.getElementById('dl-titolo');
      titoloEl.textContent = senza.titolo;
      titoloEl.hidden = false;
      document.getElementById('dl-invito').hidden = !!poll || snapshot.domande.aperte;
    } else renderSlide(snapshot);
    renderDomande(snapshot.domande);
    if (!poll) { area.innerHTML = ''; scheda = ''; return; }
    var already = false;
    try { already = localStorage.getItem(storageKey) === pollKey(poll); } catch (e) {}
    if (!poll.open) {
      renderResults(poll, null);
    } else if (already) {
      renderResults(poll, 'Hai già votato in questo sondaggio.');
    } else {
      renderBallot(poll);
    }
  }
  ${sseConnectSnippet('eventsPath', 'onEvent')}
})();
`;
}

export function renderVotePage(presentationId: string): string {
  const config = embedJson({ presentationId });
  return `<!DOCTYPE html>
<html lang="it">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
<title>differen live! — segui, vota e fai domande</title>
<link rel="stylesheet" href="/live/assets/palco.css">
<link rel="stylesheet" href="/live/assets/vota.css">
${MANO_TESTA}</head>
<body>
${STATUS_BADGE_HTML}
<h1 class="dl-titolo" id="dl-titolo" hidden></h1>
<p class="dl-waiting" id="dl-invito" hidden>Tieni aperta questa pagina: qui compaiono i sondaggi e, quando si aprono, le domande.</p>
<div id="dl-vote-area"><p class="dl-waiting">In attesa della presentazione…</p></div>
<section class="dl-pubblico" id="dl-pubblico" aria-label="La slide" hidden>
  <div class="dl-pubblico-palco" id="dl-pubblico-palco"></div>
  <div class="dl-lettura" id="dl-lettura"></div>
  <div class="dl-scelta"><button id="dl-leggi" aria-pressed="true">Da leggere</button><button id="dl-sala" aria-pressed="false">Come in sala</button></div>
</section>
<section class="dl-domande" id="dl-domande" hidden>
  <h1>Domande</h1>
  <form id="dl-domanda-form">
    <textarea id="dl-domanda-testo" maxlength="${MAX_DOMANDA_LENGTH}" placeholder="Scrivi la tua domanda" aria-label="La tua domanda"></textarea>
    <button class="dl-domande-invia" type="submit">Invia</button>
    <p class="dl-domande-messaggio" id="dl-domanda-messaggio" role="status"></p>
  </form>
  <div id="dl-domande-elenco"></div>
</section>
<script type="application/json" id="dl-config">${config}</script>
<script src="/live/assets/palco.js"></script>
${MANO_SCRIPT}<script src="/live/assets/vota.js"></script>
</body>
</html>
`;
}

// --- Lettura con link personale ------------------------------------------

export function getLeggiCss(): string {
  return `${BASE_CSS}
  body { display: flex; flex-direction: column; min-height: 100vh; min-height: 100dvh; }
  .dl-leggi-palco { flex: 1; min-height: 0; }
  body:has(.dl-leggi-palco:not([hidden])) { height: 100vh; height: 100dvh; overflow: hidden; }
  .dl-leggi-mappa { aspect-ratio: 16 / 9; margin: 0.8rem 0.8rem 0; border-radius: 0.6rem; }
  .dl-leggi-testo { margin: 0.8rem; }
  .dl-barra-comandi {
    position: sticky; bottom: 0; margin-top: auto; display: flex; align-items: center; gap: 0.6rem; padding: 0.6rem 0.8rem; z-index: 6;
    background: var(--panel); color: var(--fg); font-size: 0.95rem;
  }
  .dl-barra-comandi button, .dl-barra-comandi a {
    min-height: 2.7rem; padding: 0 1rem; display: inline-flex; align-items: center; border-radius: 0.5rem; border: 1px solid var(--muted);
    background: transparent; color: var(--fg); font-size: 1rem; text-decoration: none;
  }
  .dl-barra-comandi button:disabled { opacity: 0.35; }
  .dl-barra-comandi a { margin-left: auto; }
  .dl-barra-comandi :focus-visible { outline: 3px solid var(--accent); outline-offset: 2px; }
  .dl-luogo:not(.dl-attivo) { cursor: pointer; }
  .dl-leggi-avviso { margin: auto; max-width: 32rem; padding: 2rem; }
  .dl-leggi-avviso h1 { font-size: 1.7rem; margin: 0 0 0.6rem; }
  .dl-leggi-avviso p { color: var(--muted); font-size: 1.1rem; line-height: 1.5; margin: 0; }
  .dl-continua { margin: 0.8rem 0.8rem 0; padding: 0.9rem; background: var(--panel); border-radius: 0.6rem; }
  .dl-continua h1 { font-size: 1.1rem; margin: 0 0 0.3rem; }
  .dl-continua-sistema { color: var(--muted); font-size: 0.8rem; margin: 0 0 0.6rem; }
  .dl-continua form { display: flex; gap: 0.5rem; }
  .dl-continua textarea { flex: 1; min-height: 3.2rem; padding: 0.6rem; border-radius: 0.5rem; border: 1px solid var(--muted); background: var(--bg); color: var(--fg); font: inherit; resize: vertical; }
  .dl-continua button { min-height: 2.8rem; padding: 0 1rem; border-radius: 0.5rem; border: none; background: var(--accent); color: var(--bg); font-weight: 600; }
  .dl-continua button:disabled { opacity: 0.5; }
  .dl-continua a { color: var(--accent); }
  #dl-continua-dati { margin: 0.5rem 0 0; }
  .dl-continua-messaggio { min-height: 1.2em; color: var(--muted); font-size: 0.9rem; margin: 0.4rem 0 0; }
  #dl-continua-elenco { list-style: none; margin: 0.8rem 0 0; padding: 0; display: flex; flex-direction: column; gap: 0.6rem; }
  #dl-continua-elenco li { background: var(--bg); border-radius: 0.5rem; padding: 0.6rem 0.8rem; }
  .dl-continua-domanda { font-weight: 600; }
  .dl-continua-domanda, .dl-continua-risposta { overflow-wrap: anywhere; }
  .dl-continua-risposta { white-space: pre-line; margin-top: 0.3rem; }
  .dl-continua-chi { color: var(--muted); font-size: 0.8rem; margin-top: 0.5rem; }
  .dl-continua-persona { border-left: 3px solid var(--accent); padding-left: 0.6rem; }
  .dl-continua-azioni { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; margin-top: 0.5rem; }
  .dl-continua-azioni button { min-height: 2.4rem; padding: 0 0.8rem; border-radius: 0.4rem; border: 1px solid var(--muted); background: transparent; color: var(--fg); font-size: 0.9rem; }
`;
}

const TESTI_LETTURA = {
  it: {
    titolo: 'Hai una domanda?', placeholder: 'Scrivi la tua domanda', invia: 'Chiedi', girare: 'Gira a chi presenta', girareAncora: 'Non basta? Chiedi a chi presenta', annulla: 'Annulla',
    sistema: 'Risponde un sistema automatico, solo con i contenuti approvati di questa presentazione.',
    girareNota: 'Chi presenta riceverà questa domanda, così com’è scritta, e saprà che viene dal tuo link.',
    inAttesa: 'Sto cercando la risposta…', girata: 'Inviata a chi presenta: la risposta arriverà qui, su questo link.',
    daSistema: 'Risposta automatica', daPersona: 'Risposta di una persona', daApprovata: 'Risposta automatica, da un testo scritto da una persona', daSlide: 'Dalla slide:', dallaSlide: 'Vai alla slide',
    chiuse: 'Le domande sono chiuse. Qui restano le tue.',
    errore: 'Non è stato possibile rispondere ora. Riprova, oppure gira la domanda a chi presenta.',
    errori: { troppe: 'Troppe domande in poco tempo: riprova tra un minuto.', massimo: 'Hai raggiunto il numero massimo di domande per questo link.', attendi: 'Aspetta la risposta alla domanda precedente.', occupato: 'Il servizio è molto usato in questo momento: riprova tra poco.', chiuse: 'Le domande sono state chiuse.', rete: 'Collegamento assente: la domanda è ancora qui, riprova.', altro: 'Non riuscito: riprova.' },
    prima: 'Slide precedente', dopo: 'Slide successiva', insieme: 'Vista d’insieme', rientra: 'Rientra', pdf: 'Scarica PDF', di: 'di', comandi: 'Comandi', domande: 'Domande',
  },
  en: {
    titolo: 'Have a question?', placeholder: 'Write your question', invia: 'Ask', girare: 'Send to the presenter', girareAncora: 'Not enough? Ask the presenter', annulla: 'Cancel',
    sistema: "An automated system answers, using only this presentation's approved content.",
    girareNota: 'The presenter will receive this question as written, and will know it comes from your link.',
    inAttesa: 'Looking for the answer…', girata: 'Sent to the presenter: the answer will appear here, on this link.',
    daSistema: 'Automated answer', daPersona: 'Answer from a person', daApprovata: 'Automated answer, from a text written by a person', daSlide: 'From the slide:', dallaSlide: 'Go to the slide',
    chiuse: 'Questions are closed. Yours are still here.',
    errore: "We couldn't answer just now. Try again, or send the question to the presenter.",
    errori: { troppe: 'Too many questions in a short time: try again in a minute.', massimo: 'You have reached the maximum number of questions for this link.', attendi: 'Please wait for the answer to your previous question.', occupato: 'The service is very busy right now: try again shortly.', chiuse: 'Questions have been closed.', rete: 'No connection: your question is still here, try again.', altro: "That didn't work: please try again." },
    prima: 'Previous slide', dopo: 'Next slide', insieme: 'Overview', rientra: 'Back', pdf: 'Download PDF', di: 'of', comandi: 'Controls', domande: 'Questions',
  },
};

/** Che cosa si conserva, chi lo vede, dove va: detto prima di scrivere. */
function notaDati(c: InformativaContinua, lingua: 'it' | 'en'): string {
  const chi = c.fornitori.join(', ');
  if (lingua === 'en') {
    return `The presenter can see your questions and the answers. They are deleted after ${c.giorni} days.${chi ? ` To find an answer, your question is also sent to ${chi}.` : c.destinazioneIgnota ? ' To find an answer, your question may be sent to an external service.' : ''} Please don't include personal details.`;
  }
  return `Chi presenta vede le tue domande e le risposte. Si cancellano dopo ${c.giorni} giorni.${chi ? ` Per cercare la risposta, la domanda va anche a ${chi}.` : c.destinazioneIgnota ? ' Per cercare la risposta, la domanda può andare a un servizio esterno.' : ''} Non scrivere dati personali.`;
}

export function renderLetturaPage(mazzo: MazzoPubblico, opzioni: { continua?: InformativaContinua; lingua?: 'it' | 'en' } = {}): string {
  const { continua } = opzioni;
  const lingua = opzioni.lingua ?? 'it';
  const T = TESTI_LETTURA[lingua];
  return `<!DOCTYPE html>
<html lang="${lingua}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(mazzo.titolo || 'Presentazione')}</title>
<link rel="stylesheet" href="/live/assets/palco.css">
<link rel="stylesheet" href="/live/assets/leggi.css">
</head>
<body>
<main class="dl-leggi-palco" id="dl-palco" hidden></main>
<div class="dl-leggi-mappa" id="dl-mappa" hidden></div>
<div class="dl-lettura dl-leggi-testo" id="dl-lettura" hidden></div>
${continua?.mostra ? `<section class="dl-continua" id="dl-continua" aria-labelledby="dl-continua-titolo">
  <h1 id="dl-continua-titolo">${escapeHtml(continua.disponibile ? T.titolo : T.domande)}</h1>
${continua.disponibile ? `  <p class="dl-continua-sistema">${escapeHtml(T.sistema)}</p>
  <form id="dl-continua-form">
    <textarea id="dl-continua-testo" maxlength="300" aria-labelledby="dl-continua-titolo" aria-describedby="dl-continua-dati" placeholder="${escapeHtml(T.placeholder)}"></textarea>
    <button type="submit" id="dl-continua-invia">${escapeHtml(T.invia)}</button>
  </form>
  <p class="dl-continua-sistema" id="dl-continua-dati">${escapeHtml(notaDati(continua, lingua))}</p>` : `  <p class="dl-continua-sistema">${escapeHtml(T.chiuse)}</p>`}
  <p class="dl-continua-messaggio" id="dl-continua-messaggio" role="status" aria-live="polite"></p>
  <ul id="dl-continua-elenco"></ul>
</section>
` : ''}<nav class="dl-barra-comandi" aria-label="${escapeHtml(T.comandi)}">
  <button id="dl-prima" aria-label="${escapeHtml(T.prima)}">⟵</button>
  <button id="dl-dopo" aria-label="${escapeHtml(T.dopo)}">⟶</button>
  <span id="dl-numero" role="status"></span>
  <button id="dl-insieme" hidden>${escapeHtml(T.insieme)}</button>
  <a id="dl-pdf">${escapeHtml(T.pdf)}</a>
</nav>
<script type="application/json" id="dl-config">${embedJson({ ...mazzo, lingua, continua: { disponibile: continua?.disponibile ?? false }, testi: T })}</script>
<script src="/live/assets/palco.js"></script>
<script src="/live/assets/leggi.js"></script>
</body>
</html>
`;
}

export function renderLetturaErrorPage(testo: string): string {
  return `<!DOCTYPE html>
<html lang="it">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Presentazione non disponibile</title>
<link rel="stylesheet" href="/live/assets/leggi.css">
</head>
<body>
<main class="dl-leggi-avviso"><h1>Presentazione non disponibile</h1><p>${escapeHtml(testo)}</p></main>
</body>
</html>
`;
}

// --- Registro degli asset statici (serviti da httpServer.ts) -------------

export interface LiveAsset {
  contentType: string;
  body: string;
}

/** Mappa nome-file -> asset statico, per la route GET /live/assets/<nome>. */
export function liveAssets(): Record<string, LiveAsset> {
  return {
    'palco.css': { contentType: 'text/css; charset=utf-8', body: PALCO('palco.css') },
    'palco.js': { contentType: 'text/javascript; charset=utf-8', body: PALCO('palco.js') },
    'leggi.css': { contentType: 'text/css; charset=utf-8', body: getLeggiCss() },
    'leggi.js': { contentType: 'text/javascript; charset=utf-8', body: PALCO('leggi.js') },
    'schermo.css': { contentType: 'text/css; charset=utf-8', body: getScreenCss() },
    'schermo.js': { contentType: 'text/javascript; charset=utf-8', body: getScreenJs() },
    'relatore.css': { contentType: 'text/css; charset=utf-8', body: getRelatoreCss() },
    'relatore.js': { contentType: 'text/javascript; charset=utf-8', body: getRelatoreJs() },
    'vota.css': { contentType: 'text/css; charset=utf-8', body: getVotaCss() },
    'vota.js': { contentType: 'text/javascript; charset=utf-8', body: getVotaJs() },
    ...manoAssets(),
    ...seguitoLiveAssets(),
    ...senzaSlideAssets(),
  };
}
