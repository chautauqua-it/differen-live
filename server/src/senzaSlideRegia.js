// I comandi per il pubblico nella vista del relatore senza slide. Lo stato
// arriva da relatore.js con l'evento «dl-regia». Testi solo con textContent.
(function () {
  'use strict';
  function el(id) { return document.getElementById(id); }
  var cfg = JSON.parse(el('dl-config').textContent);
  var url = '/live/' + encodeURIComponent(cfg.presentationId) + '/comando';
  var stato = null;

  function crea(tag, classe, testo, padre) {
    var e = document.createElement(tag);
    e.className = classe;
    if (testo !== null) e.textContent = testo;
    if (padre) padre.appendChild(e);
    return e;
  }

  // --- Comandi: se uno non riesce, lo si dice dove si sta guardando ------------

  function dici(testo) {
    el('sz-avviso').textContent = testo;
    el('sz-avviso').hidden = !testo;
    Array.prototype.forEach.call(document.querySelectorAll('[data-avviso]'), function (a) { a.textContent = testo; });
  }
  function invia(azione, extra) {
    dici('');
    return fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-regia-token': cfg.regiaToken },
      body: JSON.stringify(Object.assign({ azione: azione }, extra || {})),
    }).then(function (r) { return r.json(); }).then(function (r) {
      if (!r.ok) dici('Non riuscito: ' + r.message + '.');
      return r.ok;
    }, function () { dici('Connessione assente: non è cambiato nulla, riprova.'); return false; });
  }

  // --- Pannelli -----------------------------------------------------------------

  var pannelli = { sondaggio: el('sz-pannello-sondaggio'), messaggio: el('sz-pannello-messaggio') };
  function apri(nome) {
    dici('');
    Object.keys(pannelli).forEach(function (k) { pannelli[k].hidden = k !== nome; });
    if (nome) { pannelli[nome].scrollTop = 0; pannelli[nome].focus(); }
  }
  Object.keys(pannelli).forEach(function (k) {
    var p = pannelli[k];
    p.querySelector('[data-chiudi]').addEventListener('click', function () { apri(''); });
    // Qui si scorre e si scrive: mai cambiare punto per sbaglio.
    p.addEventListener('touchstart', function (e) { e.stopPropagation(); }, { passive: true });
    p.addEventListener('keydown', function (e) { if (e.key === 'Escape') apri(''); });
  });

  // --- Pulsanti in primo piano ----------------------------------------------------

  el('sz-sondaggio').addEventListener('click', function () { apri('sondaggio'); });
  el('sz-messaggio').addEventListener('click', function () { apri('messaggio'); conta(); });
  el('sz-titolo').addEventListener('click', function () { invia('schermo-titolo'); });
  el('sz-togli').addEventListener('click', function () {
    if (stato && stato.senza.mostra === 'nero') invia('schermo-nero', { attiva: false });
    else invia('schermo-titolo');
  });
  el('sz-nero').addEventListener('click', function () { invia('schermo-nero', { attiva: !(stato && stato.senza.mostra === 'nero') }); });

  // --- Sondaggio --------------------------------------------------------------------

  // Un sondaggio nuovo chiude quello in corso: se qualcuno ha già votato, si chiede.
  function siPuo() {
    var p = stato && stato.poll;
    return !p || !p.open || p.totalVotes === 0 || confirm('Il sondaggio in corso si chiude e lascia il posto a questo. Procedo?');
  }
  function lancia(azione, extra, dopo) {
    if (!siPuo()) return;
    invia(azione, extra).then(function (ok) {
      if (!ok) return;
      if (dopo) dopo();
      pannelli.sondaggio.scrollTop = 0;
    });
  }
  el('sz-preparati').addEventListener('click', function (e) {
    var b = e.target.closest('[data-numero]');
    if (b) lancia('sondaggio-preparato', { numero: Number(b.dataset.numero) });
  });
  el('sz-nuovo').addEventListener('submit', function (e) {
    e.preventDefault();
    var opzioni = Array.prototype.map.call(document.querySelectorAll('.sz-opzione'), function (i) { return i.value.trim(); }).filter(Boolean);
    lancia('apri-sondaggio', { domanda: el('sz-domanda').value, opzioni: opzioni }, function () { el('sz-nuovo').reset(); });
  });

  var preparatiFatti = false;
  function disegnaPreparati(sondaggi) {
    if (preparatiFatti) return;
    preparatiFatti = true;
    if (sondaggi.length === 0) return;
    crea('h2', '', 'Preparati: un tocco e parte', el('sz-preparati'));
    sondaggi.forEach(function (s, i) {
      var b = crea('button', 'sz-preparato', s.domanda, el('sz-preparati'));
      b.type = 'button';
      b.dataset.numero = i + 1;
      crea('small', '', s.opzioni.join(' · '), b);
    });
  }

  // I pulsanti si rifanno solo quando cambiano: un voto a metà di un tocco non deve farlo perdere.
  var attuale = '';
  function disegnaAttuale(poll, senza) {
    var dove = el('sz-attuale');
    dove.hidden = !poll;
    if (!poll) return;
    var inOnda = senza.mostra === 'sondaggio';
    var chiave = [senza.lancio, poll.open, inOnda].join('|');
    if (chiave !== attuale) {
      attuale = chiave;
      dove.textContent = '';
      crea('p', 'sz-attuale-domanda', poll.question, dove);
      crea('p', 'dl-meta', '', dove);
      poll.options.forEach(function (o) {
        var riga = crea('div', 'dl-bar-row', null, dove);
        crea('span', '', '', riga);
        crea('div', 'dl-bar-fill', null, crea('div', 'dl-bar-track', null, riga));
      });
      var azioni = crea('div', 'dl-azioni', null, dove);
      var bottone = function (testo, azione, primaria) {
        var b = crea('button', 'dl-azione' + (primaria ? ' dl-primaria' : ''), testo, azioni);
        b.type = 'button';
        b.addEventListener('click', function () { invia(azione); });
      };
      if (poll.open) bottone('Chiudi il voto', 'chiudi-sondaggio', inOnda);
      if (inOnda) bottone('Togli dallo schermo', 'schermo-titolo', false);
      else bottone('Mostra sullo schermo', 'schermo-sondaggio', true);
    }
    dove.querySelector('.dl-meta').textContent = descriviVoti(poll) + (inOnda ? ' · sullo schermo' : ' · non è sullo schermo');
    Array.prototype.forEach.call(dove.querySelectorAll('.dl-bar-row'), function (riga, i) {
      var quota = poll.totalVotes > 0 ? Math.round((poll.votes[i] / poll.totalVotes) * 100) : 0;
      riga.firstChild.textContent = poll.options[i] + ': ' + poll.votes[i] + ' (' + quota + '%)';
      riga.querySelector('.dl-bar-fill').style.width = quota + '%';
    });
  }
  function descriviVoti(p) { return (p.open ? 'Voto aperto' : 'Voto chiuso') + ' · ' + (p.totalVotes === 1 ? '1 voto' : p.totalVotes + ' voti'); }

  // --- Messaggio ---------------------------------------------------------------------

  function conta() { el('sz-conta').textContent = el('sz-testo').value.length + ' di ' + el('sz-testo').maxLength + ' caratteri'; }
  el('sz-testo').addEventListener('input', conta);
  el('sz-scrivi').addEventListener('submit', function (e) {
    e.preventDefault();
    invia('schermo-messaggio', { testo: el('sz-testo').value }).then(function (ok) { if (ok) apri(''); });
  });
  el('sz-messaggio-togli').addEventListener('click', function () { invia('schermo-titolo').then(function (ok) { if (ok) apri(''); }); });

  // --- Domande: aprire e chiudere con un tocco, in cima al pannello comune ---------------

  var aperte = crea('button', 'dl-azione sz-aperte', '');
  aperte.type = 'button';
  el('dl-domande-messaggio').before(aperte);
  aperte.addEventListener('click', function () { invia('domande-aperte', { attiva: !stato.domande.aperte }); });
  el('dl-opt-aperte').parentNode.hidden = true;
  el('dl-domande-chiudi').textContent = 'Torna agli appunti';

  // --- Lo stato -----------------------------------------------------------------------

  var NOMI = { titolo: 'Titolo e QR', sondaggio: 'Sondaggio', domanda: 'Domanda del pubblico', messaggio: 'Messaggio', nero: 'Nero' };
  document.addEventListener('dl-regia', function (e) {
    stato = e.detail;
    var s = stato.senza;
    var onda = el('sz-onda');
    onda.dataset.mostra = s.mostra;
    var poll = stato.poll;
    el('sz-onda-che').textContent = 'Sullo schermo' + (s.mostra === 'titolo' || s.mostra === 'nero' ? '' : ': ' + NOMI[s.mostra].toLowerCase()) +
      (s.mostra === 'sondaggio' ? (poll.open ? ' aperto · ' : ' chiuso · ') + (poll.totalVotes === 1 ? '1 voto' : poll.totalVotes + ' voti') : poll && poll.open ? ' · sondaggio aperto sui telefoni' : '');
    el('sz-onda-cosa').textContent = s.mostra === 'sondaggio' ? poll.question : s.testo || (s.mostra === 'nero' ? 'Nero: la sala non vede nulla' : NOMI[s.mostra]);
    el('sz-togli').hidden = s.mostra === 'titolo';

    [['sz-sondaggio', 'sondaggio'], ['dl-domande-toggle', 'domanda'], ['sz-messaggio', 'messaggio'], ['sz-titolo', 'titolo'], ['sz-nero', 'nero']].forEach(function (c) {
      el(c[0]).setAttribute('aria-pressed', String(s.mostra === c[1]));
    });

    var appunti = stato.notes.length > 0;
    el('sz-punto').textContent = appunti || s.punti > 1 ? 'Punto ' + s.punto + ' di ' + s.punti : '';
    if (!appunti) el('dl-notes').firstChild.textContent = 'Nessun appunto per questo incontro: usa i comandi qui sotto per coinvolgere il pubblico.';
    el('sz-poi').textContent = s.prossimo ? 'Poi: ' + s.prossimo : s.punti > 1 ? 'Ultimo punto' : '';
    // Un punto nuovo si legge dall'inizio.
    if (el('dl-notes').szPunto !== s.punto) { el('dl-notes').szPunto = s.punto; el('dl-notes').scrollTop = 0; }
    el('dl-prev').disabled = s.punto === 1;
    el('dl-next-btn').disabled = s.punto === s.punti;

    disegnaPreparati(s.sondaggi);
    disegnaAttuale(poll, s);
    el('sz-messaggio-togli').hidden = s.mostra !== 'messaggio';
    aperte.textContent = stato.domande.aperte ? 'Domande aperte: tocca per chiuderle' : 'Domande chiuse: tocca per aprirle';
    aperte.dataset.aperte = stato.domande.aperte ? 'si' : 'no';
  });
})();
