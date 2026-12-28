// Che cosa mostra lo schermo di sala in un incontro senza slide: titolo e QR,
// sondaggio, domanda, messaggio, nero. Uguale per lo schermo della sala e per
// quelli abbinati con un codice. Sintassi vecchia, per i browser dei televisori.
// I testi entrano solo con textContent.
(function (globale) {
  'use strict';
  var scena = null;
  var parti = {};
  var ultimo = '';

  function nodo(tag, classe, padre) {
    var e = document.createElement(tag);
    e.className = classe;
    padre.appendChild(e);
    return e;
  }

  function prepara() {
    scena = nodo('div', 'sz-scena', document.body);
    parti.corpo = nodo('div', 'sz-corpo', scena);
    parti.etichetta = nodo('p', 'sz-etichetta', parti.corpo);
    parti.testo = nodo('p', 'sz-testo', parti.corpo);
    parti.esiti = nodo('div', 'sz-esiti', parti.corpo);
    parti.totale = nodo('p', 'sz-totale', parti.corpo);
    parti.lato = nodo('div', 'sz-lato', scena);
    parti.riquadro = nodo('div', 'sz-riquadro', parti.lato);
    parti.qr = nodo('img', '', parti.riquadro);
    parti.qr.alt = 'QR per partecipare dal telefono';
    parti.invito = nodo('p', 'sz-invito', parti.lato);
  }

  // Il testo più grande che ci sta: un titolo corto riempie, uno lungo non esce mai dallo schermo.
  function adatta() {
    if (!scena || scena.hidden) return;
    var w = window.innerWidth;
    var h = window.innerHeight;
    var stretto = w <= h;
    var massimo = Math.min(w * (stretto ? 0.11 : 0.075), h * 0.16);
    if (scena.getAttribute('data-mostra') === 'sondaggio') massimo *= 0.6;
    var minimo = Math.max(12, w * 0.012);
    var limite = h * (stretto ? 0.58 : 0.88);
    for (var px = massimo; ; px *= 0.93) {
      parti.testo.style.fontSize = Math.max(px, minimo) + 'px';
      if (px <= minimo || (parti.corpo.scrollHeight <= limite && parti.testo.scrollWidth <= parti.testo.clientWidth)) return;
    }
  }

  function esiti(poll) {
    parti.esiti.textContent = '';
    poll.options.forEach(function (testo, i) {
      var voti = poll.votes[i] || 0;
      var quota = poll.totalVotes > 0 ? Math.round((voti / poll.totalVotes) * 100) : 0;
      var riga = nodo('div', 'sz-riga', parti.esiti);
      var voce = nodo('div', 'sz-voce', riga);
      nodo('span', '', voce).textContent = testo;
      nodo('span', '', voce).textContent = quota + '%';
      nodo('div', 'sz-barra-voti', nodo('div', 'sz-pista', riga)).style.width = quota + '%';
    });
  }

  /** Solo i numeri cambiano: le barre si allungano invece di ricomparire da zero. */
  function aggiornaEsiti(poll) {
    var righe = parti.esiti.children;
    if (righe.length !== poll.options.length) return esiti(poll);
    poll.options.forEach(function (_, i) {
      var quota = poll.totalVotes > 0 ? Math.round(((poll.votes[i] || 0) / poll.totalVotes) * 100) : 0;
      righe[i].querySelector('.sz-voce').lastChild.textContent = quota + '%';
      righe[i].querySelector('.sz-barra-voti').style.width = quota + '%';
    });
  }

  function mostra(senza, dati) {
    if (!scena) prepara();
    scena.hidden = false;
    var poll = senza.mostra === 'sondaggio' ? dati.poll : null;
    var che = senza.mostra === 'sondaggio' && !poll ? 'titolo' : senza.mostra;
    scena.className = 'sz-scena' + (che === 'nero' ? ' sz-nero' : '') + (poll && poll.options.length > 5 ? ' sz-tante' : '');
    scena.setAttribute('data-mostra', che);
    if (che === 'nero') return;
    parti.etichetta.textContent = che === 'domanda' ? 'Dal pubblico' : '';
    parti.etichetta.hidden = che !== 'domanda';
    parti.testo.textContent = poll ? poll.question : che === 'titolo' ? senza.titolo : senza.testo;
    var chiave = poll ? poll.question + '|' + poll.options.join('|') + '|' + senza.lancio : '';
    if (!poll) parti.esiti.textContent = '';
    else if (chiave === ultimo) aggiornaEsiti(poll);
    else esiti(poll);
    ultimo = chiave;
    parti.totale.hidden = !poll;
    if (poll) parti.totale.textContent = (poll.totalVotes === 1 ? '1 voto' : poll.totalVotes + ' voti') + (poll.open ? '' : ' · votazione chiusa');
    // Il QR c'è quando dal telefono si può fare qualcosa; sul titolo sempre, per chi arriva.
    var serve = che === 'titolo' || (poll ? poll.open : dati.domandeAperte);
    parti.lato.hidden = !serve;
    if (serve && parti.qr.getAttribute('src') !== dati.qr) parti.qr.src = dati.qr;
    parti.invito.textContent = che === 'sondaggio' ? 'Vota dal telefono'
      : che !== 'titolo' ? 'Fai la tua domanda'
        : dati.domandeAperte ? 'Inquadra il QR: voti e fai domande dal telefono' : 'Inquadra il QR e partecipa dal telefono';
    adatta();
  }

  function nascondi() { if (scena) scena.hidden = true; }

  window.addEventListener('resize', adatta);
  globale.DifferenSenza = { mostra: mostra, nascondi: nascondi };
})(window);
