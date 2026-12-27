// Pagina «Una storia, molte versioni». Stesso schema di accesso e CSRF
// del pannello Modelli (server/src/pannello/modelli.js): tutto il testo
// entra con textContent, niente HTML dai dati.
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var cfg = JSON.parse(document.getElementById('config').textContent);
  var csrf = '';
  var proposta = null;

  function occupa(form, si) {
    form.querySelectorAll('button[type=submit], button.primario').forEach(function (b) { b.disabled = si; });
  }

  function avvisa(testo, errore) {
    $('avviso').textContent = testo;
    $('avviso').toggleAttribute('data-errore', !!errore);
  }

  function chiama(metodo, percorso, corpo) {
    var intestazioni = { 'x-csrf-token': csrf };
    if (metodo === 'POST') intestazioni['content-type'] = 'application/json';
    return fetch('/versioni/api/' + percorso, {
      method: metodo,
      headers: intestazioni,
      credentials: 'same-origin',
      body: metodo === 'POST' ? JSON.stringify(corpo || {}) : undefined,
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (dati) {
        if (r.status === 401) mostraAccesso();
        if (!r.ok && r.status !== 409) throw new Error(dati.message || 'Il servizio non risponde: riprova.');
        if (dati.csrf) csrf = dati.csrf;
        return Object.assign({ status: r.status }, dati);
      });
    }, function () { throw new Error('Collegamento assente: controlla la rete e riprova.'); });
  }

  function mostraAccesso() {
    $('pannello').hidden = true;
    $('esci').hidden = true;
    $('accesso').hidden = false;
    $('accesso-chiave').focus();
  }

  function mostraPannello() {
    $('accesso').hidden = true;
    $('pannello').hidden = false;
    $('esci').hidden = false;
  }

  function crea(tag, testo, classe) {
    var el = document.createElement(tag);
    if (testo !== undefined) el.textContent = testo;
    if (classe) el.className = classe;
    return el;
  }

  // --- Disegno della proposta ------------------------------------------------

  function schedaSlide(s) {
    var li = crea('li', undefined, 'scheda-slide');
    li.dataset.incluso = s.incluso ? 'si' : 'no';
    li.dataset.forzato = s.forzato ? 'si' : 'no';
    var testa = crea('div', undefined, 'scheda-slide-testa');
    testa.appendChild(crea('span', 'Slide ' + s.numero, 'scheda-slide-numero'));
    testa.appendChild(crea('span', s.esito, 'scheda-slide-esito'));
    testa.lastChild.dataset.esito = s.esito;
    li.appendChild(testa);
    li.appendChild(crea('div', s.titoloProposto || s.titoloOriginale || '(senza titolo)', 'scheda-slide-titolo'));
    if (s.esito !== 'tolta' && s.testoProposto) li.appendChild(crea('div', s.testoProposto, 'scheda-slide-testo'));
    li.appendChild(crea('div', s.motivo, 'scheda-slide-motivo'));
    if (s.incluso && s.esito === 'tolta') li.appendChild(crea('div', 'Rimessa a mano: resta identica all’originale, senza adattamenti né traduzione.', 'scheda-slide-avviso'));
    if (s.etichette && s.etichette.length) {
      var det = crea('details');
      det.appendChild(crea('summary', 'Etichette tradotte: ' + s.etichette.length));
      var ul = crea('ul');
      s.etichette.forEach(function (e) { ul.appendChild(crea('li', e.originale + ' → ' + e.tradotta)); });
      det.appendChild(ul);
      li.appendChild(det);
    }
    (s.avvisi || []).forEach(function (a) { li.appendChild(crea('div', a, 'scheda-slide-avviso')); });
    var azioni = crea('div', undefined, 'azioni');
    var btn = crea('button', s.incluso ? 'Togli questa slide' : 'Rimetti questa slide');
    btn.addEventListener('click', function () {
      chiama('POST', cfg.presentationId + '/' + (s.incluso ? 'escludi' : 'includi'), { numero: s.numero })
        .then(function (d) { if (d.ok) disegnaProposta(d.proposta); else avvisa(d.message, true); }, function (e) { avvisa(e.message, true); });
    });
    azioni.appendChild(btn);
    li.appendChild(azioni);
    return li;
  }

  function disegnaProposta(p) {
    proposta = p;
    $('sezione-proposta').hidden = !p;
    if (!p) return;
    var minuti = Math.round((p.durataStimataSecondi / 60) * 10) / 10;
    $('proposta-riepilogo').textContent = 'Durata stimata: ' + minuti + ' minuti (richiesti ' + p.richiesta.durataMinuti + '). ' +
      (p.raggiungibile ? '' : 'Tempo impossibile da raggiungere: vedi sotto. ') + 'Pubblico: ' + (p.richiesta.pubblico || '(nessuno)') + '. Lingua: ' + p.richiesta.lingua + '.';
    var avvisi = $('proposta-avvisi');
    avvisi.textContent = '';
    (p.avvisiGenerali || []).forEach(function (a) { avvisi.appendChild(crea('li', a)); });
    var elenco = $('proposta-slide');
    elenco.textContent = '';
    p.slide.forEach(function (s) { elenco.appendChild(schedaSlide(s)); });
    $('approva-conferma').hidden = true;
    $('approva-esito').textContent = '';
  }

  // --- Form di richiesta -------------------------------------------------

  $('richiesta').addEventListener('submit', function (ev) {
    ev.preventDefault();
    occupa(ev.target, true);
    var inizio = Date.now();
    var attesa = function () { avvisa('Preparo la proposta… ' + Math.round((Date.now() - inizio) / 1000) + ' s. Può richiedere un paio di minuti.'); };
    attesa();
    var orologio = setInterval(attesa, 1000);
    chiama('POST', cfg.presentationId + '/proponi', {
      durataMinuti: Number($('r-minuti').value),
      pubblico: $('r-pubblico').value,
      lingua: $('r-lingua').value,
    }).then(function (d) {
      clearInterval(orologio);
      avvisa(d.ok ? '' : d.message, !d.ok);
      if (d.ok) disegnaProposta(d.proposta);
    }, function (e) { clearInterval(orologio); avvisa(e.message, true); }).then(function () { occupa(ev.target, false); });
  });

  function approva(conferma) {
    $('approva-esito').textContent = 'Scrivo il file…';
    chiama('POST', cfg.presentationId + '/approva', { conferma: !!conferma }).then(function (d) {
      if (d.ok) {
        $('approva-esito').textContent = 'Scritto: ' + d.file + ' (' + d.slide + ' slide).';
        $('approva-conferma').hidden = true;
      } else if (d.serveConferma) {
        $('approva-esito').textContent = d.message;
        $('approva-conferma').hidden = false;
      } else {
        $('approva-esito').textContent = d.message || 'Non riuscito.';
      }
    }, function (e) { $('approva-esito').textContent = e.message; });
  }

  $('approva').addEventListener('click', function () { approva(false); });
  $('approva-conferma').addEventListener('click', function () { approva(true); });

  // --- Accesso -------------------------------------------------------------

  $('accesso').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var chiave = $('accesso-chiave').value;
    occupa(ev.target, true);
    // Dopo l'accesso serve SEMPRE un giro di "stato" per avere il codice
    // anti-CSRF della sessione: senza, ogni POST successivo (proponi,
    // escludi, approva) verrebbe rifiutato con "la pagina è scaduta"
    // anche a sessione appena aperta (difetto trovato con un browser vero
    // il 27/12/2026: il pannello si apriva ma ogni azione falliva subito).
    chiama('POST', 'accesso', { chiave: chiave })
      .then(function () { return chiama('GET', cfg.presentationId + '/stato'); })
      .then(function (d) { mostraPannello(); disegnaProposta(d.proposta); avvisa(''); $('accesso-chiave').value = ''; $('contenuto').focus(); }, function (e) { avvisa(e.message, true); $('accesso-chiave').select(); })
      .then(function () { occupa(ev.target, false); });
  });

  $('esci').addEventListener('click', function () {
    chiama('POST', 'uscita').then(function () { mostraAccesso(); avvisa('Sei uscito.'); }, function (e) { avvisa(e.message, true); });
  });

  $('titolo-presentazione').textContent = cfg.presentationId;
  chiama('GET', cfg.presentationId + '/stato').then(function (d) {
    if (d.ok) { mostraPannello(); disegnaProposta(d.proposta); }
  }, function (e) { if ($('accesso').hidden) avvisa(e.message, true); });
})();
