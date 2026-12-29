// Gli strumenti di chi presenta: laser, penna, luce e lente sulla slide in
// corso; schermo nero, griglia, salto alla slide e barra comandi. Tutto si fa
// anche dalla tastiera, con i tasti che chi viene da PowerPoint ha già in mano.
(function () {
  'use strict';

  var cfg = JSON.parse(document.getElementById('dl-config').textContent);
  if (cfg.senzaSlide) return;
  var base = '/live/' + encodeURIComponent(cfg.presentationId);
  var testate = { 'content-type': 'application/json', 'x-regia-token': cfg.regiaToken };
  var palcoEl = document.getElementById('dl-current-palco');
  var avviso = document.getElementById('mn-avviso');
  var corpo = document.body;
  var PENNE = { penna: 1, evidenziatore: 1 };

  function el(id) { return document.getElementById(id); }
  function dici(testo, durata) {
    avviso.textContent = testo;
    avviso.hidden = !testo;
    clearTimeout(dici.poi);
    if (testo) dici.poi = setTimeout(function () { avviso.hidden = true; }, durata || 2600);
  }
  function posta(dove, dati) {
    return fetch(base + '/' + dove, { method: 'POST', headers: testate, body: JSON.stringify(dati) }).then(function (r) { return r.json(); });
  }
  function comanda(azione, altro) {
    return posta('comando', Object.assign({ azione: azione }, altro || {})).then(function (r) {
      if (!r.ok) dici(r.message);
      return r.ok;
    }, function () { dici('Connessione assente, riprova.'); return false; });
  }

  // --- Invio --------------------------------------------------------------
  // Un messaggio alla volta: sulla rete lenta i movimenti si raggruppano da soli
  // invece di accodarsi. La punta tiene solo l'ultima posizione, i tratti tutto.
  var strumento = '';
  var puntaDaDire;
  var puntaMia = null;
  var tratti = []; // { id, penna, punti, detti } in ordine; il primo si completa prima del secondo
  var miei = {};
  var inVolo = false;
  var ultimoInvio = 0;
  var PASSO_MS = 45;

  function prossimo() {
    var dati = {};
    var t = tratti[0];
    if (t && t.punti.length > t.detti) {
      dati.tratto = { id: t.id, penna: t.penna, da: t.detti, punti: t.punti.slice(t.detti, t.detti + 600) };
    }
    if (puntaDaDire !== undefined) dati.punta = puntaDaDire;
    return dati.tratto || dati.punta !== undefined ? dati : null;
  }

  function spingi() {
    if (inVolo) return;
    var attesa = PASSO_MS - (Date.now() - ultimoInvio);
    if (attesa > 0) { clearTimeout(spingi.poi); spingi.poi = setTimeout(spingi, attesa); return; }
    var dati = prossimo();
    if (!dati) return;
    var t = tratti[0];
    var giro = t && t.giro;
    puntaDaDire = undefined;
    inVolo = true;
    ultimoInvio = Date.now();
    posta('mano', dati).then(function (r) {
      inVolo = false;
      if (dati.tratto && t === tratti[0]) {
        // Raddrizzato mentre era in viaggio: si riscrive da capo.
        if (r.ok && t.giro === giro) t.detti += dati.tratto.punti.length;
        if (!r.ok) { dici(r.message); t.punti = t.punti.slice(0, t.detti); t.finito = true; delete miei[t.id]; }
        if (t.finito && t.detti >= t.punti.length) { tratti.shift(); lascia(t.id); }
      }
      spingi();
    }, function () { inVolo = false; setTimeout(spingi, 600); });
  }
  // Gli echi dei propri tratti arrivano un attimo dopo: finché ne arrivano, vale ciò che si è disegnato qui.
  function lascia(id) { setTimeout(function () { delete miei[id]; }, 1500); }

  function mandaMano(dati) {
    return posta('mano', dati).then(function (r) { if (!r.ok) dici(r.message); }, function () { dici('Connessione assente, riprova.'); });
  }

  var mano = DifferenMano.crea(palcoEl, { mio: function (id) { return !!miei[id]; }, miaPunta: function () { return !!puntaMia; } });
  var stato = { sipario: null };
  document.addEventListener('dl-mano', function (e) {
    if (e.detail.tutto) {
      stato = e.detail.tutto;
      segna('nero', !!stato.sipario);
    }
    mano.evento(e.detail);
  });

  // --- Strumenti ------------------------------------------------------------
  function segna(quale, si) {
    var b = document.querySelector('.mn-strumento[data-mano="' + quale + '"]');
    if (b) b.setAttribute('aria-pressed', String(si));
  }
  function posaPunta() {
    if (!puntaMia) return;
    puntaMia = null;
    puntaDaDire = null;
    mano.punta(null);
    spingi();
  }
  function prendi(quale) {
    posaPunta();
    strumento = quale === strumento ? '' : quale;
    corpo.classList.toggle('mn-in-mano', !!strumento);
    corpo.dataset.strumento = strumento;
    ['laser', 'penna', 'evidenziatore', 'luce', 'lente'].forEach(function (s) { segna(s, s === strumento); });
  }

  function dove(e) {
    // Stessa misura che usa il palco, bande comprese.
    var r = palcoEl.getBoundingClientRect();
    var s = Math.min(r.width / 1920, r.height / 1080);
    var x = (e.clientX - r.left - (r.width - 1920 * s) / 2) / s;
    var y = (e.clientY - r.top - (r.height - 1080 * s) / 2) / s;
    return { x: Math.round(Math.max(0, Math.min(1920, x))), y: Math.round(Math.max(0, Math.min(1080, y))) };
  }
  function punta(e) {
    puntaMia = Object.assign({ tipo: strumento }, dove(e));
    puntaDaDire = puntaMia;
    mano.punta(puntaMia);
    spingi();
  }
  // Ferma ma ancora in mano: si ripete, o il servizio la spegne credendola persa.
  setInterval(function () { if (puntaMia) { puntaDaDire = puntaMia; mano.punta(puntaMia); spingi(); } }, 900);

  var inCorso = null;
  var fermo = 0;
  function continua(e) {
    var eventi = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
    (eventi.length ? eventi : [e]).forEach(function (q) {
      var p = dove(q);
      var n = inCorso.punti.length;
      if (n && Math.abs(inCorso.punti[n - 2] - p.x) + Math.abs(inCorso.punti[n - 1] - p.y) < 5) return;
      inCorso.punti.push(p.x, p.y);
      clearTimeout(fermo);
      fermo = setTimeout(aggiusta, 550);
    });
    mano.tratto(inCorso);
    spingi();
  }
  function aggiusta() {
    if (!inCorso) return;
    var forma = DifferenMano.raddrizza(inCorso.punti);
    if (!forma) return;
    inCorso.punti = forma;
    inCorso.detti = 0;
    inCorso.giro += 1;
    mano.tratto(inCorso);
    if (navigator.vibrate) navigator.vibrate(12);
    finisci();
  }
  function finisci() {
    clearTimeout(fermo);
    if (!inCorso) return;
    inCorso.finito = true;
    inCorso = null;
    spingi();
  }

  palcoEl.addEventListener('pointerdown', function (e) {
    if (!strumento || e.button > 0 || !e.isPrimary) return;
    e.preventDefault();
    try { palcoEl.setPointerCapture(e.pointerId); } catch (err) { /* puntatore già lasciato */ }
    if (!PENNE[strumento]) { punta(e); return; }
    inCorso = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7), penna: strumento, punti: [], detti: 0, da: 0, giro: 0, finito: false };
    miei[inCorso.id] = true;
    tratti.push(inCorso);
    continua(e);
  });
  palcoEl.addEventListener('pointermove', function (e) {
    if (!strumento || !e.isPrimary) return;
    if (inCorso) continua(e);
    // Con il mouse laser e luce seguono la mano; la lente si tiene premuta, o la sala avrebbe il mal di mare.
    else if (!PENNE[strumento] && (e.buttons > 0 || (e.pointerType === 'mouse' && strumento !== 'lente'))) punta(e);
  });
  palcoEl.addEventListener('pointerup', function (e) {
    if (inCorso) finisci();
    else if (e.pointerType !== 'mouse' || strumento === 'lente') posaPunta();
  });
  palcoEl.addEventListener('pointercancel', function () { finisci(); posaPunta(); });
  palcoEl.addEventListener('pointerleave', function () { if (!inCorso) posaPunta(); });
  // Con uno strumento in mano strisciare disegna, non cambia slide.
  ['touchstart', 'touchend'].forEach(function (n) {
    palcoEl.addEventListener(n, function (e) { if (strumento) e.stopPropagation(); }, { passive: true });
  });

  // --- Dove siamo -----------------------------------------------------------
  var qui = 1;
  var prima = 0;
  var totale = 1;
  document.addEventListener('dl-regia', function (e) {
    var n = e.detail.currentIndex + 1;
    if (n !== qui) {
      prima = qui;
      if (inCorso) finisci();
    }
    qui = n;
    totale = e.detail.totalSlides;
  });
  function vai(n) { comanda('vai-a-slide', { numero: Math.max(1, Math.min(totale, n)) }); }

  var mazzo = null;
  function leggiMazzo() {
    return fetch(base + '/mazzo', { headers: { 'x-regia-token': cfg.regiaToken } }).then(function (r) { return r.json(); }).then(function (r) {
      if (!r.ok) throw new Error(r.message);
      mazzo = r;
      return r;
    });
  }

  function nomeDi(s) { return s.title || (s.text || '').replace(/[>#*_`|]/g, ' ').trim().slice(0, 60) || 'Senza titolo'; }

  // --- Griglia --------------------------------------------------------------
  var griglia = el('mn-griglia');
  var carte = el('mn-slide');
  function apriGriglia() {
    chiudiComandi();
    griglia.hidden = false;
    leggiMazzo().then(function (m) {
      carte.textContent = '';
      m.slides.forEach(function (s, i) {
        var c = document.createElement('button');
        c.className = 'mn-carta' + (s.saltata ? ' mn-saltata' : '');
        c.dataset.numero = i + 1;
        if (i + 1 === qui) c.setAttribute('aria-current', 'true');
        var foglio = document.createElement('div');
        foglio.className = 'mn-foglio';
        var nome = document.createElement('span');
        nome.textContent = (i + 1) + '. ' + nomeDi(s) + (s.viste ? ' ✓' : '');
        c.appendChild(foglio);
        c.appendChild(nome);
        carte.appendChild(c);
        DifferenPalco.crea(foglio, { base: base, token: cfg.regiaToken, fermo: true }).mostra({ aspetto: m.aspetto, slide: s, passo: s.vista.passi, tela: s.tela });
      });
      var ora = carte.querySelector('[aria-current]') || carte.firstElementChild;
      ora.focus();
      ora.scrollIntoView({ block: 'center' });
    }).catch(function () { chiudiGriglia(); dici('Non riesco a leggere le slide, riprova.'); });
  }
  function chiudiGriglia() { griglia.hidden = true; carte.textContent = ''; }
  el('mn-griglia-chiudi').addEventListener('click', chiudiGriglia);
  carte.addEventListener('click', function (e) {
    var c = e.target.closest('.mn-carta');
    if (!c) return;
    vai(Number(c.dataset.numero));
    chiudiGriglia();
  });
  griglia.addEventListener('keydown', function (e) {
    e.stopPropagation();
    if (e.key === 'Escape' || e.key === 'g') { e.preventDefault(); chiudiGriglia(); return; }
    var tutte = Array.prototype.slice.call(carte.children);
    var i = tutte.indexOf(document.activeElement);
    var colonne = getComputedStyle(carte).gridTemplateColumns.split(' ').length;
    var passo = { ArrowRight: 1, ArrowLeft: -1, ArrowDown: colonne, ArrowUp: -colonne }[e.key];
    if (e.key === 'Home') passo = -i;
    if (e.key === 'End') passo = tutte.length - 1 - i;
    if (passo === undefined || i < 0) return;
    e.preventDefault();
    var meta = tutte[Math.max(0, Math.min(tutte.length - 1, i + passo))];
    meta.focus();
    meta.scrollIntoView({ block: 'nearest' });
  });

  // --- Comandi --------------------------------------------------------------
  function sipario(colore) { mandaMano({ sipario: stato.sipario === colore ? null : colore }); }
  function annulla() { miei = {}; tratti = []; inCorso = null; mandaMano({ annulla: true }); }
  function pulisci() { miei = {}; tratti = []; inCorso = null; mandaMano({ cancella: true }); }
  function premi(id) { return function () { el(id).click(); }; }
  function presente(id) { return function () { var e = el(id); return !!e && !e.hidden && !!e.offsetParent; }; }

  /** nome, tasto mostrato, tasti che lo chiamano, che cosa fa, quando c'è. */
  var COMANDI = [
    ['Slide successiva', '→', [], function () { comanda('avanti'); }],
    ['Slide precedente', '←', [], function () { comanda('indietro'); }],
    ['Laser', 'L', ['l'], function () { prendi('laser'); }],
    ['Penna', 'P', ['p'], function () { prendi('penna'); }],
    ['Evidenziatore', 'H', ['h'], function () { prendi('evidenziatore'); }],
    ['Faro: scurisce tutto il resto', 'F', ['f'], function () { prendi('luce'); }],
    ['Lente: ingrandisce dove premi', 'Z', ['z'], function () { prendi('lente'); }],
    ['Annulla l’ultimo segno', 'U', ['u'], annulla],
    ['Pulisci la slide dai segni', 'E', ['e'], pulisci],
    ['Schermo nero', 'B', ['b', '.'], function () { sipario('nero'); }],
    ['Schermo bianco', 'W', ['w', ','], function () { sipario('bianco'); }],
    ['Tutte le slide', 'G', ['g'], apriGriglia],
    ['Torna alla slide di prima', '⌫', ['Backspace'], function () { if (prima) vai(prima); }],
    ['Prima slide', 'Home', ['Home'], function () { vai(1); }],
    ['Ultima slide', 'Fine', ['End'], function () { vai(totale); }],
    ['Vista d’insieme della mappa', 'O', [], premi('dl-insieme'), presente('dl-insieme')],
    ['Torna al filo', '', [], premi('dl-filo'), presente('dl-filo')],
    ['Domande del pubblico', 'Q', ['q'], premi('dl-domande-toggle'), presente('dl-domande-toggle')],
    ['Sondaggio', '', [], premi('dl-poll-toggle'), presente('dl-poll-toggle')],
    ['Tempo residuo', 'T', ['t'], premi('dl-tempo-toggle'), presente('dl-tempo-toggle')],
    ['Schermi', 'S', [], premi('sc-apri'), presente('sc-apri')],
    ['Demo: mostra il computer', 'D', [], premi('sp-apri'), presente('sp-apri')],
    ['Lenti', '', [], premi('ln-apri'), presente('ln-apri')],
  ];

  function piatto(t) { return t.toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, ''); }
  /** Più basso è meglio; -1 = non c'entra. Parola intera, inizio di parola, dentro, poi lettere sparse in ordine. */
  function vicinanza(cerca, testo, esatta) {
    var i = testo.indexOf(cerca);
    if (i === 0) return 0;
    if (i > 0) return /\W/.test(testo[i - 1]) ? 1 : 2;
    if (esatta) return -1;
    var k = 0;
    for (var j = 0; j < testo.length && k < cerca.length; j += 1) if (testo[j] === cerca[k]) k += 1;
    return k === cerca.length && cerca.length > 2 && testo.length < 60 ? 4 : -1;
  }

  function esitiPer(testo) {
    var cerca = piatto(testo.trim());
    var minuti = cerca.match(/^(\d{1,3})\s*m(in(uti)?)?$/);
    if (minuti) {
      return [{ nome: 'Mi restano ' + minuti[1] + ' minuti', sotto: 'Propone quali slide saltare: decidi tu', fai: function () {
        comanda('tempo-proponi', { minuti: Number(minuti[1]) }).then(function (ok) { if (ok) el('dl-tempo-toggle').click(); });
      } }];
    }
    var out = [];
    COMANDI.forEach(function (c) {
      if (c[4] && !c[4]()) return;
      var v = cerca ? vicinanza(cerca, piatto(c[0])) : 3;
      if (v >= 0) out.push({ voto: v, nome: c[0], tasto: c[1], fai: c[3] });
    });
    (mazzo && cerca ? mazzo.slides : []).forEach(function (s, i) {
      var n = i + 1;
      var titolo = nomeDi(s);
      var v = String(n) === cerca ? -1 : vicinanza(cerca, piatto(titolo), true);
      var sotto = '';
      if (String(n) === cerca) v = 0;
      else if (v < 0) {
        var dentro = piatto(s.text || '').indexOf(cerca);
        if (dentro < 0 || cerca.length < 2) return;
        v = 3;
        sotto = '…' + (s.text || '').slice(Math.max(0, dentro - 24), dentro + 60).replace(/\s+/g, ' ') + '…';
      }
      out.push({ voto: v + 0.5, nome: n + '. ' + titolo, sotto: sotto, tasto: n === qui ? 'sei qui' : '', fai: function () { vai(n); } });
    });
    return out.sort(function (a, b) { return a.voto - b.voto; }).slice(0, cerca ? 12 : 40);
  }

  var finestra = el('mn-comandi');
  var campo = el('mn-cerca');
  var lista = el('mn-esiti');
  var esiti = [];
  var scelto = 0;
  function scegli(i) {
    scelto = Math.max(0, Math.min(esiti.length - 1, i));
    Array.prototype.forEach.call(lista.children, function (li, k) { li.setAttribute('aria-selected', String(k === scelto)); });
    if (lista.children[scelto]) lista.children[scelto].scrollIntoView({ block: 'nearest' });
  }
  function elenca() {
    esiti = esitiPer(campo.value);
    lista.textContent = '';
    esiti.forEach(function (x) {
      var li = document.createElement('li');
      li.setAttribute('role', 'option');
      var t = document.createElement('span');
      t.className = 'mn-testo';
      t.textContent = x.nome;
      if (x.sotto) t.appendChild(document.createElement('small')).textContent = x.sotto;
      li.appendChild(t);
      if (x.tasto) li.appendChild(document.createElement('kbd')).textContent = x.tasto;
      lista.appendChild(li);
    });
    if (!esiti.length) lista.appendChild(document.createElement('li')).textContent = 'Niente con queste parole.';
    scegli(0);
  }
  function apriComandi() {
    if (strumento) prendi(strumento);
    finestra.hidden = false;
    campo.value = '';
    elenca();
    campo.focus();
    leggiMazzo().then(function () { if (!finestra.hidden) elenca(); }, function () { /* restano i comandi */ });
  }
  function chiudiComandi() { finestra.hidden = true; campo.blur(); }
  function esegui(i) {
    var x = esiti[i];
    if (!x) return;
    chiudiComandi();
    x.fai();
  }
  campo.addEventListener('input', elenca);
  lista.addEventListener('click', function (e) {
    var li = e.target.closest('li');
    if (li) esegui(Array.prototype.indexOf.call(lista.children, li));
  });
  finestra.addEventListener('click', function (e) { if (e.target === finestra) chiudiComandi(); });
  finestra.addEventListener('keydown', function (e) {
    e.stopPropagation();
    if (e.key === 'Escape') chiudiComandi();
    else if (e.key === 'ArrowDown') scegli(scelto + 1);
    else if (e.key === 'ArrowUp') scegli(scelto - 1);
    else if (e.key === 'Enter') esegui(scelto);
    else return;
    e.preventDefault();
  });

  // --- Tastiera ---------------------------------------------------------------
  var cifre = '';
  document.addEventListener('keydown', function (e) {
    if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'k') { e.preventDefault(); apriComandi(); return; }
    if (e.target.closest('input, textarea, [role="dialog"]')) return;
    if ((e.metaKey || e.ctrlKey) && !e.shiftKey && e.key.toLowerCase() === 'z') { e.preventDefault(); annulla(); return; }
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    if (/^\d$/.test(e.key)) {
      cifre = (cifre + e.key).slice(-3);
      dici('Slide ' + cifre + ' ⏎');
      clearTimeout(document.dlCifre);
      document.dlCifre = setTimeout(function () { cifre = ''; }, 2600);
      return;
    }
    if (e.key === 'Enter' && cifre) { vai(Number(cifre)); cifre = ''; dici(''); e.preventDefault(); return; }
    if (e.key === 'Escape' && strumento) { prendi(strumento); return; }
    if (e.key === '?' || e.key === '/') { e.preventDefault(); apriComandi(); return; }
    var tasto = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    COMANDI.some(function (c) {
      if (c[2].indexOf(tasto) < 0 || (c[4] && !c[4]())) return false;
      e.preventDefault();
      c[3]();
      return true;
    });
  });

  var AZIONI = {
    nero: function () { sipario(stato.sipario || 'nero'); }, griglia: apriGriglia, comandi: apriComandi, annulla: annulla, pulisci: pulisci,
    posa: function () { prendi(strumento); }, avanti: function () { comanda('avanti'); }, indietro: function () { comanda('indietro'); },
  };
  document.addEventListener('click', function (e) {
    var b = e.target.closest('[data-mano]');
    if (!b) return;
    // Il fuoco resta alla pagina: subito dopo un tocco le frecce devono cambiare slide.
    b.blur();
    (AZIONI[b.dataset.mano] || function () { prendi(b.dataset.mano); })();
  });
})();
