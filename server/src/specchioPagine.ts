// HTML della «Demo» nella vista del relatore e sullo schermo (vedi specchioApi.ts).

export const SPECCHIO_REGIA_TESTA = '<link rel="stylesheet" href="/schermo/assets/demo.css">\n';
export const SPECCHIO_REGIA_SCRIPT = '<script src="/schermo/assets/demo.js"></script>\n';
export const SPECCHIO_REGIA_PULSANTE = '<button class="sc-apri sp-apri" id="sp-apri" aria-keyshortcuts="d">Demo</button>';
export const SPECCHIO_REGIA_CORPO = `<div class="sp-barra" id="sp-barra" role="status" hidden><i></i><span id="sp-barra-testo"></span><button id="sp-barra-pausa">Pausa</button><button class="sp-ferma" id="sp-barra-ferma">Ferma</button></div>
<div class="dl-domande-panel sp-pannello" id="sp-pannello" role="dialog" aria-label="Demo" tabindex="-1" hidden>
  <div class="dl-domande-head"><h1>Demo: mostra il tuo PC in sala</h1><button class="dl-azione" id="sp-chiudi">Torna alle note</button></div>
  <div class="dl-avviso" id="sp-messaggio" role="status"></div>
  <div id="sp-impossibile" hidden><p class="sp-attenzione" id="sp-perche"></p></div>
  <div id="sp-senza-schermi" hidden>
    <p>Prima collega almeno uno schermo della sala.</p>
    <button class="dl-azione dl-primaria sp-grande" id="sp-vai-schermi">Collega uno schermo</button>
  </div>
  <div id="sp-prepara" hidden>
    <p class="sp-consiglio">Scegli una scheda o una finestra. Con lo schermo intero in sala si vedono anche notifiche, messaggi e le tue note.</p>
    <fieldset class="sp-gruppo"><legend id="sp-quali">Su quali schermi</legend><div class="sp-gruppo" id="sp-schermi"></div></fieldset>
    <label class="sp-voce"><input type="checkbox" id="sp-audio"><span>Fai sentire anche l’audio<small>Funziona con una scheda, se nella finestra del browser lasci attivo l’audio</small></span></label>
    <button class="dl-azione dl-primaria sp-grande" id="sp-scegli">Scegli che cosa mostrare</button>
    <p class="dl-meta">Il video va dal tuo PC agli schermi scelti. Questo servizio non lo riceve e non lo salva. Il pubblico non lo vede sul telefono.</p>
  </div>
  <div id="sp-controlla" hidden>
    <p class="sp-attenzione" id="sp-avvertenza"></p>
    <video class="sp-anteprima" id="sp-anteprima" muted playsinline></video>
    <p class="dl-meta">In sala non si vede ancora nulla.</p>
    <div class="dl-azioni"><button class="dl-azione" id="sp-altro">Scegli altro</button><button class="dl-azione dl-primaria" id="sp-conferma">Mostra in sala</button></div>
  </div>
  <div id="sp-in-onda" hidden><fieldset class="sp-gruppo"><legend>Schermi</legend><div class="sp-gruppo" id="sp-stati"></div></fieldset></div>
  <div id="sp-altrove" hidden><p>C’è già una demo da un altro dispositivo con questa regia. Se ne avvii una qui, l’altra si ferma.</p></div>
  <div id="sp-pausa" hidden>
    <fieldset class="sp-gruppo"><legend>Quando premi «Pausa», in sala si vede</legend>
      <label class="sp-voce"><input type="radio" name="sp-pausa" value="fermo" checked><span>L’ultima immagine</span></label>
      <label class="sp-voce"><input type="radio" name="sp-pausa" value="nero"><span>Schermo nero</span></label>
    </fieldset>
  </div>
</div>
`;

export const SPECCHIO_SCHERMO_TESTA = '<link rel="stylesheet" href="/schermo/assets/specchio.css">\n';
export const SPECCHIO_SCHERMO_CORPO = '<div class="sc-strato sc-specchio" id="sc-specchio" hidden><canvas id="sc-specchio-foto" hidden></canvas><video id="sc-specchio-video" muted playsinline></video></div>\n';
export const SPECCHIO_SCHERMO_SCRIPT = '<script src="/schermo/assets/specchio.js"></script>\n';
