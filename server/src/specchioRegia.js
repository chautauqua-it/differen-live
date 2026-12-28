// «Demo» nella vista del relatore: cattura una scheda, una finestra o lo
// schermo e lo manda, con WebRTC, agli schermi di sala scelti. Il server fa
// solo da postino per collegarsi (SPECCHIO.md). Nulla parte senza un tocco, e
// finché parte la barra rossa con «Ferma» resta visibile.
(function () {
  'use strict';
  function el(id) { return document.getElementById(id); }
  var cfg = JSON.parse(el('dl-config').textContent);
  var base = '/live/' + encodeURIComponent(cfg.presentationId) + '/specchio';
  var pannello = el('sp-pannello');
  var MASSIMO = 4;
  var REGIA = 'differen-live-regia';
  var NOMI = { browser: 'una scheda', window: 'una finestra', monitor: 'tutto lo schermo' };

  var schermi = [];
  var esclusi = {};      // schermi che il relatore ha tolto dalla scelta
  var altrove = false;   // demo avviata da un altro dispositivo con la stessa regia
  var chiusaIl = 0;
  var prova = null;      // cattura in attesa di conferma
  var demo = null;       // { id, relay, flusso, video, audio, copie, cosa, rami, pausa, vista, vivo, lettore }
  var occupato = false;

  function dici(testo) { el('sp-messaggio').textContent = testo; }

  function manda(corpo, vivo) {
    return fetch(base, {
      method: 'POST', keepalive: vivo === true, credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'x-regia-token': cfg.regiaToken },
      body: JSON.stringify(corpo),
    }).then(function (r) { return r.json(); });
  }

  // --- Si può? ------------------------------------------------------------------

  function impedimento() {
    var ua = navigator.userAgent;
    var telefono = (navigator.userAgentData && navigator.userAgentData.mobile) || /Android|iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
    if (telefono) return 'Da telefono serve l’app; per ora apri la regia sul PC. I browser di iPhone e Android non permettono di mostrare lo schermo.';
    if (!window.isSecureContext) return 'Il browser permette di mostrare lo schermo solo da un indirizzo https. Apri la regia con https.';
    if (!navigator.mediaDevices || !navigator.mediaDevices.getDisplayMedia || !window.RTCPeerConnection) return 'Questo browser non permette di mostrare lo schermo. Apri la regia con Chrome, Edge, Firefox o Safari aggiornati, su un PC.';
    return '';
  }

  // Chi sceglie per sbaglio la scheda della regia si riconosce da questo segno.
  try { navigator.mediaDevices.setCaptureHandleConfig({ handle: REGIA, exposeOrigin: false, permittedOrigins: [location.origin] }); } catch (e) { /* browser senza questa funzione */ }
  function eLaRegia(traccia) {
    var h = traccia.getCaptureHandle && traccia.getCaptureHandle();
    return !!h && h.handle === REGIA;
  }

  // --- Scelta ---------------------------------------------------------------------

  function scelti() {
    return schermi.filter(function (s) { return !esclusi[s.id]; }).map(function (s) { return s.id; });
  }

  function butta(flusso) { if (flusso) flusso.getTracks().forEach(function (t) { t.stop(); }); }

  function scegli() {
    if (occupato) return;
    if (scelti().length === 0) { dici('Scegli almeno uno schermo.'); return; }
    if (scelti().length > MASSIMO) { dici('Al massimo ' + MASSIMO + ' schermi insieme: togline qualcuno.'); return; }
    scartaProva();
    dici('');
    var opzioni = {
      // «browser» apre la finestra di scelta sulle schede: è la strada consigliata.
      video: { displaySurface: 'browser', width: { max: 1920 }, height: { max: 1080 }, frameRate: { ideal: 15, max: 30 } },
      audio: el('sp-audio').checked,
      selfBrowserSurface: 'exclude', surfaceSwitching: 'exclude', systemAudio: 'exclude', monitorTypeSurfaces: 'include',
    };
    if (window.CaptureController) {
      opzioni.controller = new CaptureController();
      // Il fuoco resta qui, dove c'è «Ferma».
      try { opzioni.controller.setFocusBehavior('no-focus-change'); } catch (e) { /* facoltativo */ }
    }
    occupato = true;
    navigator.mediaDevices.getDisplayMedia(opzioni).then(function (flusso) {
      var traccia = flusso.getVideoTracks()[0];
      var cosa = traccia.getSettings().displaySurface;
      if (eLaRegia(traccia)) {
        butta(flusso);
        dici('Hai scelto la scheda della regia: in sala si vedrebbero le tue note. Scegli un’altra scheda.');
        return null;
      }
      prova = { flusso: flusso, cosa: cosa };
      traccia.addEventListener('ended', function () { if (prova && prova.flusso === flusso) { scartaProva(); disegna(); } });
      if (cosa === 'browser') return avvia();
      el('sp-avvertenza').textContent = cosa === 'window'
        ? 'Se questa è la finestra con la regia, in sala si vedono anche le tue note. Controlla prima di mostrarla.'
        : 'Stai per mostrare tutto lo schermo: in sala si vedono anche notifiche, messaggi e la regia con le tue note, se è su questo schermo. Meglio una scheda o una finestra.';
      el('sp-anteprima').srcObject = flusso;
      el('sp-anteprima').play().catch(function () {});
      return null;
    }).catch(function (err) {
      dici(/system/i.test(err.message) ? 'Il computer non permette al browser di riprendere lo schermo: consentilo nelle impostazioni di sistema, poi riprova.'
        : err.name === 'NotAllowedError' ? 'Non hai scelto nulla: in sala non è cambiato niente.'
          : 'Non riesco a riprendere lo schermo. Riprova, o scegli un’altra scheda o finestra.');
    }).then(function () { occupato = false; disegna(); });
  }

  function scartaProva() {
    if (prova) butta(prova.flusso);
    prova = null;
    el('sp-anteprima').srcObject = null;
  }

  function avvia() {
    var p = prova;
    if (!p) return Promise.resolve();
    return manda({ azione: 'avvia', schermi: scelti() }).then(function (r) {
      if (prova !== p) { if (r.ok) manda({ azione: 'ferma', id: r.id }); return; }
      if (!r.ok) { dici(r.message); if (p.cosa === 'browser') scartaProva(); return; }
      prova = null;
      el('sp-anteprima').srcObject = null;
      if (demo) chiudi('');
      var video = p.flusso.getVideoTracks()[0];
      // Testo nitido prima della fluidità: qui si mostrano pagine e programmi.
      video.contentHint = 'detail';
      demo = { id: r.id, relay: r.relay, flusso: p.flusso, video: video, audio: p.flusso.getAudioTracks()[0] || null, copie: null, cosa: p.cosa, rami: {}, pausa: null, vista: null, visti: 0, vivo: Date.now(), lettore: null };
      altrove = false;
      copia(demo);
      var questa = demo;
      video.addEventListener('ended', function () { if (demo === questa) ferma(''); });
      video.addEventListener('capturehandlechange', function () {
        if (demo !== questa || demo.pausa || !eLaRegia(video)) return;
        metti('nero');
        pannello.hidden = false;
        dici('Nella scheda che stai mostrando hai aperto la regia: ho messo in pausa, così le note non si vedono.');
      });
      ascolta(questa);
    }).catch(function () { dici('Connessione assente, riprova.'); if (p.cosa === 'browser') scartaProva(); });
  }

  // --- Collegamento con il servizio ------------------------------------------------

  function ascolta(d) {
    if (demo !== d) return;
    var stop = new AbortController();
    d.lettore = stop;
    fetch(base + '/eventi', { headers: { 'x-regia-token': cfg.regiaToken, 'x-specchio': d.id }, credentials: 'same-origin', cache: 'no-store', signal: stop.signal }).then(function (r) {
      if (r.status === 403 || r.status === 404 || r.status === 409) { if (demo === d) chiudi(r.status === 409 ? 'La demo si è interrotta: avviala di nuovo.' : 'La regia non è più valida: la demo è ferma.'); return null; }
      if (!r.ok) throw new Error('non pronto');
      var lettore = r.body.getReader();
      var testo = new TextDecoder();
      var resto = '';
      function avanti() {
        return lettore.read().then(function (p) {
          if (p.done || demo !== d) return null;
          d.vivo = Date.now();
          resto += testo.decode(p.value, { stream: true });
          var blocchi = resto.split('\n\n');
          resto = blocchi.pop();
          blocchi.forEach(function (b) { if (b.indexOf('data: ') === 0) ricevi(d, JSON.parse(b.slice(6))); });
          return avanti();
        });
      }
      return avanti();
    }).catch(function () { /* si riprova */ }).then(function () { if (demo === d) setTimeout(ascolta, 1500, d); });
  }

  var FINI = {
    fermata: 'Demo fermata da un altro dispositivo.', sostituita: 'La demo continua da un altro dispositivo.',
    'senza-schermi': 'Demo finita: nessuno schermo la sta più mostrando.', 'sala-chiusa': 'La sala è chiusa o la regia non è più valida: la demo è ferma.',
    'senza-regia': 'La demo si è interrotta: avviala di nuovo.',
  };

  function ricevi(d, stato) {
    if (demo !== d) return;
    if (stato.fine) { chiudi(FINI[stato.fine] || ''); return; }
    d.vista = stato;
    var dentro = {};
    // «attesa» = schermo perso, o non ancora pronto: un collegamento rimasto qui terrebbe occupato il server TURN.
    stato.schermi.forEach(function (s) { dentro[s.id] = s.stato !== 'attesa'; });
    Object.keys(d.rami).forEach(function (id) { if (!dentro[id]) { d.rami[id].pc.close(); delete d.rami[id]; } });
    // Una pausa decisa mentre la rete mancava si ripete finché il servizio non la conosce.
    if (stato.pausa !== d.pausa) diciPausa(d);
    stato.messaggi.forEach(function (m) {
      // Chi si ricollega riceve di nuovo i messaggi in corso: rileggerli rifarebbe un collegamento che funziona.
      if (m.n <= d.visti) return;
      d.visti = m.n;
      if (m.tipo === 'pronto') { collega(d, m); return; }
      var r = d.rami[m.schermo];
      if (!r || r.tratta !== m.tratta) return;
      r.coda = r.coda.then(function () {
        if (m.tipo === 'risposta') return r.pc.setRemoteDescription({ type: 'answer', sdp: m.sdp });
        if (m.tipo === 'ice') return Promise.all(m.candidati.map(function (c) { return r.pc.addIceCandidate(c).catch(function () {}); }));
        return null;
      }).catch(function () { rifai(d, m.schermo, r); });
    });
    disegna();
  }

  // Senza notizie dal servizio non si sa più se la regia vale ancora: dopo un po' si smette.
  setInterval(function () {
    if (!demo) return;
    var silenzio = Date.now() - demo.vivo;
    if (silenzio > 45000) { ferma('La rete manca da troppo tempo: la demo è ferma.'); return; }
    if (silenzio > 25000 && demo.lettore) demo.lettore.abort();
    disegna();
  }, 5000);

  // --- Un collegamento per schermo ------------------------------------------------------

  /** Circa 6 Mbit/s in salita in tutto, divisi fra gli schermi. */
  function limiti(quanti) {
    return { maxBitrate: Math.min(4000000, Math.max(1500000, Math.round(6000000 / quanti))), maxFramerate: quanti > 2 ? 15 : 24 };
  }

  function collega(d, m) {
    var prima = d.rami[m.schermo];
    if (prima) prima.pc.close();
    var pc = new RTCPeerConnection({ iceServers: m.ice, bundlePolicy: 'max-bundle' });
    var r = { pc: pc, tratta: m.tratta, tentativi: prima ? prima.tentativi + 1 : 1, dal: prima && !prima.buono ? prima.dal : Date.now(), buono: false, invio: Promise.resolve(), video: null, audio: null };
    d.rami[m.schermo] = r;
    function invia(corpo) {
      r.invio = r.invio.then(function () {
        return d.rami[m.schermo] === r ? manda(Object.assign(corpo, { id: d.id, schermo: m.schermo, tratta: r.tratta })) : null;
      }).catch(function () { /* lo schermo ricomincia da solo */ });
    }
    var candidati = [];
    var raccolta = null;
    pc.onicecandidate = function (e) {
      if (!e.candidate || !e.candidate.candidate) return;
      candidati.push(e.candidate.toJSON());
      clearTimeout(raccolta);
      raccolta = setTimeout(function () { while (candidati.length) invia({ azione: 'ice', candidati: candidati.splice(0, 20) }); }, 60);
    };
    pc.onconnectionstatechange = function () {
      if (pc.connectionState === 'connected') { r.buono = true; r.tentativi = 0; }
      if (pc.connectionState === 'failed') rifai(d, m.schermo, r);
      disegna();
    };
    r.video = pc.addTransceiver('video', { direction: 'sendonly', sendEncodings: [limiti(d.vista.schermi.length)] }).sender;
    if (d.audio) r.audio = pc.addTransceiver('audio', { direction: 'sendonly' }).sender;
    r.coda = attacca(d, r).then(function () { return pc.createOffer(); }).then(function (o) { return pc.setLocalDescription(o); }).then(function () {
      invia({ azione: 'offerta', sdp: pc.localDescription.sdp });
      var p = r.video.getParameters();
      p.degradationPreference = 'maintain-resolution';
      return r.video.setParameters(p).catch(function () { /* facoltativo */ });
    }).catch(function () { rifai(d, m.schermo, r); });
  }

  // Agli schermi va sempre una copia della cattura, mai l'originale. Fermare la
  // copia vale da subito, per tutti i collegamenti; `replaceTrack` da solo no: può
  // aspettare in fila dietro altre operazioni, e intanto uscirebbero altri fotogrammi.
  function copia(d) {
    d.copie = { video: d.video.clone(), audio: d.audio && d.audio.clone() };
    d.copie.video.contentHint = 'detail';
  }
  function fermaCopie(d) {
    if (!d.copie) return;
    d.copie.video.stop();
    if (d.copie.audio) d.copie.audio.stop();
    d.copie = null;
  }

  /** In pausa dal PC non esce più nulla: non basta coprire l'immagine sullo schermo. */
  function attacca(d, r) {
    return Promise.all([r.video.replaceTrack(d.copie && d.copie.video), r.audio ? r.audio.replaceTrack(d.copie && d.copie.audio) : null]);
  }

  function rifai(d, schermo, r) {
    if (demo !== d || d.rami[schermo] !== r) return;
    manda({ azione: 'rifai', id: d.id, schermo: schermo, tratta: r.tratta }).catch(function () {});
  }

  // --- Pausa, ferma ------------------------------------------------------------------------

  function diciPausa(d) {
    return manda(d.pausa ? { azione: 'pausa', id: d.id, modo: d.pausa } : { azione: 'riprendi', id: d.id }).catch(function () { /* si ripete da sola */ });
  }
  function metti(pausa) {
    var d = demo;
    if (!d) return;
    d.pausa = pausa;
    fermaCopie(d);
    if (!pausa) copia(d);
    // Prima si smette di mandare, poi si avvisa.
    Promise.all(Object.keys(d.rami).map(function (id) { return attacca(d, d.rami[id]).catch(function () {}); })).then(function () { return diciPausa(d); });
    disegna();
  }

  /** Cattura e collegamenti si chiudono subito, prima di qualunque risposta del server. */
  function chiudi(testo) {
    var d = demo;
    if (!d) return;
    demo = null;
    chiusaIl = Date.now();
    fermaCopie(d);
    butta(d.flusso);
    Object.keys(d.rami).forEach(function (id) { d.rami[id].pc.close(); });
    if (d.lettore) d.lettore.abort();
    if (testo) { dici(testo); pannello.hidden = false; }
    disegna();
    document.dispatchEvent(new CustomEvent('dl-schermi-aggiorna'));
  }
  function ferma(testo) {
    var id = demo && demo.id;
    chiudi(testo);
    if (id) manda({ azione: 'ferma', id: id }, true).catch(function () { /* il server chiude da solo entro mezzo minuto */ });
  }
  window.addEventListener('pagehide', function () { scartaProva(); ferma(''); });

  // --- Disegno --------------------------------------------------------------------------------

  function voce(dove, nome, sotto, guasto) {
    var riga = dove.appendChild(document.createElement(dove.id === 'sp-schermi' ? 'label' : 'div'));
    riga.className = 'sp-voce';
    if (guasto) riga.dataset.guasto = '';
    var testo = document.createElement('span');
    testo.textContent = nome;
    if (sotto) testo.appendChild(document.createElement('small')).textContent = sotto;
    riga.appendChild(testo);
    return riga;
  }

  function comeSta(s) {
    var r = demo.rami[s.id];
    var soloDiretta = demo.relay && s.relay === false;
    if (s.stato === 'non-supportato') return { testo: 'Il browser di questo schermo non può ricevere il video. Usa un browser aggiornato', guasto: true };
    if (r && r.buono && r.pc.connectionState === 'connected') {
      if (demo.pausa) return { testo: 'In pausa', bene: true };
      if (s.stato === 'in-onda') return { testo: soloDiretta ? 'In onda per la strada diretta: il server di appoggio è al completo' : 'In onda', bene: true };
      if (s.stato === 'senza-audio') return { testo: 'In onda senza audio: per sentirlo fai un clic su quello schermo', bene: true };
    }
    var info = schermi.filter(function (x) { return x.id === s.id; })[0];
    if (info && !info.collegato) return { testo: 'Schermo perso: riprende da solo appena torna la rete', guasto: true };
    if (r && !r.buono && (r.tentativi > 2 || Date.now() - r.dal > 15000)) {
      return { guasto: true, testo: 'Non riesco a collegarmi e continuo a provare. ' + (soloDiretta ? 'Il server di appoggio è al completo e la strada diretta è chiusa: PC e schermo devono essere sulla stessa rete, oppure aspetta che finisca un’altra demo' : demo.relay ? 'La rete di questo schermo o del PC blocca il video: prova con un’altra rete' : 'PC e schermo devono essere sulla stessa rete, e la rete deve lasciarli parlare fra loro') };
    }
    if (soloDiretta) return { testo: 'Il server di appoggio è al completo: provo solo la strada diretta…' };
    return { testo: r && r.tentativi > 1 ? 'Mi ricollego…' : 'Mi collego…' };
  }

  var disegnati = {};
  /** Ridisegna solo se cambia: un tocco a metà non deve andare perso. */
  function cambiato(id, dati) {
    var ora = JSON.stringify(dati);
    if (disegnati[id] === ora) return false;
    disegnati[id] = ora;
    return true;
  }

  function disegna() {
    var ferita = impedimento();
    var attiva = demo !== null || altrove;
    var stati = demo && demo.vista ? demo.vista.schermi.map(function (s) { return { id: s.id, nome: s.nome, come: comeSta(s) }; }) : [];
    el('sp-perche').textContent = ferita;
    el('sp-impossibile').hidden = !ferita;
    el('sp-altrove').hidden = !altrove || !!ferita;
    el('sp-senza-schermi').hidden = !!ferita || demo !== null || schermi.length > 0;
    el('sp-prepara').hidden = !!ferita || demo !== null || prova !== null || schermi.length === 0;
    el('sp-controlla').hidden = prova === null || prova.cosa === 'browser';
    el('sp-in-onda').hidden = demo === null;
    el('sp-pausa').hidden = demo === null || demo.pausa !== null;
    el('sp-scegli').disabled = occupato;

    if (cambiato('schermi', [schermi, esclusi])) {
      var lista = el('sp-schermi');
      lista.textContent = '';
      schermi.forEach(function (s) {
        var casella = document.createElement('input');
        casella.type = 'checkbox';
        casella.checked = !esclusi[s.id];
        casella.addEventListener('change', function () { esclusi[s.id] = !casella.checked; dici(''); });
        var riga = voce(lista, s.nome, s.collegato ? '' : 'Perso: comincerà a mostrare appena torna la rete');
        riga.insertBefore(casella, riga.firstChild);
      });
      el('sp-quali').textContent = 'Su quali schermi' + (schermi.length > MASSIMO ? ' (al massimo ' + MASSIMO + ' insieme)' : '');
    }
    if (cambiato('stati', stati)) {
      var dove = el('sp-stati');
      dove.textContent = '';
      stati.forEach(function (s) {
        var riga = voce(dove, s.nome, s.come.testo, s.come.guasto);
        var punto = document.createElement('i');
        punto.className = 'dl-status-dot';
        punto.dataset.state = s.come.bene ? 'connesso' : 'riconnessione...';
        riga.insertBefore(punto, riga.firstChild);
      });
    }

    document.body.classList.toggle('sp-attiva', attiva);
    var barra = el('sp-barra');
    barra.hidden = !attiva;
    el('sp-barra-pausa').hidden = demo === null;
    if (attiva) el('sp-apri').dataset.attiva = ''; else delete el('sp-apri').dataset.attiva;
    if (demo && demo.pausa) barra.dataset.pausa = ''; else delete barra.dataset.pausa;
    el('sp-barra-pausa').textContent = demo && demo.pausa ? 'Riprendi' : 'Pausa';
    var testo = 'Demo in corso da un altro dispositivo';
    if (demo) {
      var guasti = stati.filter(function (s) { return s.come.guasto; });
      var dovei = stati.length === 1 ? ' su ' + stati[0].nome : stati.length ? ' su ' + stati.length + ' schermi' : '';
      testo = demo.pausa ? 'In pausa: in sala ' + (demo.pausa === 'nero' ? 'lo schermo è nero' : 'resta l’ultima immagine') : 'Stai mostrando ' + (NOMI[demo.cosa] || 'il tuo PC') + dovei;
      if (guasti.length) testo += ' · ' + (guasti.length === 1 ? guasti[0].nome + ' non riceve' : guasti.length + ' non ricevono');
      if (Date.now() - demo.vivo > 15000) testo += ' · rete assente';
    }
    if (el('sp-barra-testo').textContent !== testo) el('sp-barra-testo').textContent = testo;
  }

  // --- Aprire, chiudere, comandi ------------------------------------------------------------------

  document.addEventListener('dl-schermi', function (e) {
    schermi = e.detail;
    altrove = demo === null && Date.now() - chiusaIl > 1500 && schermi.some(function (s) { return s.demo; });
    disegna();
  });
  function aggiorna() { document.dispatchEvent(new CustomEvent('dl-schermi-aggiorna')); }
  setInterval(function () { if (!pannello.hidden) aggiorna(); }, 3000);

  function apri(si) {
    pannello.hidden = !si;
    dici('');
    if (si) { aggiorna(); disegna(); pannello.focus(); } else { scartaProva(); disegna(); el('sp-apri').focus(); }
  }
  el('sp-apri').addEventListener('click', function () { apri(true); });
  el('sp-chiudi').addEventListener('click', function () { apri(false); });
  el('sp-scegli').addEventListener('click', scegli);
  el('sp-altro').addEventListener('click', scegli);
  el('sp-conferma').addEventListener('click', function () {
    if (occupato) return;
    occupato = true;
    avvia().then(function () { occupato = false; disegna(); });
  });
  el('sp-vai-schermi').addEventListener('click', function () { apri(false); el('sc-apri').click(); });
  el('sp-barra-pausa').addEventListener('click', function () {
    metti(demo && demo.pausa ? null : document.querySelector('[name="sp-pausa"]:checked').value);
  });
  el('sp-barra-ferma').addEventListener('click', function () {
    if (demo) { ferma(''); return; }
    altrove = false;
    chiusaIl = Date.now();
    disegna();
    manda({ azione: 'ferma' }).then(aggiorna, function () { chiusaIl = 0; pannello.hidden = false; dici('Connessione assente, riprova.'); aggiorna(); });
  });
  pannello.addEventListener('touchstart', function (e) { e.stopPropagation(); }, { passive: true });
  document.addEventListener('keydown', function (e) {
    if (e.target.closest('input, textarea') || e.metaKey || e.ctrlKey || e.altKey) return;
    var k = e.key.toLowerCase();
    if (k === 'd' && el('sc-pannello').hidden) apri(pannello.hidden);
    else if (k === 'escape' && !pannello.hidden) apri(false);
    else return;
    e.preventDefault();
  });
  disegna();
})();
