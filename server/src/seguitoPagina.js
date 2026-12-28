// Pagina «Seguito». Stesso schema di accesso e CSRF delle altre pagine di
// amministrazione. Le domande sono testo libero del pubblico: entrano solo con
// textContent e value, mai come HTML.
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var cfg = JSON.parse($('config').textContent);
  var base = encodeURIComponent(cfg.presentationId);
  var TIPI = { promessa: 'Promessa', decisione: 'Decisione', domanda: 'Domanda senza risposta', sondaggio: 'Sondaggio' };
  var csrf = '';
  var stato = null;
  /** Voci in modifica: i testi non salvati sopravvivono a ogni ridisegno. */
  var bozze = new Map();
  var scelte = new Set();
  /** Ultimo testo messo nel riquadro dalla pagina: se è diverso, la persona lo ha cambiato. */
  var bozzaMessa = '';
  var bozzaServer = null;

  function crea(tag, testo, classe) {
    var el = document.createElement(tag);
    if (testo !== undefined) el.textContent = testo;
    if (classe) el.className = classe;
    return el;
  }
  function bottone(testo, azione, classe) {
    var b = crea('button', testo, classe);
    b.type = 'button';
    b.addEventListener('click', function () { azione(b); });
    return b;
  }
  function avvisa(testo, errore) {
    $('avviso').textContent = testo || '';
    $('avviso').toggleAttribute('data-errore', !!errore);
    if (errore) $('avviso').scrollIntoView({ block: 'nearest' });
  }
  function mostra(dentro) {
    $('accesso').hidden = dentro;
    $('pannello').hidden = $('esci').hidden = !dentro;
    if (!dentro) $('accesso-chiave').focus();
  }
  function chiama(metodo, percorso, corpo) {
    return fetch('/seguito/api/' + percorso, {
      method: metodo,
      credentials: 'same-origin',
      headers: metodo === 'POST' ? { 'content-type': 'application/json', 'x-csrf-token': csrf } : {},
      body: metodo === 'POST' ? JSON.stringify(corpo || {}) : undefined,
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) {
        if (r.status === 401) mostra(false);
        if (!r.ok) throw new Error(d.message || 'Il servizio non risponde: riprova.');
        if (d.csrf) csrf = d.csrf;
        return d;
      });
    }, function () { throw new Error('Collegamento assente: controlla la rete e riprova.'); });
  }
  function sid() { return stato && stato.sessione ? stato.sessione.id : ''; }
  function leggi(id) { return chiama('GET', base + '/stato' + (id ? '/' + id : '')).then(disegna); }

  function esegui(btn, azione, corpo, messaggio, fatto) {
    btn.disabled = true;
    return chiama('POST', base + '/' + azione, Object.assign({ sessione: sid() }, corpo)).then(function (d) {
      if (fatto) fatto(d);
      avvisa(messaggio || '');
      disegna(d);
    }, function (e) { avvisa(e.message, true); }).then(function () { btn.disabled = false; });
  }

  function giorno(iso, opzioni) { return new Date(iso).toLocaleDateString('it-IT', opzioni || { dateStyle: 'medium' }); }

  // --- Voci --------------------------------------------------------------------

  function modulo(v) {
    var b = bozze.get(v.id);
    var f = crea('form', undefined, 'modulo');
    function campo(nome, etichetta, el, largo) {
      var l = crea('label', etichetta, largo ? 'largo' : '');
      el.value = b[nome];
      el.addEventListener('input', function () { b[nome] = el.value; });
      l.appendChild(el);
      f.appendChild(l);
      return el;
    }
    var testo = crea('textarea');
    testo.maxLength = 500;
    testo.rows = 3;
    campo('testo', 'Testo', testo, true);
    if (v.tipo !== 'sondaggio') {
      var chi = crea('input');
      chi.type = 'text';
      chi.maxLength = 80;
      campo('responsabile', 'Responsabile (facoltativo)', chi);
      var entro = crea('input');
      entro.type = 'date';
      campo('scadenza', 'Scadenza (facoltativa)', entro);
    }
    function salva(btn, approva) {
      return esegui(btn, 'modifica', { voce: v.id, rev: b.rev, testo: b.testo, responsabile: b.responsabile, scadenza: b.scadenza, approva: approva },
        approva ? 'Salvata e approvata.' : 'Salvata: resta da approvare.', function () { bozze.delete(v.id); });
    }
    var azioni = crea('div', undefined, 'azioni');
    var sa = crea('button', 'Salva e approva', 'primario');
    sa.type = 'submit';
    f.addEventListener('submit', function (ev) { ev.preventDefault(); salva(sa, true); });
    azioni.appendChild(sa);
    azioni.appendChild(bottone('Salva', function (btn) { salva(btn, false); }));
    azioni.appendChild(bottone('Annulla', function () { bozze.delete(v.id); disegnaVoci(); }));
    f.appendChild(azioni);
    return f;
  }

  function modifica(v) {
    bozze.set(v.id, { rev: v.rev, testo: v.testo, responsabile: v.responsabile || '', scadenza: v.scadenza || '' });
    disegnaVoci();
    document.querySelector('[data-voce="' + v.id + '"] textarea').focus();
  }

  function scheda(v) {
    var li = crea('li');
    li.dataset.voce = v.id;
    var testa = crea('div', undefined, 'scheda-testa');
    var tipo = crea('span', TIPI[v.tipo], 'tipo');
    tipo.dataset.tipo = v.tipo;
    testa.appendChild(tipo);
    testa.appendChild(crea('span', (v.slide ? 'slide ' + v.slide.numero + (v.slide.titolo ? ' «' + v.slide.titolo + '»' : '') + ' · ' : '') +
      (v.tipo === 'domanda' ? '' : new Date(v.quando).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })), 'scheda-data'));
    li.appendChild(testa);
    if (bozze.has(v.id)) {
      li.appendChild(modulo(v));
      return li;
    }
    li.appendChild(crea('div', v.testo || 'Segnata senza testo: scrivi di che cosa si tratta.', v.testo ? 'scheda-testo' : 'manca'));
    var dettagli = [v.responsabile, v.scadenza && 'entro il ' + giorno(v.scadenza + 'T12:00:00')].filter(Boolean).join(' · ');
    if (dettagli) li.appendChild(crea('div', dettagli));
    if (v.opzioni) {
      var ul = crea('ul', undefined, 'esiti');
      v.opzioni.forEach(function (o) { ul.appendChild(crea('li', o.testo + ': ' + o.voti)); });
      li.appendChild(ul);
    }
    if (v.unitaIn) li.appendChild(crea('div', 'Unita a un’altra voce', 'scheda-citazione'));

    var azioni = crea('div', undefined, 'azioni');
    var con = { voce: v.id, rev: v.rev };
    if (v.stato === 'scartata') {
      azioni.appendChild(bottone('Rimetti', function (b) { esegui(b, 'ripristina', con); }));
      azioni.appendChild(bottone('Elimina', function (b) { if (window.confirm('Eliminare per sempre questa voce?')) esegui(b, 'elimina-voce', con); }, 'pericolo'));
    } else {
      if (v.stato === 'da-rivedere' && v.testo) azioni.appendChild(bottone('Approva', function (b) { esegui(b, 'approva', con); }, 'primario'));
      azioni.appendChild(bottone(v.testo ? 'Modifica' : 'Scrivi', function () { modifica(v); }, v.testo ? '' : 'primario'));
      azioni.appendChild(bottone('Scarta', function (b) { esegui(b, 'scarta', con, 'Scartata: la ritrovi in fondo all’elenco.'); }));
      if (v.tipo !== 'sondaggio') {
        var l = crea('label', undefined, 'scegli');
        var c = crea('input');
        c.type = 'checkbox';
        c.checked = scelte.has(v.id);
        c.addEventListener('change', function () { if (c.checked) scelte.add(v.id); else scelte.delete(v.id); disegnaBarra(); });
        l.appendChild(c);
        l.appendChild(document.createTextNode('unisci'));
        azioni.appendChild(l);
      }
    }
    li.appendChild(azioni);
    return li;
  }

  function vociScelte() { return stato.sessione.voci.filter(function (v) { return scelte.has(v.id) && v.stato !== 'scartata'; }); }
  function disegnaBarra() {
    var n = stato.sessione ? vociScelte().length : 0;
    $('barra-unisci').hidden = n === 0;
    $('unisci').disabled = n < 2;
    $('unisci-conto').textContent = n === 1 ? 'Scegline almeno un’altra' : n + ' voci scelte';
  }

  function disegnaVoci() {
    var voci = stato.sessione ? stato.sessione.voci : [];
    ['da-rivedere', 'approvata', 'scartata'].forEach(function (s) {
      var ul = $('elenco-' + s);
      ul.textContent = '';
      voci.filter(function (v) { return v.stato === s; }).forEach(function (v) { ul.appendChild(scheda(v)); });
    });
    function quante(s) { return voci.filter(function (v) { return v.stato === s; }).length; }
    $('t-rivedere').textContent = 'Da rivedere (' + quante('da-rivedere') + ')';
    $('t-approvate').textContent = 'Approvate (' + quante('approvata') + ')';
    $('t-scartate').textContent = 'Scartate (' + quante('scartata') + ')';
    $('rivedere-vuoto').hidden = quante('da-rivedere') > 0;
    $('approvate-vuoto').hidden = quante('approvata') > 0;
    $('scartate').hidden = quante('scartata') === 0;
    disegnaBarra();
  }

  // --- Bozza, esportazioni, sessioni ---------------------------------------------

  function mettiBozza(testo) {
    $('bozza').value = bozzaMessa = testo || '';
    $('bozza-cambiata').hidden = true;
  }

  function disegnaBozza(cambiaIncontro) {
    var c = !!stato.bozza;
    $('bozza-vuota').hidden = c;
    $('bozza-corpo').hidden = !c;
    $('esporta-vuoto').hidden = c;
    $('esporta-corpo').hidden = !c;
    if (cambiaIncontro || stato.bozza !== bozzaServer) {
      // Il testo ritoccato a mano non si sovrascrive: si avvisa.
      if (cambiaIncontro || $('bozza').value === bozzaMessa) mettiBozza(stato.bozza);
      else $('bozza-cambiata').hidden = false;
      $('riscrittura').textContent = '';
      bozzaServer = stato.bozza;
    }
    $('riscrivi').hidden = !stato.modello;
    $('modello-nota').textContent = stato.modello
      ? 'Il modello riceve solo le frasi approvate di promesse e decisioni. Dove vanno: ' + stato.modello.destinazioni.join('; ') + '. Una frase che cambia numeri, date, nomi o impegni viene respinta.'
      : 'Nessun modello collegato per questo compito: la bozza funziona lo stesso.';
    ['csv', 'md', 'json'].forEach(function (t) { $('esporta-' + t).href = '/seguito/api/' + base + '/esporta/' + sid() + '.' + t; });
    $('consegna').hidden = !stato.connettore;
    $('consegna').textContent = 'Consegna: ' + stato.connettore;
  }

  function disegna(d) {
    var cambia = !!stato && sid() !== (d.sessione ? d.sessione.id : '');
    stato = d;
    mostra(true);
    $('titolo-presentazione').textContent = d.titolo;
    $('sala-aperta').hidden = !d.salaAperta;
    $('vuoto').hidden = !!d.sessione;
    $('lavoro').hidden = $('elimina-sessione').hidden = !d.sessione;
    $('scelta-sessione').hidden = d.sessioni.length < 2;
    $('sessione').textContent = '';
    d.sessioni.forEach(function (s) {
      var o = crea('option', giorno(s.iniziata, { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }) + ' (' + s.voci + ')' + (s.id === d.salaAperta ? ', in corso' : ''));
      o.value = s.id;
      $('sessione').appendChild(o);
    });
    $('sessione').value = sid();
    if (document.activeElement !== $('giorni')) $('giorni').value = d.conservazioneGiorni;
    if (cambia) { scelte.clear(); bozze.clear(); }
    disegnaVoci();
    disegnaBozza(cambia);
  }

  $('sessione').addEventListener('change', function (ev) { leggi(ev.target.value).catch(function (e) { avvisa(e.message, true); }); });
  $('chiudi-sala').addEventListener('click', function (ev) {
    if (!window.confirm('Chiudere la sala? Il pubblico non vedrà più la presentazione.')) return;
    esegui(ev.currentTarget, 'chiudi-sala', { sessione: stato.salaAperta }, 'Sala chiusa. Qui sotto trovi che cosa è rimasto.');
  });
  $('unisci').addEventListener('click', function (ev) {
    var voci = vociScelte().map(function (v) { return { id: v.id, rev: v.rev }; });
    esegui(ev.currentTarget, 'unisci', { voci: voci }, 'Unite: rileggi il testo e approva.', function () { scelte.clear(); });
  });
  $('unisci-annulla').addEventListener('click', function () { scelte.clear(); disegnaVoci(); });
  $('bozza-ricostruisci').addEventListener('click', function () { mettiBozza(stato.bozza); });

  $('copia').addEventListener('click', function () {
    navigator.clipboard.writeText($('bozza').value).then(function () { avvisa('Testo copiato.'); $('copia').textContent = 'Copiato ✓'; setTimeout(function () { $('copia').textContent = 'Copia'; }, 2000); },
      function () { $('bozza').select(); avvisa('Il browser non permette la copia: il testo è selezionato, copialo tu.', true); });
  });
  $('scarica').addEventListener('click', function () {
    var a = crea('a');
    a.href = URL.createObjectURL(new Blob([$('bozza').value], { type: 'text/plain;charset=utf-8' }));
    a.download = 'email-riepilogo.txt';
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
  });
  $('riscrivi').addEventListener('click', function (ev) {
    if ($('bozza').value !== bozzaMessa && !window.confirm('Le modifiche fatte a mano al testo si perdono. Continuare?')) return;
    $('riscrittura').textContent = 'Il modello sta riscrivendo…';
    var esito = '';
    esegui(ev.currentTarget, 'riscrivi', {}, '', function (d) {
      var r = d.riscrittura;
      mettiBozza(r.testo);
      esito = (r.riscritte === 1 ? 'Una frase riscritta.' : r.riscritte + ' frasi riscritte.') +
        r.respinte.map(function (x) { return '\nLasciata com’era: «' + x.testo + '» (' + x.motivo + ' nella proposta del modello)'; }).join('');
    }).then(function () { $('riscrittura').textContent = esito; });
  });
  $('consegna').addEventListener('click', function (ev) { esegui(ev.currentTarget, 'consegna', {}, 'Voci approvate consegnate: ' + stato.connettore + '.'); });
  $('giorni-salva').addEventListener('click', function (ev) { esegui(ev.currentTarget, 'conservazione', { giorni: Number($('giorni').value) }, 'Conservazione aggiornata.'); });
  $('elimina-sessione').addEventListener('click', function (ev) {
    if (window.confirm('Eliminare per sempre tutte le voci di questo incontro? Non si può annullare.')) esegui(ev.currentTarget, 'elimina-sessione', {}, 'Incontro eliminato.');
  });

  $('accesso').addEventListener('submit', function (ev) {
    ev.preventDefault();
    chiama('POST', 'accesso', { chiave: $('accesso-chiave').value.trim() }).then(function () { return leggi(); })
      .then(function () { $('accesso-chiave').value = ''; avvisa(''); $('contenuto').focus(); }, function (e) { avvisa(e.message, true); });
  });
  $('esci').addEventListener('click', function () {
    chiama('POST', 'uscita').then(function () { location.reload(); }, function (e) { avvisa(e.message, true); });
  });

  // A sala aperta il telefono può segnare altro mentre questa pagina è davanti.
  setInterval(function () {
    if (document.hidden || !stato || !stato.salaAperta || $('pannello').hidden || bozze.size > 0) return;
    chiama('GET', base + '/stato/' + sid()).then(function (d) {
      if (JSON.stringify([d.sessione, d.salaAperta]) !== JSON.stringify([stato.sessione, stato.salaAperta])) disegna(d);
    }, function () { /* il prossimo giro riprova */ });
  }, 10000);

  leggi().catch(function (e) { if ($('accesso').hidden) avvisa(e.message, true); });
})();
