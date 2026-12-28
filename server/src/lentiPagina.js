// La vista lenti: gli appunti del punto corrente, poche righe per volta. Un
// testo lungo si divide in pagine e lo dice («1/3»): mai tagliato in silenzio.
// I testi entrano solo con textContent.
(function () {
  'use strict';
  function el(id) { return document.getElementById(id); }
  var MAX_RIGHE = 6;
  // Senza notizie per questo tempo non si sa più se l'accesso vale ancora: gli appunti
  // si cancellano. Il servizio parla ogni 10 secondi; stessa misura della «Demo».
  var SILENZIO_MASSIMO = 45000;
  // /lenti = abbinamento con un codice; /lenti/<token> = link dato dalla regia.
  var token = location.pathname.split('/')[2] || '';
  var base = token ? '/lenti/' + encodeURIComponent(token) : '/lenti';
  var fonte = null;
  var ultimaVita = 0;
  var riprova = 0;
  var attesa = 0;
  var presenza = 0;
  var finito = false;

  // --- Collegamento -------------------------------------------------------------

  function posta(percorso, corpo) {
    return fetch(percorso, { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(corpo || {}) });
  }
  function piuTardi() {
    riprova = Math.min(riprova + 1, 6);
    clearTimeout(attesa);
    attesa = setTimeout(entra, 700 * riprova + Math.random() * 500);
  }
  function entra() {
    clearTimeout(attesa);
    if (fonte) fonte.close();
    fonte = null;
    if (finito) return;
    if (token) ascolta();
    else posta('/lenti/api/entra').then(function (r) { if (r.ok) ascolta(); else piuTardi(); }, piuTardi);
  }
  function ascolta() {
    var questa = new EventSource(base + '/eventi');
    fonte = questa;
    var nata = Date.now();
    questa.onmessage = function (ev) {
      if (fonte !== questa) return;
      ultimaVita = Date.now();
      riprova = 0;
      var stato;
      try { stato = JSON.parse(ev.data); } catch (e) { return; }
      if (stato.fase === 'fine') { scorda('Lenti scollegate: chiedo un codice nuovo'); entra(); return; }
      mostra(stato);
      if (!token && Date.now() - presenza > 4000) {
        presenza = Date.now();
        posta('/lenti/api/presente').then(null, function () { /* al prossimo battito */ });
      }
    };
    questa.onerror = function () {
      if (fonte !== questa) return;
      questa.close();
      fonte = null;
      if (Date.now() - nata > 5000) riprova = 0;
      piuTardi();
    };
  }
  // Il segno compare solo se la rete manca davvero: una riconnessione al volo non distrae.
  var perso = 0;
  setInterval(function () {
    if (finito) return;
    if (fonte && ultimaVita && Date.now() - ultimaVita > 25000) entra();
    var viva = navigator.onLine !== false && fonte && fonte.readyState === 1 && Date.now() - ultimaVita < 25000;
    perso = viva ? 0 : perso + 1;
    el('ln-rete').hidden = perso < 3;
    // Senza rete il codice scade: meglio non mostrarne uno che non vale più.
    if (perso === 20 && !el('ln-attesa').hidden) codice('··· ···', 'Rete assente: riprovo da solo', '', false);
    // L'ora e non il conto dei giri: con il dispositivo in pausa i giri si fermano.
    if (testo !== null && ultimaVita && Date.now() - ultimaVita > SILENZIO_MASSIMO) scorda('Rete assente: appunti nascosti, tornano da soli');
    segnaTempo();
  }, 1000);
  window.addEventListener('offline', function () { perso = 3; el('ln-rete').hidden = false; });
  window.addEventListener('online', entra);

  // --- Tempo: scorre qui, senza aspettare il servizio ------------------------------

  var tempoBase = 0;
  var tempoDa = Date.now();
  function segnaTempo() {
    var s = tempoBase + Math.floor((Date.now() - tempoDa) / 1000);
    var testo = Math.floor(s / 60) + ':' + (s % 60 < 10 ? '0' : '') + (s % 60);
    if (el('ln-tempo').textContent !== testo) el('ln-tempo').textContent = testo;
  }

  // --- Pagine -----------------------------------------------------------------------

  var testo = null; // null = qui non ci sono appunti
  var punto = null;
  var pagine = [''];
  var pagina = 0;
  var frecce = false;

  function entraIn(t) {
    var dove = el('ln-testo');
    dove.textContent = t;
    var riga = parseFloat(getComputedStyle(dove).lineHeight) || 40;
    // Almeno una riga, sempre: anche su un display minuscolo si va avanti.
    return dove.scrollHeight <= Math.max(riga, Math.min(el('ln-corrente').clientHeight, riga * MAX_RIGHE)) + 1;
  }
  /** Quanti dei primi `n` pezzi ci stanno, provandoli con `fino`. */
  function quanti(n, fino) {
    var basso = 0;
    var alto = n;
    while (basso < alto) {
      var mezzo = Math.ceil((basso + alto) / 2);
      if (entraIn(fino(mezzo))) basso = mezzo; else alto = mezzo - 1;
    }
    return basso;
  }
  function dividi(tutto) {
    var resto = tutto.trim();
    var fatte = [];
    while (resto) {
      if (entraIn(resto)) { fatte.push(resto); break; }
      var parole = resto.match(/\s*\S+/g);
      var fino = function (n) { return parole.slice(0, n).join(''); };
      var n = quanti(parole.length, fino);
      var presa;
      if (n === 0) {
        var lettere = Array.from(resto);
        presa = lettere.slice(0, Math.max(1, quanti(lettere.length, function (k) { return lettere.slice(0, k).join(''); }))).join('');
      } else {
        // Se nella seconda metà finisce una frase o una riga, meglio voltare pagina lì.
        for (var k = n; k > n / 2; k -= 1) {
          if (/[.!?…:;]$/.test(parole[k - 1]) || /^\s*\n/.test(parole[k] || '')) { n = k; break; }
        }
        presa = fino(n);
      }
      fatte.push(presa.trim());
      resto = resto.slice(presa.length).trim();
    }
    return fatte.length ? fatte : [''];
  }
  function disegna() {
    el('ln-testo').textContent = pagine[pagina] || 'Nessun appunto per questo punto';
    el('ln-pagina').textContent = pagine.length > 1 ? (pagina + 1) + '/' + pagine.length + (pagina < pagine.length - 1 ? ' ▸' : '') : '';
  }
  function impagina() {
    if (el('ln-vista').hidden || testo === null) return;
    // Se cambia la misura del display si resta più o meno dove si stava leggendo.
    var quota = pagina / pagine.length;
    pagine = dividi(testo);
    pagina = Math.min(pagine.length - 1, Math.floor(quota * pagine.length + 0.001));
    disegna();
  }
  window.addEventListener('resize', impagina);

  function sfoglia(verso) {
    if (el('ln-vista').hidden) return;
    var nuova = pagina + verso;
    if (nuova >= 0 && nuova < pagine.length) { pagina = nuova; disegna(); return; }
    if (frecce) posta(base + '/comando', { azione: verso > 0 ? 'avanti' : 'indietro' }).then(null, function () { perso = 3; el('ln-rete').hidden = false; });
  }
  document.addEventListener('keydown', function (e) {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (['ArrowRight', 'ArrowDown', 'PageDown', 'Enter', ' '].indexOf(e.key) !== -1) sfoglia(1);
    else if (['ArrowLeft', 'ArrowUp', 'PageUp'].indexOf(e.key) !== -1) sfoglia(-1);
    else return;
    e.preventDefault();
  });
  el('ln-vista').addEventListener('click', function (e) { sfoglia(e.clientX < window.innerWidth / 3 ? -1 : 1); });

  // --- Che cosa si vede ---------------------------------------------------------------

  function codice(grande, sopra, sotto, eParola) {
    el('ln-codice').textContent = grande;
    el('ln-codice').className = eParola ? 'ln-e-parola' : '';
    el('ln-spiega').textContent = sopra;
    el('ln-parola').textContent = sotto;
  }
  /** Degli appunti qui non resta nulla, nemmeno nascosto. */
  function scorda(perche) {
    testo = punto = null;
    pagine = [''];
    pagina = 0;
    frecce = false;
    el('ln-testo').textContent = el('ln-prossimo').textContent = el('ln-pagina').textContent = '';
    el('ln-vista').hidden = true;
    el('ln-attesa').hidden = !perche;
    if (perche) codice('··· ···', perche, '', false);
  }
  function mostra(stato) {
    var inSala = !!token || stato.fase === 'sala';
    if (stato.fine) {
      finito = true;
      if (fonte) fonte.close();
      scorda('');
      el('ln-messaggio').textContent = 'Questo link non è più valido: chiedi a chi presenta.';
      el('ln-messaggio').hidden = false;
      return;
    }
    el('ln-vista').hidden = !inSala;
    el('ln-attesa').hidden = inSala;
    if (!inSala) {
      scorda(' ');
      if (stato.fase === 'parola') codice(stato.parola, 'Lenti collegate', 'Gli appunti arrivano fra un momento', true);
      else codice(stato.codice.slice(0, 3) + ' ' + stato.codice.slice(3), 'Nella regia tocca «Lenti» e scrivi', '', false);
      return;
    }
    frecce = stato.frecce;
    tempoBase = stato.tempoSecondi;
    tempoDa = Date.now();
    segnaTempo();
    var nuovo = stato.corrente.join('\n');
    var altro = stato.punto !== punto;
    el('ln-prossimo').textContent = stato.prossimo ? 'Poi: ' + stato.prossimo : '';
    if (!altro && nuovo === testo) return;
    testo = nuovo;
    punto = stato.punto;
    if (altro) { pagina = 0; pagine = ['']; }
    impagina();
  }

  function restaAcceso() {
    if (navigator.wakeLock && document.visibilityState === 'visible') navigator.wakeLock.request('screen').then(null, function () { /* resta la scelta del dispositivo */ });
  }
  document.addEventListener('visibilitychange', restaAcceso);
  restaAcceso();
  entra();
})();
