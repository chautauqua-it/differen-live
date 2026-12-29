// Il palco: mostra nel browser le viste preparate dal servizio. Script
// semplice, senza moduli né librerie, uguale per schermo, relatore e
// pubblico. Riceve HTML già pulito (vedi vista.ts); le misure si applicano da
// qui, perché la CSP non ammette stili scritti nell'HTML.
//
//   var palco = DifferenPalco.crea(contenitore, { base: '/live/<id>' });
//   palco.mostra(stato);   // uno stato del canale Live
(function (globale) {
  'use strict';

  var L = 1920;
  var H = 1080;
  var memoria = {};
  var caricati = {};

  function crea(tag, classe, padre) {
    var e = document.createElement(tag);
    if (classe) e.className = classe;
    if (padre) padre.appendChild(e);
    return e;
  }
  function tutti(radice, sel) { return Array.prototype.slice.call(radice.querySelectorAll(sel)); }

  function vuoleQuiete() {
    if (/[?&]movimento=ridotto(&|$)/.test(location.search)) return true;
    return !!globale.matchMedia && globale.matchMedia('(prefers-reduced-motion: reduce)').matches;
  }

  // Il servizio manda ogni HTML una volta sola per connessione: qui si ricompone.
  function ricorda(oggetto, campo) {
    if (!oggetto) return;
    if (typeof oggetto[campo] === 'string') memoria[oggetto.chiave] = oggetto[campo];
    else oggetto[campo] = memoria[oggetto.chiave] || '';
  }
  function completa(stato) {
    ricorda(stato.slide.vista, 'html');
    if (stato.next) ricorda(stato.next.vista, 'html');
    if (stato.tela) ricorda(stato.tela, 'sfondo');
    return stato;
  }

  function misure(radice) {
    tutti(radice, '[data-larghezza]').forEach(function (e) { e.style.width = e.dataset.larghezza + '%'; });
    tutti(radice, '[data-quota]').forEach(function (e) { e.style.width = e.dataset.quota + '%'; });
    tutti(radice, '[data-velo]').forEach(function (e) { e.style.opacity = e.dataset.velo; });
    tutti(radice, '[data-colore]').forEach(function (e) { e.style.backgroundColor = e.dataset.colore; });
  }

  function famiglia(c) {
    return [c.famiglia].concat(c.ripieghi).map(function (f) {
      return /^(serif|sans-serif|monospace|system-ui)$/.test(f) ? f : '"' + f + '"';
    }).join(', ');
  }

  function carica(nome, file, peso, base) {
    if (!globale.FontFace || caricati[nome + peso]) return;
    caricati[nome + peso] = true;
    new FontFace(nome, 'url("' + base + '/marchio/' + encodeURIComponent(file) + '")', { weight: peso })
      .load().then(function (pronto) { document.fonts.add(pronto); globale.dispatchEvent(new Event('dl-caratteri')); }, function () { /* restano i ripieghi */ });
  }

  /** Colori e caratteri come variabili CSS su `e`; i file del marchio si caricano una volta. */
  function vesti(e, aspetto, base) {
    Object.keys(aspetto.colori).forEach(function (k) {
      e.style.setProperty('--' + k.replace(/_/g, '-'), aspetto.colori[k]);
    });
    var c = aspetto.caratteri;
    if (!c) return;
    ['titoli', 'testo', 'codice'].forEach(function (k) {
      e.style.setProperty('--f-' + k, famiglia(c[k]));
      // Senza un file per il grassetto lo ricava il browser; nei titoli il file è già del peso giusto.
      if (c[k].file) carica(c[k].famiglia, c[k].file, c[k].grassetto ? '100 500' : k === 'titoli' ? '100 900' : 'normal', base);
      if (c[k].grassetto) carica(c[k].famiglia, c[k].grassetto, '600 900', base);
    });
  }

  function riempi(dest, html, opz) {
    dest.innerHTML = html;
    misure(dest);
    var coda = opz.token ? '?token=' + encodeURIComponent(opz.token) : '';
    var indirizzo = function (nome) { return opz.base + '/media/' + encodeURIComponent(nome) + coda; };
    tutti(dest, '[data-poster]').forEach(function (e) { e.poster = indirizzo(e.dataset.poster); });
    tutti(dest, '[data-src]').forEach(function (e) {
      e.src = indirizzo(e.dataset.src);
      if (e.tagName === 'VIDEO') {
        if (!opz.audio) e.muted = true; // un solo dispositivo suona: lo schermo della sala
        if (e.hasAttribute('data-avvia') && !opz.fermo) e.autoplay = true;
      }
    });
  }

  /** Riduce il corpo finché il contenuto sta nella slide, come fa Hype. */
  function adatta(slide) {
    var c = slide.querySelector('.dl-contenuto');
    if (!c) return;
    var k = 1;
    var corpo = c.querySelector('.dl-corpo');
    // Le discendenti dei caratteri sporgono di qualche punto dalla riga: non è un trabocco.
    var trabocca = function () {
      return c.scrollHeight > c.clientHeight + 24 || (corpo && (corpo.scrollWidth > corpo.clientWidth + 4 || corpo.scrollHeight > corpo.clientHeight + 24));
    };
    slide.style.setProperty('--k', '1');
    while (k > 0.42 && trabocca()) {
      k *= 0.95;
      slide.style.setProperty('--k', String(k));
    }
  }

  function conta(e) {
    if (e.children.length > 0) return;
    var finale = e.dataset.finale || e.textContent;
    e.dataset.finale = finale;
    // Con lang="en" virgola e punto hanno il ruolo opposto.
    var en = !!e.closest('[lang="en"]');
    var gira = function (t) { return en ? t.replace(/[.,]/g, function (c) { return c === ',' ? '.' : ','; }) : t; };
    var m = gira(finale).match(/\d[\d.]*(?:,\d+)?/);
    if (!m) return;
    var decimali = (m[0].split(',')[1] || '').length;
    var migliaia = /\d\.\d{3}/.test(m[0]);
    var arrivo = Number((migliaia || decimali ? m[0].replace(/\./g, '') : m[0]).replace(',', '.'));
    if (!isFinite(arrivo) || arrivo === 0) return;
    var inizio = null;
    var giro = {};
    e.dlGiro = giro;
    (function passo(t) {
      if (e.dlGiro !== giro) return;
      if (inizio === null) inizio = t || 0;
      var q = t ? Math.min(1, (t - inizio) / 900) : 0;
      if (q >= 1) { e.textContent = finale; return; }
      var v = (arrivo * (1 - Math.pow(1 - q, 3))).toFixed(decimali).split('.');
      if (migliaia) v[0] = v[0].replace(/\B(?=(\d{3})+$)/g, '.');
      e.textContent = finale.replace(gira(m[0]), gira(v.join(',')));
      requestAnimationFrame(passo);
    })(0);
  }

  function apriPassi(slide, passo, quieto) {
    tutti(slide, '[data-passo]').forEach(function (e) {
      var nascosta = Number(e.dataset.passo) > passo;
      var eraNascosta = e.classList.contains('dl-nascosta');
      e.classList.toggle('dl-nascosta', nascosta);
      if (eraNascosta && !nascosta && !quieto) tutti(e, '[data-conta]').forEach(conta);
    });
    // Codice a passi (direttiva `righe`): a fuoco solo le righe del passo corrente, le altre attenuate.
    tutti(slide, '.dl-codice-passi').forEach(function (pre) {
      var lista;
      try { lista = JSON.parse(pre.dataset.righePassi); } catch (e) { lista = null; }
      var righe = passo > 0 && lista && lista[passo - 1] ? lista[passo - 1] : null;
      tutti(pre, '.dl-riga').forEach(function (r) {
        r.classList.toggle('dl-attenuata', !!righe && righe.indexOf(Number(r.dataset.riga)) === -1);
      });
    });
  }

  // --- Mossa ----------------------------------------------------------------
  // Fra due slide gli elementi uguali volano dal vecchio posto al nuovo, il
  // resto si dissolve. Si riconoscono dal DOM, in quest'ordine: disegno
  // identico, stesso file, stesso testo, stesso id dentro un disegno, stessa
  // riga di codice. Un elemento già dentro uno che vola viaggia con lui.
  function normale(t) { return t.replace(/\s+/g, ' ').trim().toLowerCase(); }

  /** Coppie [i, j] della più lunga sequenza comune: le righe uguali scivolano senza mai incrociarsi. */
  function comuni(a, b) {
    var n = a.length, m = b.length, t = [], i, j, out = [];
    if (n > 300 || m > 300) return out;
    for (i = n; i >= 0; i -= 1) {
      t[i] = [];
      for (j = m; j >= 0; j -= 1) t[i][j] = i === n || j === m ? 0 : a[i] === b[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]);
    }
    for (i = 0, j = 0; i < n && j < m;) {
      if (a[i] === b[j]) { out.push([i, j]); i += 1; j += 1; } else if (t[i + 1][j] >= t[i][j + 1]) i += 1; else j += 1;
    }
    return out;
  }

  var SEGNI = [
    ['.dl-disegno', function (e) { return e.innerHTML.replace(/\bs\d+-/g, ''); }],
    ['[data-src]:not(.dl-sfocata)', function (e) { return e.dataset.src; }],
    ['h1, h2, h3, li, td, th, p, figcaption, .dl-valore', function (e) { return normale(e.dataset.finale || e.textContent); }],
    // Una rotazione o una scala propria cambierebbe significato con un altro punto d'origine: quei pezzi si dissolvono.
    ['.dl-disegno svg [id]', function (e) {
      return e.closest('defs') || /rotate|scale|matrix|skew/.test(e.getAttribute('transform') || '') ? '' : e.tagName + e.id.replace(/^s\d+-/, '');
    }],
  ];

  function coppie(vecchia, nuova) {
    var out = [];
    function libero(e, lato) {
      return !e.closest('.dl-nascosta') && !out.some(function (c) { return c[lato].contains(e) || e.contains(c[lato]); });
    }
    SEGNI.forEach(function (segno) {
      var per = Object.create(null);
      tutti(vecchia, segno[0]).forEach(function (e) { var k = segno[1](e); if (k) (per[k] = per[k] || []).push(e); });
      tutti(nuova, segno[0]).forEach(function (e) {
        var lista = per[segno[1](e)];
        if (!lista || !libero(e, 1)) return;
        while (lista.length) {
          var da = lista.shift();
          if (libero(da, 0)) { out.push([da, e]); return; }
        }
      });
    });
    var righe = function (radice, lato) { return tutti(radice, '.dl-riga').filter(function (e) { return e.textContent.trim() && libero(e, lato); }); };
    var a = righe(vecchia, 0), b = righe(nuova, 1);
    var testo = function (e) { return e.textContent; };
    comuni(a.map(testo), b.map(testo)).forEach(function (c) { out.push([a[c[0]], b[c[1]]]); });
    return out;
  }

  /** Dove sta e quanto è grande, sullo schermo. Per un'immagine conta ciò che si vede, non il riquadro che la contiene. */
  function misura(e, gemella) {
    var r = e.getBoundingClientRect();
    var stile = getComputedStyle(e);
    var lw = e.naturalWidth || (gemella && gemella.naturalWidth);
    var lh = e.naturalHeight || (gemella && gemella.naturalHeight);
    if (e.tagName === 'IMG' && lw && lh) {
      var k = Math[stile.objectFit === 'cover' ? 'max' : 'min'](r.width / lw, r.height / lh);
      return { x: r.left + (r.width - lw * k) / 2, y: r.top + (r.height - lh * k) / 2, g: lw * k, box: r };
    }
    if (e.closest('.dl-disegno')) return { x: r.left, y: r.top, g: r.width || r.height, box: r };
    // Il testo può andare a capo altrove: la misura è il corpo del carattere, non il riquadro.
    var ora = parseFloat(stile.scale) || 1;
    return { x: r.left, y: r.top, g: parseFloat(stile.fontSize) * ora, box: r };
  }

  var VOLO = { duration: 620, easing: 'cubic-bezier(0.35, 0, 0.15, 1)', fill: 'backwards' };

  /** Prepara il volo; `true` se qualcosa vola. La vecchia slide passa sopra, trasparente, e perde ciò che è già in viaggio. */
  function vola(vecchia, nuova, scala) {
    var lista = coppie(vecchia, nuova).map(function (c) { return { da: c[0], a: c[1], m0: misura(c[0], c[1]), m1: misura(c[1], c[0]) }; })
      .filter(function (c) { return c.m0.g > 0 && c.m1.g > 0; });
    if (!lista.length) return false;
    lista.forEach(function (c) {
      // Dentro un disegno le lunghezze sono nelle sue unità, non in quelle del palco.
      var s = c.a.ownerSVGElement ? c.a.parentNode.getScreenCTM().a : scala;
      var g = c.m0.g / c.m1.g;
      // L'origine è l'angolo del riquadro; l'immagine può cominciare più in là.
      var x = c.m0.x - (c.m1.box.left + (c.m1.x - c.m1.box.left) * g);
      var y = c.m0.y - (c.m1.box.top + (c.m1.y - c.m1.box.top) * g);
      c.a.classList.add('dl-in-volo');
      c.da.classList.add('dl-partito');
      c.a.animate([{ translate: x / s + 'px ' + y / s + 'px', scale: String(g) }, { translate: '0px 0px', scale: '1' }], VOLO);
    });
    var viaggia = lista.map(function (c) { return c.a; });
    (function compare(e) {
      if (viaggia.indexOf(e) >= 0) return;
      if (viaggia.some(function (v) { return e.contains(v); })) Array.prototype.forEach.call(e.children, compare);
      else if (!e.closest('.dl-nascosta')) e.animate([{ opacity: 0 }, { opacity: 0, offset: 0.35 }, { opacity: 1 }], { duration: VOLO.duration, fill: 'backwards' });
    })(nuova);
    return true;
  }

  function anima(slide, quieto) {
    if (quieto) return;
    slide.classList.add('dl-viva');
    tutti(slide, '[data-conta]').forEach(function (e) {
      if (!e.closest('.dl-nascosta, .dl-in-volo')) conta(e);
    });
  }

  // --- Camera -------------------------------------------------------------
  // Volo «liscio ed efficiente» (van Wijk e Nuij, 2003): ci si allontana
  // quanto serve per vedere partenza e arrivo insieme, poi ci si avvicina.
  // È il motivo della tela: chi guarda capisce dove sta andando.
  function volo(a, b) {
    var R = 1.35;
    var dx = b.x - a.x;
    var dy = b.y - a.y;
    var u1 = Math.sqrt(dx * dx + dy * dy);
    if (u1 < 1) {
      var segno = b.w > a.w ? 1 : -1;
      var S0 = Math.abs(Math.log(b.w / a.w)) / R;
      return { S: S0, a: function (s) { var q = S0 ? s / S0 : 1; return { x: a.x + dx * q, y: a.y + dy * q, w: a.w * Math.exp(segno * R * s) }; } };
    }
    var R2 = R * R;
    var b0 = (b.w * b.w - a.w * a.w + R2 * R2 * u1 * u1) / (2 * a.w * R2 * u1);
    var b1 = (b.w * b.w - a.w * a.w - R2 * R2 * u1 * u1) / (2 * b.w * R2 * u1);
    var r0 = Math.log(-b0 + Math.sqrt(b0 * b0 + 1));
    var r1 = Math.log(-b1 + Math.sqrt(b1 * b1 + 1));
    return {
      S: (r1 - r0) / R,
      a: function (s) {
        var q = (a.w / (R2 * u1)) * (Math.cosh(r0) * Math.tanh(R * s + r0) - Math.sinh(r0));
        return { x: a.x + dx * q, y: a.y + dy * q, w: (a.w * Math.cosh(r0)) / Math.cosh(R * s + r0) };
      },
    };
  }
  function morbida(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
  function trasforma(c) {
    var s = L / c.w;
    return 'translate(' + (L / 2 - c.x * s) + 'px,' + (H / 2 - c.y * s) + 'px) scale(' + s + ')';
  }

  function palco(contenitore, opzioni) {
    var opz = opzioni || {};
    contenitore.classList.add('dl-palco');
    if (opz.soloMappa) contenitore.classList.add('dl-solo-mappa');
    var cornice = crea('div', 'dl-cornice', contenitore);
    var piani = crea('div', 'dl-piani', cornice);
    var telaio = crea('div', 'dl-telaio', cornice);
    var quieto = !!opz.fermo || vuoleQuiete();
    var attuale = null; // { chiave, slide, elemento }
    var tela = null;
    var aspettoVisto = '';
    var scala = 1;

    function ridimensiona() {
      var r = contenitore.getBoundingClientRect();
      if (!r.width || !r.height) return;
      var s = Math.min(r.width / L, r.height / H);
      scala = s || 1;
      cornice.style.transform = 'translate(' + (r.width - L * s) / 2 + 'px,' + (r.height - H * s) / 2 + 'px) scale(' + s + ')';
    }
    if (globale.ResizeObserver) new ResizeObserver(ridimensiona).observe(contenitore);
    else globale.addEventListener('resize', ridimensiona);
    ridimensiona();
    // Con i caratteri del marchio le misure cambiano: si rifà l'adattamento.
    globale.addEventListener('dl-caratteri', function () { if (attuale && attuale.slide) adatta(attuale.slide); });

    function vestiPalco(stato) {
      var chiave = JSON.stringify(stato.aspetto);
      if (chiave === aspettoVisto) return;
      aspettoVisto = chiave;
      vesti(contenitore, stato.aspetto, opz.base);
      telaio.textContent = '';
      var logo = stato.aspetto.logo;
      if (logo) {
        var img = crea('img', 'dl-logo dl-logo-' + logo.posizione, telaio);
        img.alt = '';
        img.style.width = logo.quota + '%';
        img.src = opz.base + '/marchio/' + encodeURIComponent(logo.file);
      }
      if (stato.aspetto.piede) {
        crea('span', 'dl-piede', telaio).textContent = stato.aspetto.piede.testo;
        if (stato.aspetto.piede.numero) crea('span', 'dl-pagina', telaio);
      }
    }

    function nuovaSlide(dest, stato) {
      riempi(dest, stato.slide.vista.html, opz);
      var s = dest.firstElementChild;
      if (stato.slide.dalVivo) {
        var segno = crea('div', 'dl-dal-vivo');
        segno.textContent = 'Risposta dal vivo';
        var c = s.querySelector('.dl-contenuto');
        c.insertBefore(segno, c.firstChild);
      }
      if (!quieto) s.classList.add('dl-anima');
      adatta(s);
      apriPassi(s, stato.passo, true);
      return s;
    }

    /** Dissolvenza fra piani: slide, o tela intera. Il vecchio piano resta sotto finché il nuovo non copre. */
    function nuovoPiano() {
      var vecchi = Array.prototype.slice.call(piani.children);
      var p = crea('div', 'dl-piano', piani);
      if (vecchi.length > 0 && !opz.fermo) {
        p.classList.add('dl-entra');
        vecchi.forEach(function (v) { v.classList.add('dl-esce'); });
        setTimeout(function () { vecchi.forEach(function (v) { v.remove(); }); p.classList.remove('dl-entra'); }, 420);
      } else vecchi.forEach(function (v) { v.remove(); });
      return p;
    }

    // --- Tela --------------------------------------------------------------
    function costruisciTela(stato) {
      var t = stato.tela;
      var p = nuovoPiano();
      p.classList.add('dl-piano-tela');
      var mondo = crea('div', 'dl-mondo', p);
      var fondo = crea('div', 'dl-tela-fondo', mondo);
      if (t.sfondo) riempi(fondo, t.sfondo, opz);
      var ns = 'http://www.w3.org/2000/svg';
      var svg = document.createElementNS(ns, 'svg');
      svg.setAttribute('class', 'dl-percorso');
      svg.setAttribute('viewBox', '0 0 ' + L + ' ' + H);
      mondo.appendChild(svg);
      if (t.titolo) crea('div', 'dl-tela-titolo', mondo).textContent = t.titolo;
      tela = { id: t.id, piano: p, mondo: mondo, svg: svg, luoghi: {}, camera: { x: L / 2, y: H / 2, w: L }, volo: null, attivo: null };
      // Un corpo solo per tutti i luoghi: lo decide il titolo più lungo.
      var lungo = Math.max.apply(null, t.luoghi.map(function (l) { return l.titolo.length; }));
      var corpoTitoli = lungo <= 16 ? 230 : lungo <= 40 ? 185 : 145;
      t.luoghi.forEach(function (l) {
        var e = crea('div', 'dl-luogo', mondo);
        e.style.transform = 'translate(' + (l.x * L) / 100 + 'px,' + (l.y * H) / 100 + 'px) scale(' + l.l / 100 + ')';
        var segna = crea('div', 'dl-segna', e);
        crea('span', 'dl-segna-numero', segna);
        var titolo = crea('span', 'dl-segna-titolo', segna);
        titolo.textContent = l.titolo;
        titolo.style.fontSize = corpoTitoli + 'px';
        tela.luoghi[l.x + '|' + l.y] = { e: e, dentro: crea('div', 'dl-dentro', e), l: l, chiave: '' };
      });
      mondo.style.transform = trasforma(tela.camera);
    }

    /** Il numero delle slide può cambiare (slide nate dal vivo), la posizione no: il luogo si riconosce da quella. */
    function aggiornaLuoghi(stato) {
      var qui = stato.currentIndex + 1;
      var svg = tela.svg;
      svg.textContent = '';
      var c = stato.tela.luoghi.map(function (l, i) {
        var v = tela.luoghi[l.x + '|' + l.y];
        v.l = l;
        v.e.dataset.numero = l.numero;
        v.e.classList.toggle('dl-visto', l.visto);
        v.e.classList.toggle('dl-qui', l.numero === qui);
        v.e.querySelector('.dl-segna-numero').textContent = String(i + 1);
        return { x: ((l.x + l.l / 2) * L) / 100, y: ((l.y + l.l / 2) * H) / 100, visto: l.visto };
      });
      for (var i = 0; i < c.length - 1; i += 1) {
        var p0 = c[Math.max(0, i - 1)], p1 = c[i], p2 = c[i + 1], p3 = c[Math.min(c.length - 1, i + 2)];
        var d = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        d.setAttribute('d', 'M' + p1.x + ' ' + p1.y + 'C' + (p1.x + (p2.x - p0.x) / 6) + ' ' + (p1.y + (p2.y - p0.y) / 6) + ' ' +
          (p2.x - (p3.x - p1.x) / 6) + ' ' + (p2.y - (p3.y - p1.y) / 6) + ' ' + p2.x + ' ' + p2.y);
        if (p1.visto && p2.visto) d.setAttribute('class', 'dl-fatto');
        svg.appendChild(d);
      }
    }

    function cameraOra() {
      var v = tela.volo;
      if (!v) return tela.camera;
      return v.f.a(morbida(Math.min(1, (performance.now() - v.t0) / v.durata)) * v.f.S);
    }

    function inquadra(meta, dissolvenza, fatto) {
      var da = cameraOra();
      if (tela.anim) tela.anim.cancel();
      clearTimeout(tela.attesa);
      tela.volo = null;
      tela.camera = meta;
      var fermo = Math.abs(da.x - meta.x) < 1 && Math.abs(da.y - meta.y) < 1 && Math.abs(da.w - meta.w) < 1;
      if (fermo || opz.fermo || !tela.mondo.animate) {
        tela.mondo.style.transform = trasforma(meta);
        fatto();
        return 0;
      }
      if (dissolvenza || quieto) {
        // Movimento ridotto: nessuno spostamento, solo una dissolvenza.
        tela.mondo.style.transform = trasforma(da);
        tela.anim = tela.mondo.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 180, fill: 'forwards' });
        tela.attesa = setTimeout(function () {
          tela.mondo.style.transform = trasforma(meta);
          tela.anim.cancel();
          tela.anim = tela.mondo.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 260 });
          fatto();
        }, 190);
        return 190;
      }
      var f = volo(da, meta);
      var durata = Math.max(700, Math.min(1900, f.S * 620));
      var quadri = [];
      for (var i = 0; i <= 48; i += 1) quadri.push({ transform: trasforma(i === 48 ? meta : f.a(morbida(i / 48) * f.S)) });
      tela.mondo.style.transform = trasforma(meta);
      tela.anim = tela.mondo.animate(quadri, { duration: durata, easing: 'linear' });
      tela.volo = { f: f, t0: performance.now(), durata: durata };
      tela.attesa = setTimeout(function () { tela.volo = null; fatto(); }, durata);
      return durata;
    }

    function mostraTela(stato) {
      if (!tela || tela.id !== stato.tela.id || !tela.piano.isConnected) costruisciTela(stato);
      aggiornaLuoghi(stato);
      var corrente = opz.soloMappa ? null : stato.tela.luoghi.filter(function (l) { return l.numero === stato.tela.corrente; })[0];
      var v = corrente ? tela.luoghi[corrente.x + '|' + corrente.y] : null;
      var meta = corrente
        ? { x: ((corrente.x + corrente.l / 2) * L) / 100, y: ((corrente.y + corrente.l / 2) * H) / 100, w: (corrente.l * L) / 100 }
        : { x: L / 2, y: H / 2, w: L };
      telaio.classList.toggle('dl-in-tela', !corrente);
      if (v && v.chiave !== stato.slide.vista.chiave) {
        v.chiave = stato.slide.vista.chiave;
        v.slide = nuovaSlide(v.dentro, stato);
      }
      if (v) {
        if (!quieto && tela.attivo !== v) v.slide.classList.remove('dl-viva');
        apriPassi(v.slide, stato.passo, quieto);
      }
      if (tela.attivo === v && tela.meta === meta.x + '|' + meta.y + '|' + meta.w) return;
      tela.meta = meta.x + '|' + meta.y + '|' + meta.w;
      Object.keys(tela.luoghi).forEach(function (k) {
        var altro = tela.luoghi[k];
        altro.e.classList.remove('dl-arrivato');
        altro.e.classList.toggle('dl-attivo', altro === v);
      });
      tela.attivo = v;
      attuale = v ? { slide: v.slide } : null;
      inquadra(meta, stato.tela.dissolvenza, function () {
        if (!v || tela.attivo !== v) return;
        v.e.classList.add('dl-arrivato');
        anima(v.slide, quieto);
      });
    }

    function mostra(stato) {
      vestiPalco(stato);
      var pagina = telaio.querySelector('.dl-pagina');
      if (pagina) pagina.textContent = String(stato.slide.index + 1);
      telaio.classList.toggle('dl-spento', stato.slide.vista.layout === 'immagine' && !(stato.tela && stato.tela.corrente === null));
      if (stato.tela) {
        mostraTela(stato);
        return;
      }
      telaio.classList.remove('dl-in-tela');
      var chiave = stato.slide.vista.chiave + '|' + (stato.slide.title || '');
      if (attuale && attuale.chiave === chiave) {
        apriPassi(attuale.slide, stato.passo, quieto);
        return;
      }
      if (tela) { clearTimeout(tela.attesa); tela = null; }
      // Si vola solo fra due slide vicine, nei due versi: la direttiva sta sulla seconda.
      var n = stato.slide.index;
      var prima = attuale;
      var vicine = prima && prima.slide.isConnected && ((n === prima.n + 1 && stato.slide.vista.mossa) || (n === prima.n - 1 && prima.mossa));
      var piano = nuovoPiano();
      var s = nuovaSlide(piano, stato);
      attuale = { chiave: chiave, slide: s, n: n, mossa: stato.slide.vista.mossa };
      if (vicine && !quieto && cornice.animate && vola(prima.slide, s, scala)) {
        // Il nuovo piano è già pieno sotto; quello vecchio, sopra e senza fondo, svanisce. Altri rimasti da comandi veloci se ne vanno subito.
        piano.classList.remove('dl-entra');
        Array.prototype.slice.call(piani.children).forEach(function (p) {
          if (p === piano) return;
          if (p.contains(prima.slide)) p.classList.add('dl-svanisce'); else p.remove();
        });
      }
      requestAnimationFrame(function () { anima(s, quieto); });
    }

    return { mostra: mostra };
  }

  /** La slide come testo da leggere, per il telefono: stesso contenuto, impaginato sulla larghezza. */
  function lettura(dest, stato, opz) {
    var chiave = stato.slide.index + '|' + stato.slide.vista.chiave;
    if (dest.dlChiave !== chiave) {
      dest.dlChiave = chiave;
      vesti(dest, stato.aspetto, opz.base);
      riempi(dest, stato.slide.vista.html, opz);
    }
    apriPassi(dest, stato.passo, true);
  }

  globale.DifferenPalco = { crea: palco, completa: completa, misure: misure, lettura: lettura, vesti: vesti, volo: volo, comuni: comuni };
})(window);
