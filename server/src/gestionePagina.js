// Pagina di gestione. Nomi e indirizzi entrano solo con textContent e href.
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var csrf = '';
  var bozze = {};

  function crea(tag, testo, classe) {
    var el = document.createElement(tag);
    if (testo !== undefined) el.textContent = testo;
    if (classe) el.className = classe;
    return el;
  }
  function avvisa(testo, errore) {
    $('avviso').textContent = testo || '';
    $('avviso').toggleAttribute('data-errore', !!errore);
  }
  function mostra(dentro) {
    $('accesso').hidden = dentro;
    $('pannello').hidden = $('esci').hidden = !dentro;
    if (!dentro) $('accesso-chiave').focus();
  }
  function chiama(metodo, percorso, corpo) {
    return fetch('/gestione/api/' + percorso, {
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
    }, function () { throw new Error('Collegamento assente: riprova.'); });
  }
  var ultimoStato = null;
  function bottone(testo, id, azione, corpo, conferma, classe) {
    var b = crea('button', testo, classe);
    b.type = 'button';
    b.addEventListener('click', function () {
      if (azione === '__modifica') {
        var def = (ultimoStato && ultimoStato.appunti || []).filter(function (a) { return a.id === id; })[0];
        apriFormAppunti(def || { id: id, titolo: '', punti: [], sondaggi: [] });
        return;
      }
      if (conferma && !window.confirm(conferma)) return;
      esegui(b, id, azione, corpo);
    });
    return b;
  }
  function esegui(b, id, azione, corpo) {
    b.disabled = true;
    var percorso = azione.indexOf('appunti/') === 0 ? azione : encodeURIComponent(id) + '/' + azione;
    return chiama('POST', percorso, corpo).then(function (d) {
      if (azione === 'link') delete bozze[id];
      avvisa('');
      disegna(d);
    }, function (e) {
      b.disabled = false;
      // The notice at the top already says it, and goes away when the update is over.
      if (e.message === $('manutenzione').textContent) { avvisa(''); segnala(true); } else avvisa(e.message, true);
    });
  }
  function apri(testo, url) {
    var a = crea('a', testo);
    a.href = url;
    a.target = '_blank';
    a.rel = 'noopener';
    return a;
  }
  function copia(url) {
    var b = crea('button', 'Copia link');
    b.type = 'button';
    b.addEventListener('click', function () {
      navigator.clipboard.writeText(url).then(function () { b.textContent = 'Copiato ✓'; }, function () { window.prompt('Copia il link:', url); });
    });
    return b;
  }
  function riga(el, figli) {
    var d = crea('div', undefined, 'azioni');
    figli.filter(Boolean).forEach(function (x) { d.appendChild(x); });
    el.appendChild(d);
  }
  function data(iso) { return new Date(iso).toLocaleDateString('it-IT', { dateStyle: 'medium' }); }

  function apriFormAppunti(def) {
    $('senza-slide-form').hidden = false;
    $('senza-slide-id').value = def ? def.id : '';
    $('senza-slide-titolo').value = def ? def.titolo : '';
    $('senza-slide-punti').value = def ? def.punti.join('\n\n') : '';
    $('senza-slide-sondaggi').textContent = '';
    (def ? def.sondaggi : []).forEach(aggiungiSondaggio);
    $('senza-slide-domande').checked = !!(def && def.domandeAperteAllAvvio);
    $('senza-slide-titolo').focus();
  }
  function aggiungiSondaggio(s) {
    var d = crea('div', undefined, 'sondaggio');
    var campo = function (etichetta, tag, valore) {
      var l = crea('label', etichetta);
      var i = crea(tag);
      i.value = valore;
      l.appendChild(i);
      d.appendChild(l);
      return i;
    };
    var domanda = campo('Domanda', 'input', s ? s.domanda : '');
    domanda.maxLength = 300;
    campo('Opzioni, una per riga (almeno due)', 'textarea', s ? s.opzioni.join('\n') : '').rows = 4;
    var togli = crea('button', 'Togli questo sondaggio', 'pericolo');
    togli.type = 'button';
    togli.addEventListener('click', function () { d.remove(); });
    d.appendChild(togli);
    $('senza-slide-sondaggi').appendChild(d);
    return domanda;
  }
  function chiudiFormAppunti() {
    $('senza-slide-form').hidden = true;
    $('senza-slide-form').reset();
  }

  function scheda(p) {
    var s = crea('section');
    s.appendChild(crea('h2', p.senzaSlide ? p.titolo + ' (senza slide)' : p.id));
    if (p.senzaSlide) {
      riga(s, [
        bottone('Modifica appunti', p.id, '__modifica', null),
        bottone('Elimina appunti', p.id, 'appunti/elimina', { id: p.id }, 'Eliminare questo incontro senza slide? Non si può annullare.', 'pericolo'),
      ]);
    }
    if (p.live) {
      s.appendChild(crea('p', p.live.relatore ? p.senzaSlide ? 'Sala aperta. Gli appunti si vedono solo nella regia; se li modifichi, valgono dalla prossima apertura.' : 'Sala aperta: chiunque abbia l’indirizzo vede la slide corrente.' : 'Sala aperta, ma la regia è scaduta: chiudila e riaprila.'));
      riga(s, [p.live.relatore && apri(p.senzaSlide ? 'Apri la regia' : 'Guida la presentazione', p.live.relatore), apri('Schermo', p.live.schermo), apri('Voto e domande', p.live.vota)]);
      riga(s, [bottone('Chiudi la sala', p.id, 'chiudi', {}, p.seguito ? 'Chiudere la sala? Domande senza risposta ed esiti dei sondaggi passano alla pagina Seguito.' : 'Chiudere la sala? Voti e domande di questa sessione si perdono.', 'pericolo')]);
    } else riga(s, [bottone('Apri la sala', p.id, 'avvia', {}, '', 'primario')]);
    riga(s, [
      p.senzaSlide ? null : p.prova ? apri('Sala di prova', p.prova) : bottone('Prepara la sala di prova', p.id, 'prova'),
      p.versioni && apri('Versioni', p.versioni),
      p.seguito && apri('Seguito', p.seguito),
      p.continua && apri('Domande dopo l’incontro', p.continua),
    ]);

    if (p.senzaSlide) return s;
    var det = crea('details');
    det.open = p.link.length > 0 || !!bozze[p.id];
    det.appendChild(crea('summary', 'Link personali (' + p.link.length + ')'));
    p.link.forEach(function (l) {
      var li = crea('div', undefined, 'scheda-risposta');
      li.appendChild(crea('strong', l.nome));
      li.appendChild(crea('div', l.revocato ? 'Revocato' : 'Fino al ' + data(l.scade), 'scheda-citazione'));
      if (!l.revocato) riga(li, [copia(l.url), apri('Apri', l.url), bottone('Revoca', p.id, 'revoca', { link: l.id }, 'Revocare il link di «' + l.nome + '»? Non si può annullare.', 'pericolo')]);
      det.appendChild(li);
    });
    var f = crea('form');
    var b = bozze[p.id] || { nome: '', giorni: 90 };
    var campo = function (nome, etichetta, tipo) {
      var l = crea('label', etichetta);
      var i = crea('input');
      i.type = tipo;
      i.required = true;
      i.value = b[nome];
      if (tipo === 'number') { i.min = 1; i.max = 365; } else i.maxLength = 80;
      i.addEventListener('input', function () { b[nome] = i.value; bozze[p.id] = b; });
      l.appendChild(i);
      f.appendChild(l);
    };
    campo('nome', 'Per chi è', 'text');
    campo('giorni', 'Vale per (giorni)', 'number');
    var crea2 = crea('button', 'Crea link');
    crea2.type = 'submit';
    f.appendChild(crea2);
    f.addEventListener('submit', function (ev) { ev.preventDefault(); esegui(crea2, p.id, 'link', { nome: b.nome, giorni: Number(b.giorni) }); });
    det.appendChild(f);
    s.appendChild(det);
    return s;
  }

  /** During an update: the notice stays until the service says it is over. Only the notice changes, not what is being written. */
  var attesaFine;
  function segnala(attiva) {
    clearTimeout(attesaFine);
    $('manutenzione').hidden = !attiva;
    if (attiva) attesaFine = setTimeout(function () {
      chiama('GET', 'stato').then(function (d) { segnala(d.manutenzione); }, function () { segnala(!$('pannello').hidden); });
    }, 10000);
  }

  function disegna(d) {
    mostra(true);
    segnala(d.manutenzione);
    ultimoStato = d;
    $('modelli').textContent = '';
    if (d.modelli) $('modelli').appendChild(apri('Impostazioni dei modelli', d.modelli));
    $('senza-slide-sezione').hidden = !d.appuntiDisponibile;
    var el = $('presentazioni');
    el.textContent = '';
    if (d.presentazioni.length === 0) el.appendChild(crea('p', 'Nessuna presentazione sul server.'));
    d.presentazioni.forEach(function (p) { el.appendChild(scheda(p)); });
  }

  function leggiSondaggi() {
    return Array.prototype.map.call(document.querySelectorAll('.sondaggio'), function (d) {
      return { domanda: d.querySelector('input').value.trim(), opzioni: d.querySelector('textarea').value.split('\n').map(function (o) { return o.trim(); }).filter(Boolean) };
    }).filter(function (s) { return s.domanda || s.opzioni.length; });
  }
  if ($('senza-slide-nuovo')) {
    $('senza-slide-nuovo').addEventListener('click', function () { apriFormAppunti(null); });
    $('senza-slide-aggiungi').addEventListener('click', function () { aggiungiSondaggio(null).focus(); });
    $('senza-slide-annulla').addEventListener('click', chiudiFormAppunti);
    $('senza-slide-form').addEventListener('submit', function (ev) {
      ev.preventDefault();
      var id = $('senza-slide-id').value || undefined;
      var corpo = {
        id: id,
        titolo: $('senza-slide-titolo').value,
        punti: $('senza-slide-punti').value.split(/\n\s*\n/).map(function (p) { return p.trim(); }).filter(Boolean),
        sondaggi: leggiSondaggi(),
        domandeAperteAllAvvio: $('senza-slide-domande').checked,
      };
      var b = ev.target.querySelector('button[type=submit]');
      b.disabled = true;
      chiama('POST', 'appunti/salva', corpo).then(function (d) {
        b.disabled = false;
        chiudiFormAppunti();
        avvisa('');
        disegna(d);
      }, function (e) { b.disabled = false; avvisa(e.message, true); });
    });
  }

  $('accesso').addEventListener('submit', function (ev) {
    ev.preventDefault();
    chiama('POST', 'accesso', { chiave: $('accesso-chiave').value.trim() }).then(function (d) {
      $('accesso-chiave').value = '';
      avvisa('');
      disegna(d);
    }, function (e) { avvisa(e.message, true); });
  });
  $('esci').addEventListener('click', function () {
    chiama('POST', 'uscita').then(function () { mostra(false); $('presentazioni').textContent = ''; avvisa('Sei uscito.'); }, function (e) { avvisa(e.message, true); });
  });
  chiama('GET', 'stato').then(disegna, function (e) { if ($('accesso').hidden) avvisa(e.message, true); });
})();
