// I pezzi di pagina degli incontri senza slide: ciò che va sullo schermo di
// sala (anche abbinato con un codice) e i comandi nella vista del relatore.

import { readFileSync } from 'node:fs';

import type { LiveAsset } from './livePages.ts';
import { MAX_OPTION_LENGTH, MAX_QUESTION_LENGTH } from './security.ts';
import { MAX_MESSAGGIO } from './senzaSlideSala.ts';

const risorsa = (nome: string): string => readFileSync(new URL(`./${nome}`, import.meta.url), 'utf8');
const JS = 'text/javascript; charset=utf-8';
const CSS = 'text/css; charset=utf-8';

export function senzaSlideAssets(): Record<string, LiveAsset> {
  return {
    'senza-schermo.js': { contentType: JS, body: risorsa('senzaSlideSchermo.js') },
    'senza-schermo.css': { contentType: CSS, body: risorsa('senzaSlideSchermo.css') },
    'senza-regia.js': { contentType: JS, body: risorsa('senzaSlideRegia.js') },
    'senza-regia.css': { contentType: CSS, body: risorsa('senzaSlideRegia.css') },
  };
}

// --- Schermo di sala -------------------------------------------------------

export const SENZA_SCHERMO_TESTA = '<link rel="stylesheet" href="/live/assets/senza-schermo.css">\n';
export const SENZA_SCHERMO_SCRIPT = '<script src="/live/assets/senza-schermo.js"></script>\n';

// --- Vista del relatore ----------------------------------------------------

export const SENZA_REGIA_TESTA = '<link rel="stylesheet" href="/live/assets/senza-regia.css">\n';
export const SENZA_REGIA_SCRIPT = '<script src="/live/assets/senza-regia.js"></script>\n';

/** Sopra gli appunti: che cosa vede la sala, in questo momento. */
export const SENZA_REGIA_ONDA = `<div class="sz-onda" id="sz-onda" role="status">
  <i></i><div class="sz-onda-testo"><small id="sz-onda-che">Sullo schermo</small><span id="sz-onda-cosa">…</span></div>
  <button class="dl-azione" id="sz-togli" hidden>Togli</button>
</div>
<div class="dl-avviso sz-avviso" id="sz-avviso" role="alert" hidden></div>
<div class="sz-punto" id="sz-punto"></div>
`;

/** Sotto gli appunti: il punto che segue. */
export const SENZA_REGIA_POI = '<div class="sz-poi" id="sz-poi"></div>\n';

const opzione = (n: number): string =>
  `<input type="text" class="sz-opzione" maxlength="${MAX_OPTION_LENGTH}" placeholder="Opzione ${n}${n > 2 ? ' (facoltativa)' : ''}" aria-label="Opzione ${n}"${n > 2 ? '' : ' required'}>`;

/** I comandi per il pubblico. Il pulsante «Domande» è quello comune: relatore.js ci scrive quante ce ne sono. */
export const SENZA_REGIA_COMANDI = `<div class="sz-comandi">
  <button class="sz-comando" id="sz-sondaggio" aria-pressed="false">Sondaggio</button>
  <button class="sz-comando dl-poll-toggle" id="dl-domande-toggle" aria-pressed="false">Domande</button>
  <button class="sz-comando" id="sz-messaggio" aria-pressed="false">Messaggio</button>
  <button class="sz-comando" id="sz-titolo" aria-pressed="false">Titolo e QR</button>
  <button class="sz-comando" id="sz-nero" aria-pressed="false">Nero</button>
</div>
`;

export const SENZA_REGIA_PANNELLI = `<div class="dl-domande-panel sz-pannello" id="sz-pannello-sondaggio" role="dialog" aria-label="Sondaggio" tabindex="-1" hidden>
  <div class="dl-domande-head"><h1>Sondaggio</h1><button class="dl-azione" data-chiudi>Torna agli appunti</button></div>
  <div class="dl-avviso" data-avviso role="alert"></div>
  <div class="dl-scheda" id="sz-attuale" hidden></div>
  <div id="sz-preparati"></div>
  <form id="sz-nuovo">
    <h2>Scrivine uno adesso</h2>
    <input type="text" id="sz-domanda" maxlength="${MAX_QUESTION_LENGTH}" placeholder="La domanda" aria-label="La domanda" required>
    ${[1, 2, 3, 4].map(opzione).join('\n    ')}
    <button class="dl-azione dl-primaria" type="submit">Lancia il sondaggio</button>
  </form>
</div>
<div class="dl-domande-panel sz-pannello" id="sz-pannello-messaggio" role="dialog" aria-label="Messaggio" tabindex="-1" hidden>
  <div class="dl-domande-head"><h1>Messaggio</h1><button class="dl-azione" data-chiudi>Torna agli appunti</button></div>
  <div class="dl-avviso" data-avviso role="alert"></div>
  <form id="sz-scrivi">
    <textarea id="sz-testo" maxlength="${MAX_MESSAGGIO}" rows="4" placeholder="Per esempio: pausa, riprendiamo alle 11" aria-label="Messaggio per lo schermo" required></textarea>
    <p class="dl-meta" id="sz-conta"></p>
    <button class="dl-azione dl-primaria" type="submit">Mostra sullo schermo</button>
    <button class="dl-azione" type="button" id="sz-messaggio-togli" hidden>Togli dallo schermo</button>
  </form>
</div>
`;
