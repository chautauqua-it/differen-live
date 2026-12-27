// Pagina «La presentazione che continua da sola». Stesso schema di
// accesso e CSRF delle altre pagine di amministrazione (versioniPagina.js,
// pannello/modelli.js): tutto il testo entra con textContent, mai HTML dai
// dati (le domande sono testo libero di chi le ha scritte).
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var cfg = JSON.parse(document.getElementById('config').textContent);
  var csrf = '';

  function occupa(el, si) { el.disabled = si; }

  function avvisa(testo, errore) {
    $('avviso').textContent = testo || '';
    $('avviso').toggleAttribute('data-errore', !!errore);
  }

  function chiama(metodo, percorso, corpo) {
    var intestazioni = { 'x-csrf-token': csrf };
    if (metodo === 'POST') intestazioni['content-type'] = 'application/json';
    return fetch('/continua/api/' + percorso, {
      method: metodo,
      headers: intestazioni,
      credentials: 'same-origin',
      body: metodo === 'POST' ? JSON.stringify(corpo || {}) : undefined,
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (dati) {
        if (r.status === 401) mostraAccesso();
        if (!r.ok) throw new Error(dati.message || 'Il servizio non risponde: riprova.');
        if (dati.csrf) csrf = dati.csrf;
        return dati;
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

  // --- Disegno dello stato -------------------------------------------------

  function disegnaStato(s) {
    $('attiva').checked = !!s.abilitata;
    $('attiva').disabled = !!s.chiusa;
    $('conservazione-giorni').value = s.conservazioneGiorni;
    $('stato-modello').textContent = s.haModello
      ? 'Un modello è collegato per «la presentazione che continua da sola» (' + (s.lingua || 'lingua sconosciuta') + ').'
      : 'Nessun modello collegato per questo compito: si possono solo girare le domande a una persona (Impostazioni › Modelli › «La presentazione che continua da sola»).';
    if (!s.approvazione) {
      $('stato-approvazione').textContent = 'Contenuti mai approvati: le risposte automatiche restano spente finché non approvi.';
    } else if (s.approvazione.daAggiornare) {
      $('stato-approvazione').textContent = 'Il file è cambiato dal ' + new Date(s.approvazione.quando).toLocaleString('it-IT') + ': le risposte automatiche sono ferme finché non riapprovi. Le domande girate a una persona restano possibili.';
    } else {
      $('stato-approvazione').textContent = 'Contenuti approvati il ' + new Date(s.approvazione.quando).toLocaleString('it-IT') + ': corrispondono ancora al file attuale.';
    }
  }

  function etichettaStato(d) {
    if (d.stato === 'risposta-persona') return 'risposta tua';
    if (d.stato === 'risposta-automatica') {
      if (d.rispostaAutomatica && d.rispostaAutomatica.esito === 'presente') return 'risposta automatica';
      return 'automatico: non lo sapeva';
    }
    if (d.stato === 'girata') return 'girata a te';
    if (d.stato === 'errore') return 'errore';
    return 'in elaborazione';
  }

  function schedaDomanda(d) {
    var li = crea('li');
    var testa = crea('div', undefined, 'scheda-testa');
    testa.appendChild(crea('span', new Date(d.creata).toLocaleString('it-IT'), 'scheda-data'));
    var stato = crea('span', etichettaStato(d), 'scheda-stato');
    stato.dataset.stato = d.stato;
    testa.appendChild(stato);
    li.appendChild(testa);
    li.appendChild(crea('div', d.testo, 'scheda-testo'));

    if (d.rispostaAutomatica && d.rispostaAutomatica.esito === 'presente') {
      li.appendChild(crea('div', d.rispostaAutomatica.testo, 'scheda-risposta'));
      if (d.rispostaAutomatica.slideCitata) li.appendChild(crea('div', 'Da: slide ' + d.rispostaAutomatica.slideCitata, 'scheda-citazione'));
    } else if (d.rispostaAutomatica) {
      li.appendChild(crea('div', d.rispostaAutomatica.testo, 'scheda-risposta'));
    } else if (d.rispostaPersona) {
      li.appendChild(crea('div', d.rispostaPersona.testo, 'scheda-risposta'));
    } else if (d.erroreTesto) {
      li.appendChild(crea('div', d.erroreTesto, 'scheda-risposta'));
    }

    var azioni = crea('div', undefined, 'azioni');
    if (!d.rispostaPersona) {
      var formR = crea('form', undefined, 'scheda-form');
      var area = document.createElement('textarea');
      area.placeholder = 'Scrivi una risposta';
      area.maxLength = 2000;
      var btnR = crea('button', 'Rispondi');
      btnR.type = 'submit';
      formR.appendChild(area);
      formR.appendChild(btnR);
      formR.addEventListener('submit', function (ev) {
        ev.preventDefault();
        if (!area.value.trim()) return;
        occupa(btnR, true);
        chiama('POST', cfg.presentationId + '/domanda/' + d.id + '/rispondi', { testo: area.value.trim() })
          .then(function (s) { disegnaTutto(s); }, function (e) { avvisa(e.message, true); })
          .then(function () { occupa(btnR, false); });
      });
      li.appendChild(formR);
    }

    if (!d.approvataPerRiuso && (d.rispostaPersona || (d.rispostaAutomatica && d.rispostaAutomatica.esito === 'presente'))) {
      var btnRiuso = crea('button', 'Approva per il riuso su domande simili');
      btnRiuso.addEventListener('click', function () {
        var testoBase = (d.rispostaPersona && d.rispostaPersona.testo) || (d.rispostaAutomatica && d.rispostaAutomatica.testo) || '';
        var testo = window.prompt('Testo da riusare (senza nomi, senza riferimenti a questo destinatario):', testoBase);
        if (!testo || !testo.trim()) return;
        chiama('POST', cfg.presentationId + '/domanda/' + d.id + '/approva-riuso', { testo: testo.trim() })
          .then(function (s) { disegnaTutto(s); }, function (e) { avvisa(e.message, true); });
      });
      azioni.appendChild(btnRiuso);
    } else if (d.approvataPerRiuso) {
      azioni.appendChild(crea('span', 'Approvata per il riuso ✓', 'scheda-citazione'));
    }

    var btnElimina = crea('button', 'Elimina', 'pericolo');
    btnElimina.addEventListener('click', function () {
      if (!window.confirm('Eliminare per sempre questa domanda?')) return;
      chiama('POST', cfg.presentationId + '/domanda/' + d.id + '/elimina', {})
        .then(function (s) { disegnaTutto(s); }, function (e) { avvisa(e.message, true); });
    });
    azioni.appendChild(btnElimina);
    li.appendChild(azioni);
    return li;
  }

  function schedaRiusabile(r) {
    var li = crea('li');
    li.appendChild(crea('div', r.domandaEsempio, 'scheda-testo'));
    li.appendChild(crea('div', r.testo, 'scheda-risposta'));
    li.appendChild(crea('div', 'Approvata il ' + new Date(r.quando).toLocaleString('it-IT') + (r.slideCitata ? ' · da slide ' + r.slideCitata : ''), 'scheda-citazione'));
    return li;
  }

  function disegnaDomande(domande) {
    var elenco = $('domande-elenco');
    elenco.textContent = '';
    $('domande-vuoto').hidden = domande.length > 0;
    domande.forEach(function (d) { elenco.appendChild(schedaDomanda(d)); });
  }

  function disegnaRiusabili(riusabili) {
    var elenco = $('riusabili-elenco');
    elenco.textContent = '';
    $('riusabili-vuoto').hidden = riusabili.length > 0;
    riusabili.forEach(function (r) { elenco.appendChild(schedaRiusabile(r)); });
  }

  function disegnaTutto(s) {
    disegnaStato(s);
    disegnaDomande(s.domande || []);
    disegnaRiusabili(s.riusabili || []);
  }

  // --- Azioni di stato -------------------------------------------------

  $('attiva').addEventListener('change', function (ev) {
    var attiva = ev.target.checked;
    occupa(ev.target, true);
    chiama('POST', cfg.presentationId + '/abilita', { attiva: attiva })
      .then(function (s) { disegnaTutto(s); }, function (e) { avvisa(e.message, true); ev.target.checked = !attiva; })
      .then(function () { occupa(ev.target, false); });
  });

  $('approva').addEventListener('click', function (ev) {
    occupa(ev.target, true);
    chiama('POST', cfg.presentationId + '/approva', {})
      .then(function (s) { disegnaTutto(s); avvisa('Contenuti approvati: le risposte automatiche sono attive.'); }, function (e) { avvisa(e.message, true); })
      .then(function () { occupa(ev.target, false); });
  });

  $('chiudi').addEventListener('click', function (ev) {
    if (!window.confirm('Chiudere definitivamente le domande per questa presentazione? Per riaprirle servirà riaccenderle esplicitamente.')) return;
    occupa(ev.target, true);
    chiama('POST', cfg.presentationId + '/chiudi', {})
      .then(function (s) { disegnaTutto(s); }, function (e) { avvisa(e.message, true); })
      .then(function () { occupa(ev.target, false); });
  });

  $('conservazione-salva').addEventListener('click', function (ev) {
    var giorni = Number($('conservazione-giorni').value);
    if (!giorni || giorni < 1) { avvisa('Scrivi un numero di giorni maggiore di zero.', true); return; }
    occupa(ev.target, true);
    chiama('POST', cfg.presentationId + '/conservazione', { giorni: giorni })
      .then(function (s) { disegnaTutto(s); avvisa('Conservazione aggiornata.'); }, function (e) { avvisa(e.message, true); })
      .then(function () { occupa(ev.target, false); });
  });

  $('elimina-tutto').addEventListener('click', function (ev) {
    if (!window.confirm('Eliminare per sempre TUTTI i dati (domande, risposte, risposte riusabili) di questa presentazione? Non si può annullare.')) return;
    occupa(ev.target, true);
    chiama('POST', cfg.presentationId + '/elimina', {})
      .then(function () { return chiama('GET', cfg.presentationId + '/stato'); })
      .then(function (s) { disegnaTutto(s); avvisa('Tutti i dati sono stati eliminati.'); }, function (e) { avvisa(e.message, true); })
      .then(function () { occupa(ev.target, false); });
  });

  // --- Accesso -------------------------------------------------------------

  $('accesso').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var chiave = $('accesso-chiave').value;
    occupa(ev.target.querySelector('button'), true);
    // Come in versioniPagina.js: dopo l'accesso serve SEMPRE un giro di
    // "stato" per avere il codice anti-CSRF della sessione, altrimenti ogni
    // azione (abilita, approva, rispondi…) verrebbe rifiutata subito con
    // "la pagina è scaduta" anche a sessione appena aperta.
    chiama('POST', 'accesso', { chiave: chiave })
      .then(function () { return chiama('GET', cfg.presentationId + '/stato'); })
      .then(function (d) { mostraPannello(); disegnaTutto(d); avvisa(''); $('accesso-chiave').value = ''; $('contenuto').focus(); }, function (e) { avvisa(e.message, true); $('accesso-chiave').select(); })
      .then(function () { occupa(ev.target.querySelector('button'), false); });
  });

  $('esci').addEventListener('click', function () {
    chiama('POST', 'uscita').then(function () { mostraAccesso(); avvisa('Sei uscito.'); }, function (e) { avvisa(e.message, true); });
  });

  $('titolo-presentazione').textContent = cfg.presentationId;
  chiama('GET', cfg.presentationId + '/stato').then(function (d) {
    mostraPannello();
    disegnaTutto(d);
  }, function (e) { if ($('accesso').hidden) avvisa(e.message, true); });
})();
