// «Schermi» nella vista del relatore: abbina, elenca e comanda gli schermi.
(function () {
  'use strict';
  function el(id) { return document.getElementById(id); }
  var cfg = JSON.parse(el('dl-config').textContent);
  var url = '/live/' + encodeURIComponent(cfg.presentationId) + '/schermi';
  var pannello = el('sc-pannello');
  var schermi = [];
  var scelto = 'tutti';
  var nuovo = null;
  var giro = null;

  function chiama(corpo, coda) {
    var opzioni = { headers: { 'x-regia-token': cfg.regiaToken }, credentials: 'same-origin' };
    if (corpo) {
      opzioni.method = 'POST';
      opzioni.headers['content-type'] = 'application/json';
      opzioni.body = JSON.stringify(corpo);
    }
    return fetch(url + (coda || ''), opzioni).then(function (r) { return r.json(); });
  }
  function dici(testo) { el('sc-messaggio').textContent = testo; }

  function comanda(corpo) {
    dici('');
    return chiama(corpo).then(function (r) {
      if (r.schermi) ricevuti(r.schermi);
      if (!r.ok) dici(r.message);
      return r;
    }).catch(function () { dici('Connessione assente, riprova.'); return { ok: false }; });
  }

  // --- Elenco ---------------------------------------------------------------

  function cosa(s) {
    if (!s.collegato) return 'Perso: riprende da solo appena torna la rete';
    if (s.demo) return 'Demo dal vivo';
    var testo = { segui: cfg.senzaSlide ? 'Segue la sala' : 'Segue le slide', nero: 'Nero', slide: 'Slide ' + s.dettaglio, immagine: 'Immagine ' + s.dettaglio, qr: 'QR voto e domande', timer: 'Timer da ' + s.dettaglio + ' min' }[s.modo];
    return s.bloccato ? 'Bloccato · ' + testo : testo;
  }
  function trova(id) { return schermi.filter(function (s) { return s.id === id; })[0]; }

  function voce(id, nome, sotto, perso) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'sc-schermo';
    b.dataset.id = id;
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(id === scelto));
    if (perso) b.dataset.perso = '';
    var punto = document.createElement('i');
    punto.className = 'dl-status-dot';
    punto.dataset.state = perso ? 'riconnessione...' : 'connesso';
    var testo = document.createElement('span');
    testo.textContent = nome;
    var piccolo = document.createElement('small');
    piccolo.textContent = sotto;
    testo.appendChild(piccolo);
    b.appendChild(punto);
    b.appendChild(testo);
    return b;
  }

  /** Un elenco fresco dal server: lo usa anche la «Demo» (specchioRegia.js). */
  function ricevuti(elenco) {
    disegna(elenco);
    document.dispatchEvent(new CustomEvent('dl-schermi', { detail: elenco }));
  }
  document.addEventListener('dl-schermi-aggiorna', function () { aggiorna(); });

  var disegnato = '';
  function disegna(elenco) {
    schermi = elenco;
    var persi = schermi.filter(function (s) { return !s.collegato; }).length;
    el('sc-apri').textContent = 'Schermi' + (schermi.length ? ' ' + schermi.length : '') + (persi ? ' · ' + persi + (persi === 1 ? ' perso' : ' persi') : '');
    if (persi) el('sc-apri').dataset.persi = ''; else delete el('sc-apri').dataset.persi;
    if (scelto !== 'tutti' && !trova(scelto)) scelto = 'tutti';
    if (nuovo && !trova(nuovo.id)) { nuovo = null; el('sc-conferma').hidden = true; }
    // Ridisegna solo se cambia: un tocco a metà non deve andare perso.
    var ora = JSON.stringify([schermi, scelto]);
    if (ora === disegnato) return;
    disegnato = ora;
    el('sc-regia').hidden = schermi.length === 0;
    var lista = el('sc-elenco');
    var fuoco = document.activeElement && lista.contains(document.activeElement);
    lista.textContent = '';
    if (schermi.length > 1) lista.appendChild(voce('tutti', 'Tutti gli schermi', schermi.length + ' collegati alla sala', persi > 0));
    else if (schermi.length === 1) scelto = schermi[0].id;
    schermi.forEach(function (s) { lista.appendChild(voce(s.id, s.nome, cosa(s), !s.collegato)); });
    var uno = trova(scelto);
    var attivo = lista.querySelector('[data-id="' + scelto + '"]');
    if (fuoco && attivo) attivo.focus();
    el('sc-uno').hidden = !uno;
    if (uno && document.activeElement !== el('sc-nome')) el('sc-nome').value = uno.nome;
    el('sc-destinazione').textContent = 'Mostra su: ' + (uno ? uno.nome : 'tutti gli schermi');
    var bersagli = uno ? [uno] : schermi;
    Array.prototype.forEach.call(pannello.querySelectorAll('[data-modo], [data-scegli]'), function (b) {
      var modo = b.dataset.modo || b.dataset.scegli;
      var si = bersagli.length > 0 && bersagli.every(function (s) { return !s.demo && (modo === 'blocca' ? s.bloccato : !s.bloccato && s.modo === modo); });
      b.setAttribute('aria-pressed', String(si));
    });
  }

  function scegli(id) {
    scelto = id;
    disegna(schermi);
    el('sc-nome').value = (trova(id) || { nome: '' }).nome;
  }
  el('sc-elenco').addEventListener('click', function (e) {
    var b = e.target.closest('[data-id]');
    if (b) scegli(b.dataset.id);
  });

  function aggiorna() {
    clearTimeout(giro);
    chiama().then(function (r) {
      if (!r.ok) return;
      el('sc-indirizzo').textContent = r.indirizzo.replace(/^https?:\/\//, '');
      el('sc-nome').maxLength = r.nomeMassimo;
      ricevuti(r.schermi);
    }).catch(function () { /* al prossimo giro */ }).then(function () {
      clearTimeout(giro);
      giro = setTimeout(aggiorna, pannello.hidden ? 10000 : 2500);
    });
  }

  // --- Abbinamento -------------------------------------------------------------

  el('sc-abbina').addEventListener('submit', function (e) {
    e.preventDefault();
    var campo = el('sc-codice');
    if (!campo.value.trim()) { dici('Scrivi il codice che vedi sullo schermo.'); return; }
    comanda({ azione: 'abbina', codice: campo.value }).then(function (r) {
      if (!r.ok) return;
      campo.value = '';
      campo.blur();
      nuovo = r.abbinato;
      el('sc-conferma-parola').textContent = nuovo.parola;
      el('sc-conferma').hidden = false;
      scegli(nuovo.id);
      pannello.scrollTop = 0;
    });
  });
  el('sc-conferma-si').addEventListener('click', function () { nuovo = null; el('sc-conferma').hidden = true; });
  el('sc-conferma-no').addEventListener('click', function () { if (nuovo) comanda({ azione: 'scollega', id: nuovo.id }); });

  // --- Comandi -------------------------------------------------------------------

  function mostra(modo, extra) {
    if (modo === 'blocca') return comanda({ azione: 'blocca', id: scelto });
    return comanda(Object.assign({ azione: 'mostra', id: scelto, modo: modo }, extra || {}));
  }

  function apriScelta(quale) {
    ['slide', 'immagine', 'timer'].forEach(function (k) {
      var aperta = k === quale && el('sc-scelta-' + k).hidden;
      el('sc-scelta-' + k).hidden = !aperta;
      pannello.querySelector('[data-scegli="' + k + '"]').setAttribute('aria-expanded', String(aperta));
      if (aperta && k !== 'timer') riempi(k);
    });
  }

  function riempi(quale) {
    var dove = el('sc-scelta-' + quale);
    dove.textContent = 'Un momento…';
    chiama(null, '/contenuti').then(function (r) {
      dove.textContent = '';
      if (!r.ok) { dici(r.message); return; }
      if (quale === 'slide') {
        r.slide.forEach(function (s) {
          var b = pulsante(dove, { numero: s.numero }, s.numero + '. ' + (s.titolo || 'Senza titolo'));
          if (!s.vista) b.appendChild(document.createElement('small')).textContent = ' · non ancora mostrata';
        });
      } else if (r.immagini.length === 0) dove.textContent = 'Questa presentazione non ha immagini.';
      else {
        r.immagini.forEach(function (i) {
          var b = pulsante(dove, { file: i.file }, '');
          var img = b.appendChild(document.createElement('img'));
          img.alt = '';
          img.src = '/live/' + encodeURIComponent(cfg.presentationId) + '/media/' + encodeURIComponent(i.file) + '?token=' + encodeURIComponent(cfg.regiaToken);
          b.appendChild(document.createTextNode(i.file));
        });
      }
    }).catch(function () { dove.textContent = 'Connessione assente, riprova.'; });
  }
  function pulsante(dove, dati, testo) {
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'sc-voce';
    b.textContent = testo;
    b.scDati = dati;
    return dove.appendChild(b);
  }

  pannello.addEventListener('click', function (e) {
    var b = e.target.closest('button');
    if (!b) return;
    // Dopo un clic il fuoco torna al pannello: con il fuoco su un pulsante le frecce non cambierebbero slide.
    if (e.detail > 0 && !e.target.closest('form')) pannello.focus();
    if (b.dataset.modo) { apriScelta(''); mostra(b.dataset.modo); }
    else if (b.dataset.scegli) apriScelta(b.dataset.scegli);
    else if (b.dataset.minuti) mostra('timer', { minuti: Number(b.dataset.minuti) }).then(fatto);
    else if (b.scDati) mostra(b.scDati.file ? 'immagine' : 'slide', b.scDati).then(fatto);
  });
  function fatto(r) { if (r.ok) apriScelta(''); }
  el('sc-scelta-timer').addEventListener('submit', function (e) {
    e.preventDefault();
    mostra('timer', { minuti: Number(el('sc-minuti').value) }).then(fatto);
  });
  el('sc-rinomina').addEventListener('submit', function (e) {
    e.preventDefault();
    comanda({ azione: 'rinomina', id: scelto, nome: el('sc-nome').value }).then(function (r) { if (r.ok) el('sc-nome').blur(); });
  });
  el('sc-riconosci').addEventListener('click', function () { comanda({ azione: 'riconosci', id: scelto }); });
  el('sc-scollega').addEventListener('click', function () {
    var s = trova(scelto);
    if (s && confirm('Scollegare «' + s.nome + '»? Per riusarlo servirà il nuovo codice.')) comanda({ azione: 'scollega', id: s.id });
  });

  // --- Aprire e chiudere, da dito e da tastiera --------------------------------------

  function apri(si) {
    pannello.hidden = !si;
    dici('');
    if (si) { aggiorna(); pannello.focus(); } else el('sc-apri').focus();
  }
  el('sc-apri').addEventListener('click', function () { apri(true); });
  el('sc-chiudi').addEventListener('click', function () { apri(false); });
  // Qui si scorre e si tocca: mai cambiare slide per sbaglio.
  pannello.addEventListener('touchstart', function (e) { e.stopPropagation(); }, { passive: true });

  document.addEventListener('keydown', function (e) {
    if (e.target.closest('input, textarea') || e.metaKey || e.ctrlKey || e.altKey) return;
    var k = e.key.toLowerCase();
    if (k === 's') apri(pannello.hidden);
    else if (pannello.hidden) return;
    else if (k === 'escape') apri(false);
    else if (k === '0') scegli('tutti');
    else if (/^[1-9]$/.test(k) && schermi[k - 1]) scegli(schermi[k - 1].id);
    else if (schermi.length && { f: 1, n: 1, b: 1, q: 1 }[k]) mostra({ f: 'segui', n: 'nero', b: 'blocca', q: 'qr' }[k]);
    else return;
    e.preventDefault();
  });

  if (cfg.senzaSlide) pannello.querySelector('[data-modo="segui"]').textContent = 'Segui la sala';
  aggiorna();
})();
