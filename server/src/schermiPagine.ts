// Pagine e pezzi di pagina degli schermi abbinati (vedi schermiApi.ts). CSS e
// JS stanno nei file accanto: qui solo l'HTML, mai dati della sala o segreti.

import { readFileSync } from 'node:fs';

import { getScreenCss } from './livePages.ts';
import { LUNGHEZZA_CODICE, MAX_MINUTI_TIMER } from './schermi.ts';
import { MANO_SCRIPT, MANO_TESTA } from './manoPagine.ts';
import { SENZA_SCHERMO_SCRIPT, SENZA_SCHERMO_TESTA } from './senzaSlidePagine.ts';
import {
  SPECCHIO_REGIA_CORPO, SPECCHIO_REGIA_PULSANTE, SPECCHIO_REGIA_SCRIPT, SPECCHIO_REGIA_TESTA, SPECCHIO_SCHERMO_CORPO, SPECCHIO_SCHERMO_SCRIPT, SPECCHIO_SCHERMO_TESTA,
} from './specchioPagine.ts';

/** I browser dei televisori meno recenti non conoscono `inset`: senza queste righe il palco non avrebbe misura. */
function senzaInset(css: string): string {
  return css.replace(/\binset:\s*([^;}]+)/g, (_, valori: string) => {
    const [su, destra = su, giu = su, sinistra = destra] = valori.trim().split(/\s+/);
    return `top: ${su}; right: ${destra}; bottom: ${giu}; left: ${sinistra}`;
  });
}

/** Il palco e i riquadri dello schermo pubblico, in un file solo. */
export function palcoPerSchermi(): string {
  return senzaInset(readFileSync(new URL('../../client/src/viewer/palco.css', import.meta.url), 'utf8') + getScreenCss());
}

export function renderSchermoPage(): string {
  return `<!DOCTYPE html>
<html lang="it">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>differen live! — collega questo schermo</title>
<link rel="stylesheet" href="/schermo/assets/palco.css">
${MANO_TESTA}${SENZA_SCHERMO_TESTA}<link rel="stylesheet" href="/schermo/assets/schermo.css">
${SPECCHIO_SCHERMO_TESTA}</head>
<body>
<div class="dl-screen-slide" id="sc-palco"></div>
<div class="dl-domande-qr" id="sc-domande" hidden><span>Hai una domanda? <br>Scrivila dal telefono</span><img id="sc-domande-img" alt="QR per fare domande e votare"></div>
<div class="dl-poll-overlay" id="sc-voto">
  <div class="dl-poll-question" id="sc-voto-domanda"></div>
  <div class="dl-poll-qr" id="sc-voto-qr"><img id="sc-voto-img" alt="QR per votare"></div>
  <div class="dl-poll-results" id="sc-voto-esiti"></div>
</div>
<div class="sc-strato sc-immagine" id="sc-immagine" hidden></div>
<div class="sc-strato sc-qr" id="sc-qr" hidden>
  <p class="sc-qr-titolo">Vota e fai domande dal telefono</p>
  <div class="sc-qr-riquadro" id="sc-qr-riquadro"></div>
  <p class="sc-qr-indirizzo" id="sc-qr-indirizzo"></p>
</div>
<div class="sc-strato sc-timer" id="sc-timer" hidden></div>
<div class="sc-strato sc-nero" id="sc-nero" hidden></div>
${SPECCHIO_SCHERMO_CORPO}<main class="sc-strato sc-attesa" id="sc-attesa">
  <div class="sc-attesa-testo">
    <p class="sc-marca">differen live!</p>
    <p class="sc-codice" id="sc-codice" aria-label="Codice dello schermo">··· ···</p>
    <p class="sc-istruzione" id="sc-istruzione">Nella regia tocca «Schermi» e scrivi questo codice, oppure inquadra il QR.</p>
    <p class="sc-parola-attesa">Questo schermo si chiama <strong id="sc-nome">…</strong></p>
    <button class="sc-intero" id="sc-intero" autofocus>Schermo intero</button>
    <p class="sc-nota" id="sc-nota"></p>
  </div>
  <div class="sc-attesa-qr" id="sc-attesa-qr"></div>
</main>
<div class="sc-parola" id="sc-parola" hidden><span>Schermo collegato</span><strong id="sc-parola-testo"></strong></div>
<script src="/live/assets/palco.js"></script>
${SENZA_SCHERMO_SCRIPT}${MANO_SCRIPT}${SPECCHIO_SCHERMO_SCRIPT}<script src="/schermo/assets/schermo.js"></script>
</body>
</html>
`;
}

const CAMPO_CODICE = `maxlength="${LUNGHEZZA_CODICE + 3}" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" enterkeyhint="go"`;

/** Dove porta il QR: serve un telefono che abbia già aperto la regia, altrimenti non può fare nulla. */
export function renderCollegaPage(): string {
  return `<!DOCTYPE html>
<html lang="it">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>differen live! — collega uno schermo</title>
<link rel="stylesheet" href="/live/assets/relatore.css">
<link rel="stylesheet" href="/schermo/assets/regia.css">
</head>
<body class="sc-collega">
<h1>Collega uno schermo</h1>
<p class="dl-avviso" id="sc-messaggio" role="status"></p>
<form id="sc-form" hidden>
  <p>Sarà collegato alla tua sala <strong id="sc-sala"></strong>. Il codice è lo stesso che leggi sullo schermo?</p>
  <input id="sc-codice" class="sc-campo-codice" aria-label="Codice dello schermo" ${CAMPO_CODICE}>
  <button class="dl-azione dl-primaria" type="submit">Sì, collega</button>
</form>
<div id="sc-fatto" class="dl-scheda" hidden>
  <p>Collegato. Sullo schermo ora c’è scritto</p>
  <p class="sc-parola-grande" id="sc-parola"></p>
  <p class="dl-meta">Se è un’altra parola, dalla regia tocca «Schermi» e scollegalo. Ora puoi chiudere questa pagina e tornare alla regia.</p>
</div>
<script src="/schermo/assets/collega.js"></script>
</body>
</html>
`;
}

// --- Dentro la vista del relatore (livePages.ts) -------------------------

export const SCHERMI_REGIA_TESTA = '<link rel="stylesheet" href="/schermo/assets/regia.css">\n' + SPECCHIO_REGIA_TESTA;
export const SCHERMI_REGIA_SCRIPT = SPECCHIO_REGIA_SCRIPT + '<script src="/schermo/assets/regia.js"></script>\n';
export const SCHERMI_REGIA_PULSANTE = '<button class="sc-apri" id="sc-apri" aria-keyshortcuts="s">Schermi</button>' + SPECCHIO_REGIA_PULSANTE;
export const SCHERMI_REGIA_CORPO = `${SPECCHIO_REGIA_CORPO}<div class="dl-domande-panel sc-pannello" id="sc-pannello" role="dialog" aria-label="Schermi" tabindex="-1" hidden>
  <div class="dl-domande-head"><h1>Schermi</h1><button class="dl-azione" id="sc-chiudi">Torna alle note</button></div>
  <div class="dl-avviso" id="sc-messaggio" role="status"></div>
  <div class="dl-scheda sc-conferma" id="sc-conferma" hidden>
    <p>Collegato. Sullo schermo ora c’è scritto</p>
    <p class="sc-parola-grande" id="sc-conferma-parola"></p>
    <div class="dl-azioni"><button class="dl-azione dl-primaria" id="sc-conferma-si">Sì, è lui</button><button class="dl-azione" id="sc-conferma-no">No, scollega</button></div>
  </div>
  <form class="sc-abbina" id="sc-abbina">
    <label for="sc-codice">Sullo schermo della sala apri <strong id="sc-indirizzo"></strong> e scrivi qui il codice, oppure inquadra il suo QR con la fotocamera.</label>
    <div class="dl-nuova"><input id="sc-codice" class="sc-campo-codice" placeholder="KTR WXM" ${CAMPO_CODICE}><button class="dl-azione dl-primaria" type="submit">Collega</button></div>
  </form>
  <div id="sc-regia" hidden>
    <h2>Quale schermo comandi</h2>
    <div id="sc-elenco" role="radiogroup" aria-label="Schermi collegati"></div>
    <div id="sc-uno" class="sc-uno">
      <form class="dl-nuova" id="sc-rinomina"><input id="sc-nome" aria-label="Nome dello schermo"><button class="dl-azione" type="submit">Rinomina</button></form>
      <div class="dl-azioni"><button class="dl-azione" id="sc-riconosci">Mostra la parola</button><button class="dl-azione sc-pericolo" id="sc-scollega">Scollega</button></div>
    </div>
    <div class="sc-comandi" id="sc-comandi">
      <p class="dl-meta" id="sc-destinazione"></p>
      <div class="sc-griglia">
        <button class="dl-azione" data-modo="segui" aria-keyshortcuts="f">Segui le slide</button>
        <button class="dl-azione" data-modo="nero" aria-keyshortcuts="n">Nero</button>
        <button class="dl-azione" data-modo="blocca" aria-keyshortcuts="b">Blocca</button>
        <button class="dl-azione" data-modo="qr" aria-keyshortcuts="q">QR voto</button>
        <button class="dl-azione" data-scegli="slide" aria-expanded="false">Una slide…</button>
        <button class="dl-azione" data-scegli="immagine" aria-expanded="false">Immagine…</button>
        <button class="dl-azione" data-scegli="timer" aria-expanded="false">Timer…</button>
      </div>
      <div class="sc-scelta" id="sc-scelta-slide" hidden></div>
      <div class="sc-scelta sc-scelta-immagini" id="sc-scelta-immagine" hidden></div>
      <form class="sc-scelta" id="sc-scelta-timer" hidden>
        <div class="dl-azioni"><button type="button" class="dl-azione" data-minuti="5">5 min</button><button type="button" class="dl-azione" data-minuti="10">10 min</button><button type="button" class="dl-azione" data-minuti="15">15 min</button></div>
        <div class="dl-nuova"><input type="number" id="sc-minuti" min="1" max="${MAX_MINUTI_TIMER}" inputmode="numeric" placeholder="Altri minuti" aria-label="Minuti"><button class="dl-azione" type="submit">Avvia</button></div>
      </form>
    </div>
    <p class="dl-meta sc-tasti">Da tastiera: S apre e chiude; 0 tutti, 1–9 uno schermo; F segui, N nero, B blocca, Q QR. Le frecce cambiano slide.</p>
  </div>
</div>
`;
