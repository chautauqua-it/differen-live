// Pagina «vista lenti»: sola lettura, alto contrasto su nero puro, pensata
// per un piccolo display (576x288, 600x600) ma funziona in qualunque
// browser. Niente qui arriva da dati della sala: solo markup fisso, CSS e
// JS (/lenti/assets/*). Il contenuto vero arriva via SSE dopo la verifica
// del token (lenti.ts).

export function renderLentiPage(): string {
  return `<!DOCTYPE html>
<html lang="it">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>differen live! — vista lenti</title>
<link rel="stylesheet" href="/lenti/assets/lenti.css">
</head>
<body>
<main id="ln-vista">
  <p id="ln-tempo" aria-label="Tempo trascorso">0:00</p>
  <div id="ln-corrente" role="status" aria-live="polite"></div>
  <p id="ln-prossimo"></p>
  <p id="ln-messaggio" role="alert" hidden></p>
</main>
<script src="/lenti/assets/lenti.js"></script>
</body>
</html>
`;
}

export function renderLentiErrorPage(message: string): string {
  return `<!DOCTYPE html>
<html lang="it">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>differen live! — vista lenti</title>
<link rel="stylesheet" href="/lenti/assets/lenti.css">
</head>
<body>
<main id="ln-vista"><p id="ln-messaggio" role="alert">${message}</p></main>
</body>
</html>
`;
}

export const LENTI_CSS = `
:root { color-scheme: dark; }
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; background: #000; color: #fff; height: 100%; }
#ln-vista {
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: center;
  gap: 0.6em;
  padding: 0.6em 0.8em;
  font-family: system-ui, -apple-system, sans-serif;
  text-align: center;
}
#ln-tempo { font-size: 1.1rem; font-weight: 600; margin: 0; opacity: 0.85; letter-spacing: 0.04em; }
#ln-corrente {
  font-size: clamp(1.1rem, 6vw, 2.2rem);
  font-weight: 700;
  line-height: 1.25;
  margin: 0;
  max-width: 100%;
}
#ln-corrente p { margin: 0 0 0.35em; }
#ln-corrente p:last-child { margin-bottom: 0; }
#ln-prossimo { font-size: 0.95rem; margin: 0; opacity: 0.6; font-style: italic; }
#ln-messaggio { font-size: 1.1rem; font-weight: 600; color: #ff6b6b; margin: 0; }
#ln-messaggio[hidden] { display: none; }
`;

// --- Dentro la vista del relatore (livePages.ts) -------------------------

export const LENTI_REGIA_PULSANTE = '<button class="sc-apri" id="ln-apri" aria-keyshortcuts="l">Vista lenti</button>';

export const LENTI_REGIA_CORPO = `<div class="dl-domande-panel" id="ln-pannello" role="dialog" aria-label="Vista lenti" tabindex="-1" hidden>
  <div class="dl-domande-head"><h1>Vista lenti</h1><button class="dl-azione" id="ln-chiudi">Torna alle note</button></div>
  <div class="dl-avviso" id="ln-messaggio" role="status"></div>
  <p class="dl-meta">Un link di sola lettura per chi segue gli appunti/le note dagli occhiali: mai le slide, mai le domande. Si revoca qui, scade da solo con la sala.</p>
  <form class="dl-nuova" id="ln-nuova">
    <label><input type="checkbox" id="ln-frecce"> Permetti avanti/indietro da quel link</label>
    <button class="dl-azione dl-primaria" type="submit">Crea link lenti</button>
  </form>
  <div id="ln-elenco"></div>
</div>
`;

export const LENTI_REGIA_SCRIPT = '<script src="/lenti/assets/regia.js"></script>\n';

export const LENTI_REGIA_JS = `
(() => {
  const apri = document.getElementById('ln-apri');
  const pannello = document.getElementById('ln-pannello');
  const chiudi = document.getElementById('ln-chiudi');
  const messaggio = document.getElementById('ln-messaggio');
  const form = document.getElementById('ln-nuova');
  const frecce = document.getElementById('ln-frecce');
  const elenco = document.getElementById('ln-elenco');
  if (!apri) return;
  const cfg = JSON.parse(document.getElementById('dl-config').textContent);

  async function chiama(metodo, corpo) {
    const risposta = await fetch('/live/' + encodeURIComponent(cfg.presentationId) + '/lenti', {
      method: metodo, headers: { 'content-type': 'application/json', 'x-regia-token': cfg.regiaToken },
      body: corpo ? JSON.stringify(corpo) : undefined,
    });
    return risposta.json();
  }

  function disegna(lenti) {
    elenco.innerHTML = '';
    (lenti || []).forEach((l) => {
      const riga = document.createElement('div');
      riga.className = 'sc-uno';
      const link = document.createElement('a');
      link.href = l.url; link.textContent = l.url; link.target = '_blank'; link.rel = 'noopener';
      riga.appendChild(link);
      const nota = document.createElement('span');
      nota.className = 'dl-meta';
      nota.textContent = l.frecce ? ' (con avanti/indietro)' : ' (sola lettura)';
      riga.appendChild(nota);
      const bottone = document.createElement('button');
      bottone.className = 'dl-azione sc-pericolo';
      bottone.textContent = 'Revoca';
      bottone.onclick = async () => { await chiama('POST', { azione: 'revoca', id: l.id }); aggiorna(); };
      riga.appendChild(bottone);
      elenco.appendChild(riga);
    });
  }

  async function aggiorna() {
    const stato = await chiama('GET');
    disegna(stato.lenti);
  }

  apri.addEventListener('click', () => { pannello.hidden = false; pannello.focus(); aggiorna(); });
  chiudi.addEventListener('click', () => { pannello.hidden = true; });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const esito = await chiama('POST', { azione: 'crea', frecce: frecce.checked });
    messaggio.textContent = esito.ok ? '' : (esito.message || 'non riuscito');
    disegna(esito.lenti);
  });
})();
`;

export const LENTI_JS = `
(() => {
  const tempo = document.getElementById('ln-tempo');
  const corrente = document.getElementById('ln-corrente');
  const prossimo = document.getElementById('ln-prossimo');
  const messaggio = document.getElementById('ln-messaggio');
  const token = location.pathname.split('/')[2] || '';
  let frecce = false;
  let fonte;

  function fmt(s) {
    const m = Math.floor(s / 60);
    const r = s % 60;
    return m + ':' + String(r).padStart(2, '0');
  }

  function mostraErrore(testo) {
    document.getElementById('ln-vista').querySelectorAll('p, div').forEach((el) => { if (el !== messaggio) el.hidden = true; });
    messaggio.textContent = testo;
    messaggio.hidden = false;
  }

  function applica(stato) {
    if (stato.fine) { mostraErrore('Questo link non è più valido: chiedi a chi presenta.'); if (fonte) fonte.close(); return; }
    frecce = !!stato.frecce;
    tempo.textContent = fmt(stato.tempoSecondi || 0);
    corrente.innerHTML = '';
    (stato.corrente || []).forEach((riga) => {
      const p = document.createElement('p');
      p.textContent = riga;
      corrente.appendChild(p);
    });
    prossimo.textContent = stato.prossimo ? 'Poi: ' + stato.prossimo : '';
  }

  function connetti() {
    fonte = new EventSource('/lenti/' + encodeURIComponent(token) + '/eventi');
    fonte.onmessage = (ev) => { try { applica(JSON.parse(ev.data)); } catch { /* ignora */ } };
    fonte.onerror = () => { /* EventSource si riconnette da solo */ };
  }
  connetti();

  function comando(azione) {
    if (!frecce) return;
    fetch('/lenti/' + encodeURIComponent(token) + '/comando', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ azione }),
    }).catch(() => {});
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') comando('avanti');
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') comando('indietro');
  });
})();
`;
