// La pagina aperta dal QR: chiede conferma e abbina, se questo telefono ha la regia.
(function () {
  'use strict';
  function el(id) { return document.getElementById(id); }
  var codice = decodeURIComponent(location.hash.slice(1)).replace(/[^A-Za-z]/g, '').slice(0, 6).toUpperCase();
  // Il codice non resta nella barra né nella cronologia.
  history.replaceState(null, '', location.pathname);
  var leggibile = codice.slice(0, 3) + ' ' + codice.slice(3);

  function posta(azione, corpo) {
    return fetch('/schermo/api/' + azione, { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(corpo) })
      .then(function (r) { return r.json(); });
  }
  function dici(testo) { el('sc-messaggio').textContent = testo; }
  function senzaRete() { dici('Connessione assente, riprova.'); }

  posta('sala', {}).then(function (r) {
    if (!r.ok) {
      dici('Su questo telefono non c’è una regia aperta. Apri la tua regia, tocca «Schermi»' + (codice ? ' e scrivi ' + leggibile : ' e scrivi il codice') + '.');
      return;
    }
    el('sc-sala').textContent = '«' + r.titolo + '»';
    el('sc-codice').value = leggibile.trim();
    el('sc-form').hidden = false;
  }).catch(senzaRete);

  el('sc-form').addEventListener('submit', function (e) {
    e.preventDefault();
    dici('');
    posta('collega', { codice: el('sc-codice').value }).then(function (r) {
      if (!r.ok) { dici(r.message); return; }
      el('sc-form').hidden = true;
      el('sc-fatto').hidden = false;
      el('sc-parola').textContent = r.abbinato.parola;
    }).catch(senzaRete);
  });
})();
