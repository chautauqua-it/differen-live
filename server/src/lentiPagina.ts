// Pagina «vista lenti» e i suoi pezzi nella regia. Qui solo markup fisso: CSS
// e JS stanno nei file accanto, il contenuto arriva via SSE dopo la verifica
// (lentiApi.ts).

import { readFileSync } from 'node:fs';

import { LUNGHEZZA_CODICE } from './schermi.ts';

const risorsa = (nome: string): string => readFileSync(new URL(`./${nome}`, import.meta.url), 'utf8');

export function lentiAssets(): Record<string, { tipo: string; corpo: string }> {
  return {
    'lenti.css': { tipo: 'text/css; charset=utf-8', corpo: risorsa('lentiPagina.css') },
    'lenti.js': { tipo: 'text/javascript; charset=utf-8', corpo: risorsa('lentiPagina.js') },
    'regia.css': { tipo: 'text/css; charset=utf-8', corpo: risorsa('lentiRegia.css') },
    'regia.js': { tipo: 'text/javascript; charset=utf-8', corpo: risorsa('lentiRegia.js') },
  };
}

const TESTA = `<!DOCTYPE html>
<html lang="it">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>differen live! — vista lenti</title>
<link rel="stylesheet" href="/lenti/assets/lenti.css">
</head>
`;

export function renderLentiPage(): string {
  return `${TESTA}<body>
<main id="ln-vista" hidden>
  <div id="ln-testa"><span id="ln-tempo" aria-label="Tempo trascorso">0:00</span><span id="ln-rete" role="status" hidden>rete assente</span><span id="ln-pagina"></span></div>
  <div id="ln-corrente"><div id="ln-testo" aria-live="polite"></div></div>
  <p id="ln-prossimo"></p>
</main>
<main id="ln-attesa" hidden>
  <p id="ln-spiega">Nella regia tocca «Lenti» e scrivi</p>
  <p id="ln-codice" aria-label="Codice delle lenti">··· ···</p>
  <p id="ln-parola"></p>
</main>
<p id="ln-messaggio" role="alert" hidden></p>
<script src="/lenti/assets/lenti.js"></script>
</body>
</html>
`;
}

export function renderLentiErrorPage(): string {
  return `${TESTA}<body>
<p id="ln-messaggio" role="alert">Questo link non è più valido: chiedi a chi presenta.</p>
</body>
</html>
`;
}

// --- Dentro la vista del relatore (livePages.ts) -------------------------

export const LENTI_REGIA_TESTA = '<link rel="stylesheet" href="/lenti/assets/regia.css">\n';
export const LENTI_REGIA_SCRIPT = '<script src="/lenti/assets/regia.js"></script>\n';
export const LENTI_REGIA_PULSANTE = '<button class="sc-apri" id="ln-apri">Lenti</button>';
export const LENTI_REGIA_CORPO = `<div class="dl-domande-panel" id="ln-pannello" role="dialog" aria-label="Lenti" tabindex="-1" hidden>
  <div class="dl-domande-head"><h1>Lenti</h1><button class="dl-azione" id="ln-chiudi">Torna alle note</button></div>
  <div class="dl-avviso" id="ln-messaggio" role="status"></div>
  <p class="dl-meta">I tuoi appunti sugli occhiali con display, o su un altro telefono. Li legge chiunque colleghi: dai il codice solo a chi deve vederli.</p>
  <div class="dl-scheda sc-conferma" id="ln-conferma" hidden>
    <p>Collegate. Sulle lenti ora c’è scritto</p>
    <p class="sc-parola-grande" id="ln-conferma-parola"></p>
    <div class="dl-azioni"><button class="dl-azione dl-primaria" id="ln-conferma-si">Sì, sono loro</button><button class="dl-azione" id="ln-conferma-no">No, scollega</button></div>
  </div>
  <form class="sc-abbina" id="ln-abbina">
    <label for="ln-codice">Sulle lenti apri <strong id="ln-indirizzo"></strong> e scrivi qui il codice che compare.</label>
    <div class="dl-nuova"><input id="ln-codice" class="sc-campo-codice" placeholder="KTR WXM" maxlength="${LUNGHEZZA_CODICE + 3}" autocomplete="off" autocapitalize="characters" autocorrect="off" spellcheck="false" enterkeyhint="go"><button class="dl-azione dl-primaria" type="submit">Collega</button></div>
  </form>
  <label class="ln-permesso"><input type="checkbox" id="ln-frecce"> Dalle lenti si può anche andare avanti e indietro</label>
  <div id="ln-elenco"></div>
  <div><p class="dl-meta">Se sulle lenti è più comodo aprire un link:</p><button class="dl-azione" id="ln-crea">Crea un link</button></div>
</div>
`;
