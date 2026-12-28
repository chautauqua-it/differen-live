// «Lenti» nella vista del relatore: abbina con il codice, crea un link, elenca,
// concede o toglie le frecce, revoca.
(function () {
  'use strict';
  function el(id) { return document.getElementById(id); }
  var cfg = JSON.parse(el('dl-config').textContent);
  var url = '/live/' + encodeURIComponent(cfg.presentationId) + '/lenti';
  var pannello = el('ln-pannello');
  var nuova = null;
  var giro = 0;

  function dici(testo) { el('ln-messaggio').textContent = testo; }
  function chiama(corpo) {
    return fetch(url, {
      method: corpo ? 'POST' : 'GET',
      headers: Object.assign({ 'x-regia-token': cfg.regiaToken }, corpo ? { 'content-type': 'application/json' } : {}),
      body: corpo ? JSON.stringify(corpo) : undefined,
    }).then(function (r) { return r.json(); });
  }
  function comanda(corpo) {
    dici('');
    return chiama(corpo).then(function (r) {
      if (r.lenti) disegna(r.lenti);
      if (!r.ok) dici(r.message);
      return r;
    }, function () { dici('Connessione assente, riprova.'); return { ok: false }; });
  }

  function crea(tag, classe, testo, padre) {
    var e = document.createElement(tag);
    e.className = classe;
    e.textContent = testo;
    padre.appendChild(e);
    return e;
  }
  function bottone(testo, classe, padre, fai) {
    var b = crea('button', 'dl-azione' + classe, testo, padre);
    b.type = 'button';
    b.addEventListener('click', function () { fai(b); });
  }

  var disegnate = '';
  function disegna(lenti) {
    el('ln-apri').textContent = 'Lenti' + (lenti.length ? ' ' + lenti.length : '');
    if (nuova && !lenti.some(function (l) { return l.id === nuova.id; })) nuova = null;
    el('ln-conferma').hidden = !nuova;
    // Ridisegna solo se cambia: un tocco a metà non deve andare perso.
    var ora = JSON.stringify(lenti);
    if (ora === disegnate) return;
    disegnate = ora;
    var elenco = el('ln-elenco');
    elenco.textContent = '';
    lenti.forEach(function (l) {
      var scheda = crea('div', 'dl-scheda ln-voce', '', elenco);
      var nome = crea('strong', '', '', scheda);
      crea('i', 'dl-status-dot', '', nome).dataset.state = l.collegato ? 'connesso' : '';
      nome.appendChild(document.createTextNode(l.nome));
      crea('div', 'dl-meta', (l.collegato ? 'Collegate' : l.tipo === 'link' ? 'Non ancora aperto' : 'Perse: riprendono appena torna la rete') +
        ' · ' + (l.frecce ? 'possono cambiare punto' : 'solo lettura'), scheda);
      var azioni = crea('div', 'dl-azioni', '', scheda);
      if (l.url) {
        bottone('Copia link', '', azioni, function (b) {
          navigator.clipboard.writeText(l.url).then(function () { b.textContent = 'Copiato ✓'; }, function () { prompt('Copia il link:', l.url); });
        });
      }
      bottone(l.frecce ? 'Togli le frecce' : 'Dai le frecce', '', azioni, function () { comanda({ azione: 'permesso', id: l.id, frecce: !l.frecce }); });
      bottone('Revoca', ' sc-pericolo', azioni, function () { comanda({ azione: 'revoca', id: l.id }); });
    });
  }

  function aggiorna() {
    clearTimeout(giro);
    chiama().then(function (r) {
      if (!r.ok) return;
      el('ln-indirizzo').textContent = r.indirizzo.replace(/^https?:\/\//, '');
      disegna(r.lenti);
    }).catch(function () { /* al prossimo giro */ }).then(function () {
      clearTimeout(giro);
      giro = setTimeout(aggiorna, pannello.hidden ? 15000 : 2500);
    });
  }

  function apri(si) {
    pannello.hidden = !si;
    dici('');
    if (si) { aggiorna(); pannello.focus(); } else el('ln-apri').focus();
  }
  el('ln-apri').addEventListener('click', function () { apri(true); });
  el('ln-chiudi').addEventListener('click', function () { apri(false); });
  pannello.addEventListener('keydown', function (e) { if (e.key === 'Escape') apri(false); });
  // Qui si scorre e si tocca: mai cambiare punto per sbaglio.
  pannello.addEventListener('touchstart', function (e) { e.stopPropagation(); }, { passive: true });

  el('ln-abbina').addEventListener('submit', function (e) {
    e.preventDefault();
    var campo = el('ln-codice');
    if (!campo.value.trim()) { dici('Scrivi il codice che vedi sulle lenti.'); return; }
    comanda({ azione: 'abbina', codice: campo.value, frecce: el('ln-frecce').checked }).then(function (r) {
      if (!r.ok) return;
      campo.value = '';
      campo.blur();
      nuova = r.abbinato;
      el('ln-conferma-parola').textContent = nuova.parola;
      el('ln-conferma').hidden = false;
      pannello.scrollTop = 0;
    });
  });
  el('ln-conferma-si').addEventListener('click', function () { nuova = null; el('ln-conferma').hidden = true; });
  el('ln-conferma-no').addEventListener('click', function () { if (nuova) comanda({ azione: 'revoca', id: nuova.id }); });
  el('ln-crea').addEventListener('click', function () { comanda({ azione: 'crea', frecce: el('ln-frecce').checked }); });

  aggiorna();
})();
