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
})();
