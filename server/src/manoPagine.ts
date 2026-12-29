// Gli strumenti in mano a chi presenta: barra, griglia e barra comandi.
// Solo presentazioni con slide; senza slide lo schermo ha già i suoi comandi.

import { readFileSync } from 'node:fs';

const icona = (d: string): string => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;

/** In tre gruppi, secondo dove si è: sempre, solo sul computer, solo a tutto schermo sul telefono. */
const STRUMENTI: [string, string, string, string][] = [
  ['laser', 'Laser', 'sempre', '<circle cx="8" cy="16" r="3.4" fill="currentColor"/><path d="M12 12 21 3"/>'],
  ['penna', 'Penna', 'sempre', '<path d="m4 20 1.4-5L16.6 3.8l3.6 3.6L9 18.6z"/>'],
  ['evidenziatore', 'Evidenzia', 'ampio', '<path d="m9 13 7-9 5 4-7 9zM9 13l-3 4 3 2.4 5-2.4M4 21h9"/>'],
  ['luce', 'Faro', 'ampio', '<circle cx="12" cy="12" r="4.5"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3M5 5l2 2M17 17l2 2M19 5l-2 2M7 17l-2 2"/>'],
  ['lente', 'Lente', 'ampio', '<circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 5.5 5.5M10.5 8v5M8 10.5h5"/>'],
  ['nero', 'Nero', 'riposo', '<rect x="3" y="5" width="18" height="13" rx="2" fill="currentColor"/>'],
  ['griglia', 'Slide', 'computer', '<path d="M4 5h7v5H4zM13 5h7v5h-7zM4 13h7v5H4zM13 13h7v5h-7z"/>'],
  ['comandi', 'Comandi', 'riposo', '<path d="m5 7 5 5-5 5M12 17h7"/>'],
  ['annulla', 'Annulla', 'grande', '<path d="M9 5 4 10l5 5M4 10h10a5 5 0 0 1 0 10h-3"/>'],
  ['pulisci', 'Pulisci', 'grande', '<path d="M5 7h14M10 7V4h4v3M7 7l1 13h8l1-13"/>'],
  ['posa', 'Chiudi', 'grande', '<path d="m5 5 14 14M19 5 5 19"/>'],
];

const risorsa = (nome: string): string => readFileSync(new URL(`./${nome}`, import.meta.url), 'utf8');
const viewer = (nome: string): string => readFileSync(new URL(`../../client/src/viewer/${nome}`, import.meta.url), 'utf8');

export const MANO_TESTA = '<link rel="stylesheet" href="/live/assets/mano.css">\n';
export const MANO_SCRIPT = '<script src="/live/assets/mano.js"></script>\n';
export const MANO_REGIA_TESTA = `${MANO_TESTA}<link rel="stylesheet" href="/live/assets/mano-regia.css">\n`;
export const MANO_REGIA_SCRIPT = '<script src="/live/assets/mano-regia.js"></script>\n';

export const MANO_REGIA_BARRA = `<div class="mn-barra" id="mn-barra" role="toolbar" aria-label="Strumenti sullo schermo">
${STRUMENTI.map(([id, nome, dove, d]) => `  <button class="mn-strumento mn-${dove}" data-mano="${id}">${icona(d)}<span>${nome}</span></button>`).join('\n')}
</div>
<div class="mn-avanza"><button class="dl-nav-btn" data-mano="indietro" aria-label="Indietro">⟵</button><button class="dl-nav-btn" data-mano="avanti" aria-label="Avanti">⟶</button></div>
`;

export const MANO_REGIA_CORPO = `<div class="mn-avviso" id="mn-avviso" role="status" hidden></div>
<div class="mn-velo" id="mn-comandi" role="dialog" aria-label="Comandi" hidden>
  <div class="mn-finestra">
    <input id="mn-cerca" type="text" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="Una slide, una parola, «5 min»…" aria-label="Cerca slide e comandi" aria-controls="mn-esiti">
    <ul id="mn-esiti" role="listbox"></ul>
  </div>
</div>
<div class="mn-velo mn-velo-griglia" id="mn-griglia" role="dialog" aria-label="Tutte le slide" hidden>
  <div class="mn-testa"><h1>Tutte le slide</h1><button class="dl-azione" id="mn-griglia-chiudi">Chiudi</button></div>
  <div class="mn-slide" id="mn-slide"></div>
</div>
`;

export function manoAssets(): Record<string, { contentType: string; body: string }> {
  return {
    'mano.css': { contentType: 'text/css; charset=utf-8', body: viewer('mano.css') },
    'mano.js': { contentType: 'text/javascript; charset=utf-8', body: viewer('mano.js') },
    'mano-regia.css': { contentType: 'text/css; charset=utf-8', body: risorsa('manoRegia.css') },
    'mano-regia.js': { contentType: 'text/javascript; charset=utf-8', body: risorsa('manoRegia.js') },
  };
}
