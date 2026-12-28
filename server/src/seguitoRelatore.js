// Promesse e decisioni segnate mentre si parla. Un tocco basta: la voce è già
// salvata, con la slide aperta; testo, responsabile e scadenza si aggiungono
// quando si può. Testi solo con textContent e value, mai HTML dai dati.
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var cfg = JSON.parse($('dl-config').textContent);
  var url = '/live/' + encodeURIComponent(cfg.presentationId) + '/seguito';
  var NOMI = { promessa: 'Promessa', decisione: 'Decisione' };
  var pannello = $('dl-segnate-panel');
  var schede = new Map();
  var ultima = null;
  var promesse = new Set();
  var timer = 0;

  function chiama(corpo) {
    return fetch(url, {
      method: corpo ? 'POST' : 'GET',
      headers: Object.assign({ 'x-regia-token': cfg.regiaToken }, corpo ? { 'content-type': 'application/json' } : {}),
      body: corpo ? JSON.stringify(corpo) : undefined,
    }).then(function (r) { return r.json(); }, function () { throw new Error('Connessione assente: non è stato salvato, riprova.'); })
      .then(function (d) {
        if (!d.ok) throw new Error(d.message);
        disegna(d.voci);
        return d.voce;
      });
  }

  function crea(tag, testo, classe) {
    var el = document.createElement(tag);
    if (testo) el.textContent = testo;
    if (classe) el.className = classe;
    return el;
  }
  function dove(v) {
    return NOMI[v.tipo] + (v.slide ? ' · slide ' + v.slide.numero + (v.slide.titolo ? ' «' + v.slide.titolo + '»' : '') : '') +
      ' · ' + new Date(v.quando).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
  }

  function mostraEsito(testo, voce, errore) {
    ultima = voce;
    $('dl-segnata-testo').textContent = testo;
    $('dl-segnata').toggleAttribute('data-errore', !!errore);
    $('dl-segnata-scrivi').hidden = $('dl-segnata-togli').hidden = !voce;
    $('dl-segnata').hidden = false;
    clearTimeout(timer);
    // Un errore resta finché non si riprova: vuol dire che la promessa non c'è.
    if (!errore) timer = setTimeout(function () { $('dl-segnata').hidden = true; }, 15000);
  }

  function scheda(v) {
    var el = crea('div', '', 'dl-scheda');
    el.appendChild(crea('div', dove(v), 'dl-meta'));
    var campi = crea('div', '', 'dl-segnate-campi');
    var esito = crea('div', '', 'dl-meta');
    esito.setAttribute('role', 'status');
    [['testo', 'Che cosa', 'text', 500], ['responsabile', 'Chi (facoltativo)', 'text', 80], ['scadenza', 'Entro (facoltativo)', 'date']].forEach(function (c) {
      var i = crea('input');
      i.type = c[2];
      i.dataset.campo = c[0];
      if (c[3]) i.maxLength = c[3];
      i.value = v[c[0]] || '';
      if (c[2] === 'date') {
        var l = crea('label', c[1]);
        l.appendChild(i);
        campi.appendChild(l);
      } else {
        i.placeholder = c[1];
        i.setAttribute('aria-label', c[1]);
        campi.appendChild(i);
      }
      i.addEventListener('change', function () {
        var corpo = { azione: 'completa', id: v.id };
        corpo[c[0]] = i.value;
        esito.textContent = 'Salvo…';
        chiama(corpo).then(function () { esito.textContent = 'Salvata ✓'; }, function (e) { esito.textContent = 'Non salvata: ' + e.message; });
      });
    });
    el.appendChild(campi);
    var azioni = crea('div', '', 'dl-azioni');
    var togli = crea('button', 'Togli', 'dl-azione');
    togli.addEventListener('click', function () {
      if (window.confirm('Togliere questa voce?')) chiama({ azione: 'togli', id: v.id }).catch(function (e) { $('dl-segnate-messaggio').textContent = e.message; });
    });
    azioni.appendChild(togli);
    el.appendChild(esito);
    el.appendChild(azioni);
    return el;
  }

  // relatore.js ridisegna le domande a ogni voto: lo stato del pulsante si rimette ogni volta.
  function aggiornaDomande() {
    document.querySelectorAll('[data-azione="seguito-prometti"]').forEach(function (b) {
      b.disabled = promesse.has(b.dataset.id);
      b.textContent = b.disabled ? 'Promessa ✓' : 'Rispondo dopo';
    });
  }
  new MutationObserver(aggiornaDomande).observe($('dl-domande-elenco'), { childList: true });

  // Le schede già aperte non si ridisegnano: il testo in scrittura non si tocca.
  function disegna(voci) {
    var vive = new Set(voci.map(function (v) { return v.id; }));
    schede.forEach(function (el, id) { if (!vive.has(id)) { el.remove(); schede.delete(id); } });
    voci.forEach(function (v) {
      if (schede.has(v.id)) return;
      var el = scheda(v);
      schede.set(v.id, el);
      $('dl-segnate-elenco').prepend(el);
    });
    $('dl-segnate-toggle').textContent = 'Segnate (' + voci.length + ')';
    $('dl-segnate-vuoto').hidden = voci.length > 0;
    $('dl-segnate-messaggio').textContent = '';
    promesse = new Set(voci.map(function (v) { return v.domandaId; }));
    aggiornaDomande();
  }

  function segna(btn, corpo) {
    if (btn.disabled) return;
    btn.disabled = true;
    chiama(corpo).then(function (v) {
      mostraEsito(NOMI[v.tipo] + ' segnata' + (v.slide ? ', slide ' + v.slide.numero : ''), v);
    }, function (e) { mostraEsito(e.message, null, true); }).then(function () { btn.disabled = false; });
  }
  ['promessa', 'decisione'].forEach(function (tipo) {
    $('dl-segna-' + tipo).addEventListener('click', function (e) { segna(e.currentTarget, { azione: 'segna', tipo: tipo }); });
  });

  // «Rispondo dopo» sta nella scheda della domanda, disegnata da relatore.js: qui si intercetta prima che diventi un comando di regia.
  document.addEventListener('click', function (e) {
    var btn = e.target.closest('[data-azione="seguito-prometti"]');
    if (!btn) return;
    e.stopPropagation();
    btn.disabled = true;
    chiama({ azione: 'prometti', domanda: btn.dataset.id }).then(function (v) {
      mostraEsito('Promessa segnata: rispondi dopo', v);
    }, function (err) { btn.disabled = false; $('dl-domande-messaggio').textContent = err.message; });
  }, true);

  function apri(id) {
    pannello.hidden = false;
    $('dl-segnata').hidden = true;
    var el = schede.get(id);
    if (el) { el.scrollIntoView({ block: 'center' }); el.querySelector('input').focus(); }
  }
  $('dl-segnate-toggle').addEventListener('click', function () { apri(); });
  $('dl-segnate-chiudi').addEventListener('click', function () { pannello.hidden = true; });
  $('dl-segnata-scrivi').addEventListener('click', function () { apri(ultima.id); });
  $('dl-segnata-togli').addEventListener('click', function () {
    chiama({ azione: 'togli', id: ultima.id }).then(function () { mostraEsito('Tolta.', null); }, function (e) { mostraEsito(e.message, null, true); });
  });
  // Nel pannello si scorre e si scrive: mai cambiare slide per sbaglio.
  pannello.addEventListener('touchstart', function (e) { e.stopPropagation(); }, { passive: true });

  chiama().catch(function (e) { mostraEsito(e.message, null, true); });
})();
