// Lettura personale: la presentazione intera, a ritmo di chi legge. Usa lo
// stesso palco della sala; qui lo stato lo tiene la pagina, non la regia.
(function () {
  'use strict';
  var mazzo = JSON.parse(document.getElementById('dl-config').textContent);
  var T = mazzo.testi;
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
    document.getElementById('dl-numero').textContent = (i + 1) + ' ' + T.di + ' ' + mazzo.slides.length;
    document.getElementById('dl-prima').disabled = i === 0;
    document.getElementById('dl-dopo').disabled = i === mazzo.slides.length - 1;
    insiemeBtn.hidden = daLeggere || !s.tela || (s.tela.corrente === null && !insieme);
    insiemeBtn.textContent = insieme ? T.rientra : T.insieme;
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
    if (e.metaKey || e.ctrlKey || e.altKey || e.target.closest('button, a, video, textarea, input')) return;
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
  // Domande e risposte entrano solo con textContent, mai come HTML.
  var elencoEl = document.getElementById('dl-continua-elenco');
  if (!elencoEl) return;
  var formEl = document.getElementById('dl-continua-form');
  var testoEl = document.getElementById('dl-continua-testo');
  var messaggioEl = document.getElementById('dl-continua-messaggio');
  var poller = null;
  var disegnato = '';

  function crea(tag, testo, classe) {
    var el = document.createElement(tag);
    if (testo !== undefined) el.textContent = testo;
    if (classe) el.className = classe;
    return el;
  }

  function posta(percorso, corpo) {
    return fetch(base + '/domanda' + percorso, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(corpo || {}) })
      .then(function (r) { return r.json(); });
  }

  function errore(r) { return T.errori[r && r.codice] || T.errori.altro; }

  function bottone(testo, percorso) {
    var b = crea('button', testo);
    b.type = 'button';
    b.addEventListener('click', function () {
      b.disabled = true;
      posta(percorso).then(function (r) {
        messaggioEl.textContent = r.ok ? '' : errore(r);
        b.disabled = false;
        return aggiorna();
      }, function () { b.disabled = false; messaggioEl.textContent = T.errori.altro; });
    });
    return b;
  }

  /** La slide si cerca per titolo: il numero può essere cambiato da quando è arrivata la risposta. */
  function fonte(a) {
    var riga = crea('div', T.daSlide + ' ', 'dl-continua-chi');
    var n = mazzo.slides.findIndex(function (s) { return s.title === a.slideTitolo; });
    if (n < 0) { riga.textContent += a.slideTitolo; return riga; }
    var b = crea('a', a.slideTitolo);
    b.href = '#' + (n + 1);
    b.title = T.dallaSlide;
    b.addEventListener('click', function (e) { e.preventDefault(); vai(n); });
    riga.appendChild(b);
    return riga;
  }

  function scheda(d) {
    var li = crea('li');
    var a = d.rispostaAutomatica;
    li.appendChild(crea('div', d.testo, 'dl-continua-domanda'));
    if (d.stato === 'in-elaborazione') {
      li.appendChild(crea('div', T.inAttesa, 'dl-continua-risposta'));
      var attesa = crea('div', undefined, 'dl-continua-azioni');
      attesa.appendChild(bottone(T.annulla, '/' + d.id + '/annulla'));
      li.appendChild(attesa);
      return li;
    }
    var risposto = a && (a.esito === 'presente' || a.esito === 'parziale');
    if (a) {
      if (risposto) li.appendChild(crea('div', a.approvataDaPersona ? T.daApprovata : T.daSistema, 'dl-continua-chi'));
      li.appendChild(crea('div', a.testo, 'dl-continua-risposta'));
      if (a.slideTitolo) li.appendChild(fonte(a));
    } else if (!d.rispostaPersona) {
      li.appendChild(crea('div', T.errore, 'dl-continua-risposta'));
    }
    if (d.rispostaPersona) {
      li.appendChild(crea('div', T.daPersona, 'dl-continua-chi'));
      li.appendChild(crea('div', d.rispostaPersona.testo, 'dl-continua-risposta dl-continua-persona'));
    } else if (d.girata) {
      li.appendChild(crea('div', T.girata, 'dl-continua-chi'));
    } else if (mazzo.continua.disponibile) {
      var azioni = crea('div', undefined, 'dl-continua-azioni');
      azioni.appendChild(bottone(risposto ? T.girareAncora : T.girare, '/' + d.id + '/gira'));
      azioni.appendChild(crea('span', T.girareNota, 'dl-continua-chi'));
      li.appendChild(azioni);
    }
    return li;
  }

  function aggiorna() {
    return fetch(base + '/domande').then(function (r) { return r.json(); }).then(function (d) {
      if (!d.ok) return;
      var chiave = JSON.stringify(d.domande);
      if (chiave !== disegnato) {
        disegnato = chiave;
        elencoEl.textContent = '';
        d.domande.slice().reverse().forEach(function (x) { elencoEl.appendChild(scheda(x)); });
      }
      var inCorso = d.domande.some(function (x) { return x.stato === 'in-elaborazione'; });
      if (inCorso && !poller) poller = setInterval(aggiorna, 3000);
      if (!inCorso && poller) { clearInterval(poller); poller = null; }
    }).catch(function () { /* la prossima apertura riprova */ });
  }

  if (formEl) formEl.addEventListener('submit', function (e) {
    e.preventDefault();
    var testo = testoEl.value.trim();
    if (!testo) return;
    var btn = document.getElementById('dl-continua-invia');
    var inizio = Date.now();
    var conta = function () { messaggioEl.textContent = T.inAttesa + ' ' + Math.round((Date.now() - inizio) / 1000) + ' s'; };
    btn.disabled = true;
    conta();
    var orologio = setInterval(conta, 1000);
    var fine = function (messaggio) { clearInterval(orologio); btn.disabled = false; messaggioEl.textContent = messaggio; };
    // La domanda compare subito nell'elenco, dove si può annullare.
    setTimeout(aggiorna, 400);
    posta('', { testo: testo }).then(function (r) {
      if (!r.ok) { fine(errore(r)); return; }
      fine('');
      if (testoEl.value.trim() === testo) testoEl.value = '';
      aggiorna();
    }, function () { fine(T.errori.rete); });
  });

  // Tornando alla pagina si trova la risposta arrivata nel frattempo.
  document.addEventListener('visibilitychange', function () { if (!document.hidden) aggiorna(); });
  aggiorna();
})();
