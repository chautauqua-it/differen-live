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
// Riuso reale del renderer del client (non solo "stessa logica copiata a
// mano"): `escapeHtml`/`renderInlineMarkdown` sono importati da
// `client/src/renderer/render.ts` (MIT) e il loro CODICE SORGENTE vero
// (`.toString()`, Node preserva il testo della funzione dopo aver tolto i
// tipi — verificato) viene incorporato negli asset JS serviti al browser:
// zero duplicazione manuale, zero bundler. Non tocca l'import/export Hype.

import { escapeHtml, renderInlineMarkdown } from '../../client/src/renderer/render.ts';

/** Incorpora JSON in uno <script type="application/json"> in sicurezza (niente chiusura prematura del tag). */
function embedJson(value: unknown): string {
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

const BASE_CSS = `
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
// Fonti vere delle due funzioni, prese dal modulo client con .toString():
// questo è il riuso effettivo (vedi commento in testa al file).
const SHARED_ESCAPE_HTML_JS = escapeHtml.toString();
const SHARED_RENDER_MARKDOWN_JS = renderInlineMarkdown.toString();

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
      try { ${onEventFnName}(JSON.parse(ev.data)); } catch (e) { /* evento malformato, ignorato */ }
    };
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
  body { display: flex; align-items: center; justify-content: center; overflow: hidden; }
  .dl-screen-slide {
    width: 100%; height: 100vh;
    display: flex; flex-direction: column; justify-content: center;
    padding: 6vh 8vw; gap: 1.2rem;
  }
  .dl-screen-slide h1 { font-size: clamp(2rem, 5vw, 4rem); margin: 0 0 0.3em 0; }
  .dl-screen-slide .dl-text { font-size: clamp(1.2rem, 2.6vw, 2.2rem); line-height: 1.4; color: var(--fg); }
  .dl-screen-slide .dl-text p { margin: 0 0 0.6em 0; }
  .dl-counter { position: fixed; bottom: 1rem; right: 1.2rem; font-size: 1rem; color: var(--muted); }
  .dl-poll-overlay {
    position: fixed; inset: 0; background: var(--bg);
    display: none; flex-direction: row; align-items: center; justify-content: center;
    gap: 6vw; padding: 4vw;
  }
  .dl-poll-overlay.dl-visible { display: flex; }
  .dl-poll-question { font-size: clamp(1.6rem, 3.4vw, 3rem); max-width: 40vw; }
  .dl-poll-qr {
    background: #fff; padding: 1rem; border-radius: 0.8rem; flex-shrink: 0;
    display: flex; align-items: center; justify-content: center;
    width: calc(min(34vw, 340px) + 2rem); height: calc(min(34vw, 340px) + 2rem);
  }
  .dl-poll-qr img { display: block; width: 100%; height: 100%; }
  .dl-poll-results { width: min(40vw, 520px); display: flex; flex-direction: column; gap: 0.8rem; }
  .dl-bar-row { display: flex; flex-direction: column; gap: 0.3rem; }
  .dl-bar-label { display: flex; justify-content: space-between; font-size: 1.1rem; }
  .dl-bar-track { background: var(--panel); border-radius: 0.4rem; overflow: hidden; height: 1.4rem; }
  .dl-bar-fill { background: var(--accent); height: 100%; width: 0%; transition: width 0.4s ease; }
  .dl-poll-closed-note { color: var(--muted); font-size: 1rem; margin-top: 0.4rem; }
  .dl-waiting { font-size: 1.4rem; color: var(--muted); }
`;
}

export function getScreenJs(): string {
  return `(function () {
  ${SHARED_ESCAPE_HTML_JS}
  ${SHARED_RENDER_MARKDOWN_JS}
  ${readConfigJs()}
  var eventsPath = '/live/' + encodeURIComponent(cfg.presentationId) + '/eventi';
  var qrPath = '/live/' + encodeURIComponent(cfg.presentationId) + '/qr-voto.svg';

  var statusDotEl = document.getElementById('dl-status-dot');
  var statusTextEl = document.getElementById('dl-status-text');
  function setStatus(s) {
    if (statusDotEl) statusDotEl.dataset.state = s;
    if (statusTextEl) statusTextEl.textContent = s;
  }

  function onEvent(snapshot) {
    var slideEl = document.getElementById('dl-slide');
    var counterEl = document.getElementById('dl-counter');
    var titleHtml = snapshot.slide.title ? '<h1>' + escapeHtml(snapshot.slide.title) + '</h1>' : '';
    var textHtml = renderInlineMarkdown(snapshot.slide.text || '');
    slideEl.innerHTML = titleHtml + '<div class="dl-text">' + textHtml + '</div>';
    counterEl.textContent = (snapshot.currentIndex + 1) + ' / ' + snapshot.totalSlides;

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
        '<div class="dl-bar-track"><div class="dl-bar-fill" style="width:' + pct + '%"></div></div>' +
      '</div>';
    }).join('');
    if (!poll.open) rows += '<div class="dl-poll-closed-note">Sondaggio chiuso — risultati finali.</div>';
    resultsEl.innerHTML = rows;
  }
  ${sseConnectSnippet('eventsPath', 'onEvent')}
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
<link rel="stylesheet" href="/live/assets/schermo.css">
</head>
<body>
${STATUS_BADGE_HTML}
<div class="dl-screen-slide" id="dl-slide"><p class="dl-waiting">In attesa della presentazione…</p></div>
<div class="dl-counter" id="dl-counter"></div>
<div class="dl-poll-overlay" id="dl-poll-overlay">
  <div class="dl-poll-question" id="dl-poll-question"></div>
  <div class="dl-poll-qr" id="dl-poll-qr"><img id="dl-poll-qr-img" alt="QR per votare"></div>
  <div class="dl-poll-results" id="dl-poll-results"></div>
</div>
<script type="application/json" id="dl-config">${config}</script>
<script src="/live/assets/schermo.js"></script>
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
    flex: 1; background: var(--panel); border-radius: 0.6rem; padding: 0.6rem 0.8rem;
    font-size: 0.85rem; overflow: hidden; max-height: 14vh;
  }
  .dl-mini-slide .dl-mini-label { color: var(--muted); font-size: 0.7rem; text-transform: uppercase; letter-spacing: 0.04em; }
  .dl-mini-slide h2 { font-size: 0.95rem; margin: 0.2em 0; }
  .dl-notes {
    flex: 1; background: var(--panel); border-radius: 0.6rem; padding: 1rem;
    font-size: clamp(1.3rem, 5vw, 1.8rem); line-height: 1.45; overflow-y: auto;
  }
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
  document.addEventListener('touchstart', function (e) { touchStartX = e.touches[0].clientX; }, { passive: true });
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

  function renderMini(el, slide, label) {
    if (!slide) { el.innerHTML = '<div class="dl-mini-label">' + label + '</div>'; return; }
    var title = slide.title ? '<h2>' + escapeHtml(slide.title) + '</h2>' : '';
    el.innerHTML = '<div class="dl-mini-label">' + label + '</div>' + title + '<div>' + escapeHtml((slide.text || '').slice(0, 140)) + '</div>';
  }

  function renderPollLive(poll) {
    var el = document.getElementById('dl-poll-live-results');
    if (!poll) { el.innerHTML = ''; return; }
    var total = poll.totalVotes || 0;
    el.innerHTML = '<strong>' + escapeHtml(poll.question) + '</strong> (' + (poll.open ? 'aperto' : 'chiuso') + ')' +
      poll.options.map(function (opt, i) {
        var votes = poll.votes[i] || 0;
        var pct = total > 0 ? Math.round((votes / total) * 100) : 0;
        return '<div class="dl-bar-row"><span>' + escapeHtml(opt) + ': ' + votes + ' (' + pct + '%)</span>' +
          '<div class="dl-bar-track"><div class="dl-bar-fill" style="width:' + pct + '%"></div></div></div>';
      }).join('');
  }

  function onEvent(snap) {
    renderMini(document.getElementById('dl-current'), snap.slide, 'In corso (' + (snap.currentIndex + 1) + '/' + snap.totalSlides + ')');
    renderMini(document.getElementById('dl-next'), snap.next, 'Successiva');
    var notesEl = document.getElementById('dl-notes');
    if (snap.notes && snap.notes.length > 0) {
      notesEl.innerHTML = snap.notes.map(function (n) { return '<p>' + escapeHtml(n) + '</p>'; }).join('');
    } else {
      notesEl.innerHTML = '<span class="dl-note-empty">Nessuna nota per questa slide.</span>';
    }
    baseElapsed = snap.elapsedSeconds || 0;
    receivedAt = Date.now();
    renderPollLive(snap.poll);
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

export function renderPresenterPage(presentationId: string, regiaToken: string): string {
  const config = embedJson({ presentationId, regiaToken });
  return `<!DOCTYPE html>
<html lang="it">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, maximum-scale=1">
<title>differen live! — relatore</title>
<link rel="stylesheet" href="/live/assets/relatore.css">
</head>
<body>
<div class="dl-top-row">
  <div class="dl-mini-slide" id="dl-current"><div class="dl-mini-label">In corso</div></div>
  <div class="dl-mini-slide" id="dl-next"><div class="dl-mini-label">Successiva</div></div>
</div>
<div class="dl-timer-row">
  <span class="dl-status-dot" id="dl-status-dot" title="connessione..."></span>
  <span class="dl-timer" id="dl-timer">00:00</span>
</div>
<div class="dl-notes" id="dl-notes"><span class="dl-note-empty">Nessuna nota per questa slide.</span></div>
<div class="dl-nav-row">
  <button class="dl-nav-btn" id="dl-prev">⟵ Indietro</button>
  <button class="dl-nav-btn" id="dl-next-btn">Avanti ⟶</button>
</div>
<div class="dl-poll-row">
  <button class="dl-poll-toggle" id="dl-poll-toggle">Sondaggio</button>
</div>
<div class="dl-poll-panel" id="dl-poll-panel">
  <input type="text" id="dl-poll-domanda" placeholder="Domanda del sondaggio">
  <input type="text" id="dl-poll-opzioni" placeholder="Opzioni separate da virgola">
  <button id="dl-poll-apri">Apri sondaggio</button>
  <button id="dl-poll-chiudi">Chiudi sondaggio</button>
  <div id="dl-poll-live-results"></div>
</div>
<script type="application/json" id="dl-config">${config}</script>
<script src="/live/assets/relatore.js"></script>
</body>
</html>
`;
}

// --- Pagina di voto ------------------------------------------------------

export function getVotaCss(): string {
  return `${BASE_CSS}
  body { display: flex; flex-direction: column; min-height: 100vh; padding: 1.2rem; align-items: stretch; justify-content: center; }
  #dl-vote-area { display: flex; flex-direction: column; gap: 1.6rem; width: 100%; }
  .dl-vote-question { font-size: clamp(1.4rem, 6vw, 2rem); text-align: center; margin: 0; }
  .dl-vote-options { display: flex; flex-direction: column; gap: 0.8rem; }
  .dl-vote-btn {
    padding: 1.3rem; font-size: 1.2rem; border-radius: 0.8rem; border: 2px solid var(--accent-dark);
    background: var(--panel); color: var(--fg); text-align: left;
  }
  .dl-vote-btn:active { background: var(--accent-dark); }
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

  function pollKey(poll) { return poll.question + '|' + poll.options.join(','); }

  function renderResults(poll, note) {
    var total = poll.totalVotes || 0;
    var bars = poll.options.map(function (opt, i) {
      var votes = poll.votes[i] || 0;
      var pct = total > 0 ? Math.round((votes / total) * 100) : 0;
      return '<div class="dl-bar-row">' +
        '<div class="dl-bar-label"><span>' + escapeHtml(opt) + '</span><span>' + votes + ' (' + pct + '%)</span></div>' +
        '<div class="dl-bar-track"><div class="dl-bar-fill" style="width:' + pct + '%"></div></div>' +
      '</div>';
    }).join('');
    area.innerHTML = '<p class="dl-vote-question">' + escapeHtml(poll.question) + '</p>' +
      (note ? '<p class="dl-vote-confirm">' + note + '</p>' : '') + bars;
  }

  function renderBallot(poll) {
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
          area.innerHTML = '<p class="dl-waiting">Connessione assente, riprova.</p>';
        });
      });
    });
  }

  function onEvent(snapshot) {
    var poll = snapshot.poll;
    if (!poll) { area.innerHTML = '<p class="dl-waiting">In attesa del sondaggio…</p>'; return; }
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
<title>differen live! — vota</title>
<link rel="stylesheet" href="/live/assets/vota.css">
</head>
<body>
${STATUS_BADGE_HTML}
<div id="dl-vote-area"><p class="dl-waiting">In attesa del sondaggio…</p></div>
<script type="application/json" id="dl-config">${config}</script>
<script src="/live/assets/vota.js"></script>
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
    'schermo.css': { contentType: 'text/css; charset=utf-8', body: getScreenCss() },
    'schermo.js': { contentType: 'text/javascript; charset=utf-8', body: getScreenJs() },
    'relatore.css': { contentType: 'text/css; charset=utf-8', body: getRelatoreCss() },
    'relatore.js': { contentType: 'text/javascript; charset=utf-8', body: getRelatoreJs() },
    'vota.css': { contentType: 'text/css; charset=utf-8', body: getVotaCss() },
    'vota.js': { contentType: 'text/javascript; charset=utf-8', body: getVotaJs() },
  };
}
