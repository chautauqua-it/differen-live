// Lo schermo della sala: mostra il proprio codice, poi ciò che decide la
// regia. Sintassi volutamente vecchia, per i browser dei televisori.
(function () {
  'use strict';

  function el(id) { return document.getElementById(id); }
  var palcoEl = el('sc-palco');
  var fonte = null;
  var palco = null;
  var mano = null;
  var salaId = '';
  var contatore = 0;
  var qrPer = '';
  var ultimaVita = 0;
  var attesaPresenza = 0;
  var riprova = 0;
  var fineTimer = 0;
  var timerFermo = 0;

  // --- Collegamento ---------------------------------------------------------
  // Se la rete cade resta tutto com'è: qui non si scrive mai un errore.

  function posta(azione) {
    return fetch('/schermo/api/' + azione, { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: '{}' });
  }

  function piuTardi() {
    riprova = Math.min(riprova + 1, 6);
    setTimeout(entra, 800 * riprova + Math.random() * 700);
  }

  // Il segreto sta in un cookie che questo script non può leggere. Se vale
  // ancora si riprende da dove si era, altrimenti il servizio ne dà uno nuovo.
  function entra() {
    chiudi();
    posta('entra').then(function (r) {
      if (r.ok) ascolta(); else piuTardi();
    }, piuTardi);
  }

  function chiudi() {
    if (fonte) fonte.close();
    fonte = null;
  }

  function ascolta() {
    ultimaVita = Date.now();
    var questa = new EventSource('/schermo/eventi');
    fonte = questa;
    questa.onmessage = function (ev) {
      if (fonte !== questa) return;
      ultimaVita = Date.now();
      riprova = 0;
      var stato;
      try { stato = JSON.parse(ev.data); } catch (e) { return; }
      window.DifferenSpecchio(stato);
      if (stato.fase === 'fine') { entra(); return; }
      mostra(stato);
      // Il servizio così sa che lo schermo è vivo, non solo che il cavo è aperto.
      if (Date.now() - attesaPresenza > 4000) {
        attesaPresenza = Date.now();
        posta('presente').then(null, function () { /* al prossimo battito */ });
      }
    };
    // Arriva sempre dopo la slide a cui si riferisce.
    questa.addEventListener('mano', function (ev) {
      if (fonte === questa && mano) mano.evento(JSON.parse(ev.data));
    });
    questa.onerror = function () {
      if (fonte !== questa) return;
      chiudi();
      piuTardi();
    };
  }

  // Una rete che sparisce in silenzio non dà errori: senza battiti si ricomincia.
  setInterval(function () {
    // Senza rete il codice scade: meglio non mostrarne uno che non vale più.
    if (!salaId && Date.now() - ultimaVita > 20000) {
      el('sc-codice').textContent = '··· ···';
      el('sc-attesa-qr').textContent = '';
      el('sc-attesa-qr').scVoluta = '';
      qrPer = '';
    }
    if (fonte && Date.now() - ultimaVita > 35000) entra();
    if (Date.now() - ultimaVita > 45000) window.DifferenSpecchio(null);
  }, 5000);
  window.addEventListener('online', function () { if (Date.now() - ultimaVita > 12000) entra(); });

  // --- Che cosa si vede -----------------------------------------------------

  function visibile(id, si) { el(id).hidden = !si; }

  function immagine(dentro, src, testo) {
    var img = document.createElement('img');
    img.alt = testo;
    // Quella di prima resta finché la nuova non è pronta: niente lampi e niente riquadri rotti.
    img.onload = function () {
      if (dentro.scVoluta !== src) return;
      dentro.textContent = '';
      dentro.appendChild(img);
    };
    if (dentro.scVoluta === src) return;
    dentro.scVoluta = src;
    img.onerror = function () { if (dentro.scVoluta === src) dentro.scVoluta = ''; };
    img.src = src;
  }

  function colori(c) {
    var r = document.documentElement.style;
    r.setProperty('--bg', c.background);
    r.setProperty('--fg', c.foreground);
    r.setProperty('--accent', c.accent);
    r.setProperty('--muted', c.dark_foreground);
    r.setProperty('--panel', 'rgba(128, 128, 128, 0.25)');
  }

  function svuota() {
    window.DifferenSenza.nascondi();
    palcoEl.textContent = '';
    palcoEl.className = 'dl-screen-slide';
    palco = null;
    if (mano) mano.togli();
    mano = null;
    ['sc-immagine', 'sc-qr-riquadro'].forEach(function (id) { el(id).textContent = ''; el(id).scVoluta = ''; });
    ['sc-domande-img', 'sc-voto-img'].forEach(function (id) { el(id).removeAttribute('src'); });
    el('sc-voto-esiti').textContent = '';
    el('sc-voto-domanda').textContent = '';
    el('sc-qr-indirizzo').textContent = '';
  }

  function mostraVoto(poll, base) {
    el('sc-voto').classList.toggle('dl-visible', !!poll);
    if (!poll) return;
    el('sc-voto-domanda').textContent = poll.question;
    el('sc-voto-qr').style.display = poll.open ? '' : 'none';
    if (poll.open && !el('sc-voto-img').src) el('sc-voto-img').src = base + '/qr-voto.svg';
    var esiti = el('sc-voto-esiti');
    esiti.textContent = '';
    poll.options.forEach(function (testo, i) {
      var voti = poll.votes[i] || 0;
      var quota = poll.totalVotes > 0 ? Math.round((voti / poll.totalVotes) * 100) : 0;
      var riga = nodo('div', 'dl-bar-row', esiti);
      var etichetta = nodo('div', 'dl-bar-label', riga);
      nodo('span', '', etichetta).textContent = testo;
      nodo('span', '', etichetta).textContent = voti + ' (' + quota + '%)';
      nodo('div', 'dl-bar-fill', nodo('div', 'dl-bar-track', riga)).style.width = quota + '%';
    });
    if (!poll.open) nodo('div', 'dl-poll-closed-note', esiti).textContent = 'Sondaggio chiuso — risultati finali.';
  }

  function nodo(tag, classe, padre) {
    var e = document.createElement(tag);
    e.className = classe;
    padre.appendChild(e);
    return e;
  }

  function mostraScena(scena, base) {
    if (scena.senza) {
      colori(scena.aspetto.colori);
      window.DifferenSenza.mostra(scena.senza, { poll: scena.poll, domandeAperte: scena.domandeAperte, qr: base + '/qr-voto.svg' });
      return;
    }
    window.DifferenPalco.completa(scena);
    if (!palco) {
      palco = window.DifferenPalco.crea(palcoEl, { base: base });
      mano = window.DifferenMano.crea(palcoEl, { sala: true });
    }
    colori(scena.aspetto.colori);
    palco.mostra(scena);
    var qr = el('sc-domande');
    var insieme = !!scena.tela && scena.tela.corrente === null;
    qr.hidden = !scena.domandeAperte;
    qr.classList.toggle('dl-piccolo', scena.slide.vista.layout !== 'copertina' || !!scena.tela);
    qr.classList.toggle('dl-sulla-mappa', insieme || scena.slide.vista.layout === 'immagine');
    if (scena.domandeAperte && !el('sc-domande-img').src) el('sc-domande-img').src = base + '/qr-voto.svg';
    mostraVoto(scena.poll, base);
  }

  function segnaTimer() {
    if (el('sc-timer').hidden) return;
    var resta = timerFermo || Math.max(0, Math.ceil((fineTimer - Date.now()) / 1000));
    var m = Math.floor(resta / 60);
    var s = resta % 60;
    var testo = m + ':' + (s < 10 ? '0' : '') + s;
    if (el('sc-timer').textContent !== testo) el('sc-timer').textContent = testo;
    el('sc-timer').classList.toggle('sc-scaduto', resta === 0);
  }
  setInterval(segnaTimer, 250);

  function mostra(stato) {
    var inSala = stato.fase === 'sala';
    var appenaEntrato = inSala && stato.id !== salaId;
    document.body.classList.toggle('sc-in-sala', inSala);
    if (!inSala || stato.id !== salaId) {
      salaId = inSala ? stato.id : '';
      svuota();
    }
    visibile('sc-attesa', !inSala);
    visibile('sc-parola', inSala && !!stato.parola);
    if (inSala && stato.parola) el('sc-parola-testo').textContent = stato.parola;
    // Sotto la demo resta tutto com'è: si vede finché il video non arriva, e di nuovo quando finisce.
    if (stato.mostra === 'specchio') {
      if (appenaEntrato) visibile('sc-nero', true);
      return;
    }
    visibile('sc-nero', stato.mostra === 'nero');
    visibile('sc-immagine', stato.mostra === 'immagine');
    visibile('sc-qr', stato.mostra === 'qr');
    visibile('sc-timer', stato.mostra === 'timer');
    if (!inSala) {
      el('sc-codice').textContent = stato.codice.slice(0, 3) + ' ' + stato.codice.slice(3);
      el('sc-nome').textContent = stato.parola;
      if (qrPer !== stato.codice) {
        qrPer = stato.codice;
        contatore += 1;
        immagine(el('sc-attesa-qr'), '/schermo/qr.svg?n=' + Date.now() + contatore, 'QR per collegare questo schermo');
      }
      return;
    }
    var base = '/schermo/' + stato.id;
    if (stato.aspetto) colori(stato.aspetto.colori);
    if (stato.mostra === 'scena') mostraScena(stato.scena, base);
    if (stato.mostra === 'immagine') immagine(el('sc-immagine'), base + '/media/' + encodeURIComponent(stato.file), '');
    if (stato.mostra === 'qr') {
      immagine(el('sc-qr-riquadro'), base + '/qr-voto.svg', 'QR per votare e fare domande');
      el('sc-qr-indirizzo').textContent = stato.indirizzo.replace(/^https?:\/\//, '');
    }
    if (stato.mostra === 'timer') {
      fineTimer = Date.now() + stato.restaSecondi * 1000;
      timerFermo = stato.fermo ? stato.restaSecondi : 0;
      segnaTimer();
    }
  }

  // --- Schermo intero, cursore, schermo sempre acceso --------------------------

  var radice = document.documentElement;
  var veglia = null;
  var sveglio = false;
  var chiedi = radice.requestFullscreen || radice.webkitRequestFullscreen || radice.mozRequestFullScreen;
  function intero() { return !!(document.fullscreenElement || document.webkitFullscreenElement || document.mozFullScreenElement); }
  function apriIntero() {
    if (!chiedi || intero()) return;
    var p = chiedi.call(radice);
    if (p && p.catch) p.catch(function () { /* il browser non vuole: resta F11 */ });
  }
  function aggiornaIntero() {
    // Con F11 non c'è un elemento a schermo intero, ma la finestra è grande quanto lo schermo.
    var gia = intero() || (window.innerHeight >= screen.height && window.innerWidth >= screen.width);
    el('sc-intero').hidden = !chiedi || gia;
    el('sc-nota').textContent = (gia ? '' : chiedi ? 'Il browser passa a schermo intero solo dopo un clic o un tasto. ' : 'Per lo schermo intero usa il comando del browser (spesso F11). ') +
      (sveglio ? '' : 'Questo browser non può tenere acceso lo schermo da solo: disattiva salvaschermo e spegnimento.');
  }
  el('sc-intero').addEventListener('click', apriIntero);
  // Dopo una ricarica in sala il pulsante non c'è: basta un tocco o un tasto qualsiasi.
  document.addEventListener('click', function () { if (document.body.classList.contains('sc-in-sala')) apriIntero(); });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'f' || e.key === 'F' || (e.key === 'Enter' && document.body.classList.contains('sc-in-sala'))) apriIntero();
  });
  ['fullscreenchange', 'webkitfullscreenchange'].forEach(function (n) { document.addEventListener(n, aggiornaIntero); });
  window.addEventListener('resize', aggiornaIntero);
  aggiornaIntero();

  function restaAcceso() {
    if (!navigator.wakeLock || document.visibilityState !== 'visible' || (veglia && !veglia.released)) return;
    navigator.wakeLock.request('screen').then(function (v) { veglia = v; sveglio = true; aggiornaIntero(); }, function () { sveglio = false; aggiornaIntero(); });
  }
  document.addEventListener('visibilitychange', restaAcceso);
  restaAcceso();

  var quieto = null;
  function cursore() {
    document.body.classList.remove('sc-senza-cursore');
    clearTimeout(quieto);
    quieto = setTimeout(function () { document.body.classList.add('sc-senza-cursore'); }, 2500);
  }
  document.addEventListener('mousemove', cursore);
  cursore();

  entra();
})();
