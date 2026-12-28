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
  function bottone(testo, id, azione, corpo, conferma, classe) {
    var b = crea('button', testo, classe);
    b.type = 'button';
    b.addEventListener('click', function () {
      if (conferma && !window.confirm(conferma)) return;
      esegui(b, id, azione, corpo);
    });
    return b;
  }
  function esegui(b, id, azione, corpo) {
    b.disabled = true;
    return chiama('POST', encodeURIComponent(id) + '/' + azione, corpo).then(function (d) {
      if (azione === 'link') delete bozze[id];
      avvisa('');
      disegna(d);
    }, function (e) { b.disabled = false; avvisa(e.message, true); });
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

  function scheda(p) {
    var s = crea('section');
    s.appendChild(crea('h2', p.id));
    if (p.live) {
      s.appendChild(crea('p', p.live.relatore ? 'Sala aperta: chiunque abbia l’indirizzo vede la slide corrente.' : 'Sala aperta, ma la regia è scaduta: chiudila e riaprila.'));
      riga(s, [p.live.relatore && apri('Guida la presentazione', p.live.relatore), apri('Schermo', p.live.schermo), apri('Voto e domande', p.live.vota)]);
      riga(s, [bottone('Chiudi la sala', p.id, 'chiudi', {}, p.seguito ? 'Chiudere la sala? Domande senza risposta ed esiti dei sondaggi passano alla pagina Seguito.' : 'Chiudere la sala? Voti e domande di questa sessione si perdono.', 'pericolo')]);
    } else riga(s, [bottone('Apri la sala', p.id, 'avvia', {}, '', 'primario')]);
    riga(s, [
      p.prova ? apri('Sala di prova', p.prova) : bottone('Prepara la sala di prova', p.id, 'prova'),
      p.versioni && apri('Versioni', p.versioni),
      p.seguito && apri('Seguito', p.seguito),
      p.continua && apri('Domande dopo l’incontro', p.continua),
    ]);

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

  function disegna(d) {
    mostra(true);
    $('modelli').textContent = '';
    if (d.modelli) $('modelli').appendChild(apri('Impostazioni dei modelli', d.modelli));
    var el = $('presentazioni');
    el.textContent = '';
    if (d.presentazioni.length === 0) el.appendChild(crea('p', 'Nessuna presentazione sul server.'));
    d.presentazioni.forEach(function (p) { el.appendChild(scheda(p)); });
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
