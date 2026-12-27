// Lettura personale: la presentazione intera, a ritmo di chi legge. Usa lo
// stesso palco della sala; qui lo stato lo tiene la pagina, non la regia.
(function () {
  'use strict';
  var mazzo = JSON.parse(document.getElementById('dl-config').textContent);
  var base = location.pathname.replace(/\/$/, '');
  var palcoEl = document.getElementById('dl-palco');
  var letturaEl = document.getElementById('dl-lettura');
  var mappaEl = document.getElementById('dl-mappa');
  var insiemeBtn = document.getElementById('dl-insieme');
  var stretto = window.matchMedia('(max-width: 760px) and (orientation: portrait)');
  var palchi = {};
  var visti = {};
  var i = Math.min(mazzo.slides.length - 1, Math.max(0, (parseInt(location.hash.slice(1), 10) || 1) - 1));
  var insieme = false;

  (function (c, r) {
    r.setProperty('--bg', c.background);
    r.setProperty('--fg', c.foreground);
    r.setProperty('--accent', c.accent);
    r.setProperty('--muted', c.dark_foreground);
    r.setProperty('--panel', 'color-mix(in srgb, ' + c.foreground + ' 8%, ' + c.background + ')');
  })(mazzo.aspetto.colori, document.documentElement.style);

  function stato() {
    var s = mazzo.slides[i];
    var t = s.telaId && mazzo.tele[s.telaId];
    return {
      aspetto: mazzo.aspetto,
      currentIndex: i,
      slide: s,
      passo: s.vista.passi,
      tela: t ? {
        id: s.telaId, titolo: t.titolo, dissolvenza: t.dissolvenza, chiave: t.chiave, sfondo: t.sfondo,
        luoghi: t.luoghi.map(function (l) { return Object.assign({}, l, { visto: !!visti[l.numero] }); }),
        corrente: insieme || t.numero === i + 1 ? null : i + 1,
      } : undefined,
    };
  }

  function palco(nome, el, soloMappa) {
    if (!palchi[nome]) palchi[nome] = DifferenPalco.crea(el, { base: base, soloMappa: soloMappa, audio: true });
    return palchi[nome];
  }

  function mostra() {
    visti[i + 1] = true;
    var s = stato();
    var daLeggere = stretto.matches;
    var mappa = daLeggere && !!s.tela;
    palcoEl.hidden = daLeggere;
    mappaEl.hidden = !mappa;
    letturaEl.hidden = !daLeggere || (mappa && s.tela.corrente === null);
    if (!daLeggere) palco('sala', palcoEl, false).mostra(s);
    if (mappa) palco('mappa', mappaEl, true).mostra(s);
    if (!letturaEl.hidden) DifferenPalco.lettura(letturaEl, s, { base: base, audio: true, fermo: true });
    document.getElementById('dl-numero').textContent = (i + 1) + ' di ' + mazzo.slides.length;
    document.getElementById('dl-prima').disabled = i === 0;
    document.getElementById('dl-dopo').disabled = i === mazzo.slides.length - 1;
    insiemeBtn.hidden = daLeggere || !s.tela || (s.tela.corrente === null && !insieme);
    insiemeBtn.textContent = insieme ? 'Rientra' : 'Vista d’insieme';
    history.replaceState(null, '', '#' + (i + 1));
  }

  function vai(n) {
    if (n < 0 || n >= mazzo.slides.length) return;
    i = n;
    insieme = false;
    mostra();
    window.scrollTo(0, 0);
  }
  function cambiaInsieme() { if (!insiemeBtn.hidden) { insieme = !insieme; mostra(); } }

  document.getElementById('dl-prima').addEventListener('click', function () { vai(i - 1); });
  document.getElementById('dl-dopo').addEventListener('click', function () { vai(i + 1); });
  insiemeBtn.addEventListener('click', cambiaInsieme);
  document.getElementById('dl-pdf').href = base + '/pdf';
  document.addEventListener('keydown', function (e) {
    if (e.metaKey || e.ctrlKey || e.altKey || e.target.closest('button, a, video')) return;
    if (e.key === 'ArrowRight' || e.key === 'PageDown' || e.key === ' ') vai(i + 1);
    else if (e.key === 'ArrowLeft' || e.key === 'PageUp') vai(i - 1);
    else if (e.key === 'o') cambiaInsieme();
    else return;
    e.preventDefault();
  });
  // Sulla mappa si entra anche toccando un luogo: qui la guida è chi legge.
  document.addEventListener('click', function (e) {
    var luogo = e.target.closest('.dl-luogo');
    if (luogo && luogo.dataset.numero && !luogo.classList.contains('dl-attivo')) vai(Number(luogo.dataset.numero) - 1);
  });
  var x0 = null;
  document.addEventListener('touchstart', function (e) { x0 = e.touches.length === 1 ? e.touches[0].clientX : null; }, { passive: true });
  document.addEventListener('touchend', function (e) {
    var dx = x0 === null ? 0 : e.changedTouches[0].clientX - x0;
    if (Math.abs(dx) > 70) vai(i + (dx < 0 ? 1 : -1));
  }, { passive: true });
  stretto.addEventListener('change', mostra);
  mostra();

  // --- «La presentazione che continua da sola»: domande dal link personale.
  // Mai innerHTML con testo libero (domanda del destinatario, risposta del
  // modello o di una persona): solo textContent, come nel resto del file.
  if (mazzo.continua && mazzo.continua.disponibile) {
    var T = mazzo.continuaTesti || {};
    var box = document.getElementById('dl-continua');
    box.hidden = false;
    document.getElementById('dl-continua-titolo').textContent = T.titolo || 'Domande';
    document.getElementById('dl-continua-sistema').textContent = T.sistema || '';
    var testoEl = document.getElementById('dl-continua-testo');
    testoEl.placeholder = T.placeholder || '';
    document.getElementById('dl-continua-invia').textContent = T.invia || 'Invia';
    var formEl = document.getElementById('dl-continua-form');
    var messaggioEl = document.getElementById('dl-continua-messaggio');
    var elencoEl = document.getElementById('dl-continua-elenco');
    var domandaUrl = base + '/domanda';
    var domandeUrl = base + '/domande';
    var poller = null;

    function creaEl(tag, testo, classe) {
      var el = document.createElement(tag);
      if (testo !== undefined) el.textContent = testo;
      if (classe) el.className = classe;
      return el;
    }

    function posta(url, corpo) {
      return fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(corpo || {}) })
        .then(function (r) { return r.json().catch(function () { return {}; }); });
    }

    function schedaDomanda(d) {
      var li = creaEl('li');
      li.appendChild(creaEl('div', d.testo, 'dl-continua-domanda'));
      var testoRisposta = T.inAttesa || '…';
      var serveGira = false;
      if (d.rispostaPersona) {
        testoRisposta = d.rispostaPersona.testo;
      } else if (d.rispostaAutomatica) {
        testoRisposta = d.rispostaAutomatica.testo;
        serveGira = d.rispostaAutomatica.esito !== 'presente';
      } else if (d.erroreTesto) {
        testoRisposta = d.erroreTesto;
        serveGira = true;
      }
      li.appendChild(creaEl('div', testoRisposta, 'dl-continua-risposta'));
      if (d.girata) {
        li.appendChild(creaEl('div', T.girataNota || '', 'dl-continua-risposta'));
      } else if (serveGira) {
        var azioni = creaEl('div', undefined, 'dl-continua-azioni');
        var btnGira = creaEl('button', T.girare || 'Gira a chi presenta');
        btnGira.type = 'button';
        btnGira.addEventListener('click', function () { posta(domandaUrl + '/' + d.id + '/gira', {}).then(aggiorna); });
        azioni.appendChild(btnGira);
        li.appendChild(azioni);
      } else if (!d.rispostaAutomatica && !d.rispostaPersona && !d.erroreTesto) {
        var azioniAttesa = creaEl('div', undefined, 'dl-continua-azioni');
        var btnAnnulla = creaEl('button', T.annulla || 'Annulla');
        btnAnnulla.type = 'button';
        btnAnnulla.addEventListener('click', function () { posta(domandaUrl + '/' + d.id + '/annulla', {}).then(aggiorna); });
        azioniAttesa.appendChild(btnAnnulla);
        li.appendChild(azioniAttesa);
      }
      return li;
    }

    function aggiorna() {
      return fetch(domandeUrl).then(function (r) { return r.json(); }).then(function (d) {
        if (!d || !d.ok) return;
        var domande = d.domande || [];
        elencoEl.textContent = '';
        if (domande.length === 0) elencoEl.appendChild(creaEl('li', T.nessuna || '', 'dl-continua-risposta'));
        domande.slice().reverse().forEach(function (dm) { elencoEl.appendChild(schedaDomanda(dm)); });
        var inCorso = domande.some(function (dm) { return dm.stato === 'in-elaborazione'; });
        if (inCorso && !poller) poller = setInterval(aggiorna, 3000);
        if (!inCorso && poller) { clearInterval(poller); poller = null; }
      }).catch(function () { /* la prossima apertura riprova */ });
    }

    formEl.addEventListener('submit', function (e) {
      e.preventDefault();
      var testo = testoEl.value.trim();
      if (!testo) return;
      var btn = document.getElementById('dl-continua-invia');
      btn.disabled = true;
      messaggioEl.textContent = '';
      posta(domandaUrl, { testo: testo }).then(function (r) {
        btn.disabled = false;
        if (!r || !r.ok) { messaggioEl.textContent = (r && r.message) || 'Errore, riprova.'; return; }
        testoEl.value = '';
        aggiorna();
      }, function () { btn.disabled = false; messaggioEl.textContent = 'Connessione assente, riprova.'; });
    });

    aggiorna();
  }
})();
