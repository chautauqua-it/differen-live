// La mano di chi presenta, disegnata sopra un palco già creato: la usano lo
// schermo della sala, la regia e il telefono di chi segue «come in sala».
// Coordinate del palco (1920x1080): stesso segno, stesso punto, su ogni
// misura di schermo. Sintassi vecchia, per i browser dei televisori.
//
//   var mano = DifferenMano.crea(contenitore, { sipario: elemento });
//   mano.evento(messaggio);   // un evento `mano` del canale Live
(function (globale) {
  'use strict';

  var NS = 'http://www.w3.org/2000/svg';
  var INGRANDIMENTO = 2.2;
  var CODA = 16;

  /** Curva che passa dai punti medi: segue la mano senza spigoli, anche con pochi punti. */
  function linea(p) {
    if (p.length < 4) return p.length ? 'M' + p[0] + ' ' + p[1] + 'l0.1 0' : '';
    var d = 'M' + p[0] + ' ' + p[1];
    for (var i = 2; i < p.length - 2; i += 2) {
      d += 'Q' + p[i] + ' ' + p[i + 1] + ' ' + (p[i] + p[i + 2]) / 2 + ' ' + (p[i + 1] + p[i + 3]) / 2;
    }
    return d + 'L' + p[p.length - 2] + ' ' + p[p.length - 1];
  }

  /**
   * Un segno tenuto fermo alla fine diventa la forma che voleva essere: linea
   * diritta, ellisse o rettangolo. Se non somiglia a niente, null: resta com'è.
   */
  function raddrizza(p) {
    var n = p.length / 2;
    if (n < 4) return null;
    var lungo = 0;
    var x0 = p[0], x1 = p[0], y0 = p[1], y1 = p[1];
    for (var i = 1; i < n; i += 1) {
      lungo += Math.sqrt(Math.pow(p[2 * i] - p[2 * i - 2], 2) + Math.pow(p[2 * i + 1] - p[2 * i - 1], 2));
      x0 = Math.min(x0, p[2 * i]); x1 = Math.max(x1, p[2 * i]);
      y0 = Math.min(y0, p[2 * i + 1]); y1 = Math.max(y1, p[2 * i + 1]);
    }
    if (lungo < 60) return null;
    var dx = p[2 * n - 2] - p[0];
    var dy = p[2 * n - 1] - p[1];
    var corda = Math.sqrt(dx * dx + dy * dy);
    if (corda / lungo > 0.94) {
      // Quasi orizzontale o verticale: si mette in squadra.
      if (Math.abs(dy) < Math.abs(dx) * 0.06) dy = 0;
      if (Math.abs(dx) < Math.abs(dy) * 0.06) dx = 0;
      return [p[0], p[1], Math.round(p[0] + dx), Math.round(p[1] + dy)];
    }
    var a = (x1 - x0) / 2, b = (y1 - y0) / 2;
    if (corda > lungo * 0.18 || a < 20 || b < 20) return null;
    var cx = x0 + a, cy = y0 + b;
    var tondo = 0, quadro = 0;
    for (var k = 0; k < n; k += 1) {
      var u = Math.abs(p[2 * k] - cx) / a, v = Math.abs(p[2 * k + 1] - cy) / b;
      tondo += Math.abs(Math.sqrt(u * u + v * v) - 1);
      quadro += Math.abs(Math.max(u, v) - 1);
    }
    if (Math.min(tondo, quadro) / n > 0.13) return null;
    var out = [];
    if (tondo <= quadro) {
      for (var g = 0; g <= 48; g += 1) out.push(Math.round(cx + a * Math.cos((g * Math.PI) / 24)), Math.round(cy + b * Math.sin((g * Math.PI) / 24)));
      return out;
    }
    [[x0, y0, x1, y0], [x1, y0, x1, y1], [x1, y1, x0, y1], [x0, y1, x0, y0]].forEach(function (l) {
      // Punti fitti: gli angoli restano angoli anche con la curva.
      for (var q = 0; q < 24; q += 1) out.push(Math.round(l[0] + ((l[2] - l[0]) * q) / 24), Math.round(l[1] + ((l[3] - l[1]) * q) / 24));
    });
    out.push(x0, y0);
    return out;
  }

  function nodo(tag, classe, padre, svg) {
    var e = svg ? document.createElementNS(NS, tag) : document.createElement(tag);
    if (classe) e.setAttribute('class', classe);
    if (padre) padre.appendChild(e);
    return e;
  }
  function tela(classe, padre) {
    var s = nodo('svg', classe, padre, true);
    s.setAttribute('viewBox', '0 0 1920 1080');
    return s;
  }

  function crea(contenitore, opzioni) {
    var opz = opzioni || {};
    var cornice = contenitore.querySelector('.dl-cornice');
    var strato = nodo('div', 'dl-mano', cornice);
    var foglio = tela('dl-inchiostro dl-ingrandibile', strato);
    var luce = nodo('div', 'dl-luce', strato);
    var laser = tela('dl-laser', strato);
    var code = [nodo('path', '', laser, true), nodo('path', '', laser, true), nodo('path', '', laser, true)];
    var testa = nodo('circle', '', laser, true);
    testa.setAttribute('r', '11');
    var sipario = nodo('div', 'dl-sipario' + (opz.sala ? ' dl-sipario-sala' : ''), opz.sala ? document.body : contenitore);
    var tratti = {};
    var punta = null;
    var ora = null;
    var scia = [];
    var gira = false;
    var spegni = 0;

    function ingrandibili() {
      return [cornice.querySelector('.dl-piani'), cornice.querySelector('.dl-telaio'), foglio];
    }

    function ingrandisci(p) {
      ingrandibili().forEach(function (e) {
        e.classList.add('dl-ingrandibile');
        if (p) e.style.transformOrigin = p.x + 'px ' + p.y + 'px';
        e.style.transform = p ? 'scale(' + INGRANDIMENTO + ')' : '';
      });
    }

    // Fra un messaggio e l'altro la punta scivola: venti posizioni al secondo ne sembrano sessanta.
    function anima() {
      if (!punta || punta.tipo === 'lente') { gira = false; return; }
      ora.x += (punta.x - ora.x) * 0.38;
      ora.y += (punta.y - ora.y) * 0.38;
      if (punta.tipo === 'luce') {
        luce.style.setProperty('--x', ora.x + 'px');
        luce.style.setProperty('--y', ora.y + 'px');
      } else {
        scia.push(ora.x, ora.y);
        if (scia.length > 2 * CODA) scia.splice(0, scia.length - 2 * CODA);
        code[0].setAttribute('d', linea(scia));
        code[1].setAttribute('d', linea(scia.slice(-2 * Math.round(CODA * 0.6))));
        code[2].setAttribute('d', linea(scia.slice(-2 * Math.round(CODA * 0.3))));
        testa.setAttribute('cx', ora.x);
        testa.setAttribute('cy', ora.y);
      }
      requestAnimationFrame(anima);
    }

    function mostraPunta(p) {
      clearTimeout(spegni);
      if (!p || !punta || p.tipo !== punta.tipo) { scia = []; ora = p ? { x: p.x, y: p.y } : null; }
      var eraLente = !!punta && punta.tipo === 'lente';
      punta = p;
      laser.classList.toggle('dl-si', !!p && p.tipo === 'laser');
      luce.classList.toggle('dl-si', !!p && p.tipo === 'luce');
      if (p && p.tipo === 'lente') ingrandisci(p);
      else if (eraLente) ingrandisci(null);
      if (!p) return;
      // Se le notizie finiscono (rete caduta) la punta non resta appesa.
      spegni = setTimeout(function () { mostraPunta(null); }, 4000);
      if (!gira) { gira = true; requestAnimationFrame(anima); }
    }

    function scriviTratto(t) {
      var v = tratti[t.id];
      if (!v) v = tratti[t.id] = { punti: [], e: nodo('path', 'dl-' + t.penna, foglio, true) };
      v.punti = v.punti.slice(0, t.da || 0).concat(t.punti);
      v.e.setAttribute('d', linea(v.punti));
    }

    function mostraTutto(stato) {
      // Un tratto già disegnato non si rifà: niente lampi, e chi sta scrivendo non perde la coda non ancora partita.
      var restano = {};
      stato.tratti.forEach(function (t) {
        restano[t.id] = true;
        if (!opz.mio || !opz.mio(t.id)) scriviTratto(t);
      });
      Object.keys(tratti).forEach(function (id) {
        if (restano[id] || (opz.mio && opz.mio(id))) return;
        tratti[id].e.remove();
        delete tratti[id];
      });
      if (stato.sipario) sipario.setAttribute('data-colore', stato.sipario);
      sipario.classList.toggle('dl-si', !!stato.sipario);
    }

    return {
      evento: function (m) {
        if (m.tutto) mostraTutto(m.tutto);
        else if (m.tratto) { if (!opz.mio || !opz.mio(m.tratto.id)) scriviTratto(m.tratto); }
        else if ('punta' in m && !(opz.miaPunta && opz.miaPunta())) mostraPunta(m.punta);
      },
      punta: mostraPunta,
      tratto: scriviTratto,
      quanti: function () { return Object.keys(tratti).length; },
      togli: function () { strato.remove(); sipario.remove(); },
    };
  }

  globale.DifferenMano = { crea: crea, raddrizza: raddrizza, linea: linea };
})(window);
