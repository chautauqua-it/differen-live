// La «Demo» sullo schermo della sala: riceve il video dal dispositivo di chi
// presenta. Lo stato arriva da schermiPagina.js. Qui non si scrive mai un
// errore: finché non c'è un fotogramma resta ciò che si vedeva prima, e se il
// collegamento cade resta l'ultima immagine mentre si riprova.
(function () {
  'use strict';
  function el(id) { return document.getElementById(id); }
  var strato = el('sc-specchio');
  var video = el('sc-specchio-video');
  var foto = el('sc-specchio-foto');
  var demo = '';
  var mia = null; // { tratta, da, pc, coda, invio, flusso, limite, chiusa }
  var visti = 0;
  var tentativi = 0;
  var prossimo = 0;
  var pausa = null;
  var fotogramma = false;

  function posta(corpo) {
    corpo.id = demo;
    return fetch('/schermo/api/specchio', { method: 'POST', headers: { 'content-type': 'application/json' }, credentials: 'same-origin', body: JSON.stringify(corpo) })
      .then(function (r) { return r.json(); });
  }
  /** Uno dopo l'altro: un candidato non deve arrivare prima della risposta a cui appartiene. */
  function manda(chi, corpo) {
    corpo.tratta = chi.tratta;
    chi.invio = chi.invio.then(function () { return chi.chiusa ? null : posta(corpo); }).then(null, function () { /* ci pensa il tempo massimo */ });
  }
  function nomeTratta() {
    var b = new Uint8Array(8);
    crypto.getRandomValues(b);
    return Array.prototype.map.call(b, function (x) { return (x < 16 ? '0' : '') + x.toString(16); }).join('');
  }

  function disegna() {
    strato.hidden = !demo || !(fotogramma || pausa === 'nero');
    strato.classList.toggle('sc-specchio-nero', pausa === 'nero');
  }

  // --- Un collegamento ------------------------------------------------------

  function inizia() {
    clearTimeout(prossimo);
    if (!window.RTCPeerConnection) { posta({ tipo: 'stato', valore: 'non-supportato', tratta: '0000000000000000' }).then(null, function () {}); return; }
    var chi = { tratta: nomeTratta(), da: 0, pc: null, invio: Promise.resolve(), flusso: new MediaStream(), chiusa: false };
    mia = chi;
    chi.limite = setTimeout(function () { riprova(chi); }, 12000);
    chi.coda = posta({ tipo: 'pronto', tratta: chi.tratta }).then(function (r) {
      if (chi.chiusa) return;
      if (!r.ok) throw new Error('rifiutato');
      chi.da = r.da;
      apri(chi, r.ice);
    });
    chi.coda.then(null, function () { riprova(chi); });
  }

  function apri(chi, ice) {
    var pc = new RTCPeerConnection({ iceServers: ice, bundlePolicy: 'max-bundle' });
    chi.pc = pc;
    var candidati = [];
    var raccolta = 0;
    pc.onicecandidate = function (e) {
      if (!e.candidate || !e.candidate.candidate) return;
      candidati.push(e.candidate.toJSON ? e.candidate.toJSON() : e.candidate);
      clearTimeout(raccolta);
      raccolta = setTimeout(function () { while (candidati.length) manda(chi, { tipo: 'ice', candidati: candidati.splice(0, 20) }); }, 60);
    };
    pc.ontrack = function (e) {
      chi.flusso.addTrack(e.track);
      if (video.srcObject !== chi.flusso) video.srcObject = chi.flusso;
      if (e.track.kind === 'audio') chi.audio = true;
      suona(chi);
    };
    var caduta = 0;
    pc.onconnectionstatechange = function () {
      if (chi.chiusa) return;
      clearTimeout(caduta);
      if (pc.connectionState === 'connected') { clearTimeout(chi.limite); tentativi = 0; }
      if (pc.connectionState === 'failed') riprova(chi);
      // Un'interruzione breve si ricuce da sola.
      if (pc.connectionState === 'disconnected') caduta = setTimeout(function () { riprova(chi); }, 4000);
    };
  }

  function leggi(chi, m) {
    var pc = chi.pc;
    if (chi.chiusa || !pc) return null;
    if (m.tipo === 'rifai') { riprova(chi); return null; }
    if (m.tipo === 'ice') return Promise.all(m.candidati.map(function (c) { return pc.addIceCandidate(c).then(null, function () { /* un candidato inutile non è un guasto */ }); }));
    if (m.tipo !== 'offerta') return null;
    return pc.setRemoteDescription({ type: 'offer', sdp: m.sdp })
      .then(function () { return pc.createAnswer(); })
      .then(function (r) { return pc.setLocalDescription(r); })
      .then(function () { manda(chi, { tipo: 'risposta', sdp: pc.localDescription.sdp }); });
  }

  function riprova(chi) {
    if (chi.chiusa || mia !== chi) return;
    fotografa();
    // Prima si dice, poi si chiude: da chiuso non parla più.
    if (chi.da) posta({ tipo: 'stato', valore: 'collegamento', tratta: chi.tratta }).then(null, function () {});
    chiudi();
    tentativi = Math.min(tentativi + 1, 4);
    prossimo = setTimeout(inizia, 500 * Math.pow(2, tentativi) + Math.random() * 400);
  }

  function chiudi() {
    clearTimeout(prossimo);
    if (!mia) return;
    mia.chiusa = true;
    clearTimeout(mia.limite);
    if (mia.pc) mia.pc.close();
    mia = null;
    video.srcObject = null;
  }

  // --- Immagine e audio --------------------------------------------------------

  /** L'ultimo fotogramma resta sotto al video finché non ne arriva uno nuovo. */
  function fotografa() {
    if (!video.videoWidth) return;
    foto.width = video.videoWidth;
    foto.height = video.videoHeight;
    foto.getContext('2d').drawImage(video, 0, 0);
    foto.hidden = false;
  }
  video.addEventListener('loadeddata', function () {
    if (!mia || !video.videoWidth) return;
    fotogramma = true;
    foto.hidden = true;
    mia.visto = true;
    disegna();
    dillo(mia);
  });

  function dillo(chi) {
    if (chi.visto) manda(chi, { tipo: 'stato', valore: chi.audio && video.muted ? 'senza-audio' : 'in-onda' });
  }
  /** Senza un clic su questa pagina molti browser non fanno partire l'audio: allora si vede e non si sente. */
  function suona(chi) {
    video.muted = !chi.audio;
    var p = video.play();
    if (!p) return;
    p.then(function () { dillo(chi); }, function () {
      if (chi.chiusa || video.muted) return;
      video.muted = true;
      video.play().then(function () { dillo(chi); }, function () {});
    });
  }
  function tocco() { if (mia && mia.audio && video.muted) suona(mia); }
  document.addEventListener('click', tocco);
  document.addEventListener('keydown', tocco);

  // --- Dallo stato dello schermo --------------------------------------------------

  function finisci() {
    chiudi();
    demo = '';
    pausa = null;
    fotogramma = false;
    foto.width = foto.width; // svuota
    foto.hidden = true;
    disegna();
  }

  /** `stato` null = nessuna notizia dal servizio da troppo tempo: non sapendo se la demo vale ancora, si smette. */
  window.DifferenSpecchio = function (stato) {
    var s = stato && stato.fase === 'sala' && stato.mostra === 'specchio' ? stato.specchio : null;
    if (!s) { if (demo) finisci(); return; }
    if (s.id !== demo) {
      if (demo) finisci();
      demo = s.id;
      visti = 0;
      tentativi = 0;
      inizia();
    }
    pausa = s.pausa;
    disegna();
    // Un'altra finestra di questo browser ha preso il posto: contendersi il video lo farebbe andare e venire.
    if (mia && mia.da && s.da > mia.da && s.tratta !== mia.tratta) { fotografa(); chiudi(); return; }
    s.messaggi.forEach(function (m) {
      if (m.n <= visti) return;
      visti = m.n;
      var chi = mia;
      if (!chi || m.tratta !== chi.tratta) return;
      chi.coda = chi.coda.then(function () { return leggi(chi, m); }).then(null, function () { riprova(chi); });
    });
  };
})();
