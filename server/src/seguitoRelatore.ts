// «Promessa» e «Decisione» nella vista del relatore: il pezzo di pagina e i
// suoi file, che livePages.ts aggiunge solo se il seguito è attivo.

import { readFileSync } from 'node:fs';

import type { LiveAsset } from './livePages.ts';

const risorsa = (nome: string): string => readFileSync(new URL(`./${nome}`, import.meta.url), 'utf8');

export const SEGUITO_RELATORE_TESTA = '<link rel="stylesheet" href="/live/assets/seguito.css">\n';
export const SEGUITO_RELATORE_SCRIPT = '<script src="/live/assets/seguito.js"></script>\n';
export const SEGUITO_RELATORE_CORPO = `<div class="dl-poll-row dl-seguito-riga">
  <button class="dl-poll-toggle" id="dl-segna-promessa">＋ Promessa</button>
  <button class="dl-poll-toggle" id="dl-segna-decisione">＋ Decisione</button>
  <button class="dl-poll-toggle" id="dl-segnate-toggle">Segnate (0)</button>
</div>
<div class="dl-segnata" id="dl-segnata" hidden>
  <span id="dl-segnata-testo" role="status"></span>
  <button class="dl-azione" id="dl-segnata-scrivi">Scrivi</button>
  <button class="dl-azione" id="dl-segnata-togli">Togli</button>
</div>
<div class="dl-domande-panel" id="dl-segnate-panel" hidden>
  <div class="dl-domande-head"><h1>Promesse e decisioni</h1><button class="dl-azione" id="dl-segnate-chiudi">Torna alle note</button></div>
  <div class="dl-meta">Le vedi solo tu. Si salvano da sole; dopo l’incontro le rivedi e approvi nella pagina «Seguito».</div>
  <div class="dl-avviso" id="dl-segnate-messaggio" role="status"></div>
  <div class="dl-meta" id="dl-segnate-vuoto">Ancora nulla di segnato.</div>
  <div id="dl-segnate-elenco"></div>
</div>
`;

export function seguitoLiveAssets(): Record<string, LiveAsset> {
  return {
    'seguito.css': { contentType: 'text/css; charset=utf-8', body: risorsa('seguitoRelatore.css') },
    'seguito.js': { contentType: 'text/javascript; charset=utf-8', body: risorsa('seguitoRelatore.js') },
  };
}
