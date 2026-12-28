// Pannello Modelli. Tutto il testo entra con textContent: niente HTML dai dati.
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var csrf = '';
  var stato = null;
  var inModifica = null; // collegamento aperto nella scheda, null = nuovo
  var esiti = {}; // ultima prova per collegamento, solo in questa pagina

  function crea(tag, testo, classe) {
    var el = document.createElement(tag);
    if (testo !== undefined) el.textContent = testo;
    if (classe) el.className = classe;
    return el;
  }

  function avvisa(testo, errore) {
    $('avviso').textContent = testo;
    $('avviso').toggleAttribute('data-errore', !!errore);
  }

  function chiama(metodo, percorso, corpo) {
    var intestazioni = { 'x-csrf-token': csrf };
    if (metodo === 'POST') intestazioni['content-type'] = 'application/json';
    return fetch('/impostazioni/api/' + percorso, {
      method: metodo,
      headers: intestazioni,
      credentials: 'same-origin',
      body: metodo === 'POST' ? JSON.stringify(corpo || {}) : undefined,
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (dati) {
        if (r.status === 401) mostraAccesso();
        if (!r.ok) throw new Error(dati.message || 'Il servizio non risponde: riprova.');
        if (dati.csrf) csrf = dati.csrf;
        if (dati.stato) { stato = dati.stato; disegna(); }
        return dati;
      });
    }, function () { throw new Error('Collegamento assente: controlla la rete e riprova.'); });
  }

  function mostraAccesso() {
    $('pannello').hidden = true;
    $('esci').hidden = true;
    $('accesso').hidden = false;
    if ($('scheda').open) $('scheda').close();
    $('accesso-chiave').focus();
  }

  // --- Disegno ---------------------------------------------------------------

  function disegna() {
    $('accesso').hidden = true;
    $('pannello').hidden = false;
    $('esci').hidden = false;
    $('intro').textContent = stato.modo === 'locale'
      ? 'Collega i modelli che vuoi usare, su Internet o sulla tua rete. Le chiavi restano sul server, cifrate.'
      : 'Collega i modelli che vuoi usare. Questo servizio è condiviso: sono ammessi solo indirizzi pubblici in https. Le chiavi restano sul server, cifrate.';
    disegnaElenco();
    disegnaScelte();
    disegnaLimiti();
    disegnaConsumi();
  }

  function bottone(testo, nome, azione, classe) {
    var b = crea('button', testo, classe);
    b.type = 'button';
    b.setAttribute('aria-label', testo + ': ' + nome);
    b.addEventListener('click', function () { azione(b); });
    return b;
  }

  function disegnaElenco() {
    var elenco = $('elenco');
    var attivo = document.activeElement && document.activeElement.dataset ? document.activeElement.dataset.fuoco : undefined;
    elenco.textContent = '';
    if (stato.collegamenti.length === 0) {
      elenco.appendChild(crea('li', 'Nessun modello collegato. Finché manca, le slide dal vivo non si possono preparare.'));
    }
    stato.collegamenti.forEach(function (c) {
      var li = crea('li');
      li.appendChild(crea('h3', c.nome));
      if (c.tipo !== 'comando') {
        li.appendChild(crea('p', c.modello + ' · ' + new URL(c.indirizzo).host + (c.haChiave ? ' · chiave salvata' : ' · senza chiave'), 'dettaglio'));
      } else {
        li.appendChild(crea('p', 'Impostato da chi gestisce il server con COPIONE_LLM_CMD: da qui non si cambia.', 'dettaglio'));
      }
      var dove = crea('p', c.destinazione.etichetta.charAt(0).toUpperCase() + c.destinazione.etichetta.slice(1), 'dove');
      dove.dataset.dove = c.destinazione.dove;
      li.appendChild(dove);
      if (c.blocco) li.appendChild(crea('p', c.blocco, 'dettaglio blocco'));
      var esito = crea('div', undefined, 'esito');
      esito.setAttribute('role', 'status');
      disegnaEsito(esito, esiti[c.id]);
      li.appendChild(esito);
      var azioni = crea('div', undefined, 'azioni');
      var prova = bottone('Prova', c.nome, function () { provaModello(c.id); });
      prova.dataset.fuoco = 'prova-' + c.id;
      prova.disabled = !!c.blocco || !!(esiti[c.id] && esiti[c.id].inCorso);
      azioni.appendChild(prova);
      if (c.tipo !== 'comando') {
        var modifica = bottone('Modifica', c.nome, function () { apriScheda(c); });
        modifica.dataset.fuoco = 'modifica-' + c.id;
        azioni.appendChild(modifica);
        if (c.haChiave) {
          azioni.appendChild(bottone('Elimina la chiave', c.nome, function () {
            chiedi('Eliminare la chiave di «' + c.nome + '»?', 'Elimina la chiave', function () {
              return chiama('DELETE', 'collegamenti/' + c.id + '/chiave').then(function () { avvisa('Chiave eliminata.'); });
            });
          }, 'pericolo'));
        }
        azioni.appendChild(bottone('Elimina', c.nome, function () {
          chiedi('Eliminare «' + c.nome + '»?', 'Elimina', function () {
            return chiama('DELETE', 'collegamenti/' + c.id).then(function () { avvisa('Modello eliminato.'); });
          });
        }, 'pericolo'));
      }
      li.appendChild(azioni);
      elenco.appendChild(li);
    });
    // Ridisegnare non deve far perdere il punto a chi usa la tastiera.
    if (attivo) {
      var b = elenco.querySelector('[data-fuoco="' + attivo + '"]');
      if (b) b.focus();
    }
  }

  var DAL_VIVO = {
    adatto: 'Adatto alle slide dal vivo.',
    lento: 'Lento per le slide dal vivo.',
    'non-adatto': 'Non adatto alle slide dal vivo.',
  };

  function disegnaEsito(el, e) {
    el.textContent = '';
    if (!e) return;
    if (e.inCorso) { el.textContent = 'Prova in corso: scrive e verifica una slide inventata…'; return; }
    el.dataset.ok = e.ok && e.dalVivo !== 'non-adatto' ? 'si' : 'no';
    el.appendChild(crea('strong', e.messaggio));
    if (e.secondi === undefined) return;
    var riga = [DAL_VIVO[e.dalVivo], e.secondi.toLocaleString('it-IT') + ' secondi'];
    if (e.consumo) riga.push((e.consumo.ingresso + e.consumo.uscita).toLocaleString('it-IT') + ' token');
    el.appendChild(crea('p', riga[0] + ' ' + riga.slice(1).join(', ') + '.', 'dettaglio'));
  }

  function provaModello(id) {
    esiti[id] = { inCorso: true };
    disegnaElenco();
    return chiama('POST', 'collegamenti/' + id + '/prova').then(
      function (d) { esiti[id] = d.prova; },
      function (e) { esiti[id] = { ok: false, messaggio: e.message }; }
    ).then(function () { if (!$('pannello').hidden) disegnaElenco(); });
  }

  function riempi(select, vuoto, scelto) {
    select.textContent = '';
    if (vuoto !== null) select.appendChild(new Option(vuoto, ''));
    stato.collegamenti.forEach(function (c) {
      var o = new Option(c.nome + ' — ' + c.destinazione.etichetta, c.id);
      o.disabled = !!c.blocco && c.id !== scelto;
      select.appendChild(o);
    });
    select.value = scelto || '';
  }

  var COMPITI = { scrittura: 'scrittura', verifica: 'verifica', 'dal-vivo': 'slide dal vivo', 'sala-prova': 'sala di prova', versioni: 'versioni (durata, pubblico, lingua)', 'dopo-incontro': 'la presentazione che continua da sola', seguito: 'email di riepilogo' };

  function disegnaScelte() {
    var comando = stato.collegamenti.some(function (c) { return c.id === 'comando'; });
    riempi($('s-predefinito'), comando ? null : 'Nessuno', stato.predefinito);
    Object.keys(COMPITI).forEach(function (k) { riempi($('s-' + k), 'Come il predefinito', stato.compiti[k]); });
    riempi($('s-riserva'), 'Nessuna', stato.riserva);
    var nota = 'Entra in funzione se il modello scelto non risponde. Non porta mai fuori dati che dovevano restare in casa: in quel caso vedrai un errore.';
    if (stato.riservaEsclusa.length) {
      nota += ' Con le scelte salvate non vale per: ' + stato.riservaEsclusa.map(function (k) { return COMPITI[k]; }).join(', ') + '.';
    }
    $('nota-riserva').textContent = nota;
  }

  function disegnaLimiti() {
    var a = stato.limiti.ammessi;
    var modo = !a ? 'tutti' : a.length === 1 && a[0] === 'casa' ? 'casa' : 'elenco';
    document.querySelector('input[name=ammessi][value=' + modo + ']').checked = true;
    $('ammessi-dettaglio').hidden = modo !== 'elenco';
    $('ammessi-host').value = (a || []).filter(function (h) { return h !== 'casa' && h !== 'comando'; }).join('\n');
    $('ammessi-casa').checked = !!a && a.indexOf('casa') !== -1;
    $('ammessi-comando').checked = !!a && a.indexOf('comando') !== -1;
    $('tetto').value = stato.limiti.tetto === null ? '' : stato.limiti.tetto;
  }

  function disegnaConsumi() {
    var box = $('consumi');
    box.textContent = '';
    if (stato.consumi.length === 0) { box.appendChild(crea('p', 'Ancora nessuna richiesta. Le prove fatte da questa pagina non si contano.', 'nota')); return; }
    var t = crea('table');
    var testa = t.createTHead().insertRow();
    ['Presentazione', 'Richieste', 'Token'].forEach(function (n) { var th = crea('th', n); th.scope = 'col'; testa.appendChild(th); });
    var corpo = t.createTBody();
    var incompleti = false;
    stato.consumi.forEach(function (c) {
      var r = corpo.insertRow();
      var th = crea('th', c.presentazione);
      th.scope = 'row';
      r.appendChild(th);
      r.appendChild(crea('td', c.chiamate.toLocaleString('it-IT')));
      var token = (c.ingresso + c.uscita).toLocaleString('it-IT');
      if (c.nonDichiarate) { incompleti = true; token = c.nonDichiarate === c.chiamate ? 'non dichiarati' : token + ' *'; }
      r.appendChild(crea('td', token));
    });
    box.appendChild(t);
    if (incompleti) box.appendChild(crea('p', '* Per alcune richieste il fornitore non ha dichiarato i token: il totale vero è più alto.', 'nota'));
  }

  // --- Scheda -----------------------------------------------------------------

  function tipoScelto() {
    return stato.tipi.filter(function (t) { return t.tipo === $('c-tipo').value; })[0];
  }

  function suTipo() {
    $('nota-tipo').textContent = $('c-tipo').value === 'openai'
      ? 'Va bene anche per i server locali come Ollama, llama.cpp e vLLM: per Ollama l’indirizzo di solito è http://localhost:11434/v1.'
      : '';
  }

  function apriScheda(c) {
    inModifica = c;
    $('t-scheda').textContent = c ? 'Modifica «' + c.nome + '»' : 'Nuovo modello';
    $('c-tipo').textContent = '';
    stato.tipi.forEach(function (t) { $('c-tipo').appendChild(new Option(t.nome, t.tipo)); });
    $('c-tipo').value = c ? c.tipo : stato.tipi[0].tipo;
    $('c-nome').value = c ? c.nome : '';
    $('c-indirizzo').value = c ? c.indirizzo : tipoScelto().indirizzo;
    $('c-modello').value = c ? c.modello : '';
    $('c-chiave').value = '';
    $('c-chiave').disabled = !stato.puoSalvareChiavi;
    $('c-chiave').placeholder = c && c.haChiave ? 'Chiave salvata: scrivi qui per sostituirla' : '';
    $('nota-chiave').textContent = stato.puoSalvareChiavi
      ? 'Dopo il salvataggio non si può più rileggere. Se il server locale non la chiede, lasciala vuota.'
      : 'Su questo server le chiavi non si possono salvare: manca il segreto per cifrarle. Chi lo gestisce deve impostare DIFFEREN_LIVE_MODELLI_SECRET (almeno 32 byte) e riavviare. Intanto puoi collegare modelli che non chiedono una chiave.';
    $('c-errore').textContent = '';
    ['c-nome', 'c-indirizzo', 'c-modello'].forEach(function (id) { $(id).removeAttribute('aria-invalid'); });
    suTipo();
    $('scheda').showModal();
    $(c ? 'c-nome' : 'c-tipo').focus();
  }

  $('aggiungi').addEventListener('click', function () { apriScheda(null); });
  $('annulla').addEventListener('click', function () { $('scheda').close(); });
  $('scheda').addEventListener('close', function () { $('c-chiave').value = ''; });
  $('c-tipo').addEventListener('change', function () {
    // L'indirizzo proposto segue il tipo, ma non cancella ciò che uno ha scritto.
    var proposti = stato.tipi.map(function (t) { return t.indirizzo; });
    if (!$('c-indirizzo').value || proposti.indexOf($('c-indirizzo').value) !== -1) $('c-indirizzo').value = tipoScelto().indirizzo;
    suTipo();
  });

  function occupa(form, si) {
    form.querySelectorAll('button[type=submit]').forEach(function (b) { b.disabled = si; });
  }

  $('collegamento').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var primo = null;
    ['c-nome', 'c-indirizzo', 'c-modello'].forEach(function (id) {
      var manca = !$(id).value.trim();
      if (manca) { $(id).setAttribute('aria-invalid', 'true'); primo = primo || id; } else $(id).removeAttribute('aria-invalid');
    });
    if (primo) {
      $('c-errore').textContent = 'Completa nome, indirizzo e modello.';
      $(primo).focus();
      return;
    }
    var dati = {
      tipo: $('c-tipo').value, nome: $('c-nome').value, indirizzo: $('c-indirizzo').value,
      modello: $('c-modello').value, chiave: $('c-chiave').value,
    };
    $('c-errore').textContent = '';
    occupa(ev.target, true);
    chiama('POST', 'collegamenti' + (inModifica ? '/' + inModifica.id : ''), dati).then(function (d) {
      $('scheda').close();
      avvisa('Modello salvato.');
      var b = $('elenco').querySelector('[data-fuoco="modifica-' + d.id + '"]');
      if (b) b.focus();
      provaModello(d.id);
    }).catch(function (e) { $('c-errore').textContent = e.message; }).then(function () { occupa(ev.target, false); });
  });

  // --- Conferma, scelte, limiti, accesso ----------------------------------------

  function chiedi(domanda, si, azione) {
    var d = $('conferma');
    $('t-conferma').textContent = domanda;
    $('conferma-si').textContent = si;
    d.returnValue = 'no';
    d.onclose = function () {
      if (d.returnValue !== 'si') return;
      azione().catch(function (e) { avvisa(e.message, true); }).then(function () { $('contenuto').focus(); });
    };
    d.showModal();
  }

  function invia(form, percorso, dati, fatto) {
    occupa(form, true);
    chiama('POST', percorso, dati).then(function () { avvisa(fatto); }, function (e) { avvisa(e.message, true); })
      .then(function () { occupa(form, false); $('avviso').scrollIntoView({ block: 'nearest' }); });
  }

  $('scelte').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var compiti = {};
    Object.keys(COMPITI).forEach(function (k) { compiti[k] = $('s-' + k).value || null; });
    invia(ev.target, 'scelte', { predefinito: $('s-predefinito').value || null, compiti: compiti, riserva: $('s-riserva').value || null }, 'Scelte salvate.');
  });

  document.querySelectorAll('input[name=ammessi]').forEach(function (r) {
    r.addEventListener('change', function () { $('ammessi-dettaglio').hidden = r.value !== 'elenco'; });
  });

  $('limiti').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var modo = document.querySelector('input[name=ammessi]:checked').value;
    var ammessi = modo === 'tutti' ? null : ['casa'];
    if (modo === 'elenco') {
      ammessi = $('ammessi-host').value.split(/\s+/).filter(Boolean);
      if ($('ammessi-casa').checked) ammessi.push('casa');
      if ($('ammessi-comando').checked) ammessi.push('comando');
      if (ammessi.length === 0) { avvisa('Scrivi almeno un fornitore ammesso.', true); $('ammessi-host').focus(); return; }
    }
    invia(ev.target, 'limiti', { ammessi: ammessi, tetto: $('tetto').value || null }, 'Limiti salvati.');
  });

  $('accesso').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var chiave = $('accesso-chiave').value;
    occupa(ev.target, true);
    chiama('POST', 'accesso', { chiave: chiave })
      .then(function () { return chiama('GET', 'stato'); })
      .then(function () { avvisa(''); $('accesso-chiave').value = ''; $('contenuto').focus(); }, function (e) { avvisa(e.message, true); $('accesso-chiave').select(); })
      .then(function () { occupa(ev.target, false); });
  });

  $('esci').addEventListener('click', function () {
    chiama('POST', 'uscita').then(function () { stato = null; esiti = {}; $('elenco').textContent = ''; mostraAccesso(); avvisa('Sei uscito.'); }, function (e) { avvisa(e.message, true); });
  });

  chiama('GET', 'stato').catch(function (e) { if ($('accesso').hidden) avvisa(e.message, true); });
})();
