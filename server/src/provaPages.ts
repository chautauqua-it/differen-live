// Pagina HTML della sala di prova: una sola vista, per chi presenta,
// raggiungibile solo con il token generato alla creazione. Stesso principio
// di livePages.ts: zero dipendenze, zero bundler, CSS/JS in file propri
// serviti da /prova/assets/<nome> (CSP senza 'unsafe-inline'). Non è una
// vista del canale Live: non mostra né tocca la sessione dal vivo.

import { escapeHtml } from '../../client/src/renderer/render.ts';
import { MAX_NARRAZIONE_CHARS, MAX_RISPOSTA_CHARS } from '../../copione/src/salaProva.ts';
import { BASE_CSS } from './livePages.ts';

function embedJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

const SHARED_ESCAPE_HTML_JS = escapeHtml.toString();

function sseConnectSnippet(pathExpr: string, onEventFnName: string): string {
  return `
  function connect() {
    setStatus('connessione...');
    var es = new EventSource(${pathExpr});
    es.onopen = function () { setStatus('connesso'); };
    es.onmessage = function (ev) {
      try { ${onEventFnName}(JSON.parse(ev.data)); } catch (e) { if (window.console) console.error(e); }
    };
    es.onerror = function () { setStatus('riconnessione...'); };
    window.addEventListener('beforeunload', function () { es.close(); });
  }
  connect();
`;
}

export function getProvaCss(): string {
  return `${BASE_CSS}
  body { display: flex; flex-direction: column; min-height: 100vh; padding: 0.8rem; gap: 0.7rem; max-width: 760px; margin: 0 auto; }
  h1 { font-size: 1.1rem; margin: 0; }
  .sp-testata { display: flex; justify-content: space-between; align-items: center; gap: 0.6rem; }
  .sp-contatore { color: var(--muted); font-variant-numeric: tabular-nums; }
  .sp-banner { background: var(--panel); border: 1px solid var(--danger); border-radius: 0.5rem; padding: 0.7rem; color: var(--danger); }
  .sp-slide { width: 100%; background: var(--panel); border-radius: 0.6rem; padding: 0.9rem; }
  .sp-slide h2 { margin: 0 0 0.4rem; font-size: 1.25rem; overflow-wrap: anywhere; }
  .sp-slide p { margin: 0; white-space: pre-line; line-height: 1.4; overflow-wrap: anywhere; }
  .sp-narrazione textarea, .sp-risposta textarea {
    width: 100%; min-height: 4.4rem; padding: 0.7rem; font: inherit; font-size: 1rem; resize: vertical;
    border-radius: 0.5rem; border: 1px solid var(--accent-dark); background: var(--panel); color: var(--fg);
  }
  .sp-narrazione, .sp-risposta { width: 100%; }
  .sp-narrazione label, .sp-risposta label { display: block; margin-bottom: 0.3rem; color: var(--muted); font-size: 0.9rem; }
  .sp-nav-row, .sp-azioni-row { display: flex; gap: 0.6rem; flex-wrap: wrap; width: 100%; }
  .sp-btn {
    flex: 1 1 auto; min-width: 0; min-height: 2.8rem; padding: 0.6rem 1rem; font-size: 1rem; border-radius: 0.5rem; border: 1px solid var(--accent-dark);
    background: transparent; color: var(--fg); white-space: normal;
  }
  .sp-btn.sp-primario { background: var(--accent); color: var(--su-accent); border-color: var(--accent); font-weight: 600; }
  .sp-btn.sp-pericolo { border-color: var(--danger); color: var(--danger); }
  .sp-btn:disabled { opacity: 0.4; }
  .sp-fase { width: 100%; background: var(--panel); border-radius: 0.6rem; padding: 0.9rem; border: 2px solid var(--accent); }
  .sp-fase p { overflow-wrap: anywhere; }
  .sp-fase .sp-persona { color: var(--accent); font-weight: 700; margin: 0 0 0.3rem; }
  .sp-fase .sp-punto { color: var(--muted); font-size: 0.9rem; margin: 0.3rem 0; }
  .sp-fase .sp-domanda { font-size: 1.1rem; margin: 0.3rem 0 0.6rem; }
  .sp-fase .sp-modifica { color: var(--muted); font-size: 0.9rem; margin: 0.3rem 0 0.6rem; }
  .sp-fase.sp-errore { border-color: var(--danger); }
  .sp-fase .sp-errore-testo { color: var(--danger); }
  .sp-registro { display: flex; flex-direction: column; gap: 0.6rem; width: 100%; }
  .sp-registro-voce { width: 100%; background: var(--panel); border-radius: 0.5rem; padding: 0.7rem; }
  .sp-registro-voce p { overflow-wrap: anywhere; }
  .sp-registro-voce .sp-meta { color: var(--muted); font-size: 0.85rem; }
  .sp-registro-vuoto { color: var(--muted); }
  .sp-piede { display: flex; gap: 0.6rem; align-items: center; flex-wrap: wrap; margin-top: auto; padding-top: 0.6rem; border-top: 1px solid var(--panel); }
  .sp-piede a { color: var(--accent); }
  .sp-piede a[aria-disabled="true"] { color: var(--muted); pointer-events: none; }
  .sp-messaggio { min-height: 1.2em; color: var(--muted); }
  .sp-conclusa { color: var(--ok); font-weight: 600; }
  .sp-error-page { display: flex; align-items: center; justify-content: center; padding: 2rem; text-align: center; height: 100vh; }
  .sp-error { max-width: 28rem; }
  .sp-error h1 { color: var(--danger); font-size: 1.6rem; }
`;
}

export function getProvaJs(): string {
  return `(function () {
  ${SHARED_ESCAPE_HTML_JS}
  var cfg = JSON.parse(document.getElementById('sp-config').textContent);
  var NOMI = { scettico: 'Scettico', tecnico: 'Tecnico', 'chi-firma': 'Chi firma' };
  var base = '/prova/' + encodeURIComponent(cfg.presentationId);
  var comandoUrl = base + '/comando';
  var eventsPath = base + '/eventi?token=' + encodeURIComponent(cfg.token);

  var statusDotEl = document.getElementById('sp-status-dot');
  var statusTextEl = document.getElementById('sp-status-text');
  function setStatus(s) { if (statusDotEl) statusDotEl.dataset.state = s; if (statusTextEl) statusTextEl.textContent = s; }

  var msgEl = document.getElementById('sp-messaggio');
  function invia(azione, extra) {
    msgEl.textContent = '';
    return fetch(comandoUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-regia-token': cfg.token },
      body: JSON.stringify(Object.assign({ azione: azione }, extra || {})),
    }).then(function (res) { return res.json(); }).then(function (esito) {
      if (!esito.ok) msgEl.textContent = esito.message;
      return esito.ok;
    }).catch(function () { msgEl.textContent = 'Connessione assente, riprova.'; return false; });
  }

  var narrazioneEl = document.getElementById('sp-narrazione-testo');
  var narrazioneTimer = null;
  var slideMostrata = -1;
  function salvaNarrazione() {
    clearTimeout(narrazioneTimer);
    narrazioneTimer = null;
    return invia('narra', { testo: narrazioneEl.value });
  }
  narrazioneEl.addEventListener('input', function () {
    clearTimeout(narrazioneTimer);
    narrazioneTimer = setTimeout(salvaNarrazione, 500);
  });

  // Prima il testo ancora da salvare: dopo «Avanti» finirebbe sulla slide sbagliata.
  function comanda(azione, extra) {
    if (narrazioneTimer === null) return invia(azione, extra);
    return salvaNarrazione().then(function (ok) { return ok ? invia(azione, extra) : false; });
  }

  document.getElementById('sp-indietro').addEventListener('click', function () { comanda('indietro'); });
  document.getElementById('sp-avanti').addEventListener('click', function () { comanda('avanti'); });

  document.getElementById('sp-chiedi').addEventListener('click', function () { comanda('chiedi-interruzione'); });
  document.getElementById('sp-concludi').addEventListener('click', function () {
    comanda('concludi').then(function (ok) { if (ok) msgEl.textContent = 'Prova conclusa: il resoconto è pronto.'; });
  });

  function scrivi(el, html) { if (el.spHtml !== html) { el.spHtml = html; el.innerHTML = html; } }

  var faseMostrata = '';
  var faseDal = 0;
  var faseMassimo = 0;
  function aggiornaSecondi() {
    var el = document.getElementById('sp-secondi');
    if (el) el.textContent = Math.min(faseMassimo, Math.max(0, Math.round((Date.now() - faseDal) / 1000))) + ' s (massimo ' + faseMassimo + ' s)';
  }
  setInterval(aggiornaSecondi, 1000);

  function renderFase(snap) {
    var el = document.getElementById('sp-fase');
    var f = snap.fase;
    var chiedi = document.getElementById('sp-chiedi');
    chiedi.disabled = !!f || snap.tentata || !snap.modelloDisponibile || snap.conclusa;
    chiedi.textContent = snap.tentata && !f ? 'Il pubblico si è già espresso su questa slide' : 'Chiedi al pubblico';
    // Ridisegnare a ogni evento cancellerebbe la risposta che si sta scrivendo.
    var chiave = f ? JSON.stringify([f.stato, f.interruzione, f.errore]) : '';
    if (chiave === faseMostrata) return;
    faseMostrata = chiave;
    if (!f) { el.hidden = true; el.innerHTML = ''; return; }
    el.hidden = false;
    if (f.stato === 'cercando') {
      el.className = 'sp-fase';
      el.innerHTML = '<p>Il pubblico sta decidendo se interrompere… <span id="sp-secondi"></span></p>' +
        '<div class="sp-azioni-row"><button class="sp-btn" id="sp-annulla" type="button">Annulla</button></div>';
      document.getElementById('sp-annulla').addEventListener('click', function () { comanda('annulla-interruzione'); });
    } else if (f.stato === 'in-attesa-risposta') {
      el.className = 'sp-fase';
      el.innerHTML = '<p class="sp-persona">' + escapeHtml(NOMI[f.interruzione.persona] || f.interruzione.persona) + ' interrompe — slide ' + f.interruzione.slide + '</p>' +
        '<p class="sp-punto">Punto: «' + escapeHtml(f.interruzione.punto) + '»</p>' +
        '<p class="sp-domanda">' + escapeHtml(f.interruzione.domanda) + '</p>' +
        '<div class="sp-risposta"><label for="sp-risposta-testo">La tua risposta (facoltativa)</label>' +
        '<textarea id="sp-risposta-testo" maxlength="${MAX_RISPOSTA_CHARS}" placeholder="Scrivi cosa risponderesti"></textarea></div>' +
        '<div class="sp-azioni-row"><button class="sp-btn sp-primario" id="sp-rispondi" type="button">Rispondi</button>' +
        '<button class="sp-btn" id="sp-salta" type="button">Ho risposto a voce / salta</button></div>';
      document.getElementById('sp-rispondi').addEventListener('click', function () {
        comanda('rispondi', { testo: document.getElementById('sp-risposta-testo').value });
      });
      document.getElementById('sp-salta').addEventListener('click', function () { comanda('salta-interruzione'); });
    } else if (f.stato === 'generando-reazione') {
      el.className = 'sp-fase';
      el.innerHTML = '<p class="sp-persona">' + escapeHtml(NOMI[f.interruzione.persona] || f.interruzione.persona) + ' sta reagendo… <span id="sp-secondi"></span></p>';
    } else if (f.stato === 'errore') {
      el.className = 'sp-fase sp-errore';
      el.innerHTML = '<p class="sp-errore-testo">' + escapeHtml(f.errore) + '</p>' +
        '<div class="sp-azioni-row"><button class="sp-btn" id="sp-chiudi-errore" type="button">Chiudi</button></div>';
      document.getElementById('sp-chiudi-errore').addEventListener('click', function () { comanda('annulla-interruzione'); });
    }
    faseDal = Date.now() - f.secondi * 1000;
    faseMassimo = f.tempoMassimoSecondi;
    aggiornaSecondi();
  }

  function schedaRegistro(v) {
    return '<div class="sp-registro-voce"><p class="sp-meta">Slide ' + v.slide + ' · ' + escapeHtml(NOMI[v.persona] || v.persona) + '</p>' +
      '<p>«' + escapeHtml(v.punto) + '» — ' + escapeHtml(v.domanda) + '</p>' +
      '<p class="sp-meta">Modifica proposta: ' + escapeHtml(v.modifica) + '</p>' +
      '<p class="sp-meta">Risposta: ' + (v.risposta ? escapeHtml(v.risposta) : '(nessuna / a voce)') + '</p>' +
      '<p class="sp-meta">Reazione: ' + escapeHtml(v.reazione) + '</p></div>';
  }

  function renderRegistro(snap) {
    var el = document.getElementById('sp-registro');
    if (snap.registro.length === 0) { scrivi(el, '<p class="sp-registro-vuoto">Nessuna interruzione ancora.</p>'); return; }
    scrivi(el, snap.registro.map(schedaRegistro).join(''));
  }

  function onEvent(snap) {
    document.getElementById('sp-contatore').textContent = (snap.currentIndex + 1) + ' / ' + snap.totalSlides;
    var slideEl = document.getElementById('sp-slide');
    scrivi(slideEl, '<h2>' + escapeHtml(snap.slide.titolo || ('Slide ' + snap.slide.numero)) + '</h2><p>' + escapeHtml(snap.slide.testo || '(nessun testo)') + '</p>');
    if (slideMostrata !== snap.currentIndex || (document.activeElement !== narrazioneEl && narrazioneTimer === null)) {
      narrazioneEl.value = snap.narrazione || '';
    }
    slideMostrata = snap.currentIndex;
    document.getElementById('sp-indietro').disabled = snap.currentIndex === 0 || !!snap.fase;
    document.getElementById('sp-avanti').disabled = snap.currentIndex >= snap.totalSlides - 1 || !!snap.fase;
    document.getElementById('sp-banner').hidden = snap.modelloDisponibile;
    document.getElementById('sp-concludi').hidden = snap.conclusa;
    document.getElementById('sp-concludi').disabled = !!snap.fase;
    document.getElementById('sp-conclusa-testo').hidden = !snap.conclusa;
    var rapportoLink = document.getElementById('sp-rapporto');
    rapportoLink.href = base + '/rapporto.md?token=' + encodeURIComponent(cfg.token);
    renderFase(snap);
    renderRegistro(snap);
  }
  ${sseConnectSnippet('eventsPath', 'onEvent')}
})();
`;
}

export function renderProvaPage(presentationId: string, token: string): string {
  const config = embedJson({ presentationId, token });
  return `<!DOCTYPE html>
<html lang="it">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
<title>differen live! — sala di prova</title>
<link rel="stylesheet" href="/prova/assets/prova.css">
</head>
<body>
<div class="sp-testata">
  <h1>Sala di prova</h1>
  <span class="sp-contatore"><span class="dl-status-dot" id="sp-status-dot" title="connessione..."></span> <span id="sp-contatore">… / …</span></span>
</div>
<div class="sp-banner" id="sp-banner" hidden>Nessun modello configurato per la sala di prova: collegane uno in Impostazioni › Modelli. Puoi comunque scorrere le slide e scrivere ciò che diresti a voce.</div>
<div class="sp-slide" id="sp-slide"></div>
<div class="sp-narrazione">
  <label for="sp-narrazione-testo">Cosa diresti a voce per questa slide? (facoltativo)</label>
  <textarea id="sp-narrazione-testo" maxlength="${MAX_NARRAZIONE_CHARS}" placeholder="Facoltativo: scrivi ciò che diresti ad alta voce"></textarea>
</div>
<div class="sp-nav-row">
  <button class="sp-btn" id="sp-indietro" type="button">⟵ Indietro</button>
  <button class="sp-btn" id="sp-avanti" type="button">Avanti ⟶</button>
</div>
<div class="sp-azioni-row">
  <button class="sp-btn sp-primario" id="sp-chiedi" type="button">Chiedi al pubblico</button>
</div>
<div class="sp-fase" id="sp-fase" hidden></div>
<p class="sp-messaggio" id="sp-messaggio" role="status" aria-live="polite"></p>
<h2>Resoconto finora</h2>
<div class="sp-registro" id="sp-registro"><p class="sp-registro-vuoto">Nessuna interruzione ancora.</p></div>
<div class="sp-piede">
  <button class="sp-btn sp-pericolo" id="sp-concludi" type="button">Concludi la prova</button>
  <span class="sp-conclusa" id="sp-conclusa-testo" hidden>Prova conclusa.</span>
  <a id="sp-rapporto" download="resoconto-sala-di-prova.md">Scarica il resoconto (Markdown)</a>
</div>
<script type="application/json" id="sp-config">${config}</script>
<script src="/prova/assets/prova.js"></script>
</body>
</html>
`;
}

export function renderProvaErrorPage(message: string): string {
  return `<!DOCTYPE html>
<html lang="it">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>differen live! — sala di prova</title>
<link rel="stylesheet" href="/prova/assets/prova.css">
</head>
<body>
<div class="sp-error-page">
  <div class="sp-error">
    <h1>Accesso non consentito</h1>
    <p>${escapeHtml(message)}</p>
  </div>
</div>
</body>
</html>
`;
}

export interface ProvaAsset {
  contentType: string;
  body: string;
}

/** Mappa nome-file -> asset statico, per la route GET /prova/assets/<nome>. */
export function provaAssets(): Record<string, ProvaAsset> {
  return {
    'prova.css': { contentType: 'text/css; charset=utf-8', body: getProvaCss() },
    'prova.js': { contentType: 'text/javascript; charset=utf-8', body: getProvaJs() },
  };
}
