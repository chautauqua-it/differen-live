// Pagina «La presentazione che continua da sola». Stesso schema di
// accesso e CSRF delle altre pagine di amministrazione (versioniPagina.js,
// pannello/modelli.js): tutto il testo entra con textContent, mai HTML dai
// dati (le domande sono testo libero di chi le ha scritte).
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var cfg = JSON.parse(document.getElementById('config').textContent);
  var csrf = '';
  var stato = null;
  /** Testi non ancora inviati, per domanda: ridisegnare l'elenco non deve cancellarli. */
  var bozze = new Map();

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
    if (document.activeElement !== $('conservazione-giorni')) $('conservazione-giorni').value = s.conservazioneGiorni;
    $('in-attesa').textContent = s.inAttesa === 0 ? 'Nessuna domanda aspetta una tua risposta.' : s.inAttesa === 1 ? 'Una domanda aspetta la tua risposta.' : s.inAttesa + ' domande aspettano la tua risposta.';
    $('in-attesa').dataset.attesa = s.inAttesa > 0 ? 'si' : 'no';
    document.title = (s.inAttesa > 0 ? '(' + s.inAttesa + ') ' : '') + 'differen live! — La presentazione che continua da sola';
    $('approva').disabled = !!s.approvazione && !s.approvazione.daAggiornare;
    var contenuti = $('contenuti-elenco');
    contenuti.textContent = '';
    (s.contenuti || []).forEach(function (c) { contenuti.appendChild(crea('li', [c.titolo, c.testo].concat(c.fonti.map(function (f) { return 'Fonte: ' + f; })).filter(Boolean).join('\n'))); });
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
    if (d.stato === 'risposta-persona') return 'hai risposto';
    if (d.stato === 'girata') return 'aspetta te';
    if (d.stato === 'errore') return 'risposta non riuscita';
    if (d.stato === 'in-elaborazione') return 'in elaborazione';
    return { presente: 'risposta automatica', parziale: 'risposta automatica, in parte', manipolazione: 'non era una domanda' }[d.rispostaAutomatica.esito] || 'senza risposta';
  }

  function area(chiave, etichetta, iniziale, max) {
    var a = document.createElement('textarea');
    a.setAttribute('aria-label', etichetta);
    a.placeholder = etichetta;
    a.maxLength = max;
    a.value = bozze.has(chiave) ? bozze.get(chiave) : iniziale;
    a.addEventListener('input', function () { bozze.set(chiave, a.value); });
    return a;
  }

  function esegui(btn, percorso, corpo, fatto) {
    occupa(btn, true);
    return chiama('POST', cfg.presentationId + percorso, corpo)
      .then(function (s) { if (fatto) fatto(); avvisa(''); disegnaTutto(s); }, function (e) { avvisa(e.message, true); })
      .then(function () { occupa(btn, false); });
  }

  function pericolo(testo, conferma, percorso) {
    var b = crea('button', testo, 'pericolo');
    b.type = 'button';
    b.addEventListener('click', function () { if (window.confirm(conferma)) esegui(b, percorso, {}); });
    return b;
  }

  function schedaDomanda(d) {
    var li = crea('li');
    var testa = crea('div', undefined, 'scheda-testa');
    testa.appendChild(crea('span', new Date(d.creata).toLocaleString('it-IT', { dateStyle: 'medium', timeStyle: 'short' }) + ' · da ' + d.recipientId, 'scheda-data'));
    var etichetta = crea('span', etichettaStato(d), 'scheda-stato');
    etichetta.dataset.stato = d.stato;
    testa.appendChild(etichetta);
    li.appendChild(testa);
    li.appendChild(crea('div', d.testo, 'scheda-testo'));

    var a = d.rispostaAutomatica;
    if (a) {
      li.appendChild(crea('div', 'Risposta automatica' + (a.approvataDaPersona ? ', da un testo approvato' : a.slideTitolo ? ', dalla slide «' + a.slideTitolo + '»' : ''), 'scheda-citazione'));
      li.appendChild(crea('div', a.testo, 'scheda-risposta'));
    }
    if (d.rispostaPersona) {
      li.appendChild(crea('div', 'La tua risposta', 'scheda-citazione'));
      li.appendChild(crea('div', d.rispostaPersona.testo, 'scheda-risposta'));
    } else {
      var formR = crea('form', undefined, 'scheda-form');
      var risposta = area('r' + d.id, 'Scrivi una risposta', '', 2000);
      var btnR = crea('button', 'Rispondi');
      btnR.type = 'submit';
      formR.appendChild(risposta);
      formR.appendChild(btnR);
      formR.addEventListener('submit', function (ev) {
        ev.preventDefault();
        if (risposta.value.trim()) esegui(btnR, '/domanda/' + d.id + '/rispondi', { testo: risposta.value.trim() }, function () { bozze.delete('r' + d.id); });
      });
      li.appendChild(formR);
    }

    var buona = d.rispostaPersona ? d.rispostaPersona.testo : a && a.esito === 'presente' && !a.approvataDaPersona ? a.testo : '';
    if (d.approvataPerRiuso) li.appendChild(crea('span', 'Approvata per il riuso ✓', 'scheda-citazione'));
    else if (buona) {
      var det = crea('details');
      det.open = bozze.has('d' + d.id) || bozze.has('t' + d.id);
      det.appendChild(crea('summary', 'Usa questa risposta anche per altri'));
      det.appendChild(crea('p', 'Riscrivi domanda e risposta senza nomi né riferimenti a chi ha chiesto: le leggeranno altri.'));
      var formU = crea('form', undefined, 'scheda-form riuso');
      var dom = area('d' + d.id, 'Domanda', d.testo, 300);
      var ris = area('t' + d.id, 'Risposta', buona, 2000);
      var btnU = crea('button', 'Approva per il riuso');
      btnU.type = 'submit';
      [dom, ris, btnU].forEach(function (x) { formU.appendChild(x); });
      formU.addEventListener('submit', function (ev) {
        ev.preventDefault();
        esegui(btnU, '/domanda/' + d.id + '/approva-riuso', { domanda: dom.value.trim(), testo: ris.value.trim() }, function () { bozze.delete('d' + d.id); bozze.delete('t' + d.id); });
      });
      det.appendChild(formU);
      li.appendChild(det);
    }

    var azioni = crea('div', undefined, 'azioni');
    azioni.appendChild(pericolo('Elimina', 'Eliminare per sempre questa domanda?', '/domanda/' + d.id + '/elimina'));
    azioni.appendChild(pericolo('Elimina tutte le sue', 'Eliminare per sempre tutte le domande di «' + d.recipientId + '»?', '/destinatario/' + encodeURIComponent(d.recipientId) + '/elimina'));
    li.appendChild(azioni);
    return li;
  }

  function schedaRiusabile(r) {
    var li = crea('li');
    li.appendChild(crea('div', r.domandaEsempio, 'scheda-testo'));
    li.appendChild(crea('div', r.testo, 'scheda-risposta'));
    li.appendChild(crea('div', 'Approvata il ' + new Date(r.quando).toLocaleString('it-IT', { dateStyle: 'medium', timeStyle: 'short' }), 'scheda-citazione'));
    var azioni = crea('div', undefined, 'azioni');
    azioni.appendChild(pericolo('Togli', 'Non usare più questa risposta?', '/riusabile/' + r.id + '/elimina'));
    li.appendChild(azioni);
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
    stato = s;
    disegnaStato(s);
    disegnaDomande(s.domande || []);
    disegnaRiusabili(s.riusabili || []);
  }

  // Le domande nuove arrivano da sole; mentre si scrive l'elenco non si tocca, si aggiorna solo il conteggio.
  setInterval(function () {
    if (document.hidden || $('pannello').hidden) return;
    chiama('GET', cfg.presentationId + '/stato').then(function (s) {
      var scrive = document.activeElement && document.activeElement.tagName === 'TEXTAREA';
      if (scrive) disegnaStato(s);
      else if (JSON.stringify([s.domande, s.riusabili, s.approvazione, s.abilitata]) !== JSON.stringify([stato.domande, stato.riusabili, stato.approvazione, stato.abilitata])) disegnaTutto(s);
    }, function () { /* il prossimo giro riprova */ });
  }, 20000);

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
    chiama('POST', cfg.presentationId + '/approva', { impronta: stato.impronta })
      .then(function (s) { disegnaTutto(s); avvisa(s.abilitata ? 'Contenuti approvati: le risposte automatiche sono attive.' : 'Contenuti approvati. Accendi le domande per usarli.'); }, function (e) { avvisa(e.message, true); occupa(ev.target, false); });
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
