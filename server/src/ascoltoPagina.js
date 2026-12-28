// La regia che ascolta, sulla vista relatore: pulsante, indicatore sempre
// visibile, suggerimenti. Lo stato arriva da relatore.js con l'evento
// «dl-regia». Il microfono si apre solo dopo un tocco esplicito.
(function () {
  var cfg = JSON.parse(document.getElementById('dl-config').textContent);
  var base = '/live/' + encodeURIComponent(cfg.presentationId) + '/ascolto/';
  var stato = { acceso: false, disponibile: true };
  var noto = false; // vero dal primo stato del server: prima non si sa dove va l'audio
  var disegnato = '';
  var mio = null; // { id, ctx, flusso, visto, ultimoSuono, battito, falliti }
  var avvio = false;
  var SPENTO = 'L’ascolto non è attivo su questo servizio. Il microfono resta chiuso; tutto il resto della regia funziona normalmente.';

  function el(tag, classe, testo) {
    var e = document.createElement(tag);
    if (classe) e.className = classe;
    if (testo !== undefined) e.textContent = testo;
    return e;
  }
  function bottone(classe, testo, fai) {
    var b = el('button', classe, testo);
    b.type = 'button';
    b.addEventListener('click', fai);
    return b;
  }

  function comanda(azione, extra, vivo) {
    return fetch(base + 'comando', {
      method: 'POST',
      keepalive: vivo === true,
      headers: { 'content-type': 'application/json', 'x-regia-token': cfg.regiaToken },
      body: JSON.stringify(Object.assign({ azione: azione }, extra || {})),
    }).then(function (r) { return r.json(); });
  }
  function tocco(azione, extra) {
    comanda(azione, extra).then(function (r) { messaggio(r.ok ? '' : r.message); }, function () { messaggio('Collegamento assente, riprova.'); });
  }

  // --- Struttura ---
  var spia = el('div', 'dl-ascolto-spia');
  spia.hidden = true;
  spia.setAttribute('role', 'status');
  var spiaPunto = el('span', 'dl-ascolto-punto');
  var spiaTesto = el('span', 'dl-ascolto-testo');
  var ferma = bottone('dl-ascolto-ferma', 'Ferma', function () { spegni(true); });
  spia.append(spiaPunto, spiaTesto, ferma);
  document.body.prepend(spia);

  var scheda = el('section', 'dl-ascolto-scheda');
  scheda.hidden = true;
  scheda.setAttribute('aria-label', 'Aiuto dalla regia che ascolta');
  document.getElementById('dl-notes').before(scheda);

  var apri = bottone('dl-poll-toggle', '🎙 Ascolto', function () { pannello.hidden = false; if (stato.disponibile) controllaPagina(); });
  apri.id = 'dl-ascolto-toggle';
  document.getElementById('dl-tempo-toggle').after(apri);

  var pannello = el('div', 'dl-domande-panel');
  pannello.id = 'dl-ascolto-panel';
  pannello.hidden = true;
  pannello.addEventListener('touchstart', function (e) { e.stopPropagation(); }, { passive: true });
  var testa = el('div', 'dl-domande-head');
  testa.append(el('h1', '', 'La regia che ascolta'), bottone('dl-azione', 'Torna alle note', function () { pannello.hidden = true; }));
  var avviso = el('div', 'dl-avviso');
  avviso.setAttribute('role', 'status');
  var spiega = el('div', 'dl-ascolto-spiega');
  spiega.append(
    el('p', '', 'Mentre parli segue le slide, ti ricorda i punti delle note e ti avvisa se un numero non torna. Lo vedi solo tu.'),
    el('p', 'dl-ascolto-dove', '')
  );
  function dove() {
    return (stato.remoto
      ? 'L’audio passa dal server di questa presentazione a un’altra macchina, gestita da chi lo ospita, che lo trascrive. Non va a fornitori esterni.'
      : 'L’audio si trascrive sul server di questa presentazione e non va ad altri servizi.')
      + ' Audio e testo non si salvano: si cancellano quando fermi l’ascolto. Il microfono sente anche chi ti sta vicino.';
  }
  var modi = el('fieldset', 'dl-ascolto-modi');
  modi.append(el('legend', '', 'Quando parli della slide dopo'));
  [['suggerisci', 'Suggerisci', 'Confermi tu con un tocco.'], ['da-sola', 'Avanza da sola', 'Va avanti di un passo quando è molto sicura. Puoi annullare; un tuo comando vince sempre.']].forEach(function (m) {
    var riga = el('label', 'dl-ascolto-modo');
    var radio = el('input');
    radio.type = 'radio';
    radio.name = 'dl-ascolto-modo';
    radio.value = m[0];
    radio.checked = m[0] === 'suggerisci';
    radio.addEventListener('change', function () { if (stato.acceso) tocco('modo', { modo: m[0] }); });
    var t = el('span');
    t.append(el('strong', '', m[1]), el('small', '', m[2]));
    riga.append(radio, t);
    modi.append(riga);
  });
  var accendiBtn = bottone('dl-azione dl-primaria dl-ascolto-accendi', 'Accendi il microfono', function () { if (stato.acceso) spegni(true); else accendi(); });
  pannello.append(testa, avviso, spiega, modi, accendiBtn);
  document.body.append(pannello);

  function messaggio(testo) { avviso.textContent = testo || ''; disegna(true); }

  /** Il browser concede il microfono solo in HTTPS o su questo stesso computer. */
  function controllaPagina() {
    if (window.isSecureContext && navigator.mediaDevices && window.AudioWorkletNode) return true;
    messaggio(window.isSecureContext
      ? 'Questo browser non permette di usare il microfono qui: prova con una versione aggiornata.'
      : 'Il microfono funziona solo con un indirizzo https:// (o localhost). Apri questa pagina in HTTPS e riprova.');
    return false;
  }

  // --- Microfono ---
  function accendi() {
    if (avvio || mio || !controllaPagina()) return;
    if (!noto) return messaggio('Collegamento in corso: riprova tra un attimo.');
    avvio = true;
    messaggio('');
    accendiBtn.disabled = true;
    // Il contesto audio va creato dentro il tocco, altrimenti alcuni telefoni lo tengono fermo.
    var ctx = new AudioContext();
    var prova = { id: null, ctx: ctx, flusso: null, visto: false, ultimoSuono: Date.now(), falliti: 0 };
    ctx.resume();
    comanda('accendi', { modo: document.querySelector('[name="dl-ascolto-modo"]:checked').value }).then(function (r) {
      if (!r.ok) throw new Error(r.message);
      prova.id = r.id;
      mio = prova;
      return navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } });
    }).then(function (flusso) {
      prova.flusso = flusso;
      if (mio !== prova) throw new Error('');
      flusso.getAudioTracks()[0].addEventListener('ended', function () { if (mio === prova) { spegni(true); messaggio('Il microfono si è chiuso: ascolto spento.'); pannello.hidden = false; } });
      return ctx.audioWorklet.addModule('/live/assets/ascolto-microfono.js');
    }).then(function () {
      if (mio !== prova) throw new Error('');
      var nodo = new AudioWorkletNode(ctx, 'dl-microfono', { numberOfOutputs: 1 });
      nodo.port.onmessage = function (e) {
        if (mio !== prova) return;
        prova.ultimoSuono = Date.now();
        if (e.data.pcm) manda(prova, e.data);
        else spiaPunto.style.setProperty('--livello', String(Math.min(1, e.data.livello * 12)));
      };
      ctx.createMediaStreamSource(prova.flusso).connect(nodo);
      // Alcuni browser fermano un nodo non collegato all'uscita: la sua uscita è muta.
      nodo.connect(ctx.destination);
      prova.battito = setInterval(function () {
        if (Date.now() - prova.ultimoSuono < 5000) comanda('battito', { id: prova.id }).catch(function () {});
      }, 12000);
      if (navigator.wakeLock) navigator.wakeLock.request('screen').then(function (w) { if (mio === prova) prova.schermo = w; else w.release(); }, function () {});
      pannello.hidden = true;
    }).catch(function (err) {
      var eraMio = mio === prova;
      chiudi(prova);
      if (eraMio) comanda('spegni').catch(function () {});
      if (!err.message && !err.name) return;
      messaggio(err.name === 'NotAllowedError' ? 'Permesso negato: consenti il microfono a questa pagina nelle impostazioni del browser.'
        : err.name === 'NotFoundError' ? 'Nessun microfono trovato su questo dispositivo.'
          : err instanceof TypeError ? 'Collegamento assente, riprova.'
            : err.message);
    }).then(function () { avvio = false; accendiBtn.disabled = false; disegna(true); });
  }

  function manda(chi, pezzo) {
    // Senza rete i pezzi si perdono: non si accumula audio sul dispositivo.
    if (chi.falliti > 0 && chi.inVolo) return;
    chi.inVolo = true;
    fetch(base + 'audio', {
      method: 'POST',
      headers: { 'content-type': 'application/octet-stream', 'x-regia-token': cfg.regiaToken, 'x-ascolto-id': chi.id, 'x-ascolto-taglio': pezzo.netto ? 'netto' : 'pausa' },
      body: pezzo.pcm,
    }).then(function (r) {
      chi.inVolo = false;
      chi.falliti = r.ok ? 0 : chi.falliti + 1;
      if (r.status === 403 || r.status === 404 || r.status === 409) chiudi(chi);
      disegna(true);
    }, function () { chi.inVolo = false; chi.falliti += 1; disegna(true); });
  }

  /** Il microfono si chiude subito, prima di qualunque risposta del server. */
  function chiudi(chi) {
    if (!chi) return;
    if (chi.flusso) chi.flusso.getTracks().forEach(function (t) { t.stop(); });
    if (chi.ctx.state !== 'closed') chi.ctx.close();
    clearInterval(chi.battito);
    if (chi.schermo) chi.schermo.release();
    if (mio === chi) mio = null;
  }
  function spegni(dillo) {
    chiudi(mio);
    if (dillo) comanda('spegni', {}, true).catch(function () { messaggio('Microfono chiuso. Il server non risponde: cancella tutto da solo entro un minuto.'); });
    stato = { acceso: false, disponibile: stato.disponibile, remoto: stato.remoto };
    disegna(true);
  }
  window.addEventListener('pagehide', function () { if (mio) spegni(true); });

  // --- Disegno ---
  function nome(s) { return s.numero + (s.titolo ? ', ' + s.titolo : ''); }
  function minuti(secondi) {
    var m = Math.round(Math.abs(secondi) / 60);
    return m < 1 ? 'meno di un minuto' : m === 1 ? 'circa un minuto' : 'circa ' + m + ' minuti';
  }

  function disegna(forza) {
    var chiave = JSON.stringify(stato) + (mio ? mio.id + (mio.falliti > 1) : '');
    if (!forza && chiave === disegnato) return;
    disegnato = chiave;
    if (noto) spiega.lastChild.textContent = dove();
    var acceso = stato.acceso || mio !== null;
    document.body.classList.toggle('dl-ascolta', acceso);
    spia.hidden = !acceso;
    spiaTesto.textContent = !mio ? 'Ascolto acceso su un altro dispositivo' : mio.falliti > 1 ? 'Microfono acceso, collegamento assente' : 'Ti ascolto';
    spiaPunto.classList.toggle('dl-mio', mio !== null);
    apri.dataset.stato = acceso ? 'in-corso' : '';
    accendiBtn.textContent = acceso ? 'Ferma l’ascolto' : 'Accendi il microfono';
    accendiBtn.classList.toggle('dl-primaria', !acceso);
    // Senza motore non c'è nulla da accendere: lo si dice, senza offrire un pulsante che darebbe solo un errore.
    accendiBtn.hidden = modi.hidden = spiega.hidden = !acceso && !stato.disponibile;
    if (accendiBtn.hidden) avviso.textContent = SPENTO;
    if (stato.modo) document.querySelector('[name="dl-ascolto-modo"][value="' + stato.modo + '"]').checked = true;

    var pezzi = [];
    if (stato.acceso) {
      if (stato.mossa) {
        var m = el('div', 'dl-ascolto-riga dl-ascolto-suggerimento');
        m.append(el('span', '', stato.mossa.voce ? 'Aperta la voce ' + stato.mossa.voce : 'Passata alla slide ' + nome(stato.mossa)),
          bottone('dl-azione', 'Annulla', tocco.bind(null, 'annulla', { id: stato.mossa.id })));
        pezzi.push(m);
      }
      var s = stato.suggerimento;
      if (s) {
        var r = el('div', 'dl-ascolto-riga dl-ascolto-suggerimento');
        r.append(el('span', '', s.tipo === 'voce' ? 'Stai parlando della voce ' + s.numero : s.tipo === 'finita' ? 'Hai toccato tutti i punti. Dopo: ' + nome(s) : 'Stai parlando della slide ' + nome(s)),
          bottone('dl-azione dl-primaria', s.tipo === 'voce' ? 'Apri' : 'Vai', tocco.bind(null, 'conferma', { id: s.id })),
          bottone('dl-azione dl-ascolto-no', '✕', tocco.bind(null, 'ignora', { id: s.id })));
        r.lastChild.setAttribute('aria-label', 'Ignora il suggerimento');
        pezzi.push(r);
      }
      if (stato.numero) {
        var n = el('div', 'dl-ascolto-riga dl-ascolto-numero');
        var t = el('span', '', 'Hai detto ' + stato.numero.detto + ', la slide dice ' + stato.numero.scritto);
        t.append(el('small', '', stato.numero.che));
        n.append(t, bottone('dl-azione dl-ascolto-no', '✕', tocco.bind(null, 'ignora', { id: stato.numero.id })));
        n.lastChild.setAttribute('aria-label', 'Chiudi l’avviso');
        pezzi.push(n);
      }
      if (stato.avviso) pezzi.push(el('div', 'dl-avviso', stato.avviso));
      if (stato.punti.length > 0) {
        var ul = el('ul', 'dl-ascolto-punti');
        stato.punti.forEach(function (p) {
          var li = el('li', p.detto ? 'dl-detto' : '', p.testo);
          li.setAttribute('aria-label', (p.detto ? 'Detto: ' : 'Da dire: ') + p.testo);
          ul.append(li);
        });
        pezzi.push(ul);
      }
      var piede = el('div', 'dl-ascolto-piede');
      if (stato.margine === null) piede.append(bottone('dl-ascolto-link', 'Quanti minuti restano? Dillo per seguire il ritmo', function () { document.getElementById('dl-tempo-toggle').click(); }));
      else {
        var ritardo = stato.margine <= -30;
        piede.append(el('span', ritardo ? 'dl-ascolto-ritardo' : '', ritardo ? 'In ritardo di ' + minuti(stato.margine) : stato.margine >= 60 ? 'In anticipo di ' + minuti(stato.margine) : 'In tempo'));
      }
      pezzi.push(piede);
      if (stato.indietro.length > 0) {
        var d = el('details', 'dl-ascolto-indietro');
        var quanti = stato.indietro.reduce(function (tot, x) { return tot + x.punti.length; }, 0);
        d.append(el('summary', '', quanti === 1 ? 'Un punto non detto nelle slide già viste' : quanti + ' punti non detti nelle slide già viste'));
        stato.indietro.forEach(function (x) { d.append(el('p', '', 'Slide ' + x.numero + ': ' + x.punti.join(' '))); });
        var vecchio = scheda.querySelector('details');
        d.open = vecchio !== null && vecchio.open;
        pezzi.push(d);
      }
    } else if (stato.avviso) {
      pezzi.push(el('div', 'dl-avviso', stato.avviso));
    }
    scheda.replaceChildren.apply(scheda, pezzi);
    scheda.hidden = pezzi.length === 0;
  }

  document.addEventListener('dl-regia', function (e) {
    stato = e.detail.ascolto || { acceso: false, disponibile: false };
    noto = !!e.detail.ascolto;
    if (mio && stato.id === mio.id) mio.visto = true;
    // Spento dal server, o passato a un altro dispositivo: qui il microfono si chiude subito.
    else if (mio && mio.visto) chiudi(mio);
    disegna(false);
  });
})();
