# THREAT-MODEL.md — differen live! in esposizione pubblica

Versione: 26/12/2026, in preparazione dell'esposizione pubblica (live.example.org
dietro nginx/HTTPS). Stile OWASP snello: superfici, dati, attori,
rischi/mitigazioni, limiti noti. Non sostituisce una revisione di sicurezza prima
di un rilascio reale.

## 1. Cosa espone questo servizio

Un processo Node (`server/src/serve.ts`) in ascolto **solo su
127.0.0.1:4173** (hard-coded, non configurabile — vedi `PRODUCTION_HOST`).
L'unica via di accesso dall'esterno è nginx come reverse proxy TLS su
`https://live.example.org` (vedi `deploy/nginx-live.example.org.conf`).

Endpoint pubblici (nessuna autenticazione):
- `GET /live/<id>/schermo`, `/vota` — pagine HTML statiche + asset CSS/JS.
- `GET /live/<id>/eventi` — SSE, stato pubblico della presentazione.
- `POST /live/<id>/voto` — un voto per persona (cookie), a un sondaggio aperto.
- `POST /live/<id>/domanda`, `/domanda-voto` — domande del pubblico e voti (cookie).
- `GET /live/<id>/qr-voto.svg` — QR dell'URL di voto.
- `GET /schermo`, `/schermo/collega`, `POST /schermo/api/entra` — pagina per
  uno schermo qualsiasi: mostra un codice, non dà accesso a nulla. Con il
  cookie di uno schermo abbinato: `/schermo/eventi`, `/schermo/<id>/…` (vedi
  «Schermi abbinati» in §4).
- `GET /live/<id>/media/<file>`, `/marchio/<file>` — file della presentazione:
  solo quelli citati, i media solo dopo che la slide è stata mostrata (prima
  serve il token di regia). Stessa risposta 404 per «non c'è» e «non ancora».
- `GET /p/<link-firmato>`, `/p/<link-firmato>/pdf` — vista/PDF con link
  firmato HMAC (nessun endpoint di enumerazione: senza il link, nulla). La
  vista contiene la presentazione intera, mai le note; `/p/<link>/media/…` e
  `/p/<link>/marchio/…` ricontrollano firma, scadenza e revoca a ogni file.
- `GET /p/<link>/domande`, `POST /p/<link>/domanda`,
  `/p/<link>/domanda/<id>/gira|annulla` — «la presentazione che continua da
  sola»: il link firmato resta l'unica autorizzazione anche per fare e
  rileggere le domande (stessa verifica firma/scadenza/revoca a ogni
  chiamata, vedi §3ter). Nessun invio esterno da questi endpoint: girare
  una domanda aggiorna solo lo stato sul server.

Endpoint con token di regia (nel link, non autenticazione forte):
- `GET /live/<id>/relatore?token=...` — pagina + SSE con note del relatore.
- `POST /live/<id>/comando` — cambia slide, sondaggi, moderazione, slide dal vivo.
- `POST /live/<id>/ascolto/comando`, `/ascolto/audio` — la regia che ascolta
  (§3quinquies). Token solo nell'intestazione, mai nell'indirizzo.
- `POST /live/<id>/specchio`, `GET /live/<id>/specchio/eventi` — la «Demo»
  (§3septies). Token solo nell'intestazione.
- `GET /live/<id>/slide-dal-vivo.md` — slide nate dal vivo, con le note.

`GET /live/<id>/lenti`, `POST /live/<id>/lenti` (token di regia, stesso schema
di `/live/<id>/schermi`) — crea, elenca, revoca i link della «vista lenti».
`GET /lenti/<token>`, `/lenti/<token>/eventi` (SSE), `POST /lenti/<token>/comando`
— pagina pubblica di sola lettura: nessuna autenticazione oltre il token stesso
(come i link personali `/p/<link>`), nessun cookie. Il comando avanti/indietro
esiste solo se il link è stato creato con quel permesso.

Sala di prova (`/prova/<id>/...`): superficie **separata e indipendente** dal
canale Live, con un token proprio (mai il token di regia del Live) generato
alla creazione. Nessuna di queste rotte legge o scrive una `LiveSession`, e
viceversa.
- `GET /prova/<id>/relatore?token=...` — pagina + SSE, presenter-only.
- `POST /prova/<id>/comando` — naviga le slide, chiede un'interruzione,
  risponde, salta, annulla, conclude. Stesso limite di frequenza per IP
  della rotta `/live/<id>/comando` (budget condiviso).
- `GET /prova/<id>/rapporto.md?token=...` — resoconto finale in Markdown.

Endpoint con chiave di amministrazione (header `X-Admin-Key`):
- `POST /live/<id>/sessione` — crea una sessione Live.
- `POST /live/<id>/revoca-regia` — invalida il token di regia corrente.
- `POST /prova/<id>/sessione` — crea una sala di prova.
- `POST /prova/<id>/revoca` — invalida subito il token della sala di prova.
- `GET /verifica-copia/<codice>` — risale al destinatario di un PDF.
- `/versioni/api/*` — «Una storia, molte versioni»: propone, esclude/
  rimette una slide, approva (scrive il file). Stesso schema di
  `/impostazioni/api/*`: la chiave si scambia con un cookie di sessione
  (`/versioni/api/accesso`) protetto da CSRF, oppure `X-Admin-Key`
  diretto per gli script. La pagina `/versioni/<id>` è raggiungibile da
  tutti ma vuota finché l'API non riconosce chi la apre.
- `/continua/api/*` — «la presentazione che continua da sola»: accendi/
  spegni, approva i contenuti attuali, domande in attesa, risposta,
  approvazione per il riuso, chiudi, elimina. Stesso schema cookie+CSRF
  di sopra (`/continua/api/accesso`), oppure `X-Admin-Key` diretto. La
  pagina `/continua/<id>` è raggiungibile da tutti ma vuota finché
  l'API non riconosce chi la apre.
- `/impostazioni/api/*` — modelli, chiavi, scelte e limiti. Dal browser la
  chiave si scambia con un cookie di sessione (`/impostazioni/api/accesso`).
  La pagina `/impostazioni/modelli` è raggiungibile da tutti ma vuota.

## 1bis. «Senza slide» e «Vista lenti»

### Incontri senza slide
- **Gli appunti hanno un solo posto.** Titolo, appunti e sondaggi preparati
  stanno in `<cartellaPresentazioni>/.appunti/<id>.json` (file 0600). Il file
  `<id>.hype.md` accanto, che gli altri servizi leggono come presentazione,
  contiene solo il titolo: versioni, link personali, PDF e domande dopo
  l'incontro non hanno modo di vederli. Link personali e sala di prova sono
  comunque rifiutati per questi incontri. Creare, modificare ed eliminare
  richiede la chiave di amministrazione.
- **In sala.** Ogni punto è una slide con tutto nelle note. Lo stato pubblico
  non dice nemmeno a che punto si è né quanti sono: con «Avanti» non cambia
  (`viewerSnapshot`). Al seguito non arriva il numero del punto.
- **Che cosa va in onda.** Lo decide solo chi ha il token di regia, con i
  comandi e i limiti esistenti. La vista pubblica (`senzaSlideSala.ts`) contiene
  titolo, ciò che è in onda e il suo testo. Una domanda si prende dall'elenco di
  quelle approvate: scartarla la toglie dallo schermo. Sotto il nero non parte
  il testo che c'era. Messaggio (160 caratteri), domande e opzioni sono ripuliti
  dai caratteri di controllo e di direzione, e nelle pagine entrano come testo.
- **Schermi col codice.** Ricevono la stessa vista pubblica se seguono la sala;
  una scelta propria resta. Un punto degli appunti non si può mandare a uno
  schermo: `slidePerSchermo` ed `elencoSlide` non restituiscono nulla.
- **Rischio residuo.** Un sondaggio lanciato, un messaggio e il titolo sono
  pubblici per chiunque abbia l'indirizzo della sala, come una slide.

### Vista lenti
Chi la riceve legge gli appunti: è l'unica vista fuori dalla regia che li ha.
- **Che cosa riceve.** `vistaLentiDi` la costruisce campo per campo: note e
  titolo del punto corrente, inizio del successivo (il titolo, o la prima riga
  delle note), tempo, permesso. Mai slide, domande, voti o token di regia.
- **Codice.** `/lenti` mostra un codice che la regia approva scrivendolo. Il
  meccanismo è quello degli schermi abbinati (codice monouso da 64 milioni,
  cinque minuti, dieci errori ogni dieci minuti, segreto di 256 bit di cui il
  server tiene l'impronta), in un gestore separato: il codice di uno schermo
  scritto fra le lenti non esiste, quindi gli appunti non possono finire sullo
  schermo della sala. Per otto secondi si vede solo una parola di controllo,
  uguale sui due lati; gli appunti arrivano dopo.
- **Link.** In alternativa la regia crea un link con 256 bit casuali. Chi lo ha
  legge: va trattato come una chiave, e può restare nella cronologia.
- **App non browser** ([LENTI.md](LENTI.md)). Il token viaggia solo
  nell'intestazione `Authorization`, mai in un cookie o nell'indirizzo. Un
  `Origin` estraneo è sempre rifiutato; l'assenza di `Origin` è ammessa solo
  dove a riconoscere è il token (app e link). Dove vale il cookie, `Origin`
  deve esserci ed essere il nostro.
- **Avanti e indietro.** Solo con il permesso, che la regia dà e toglie in
  qualunque momento; si ricontrolla dopo aver ricevuto il corpo.
- **Fine.** Revoca, sala chiusa, regia revocata o scaduta: l'accesso muore, il
  flusso aperto lo dice e si chiude, la pagina cancella gli appunti.
- **Senza rete.** Una revoca non può raggiungere chi è scollegato: dopo 45
  secondi senza notizie dal servizio la pagina cancella gli appunti e lo dice;
  tornano da soli con la rete. Prima di quel tempo restano, perché una caduta
  breve non lasci chi parla senza testo. Per le app native la stessa regola è in
  LENTI.md, ma rispettarla dipende dall'app.
- **Limiti.** Otto fra link e codici per sala; per IP, 20 in attesa, 40 nuovi
  ogni dieci minuti, 300 richieste e 60 comandi ogni dieci secondi; 4
  collegamenti per vista.
- **Rischio residuo.** Chi guarda le lenti da vicino, o le ha in mano, legge.
  Dopo una revoca, lenti rimaste senza rete mostrano gli appunti per altri 45
  secondi al massimo.

## 2. Dati trattati (classificazione)

| Dato | Dove | Personale? | Esposto a |
|---|---|---|---|
| Nome/ID del destinatario di un PDF | `AccessLog` (append-only, `aperture.jsonl`) | **Sì** | Solo chi ha la chiave di amministrazione (`/verifica-copia`) |
| Voti ai sondaggi | `LiveSession` (in memoria) | **No** (anonimi: un `voterId` opaco da cookie, non legato a un nome) | Chiunque guardi lo schermo/i risultati (aggregati, mai per persona) |
| Domande del pubblico | `DomandeLive` (in memoria) | **Possibile** (testo libero) | In attesa: solo relatore. Approvate: pubblico. Preparando una slide, il testo va al modello configurato. Scartate: cancellate |
| Proposta di slide e note generate | `DomandeLive` (in memoria) | No | Solo relatore, fino a «Mostra»; le note restano solo sue |
| Voce del relatore e di chi gli sta vicino | Memoria, per i secondi della trascrizione | **Sì** | Nessuno: va solo al motore locale o, se configurato, al servizio di trascrizione su un'altra macchina di chi gestisce Live |
| Parole trascritte | `AscoltoLive` (in memoria, ultimi 14 secondi) | **Sì** | Nessuno, nemmeno la vista relatore, che riceve solo suggerimenti, punti toccati e numeri diversi |
| Video (e audio, se scelto) dello schermo di chi presenta | Da dispositivo a schermo, mai sul server | **Possibile** (tutto ciò che c'è nella scheda, finestra o schermo scelti) | Solo gli schermi scelti; con TURN lo inoltra cifrato chi gestisce quel server |
| Messaggi WebRTC (indirizzi IP, impronte) | `Specchio` (in memoria, fino al tentativo dopo o alla fine) | **Sì** (indirizzi IP) | Regia e singolo schermo; STUN e TURN, se configurati, vedono gli IP |
| Note del relatore | `ParsedSlide.notes` | No (contenuto editoriale) | Solo con token di regia valido |
| Sala di prova: ciò che il relatore scrive per la voce, risposte, interruzioni/reazioni | `SalaProvaSession` (in memoria) | Possibile (testo libero del relatore) | Solo chi ha il token della sala di prova; mai le note (`materialeProvaDa` costruisce il materiale da titolo+testo pubblico, le note non entrano nella struttura) |
| Domande post-incontro e risposte («continua») | `continua/<id>.json` (append, con cancellazione reale) | Possibile (testo libero del destinatario) | Solo quel destinatario (isolato per `recipientId`) e chi presenta; il testo approvato per il riuso non porta mai il nome di chi ha chiesto |
| Chiavi dei modelli | `modelli.json`, cifrate | No (credenziali) | Solo il fornitore a cui appartengono |
| Consumi per presentazione | `modelli-consumi.jsonl` | No | Solo amministrazione |
| Token di regia, chiave admin, segreto HMAC | env/memoria | No (credenziali, non dati personali) | Mai loggati, mai nelle risposte di errore |

Conseguenza pratica: il registro delle aperture (che contiene nomi) **non va
mai esposto senza la chiave di amministrazione**, e i log applicativi non
devono mai stampare il corpo delle richieste di voto/comando (potrebbero
contenere testo libero nelle domande dei sondaggi, non dati personali ma
comunque contenuto non destinato ai log).

## 3. Attori

1. **Pubblico in sala/da remoto** — anonimo, raggiunge schermo/voto/QR.
   Nessuna autenticazione: il rischio è che chiunque su Internet (non solo
   in sala) possa votare o guardare lo schermo, se l'URL è noto o indovinato.
2. **Relatore** — ha il link con il token di regia (TTL 8h, revocabile).
   Compromissione = qualcun altro controlla le slide o vede le note.
3. **Amministratore** (chi gestisce il servizio) — ha la chiave che crea
   sessioni, revoca token, legge il registro. Compromissione = controllo
   totale del servizio (ma non delle credenziali di sistema: il processo
   gira come utente dedicato, senza privilegi — vedi `deploy/*.service`).

## 3bis. «Una storia, molte versioni»

- **Superficie**: `/versioni/<id>` (pagina), `/versioni/assets/*` (CSS/JS),
  `/versioni/api/*` (accesso, stato, proponi, escludi, includi, approva).
  Abilitata solo se il servizio ha una `cartellaPresentazioni` configurata
  (produzione: `DIFFEREN_LIVE_PRESENTATIONS_DIR`); altrimenti le rotte non
  esistono.
- **Dati**: titolo e testo libero delle slide (mai le note del relatore,
  mai immagini o codice) e il pubblico scelto (testo
  libero, facoltativo) vanno al modello configurato per il compito
  «versioni», con le stesse regole «resta in casa/va fuori» degli altri
  compiti. Se cambia la lingua ci vanno anche le **etichette** di tabelle,
  elenchi, disegni e sondaggi, la fonte dei widget e il titolo: testi
  sciolti, senza struttura; il codice li controlla e li rimette al loro
  posto (`copione/src/etichette.ts`). Il codice controlla numeri e link,
  non nomi e significato: per questo si approva prima di scrivere.
- **Scrittura**: solo dopo «Approva», confinata alla cartella delle
  presentazioni, mai sovrascrive un file esistente senza conferma
  esplicita (`SovrascritturaNonConfermataError` -> 409 con
  `serveConferma`); se l'originale è cambiato dopo la proposta, l'approvazione
  si rifiuta (409) invece di scrivere su basi non più valide.
- **Controllo accessi**: creazione e approvazione richiedono la chiave di
  amministrazione (sessione con CSRF, o `X-Admin-Key` diretto) — stesso
  livello delle altre operazioni di amministrazione.
- **DoS/abuso**: una generazione alla volta per processo
  (`PROPONI_TIMEOUT_MS`, 240 s: oltre quel tempo il codice degrada da solo
  alla modalità senza modello, mai un errore secco), tetto di proposte in
  memoria, stesso limite di richieste per IP/sessione di `/impostazioni`.
- **Dal vivo**: «mi restano N minuti» (`tempo-proponi/conferma/annulla`
  su `/live/<id>/comando`) usa il token di regia già esistente, nessuna
  superficie nuova; la proposta vive solo in `PresenterSnapshot`, mai nello
  stato pubblico.

## 3quater. Gestione

- **Superficie**: `/gestione` (pagina), `/gestione/api/*` (accesso, stato,
  avvia, chiudi, prova, link, revoca). Stesso schema delle altre pagine di
  amministrazione: chiave, cookie di sessione con codice anti-CSRF, oppure
  `X-Admin-Key`. Lo stato contiene token di regia e link personali: lo vede
  solo chi amministra.
- **Dati**: `link.json` (0600) con nome del destinatario, presentazione e
  scadenza; il link non si salva, si ricalcola dalla firma. Ogni link scade
  (al massimo un anno) e alla scadenza la riga viene cancellata.
- **Chiudere la sala** la toglie dal servizio: l'ultima slide non resta
  pubblica. Una sala aperta non si sostituisce per sbaglio.

## 3ter. «La presentazione che continua da sola»

- **Superficie**: sul link personale, `GET /p/<link>/domande` e
  `POST /p/<link>/domanda`, `/p/<link>/domanda/<id>/gira|annulla` — il
  link firmato resta l'unica autorizzazione (nessun cookie, nessun id
  scelto dal chiamante: `destinatarioDelLink` ricontrolla firma,
  scadenza e revoca a ogni chiamata). Lato chi presenta,
  `/continua/<id>` e `/continua/api/*` dietro chiave di amministrazione,
  stesso schema cookie+CSRF di `/versioni` e `/impostazioni`.
- **Contenuti approvati**: testo visibile delle slide, comprese didascalie
  dei widget ed etichette dei disegni (mai le note tranne le righe «Fonte: …» dichiarate)
  più le risposte che una persona ha approvato per il riuso, che vanno al
  modello insieme alle slide. Chi presenta li legge prima di approvare, e
  l'approvazione vale solo per l'impronta che ha letto (409 se il file è
  cambiato nel frattempo).
  L'approvazione salva solo un'impronta sha256 del file (riuso di
  `improntaOriginale`, come le versioni), mai una copia del testo: se il
  file cambia dopo, l'impronta non corrisponde più e le risposte
  automatiche si fermano, senza bloccare le domande né il poterle
  girare a una persona.
- **Isolamento**: ogni domanda/risposta è legata al `recipientId` del
  link; un destinatario non vede mai le domande di un altro. Le risposte
  approvate per il riuso si condividono: chi presenta riscrive domanda e
  risposta, e si conserva solo il testo riscritto, mai quello di chi ha
  chiesto. Non scadono: si tolgono dal pannello.
- **Altri siti**: le scritture dal link personale vogliono JSON e la stessa
  origine, come quelle del pannello.
- **Prompt injection**: stessa disciplina di «Domande del pubblico e
  modello» sotto, applicata alla domanda post-incontro
  (`copione/src/continua.ts`): citazione letterale obbligatoria (stessi
  controlli di `domandaSlide.ts`, riusati con `controllaBozza`, non
  duplicati), numeri ed email/link/percorsi estranei respinti, un
  secondo Verificatore, e un esito «manipolazione» per domande che
  provano a dare istruzioni. L'esito «non lo so» lo scrive sempre il
  codice: una proposta che non supera i controlli non arriva mai al
  destinatario, nemmeno dopo due stesure.
- **DoS/abuso**: lunghezza della domanda, domande in attesa e totali per
  link, chiamate al modello in corso nell'intero processo, tempo
  massimo, annullamento chiesto dal destinatario (chi chiude la pagina
  ritrova la risposta al ritorno), limite di frequenza per
  IP e per link (`server/src/continuaApi.ts`).
- **Conservazione**: giorni configurabili (default 90) con cancellazione
  reale (il file viene riscritto senza la riga, non solo nascosta), anche
  per le presentazioni che nessuno apre più: all'avvio e ogni 6 ore;
  eliminazione per singola domanda, per destinatario o per l'intera
  presentazione, disponibili dal pannello.
- **Punto di aggancio per un connettore futuro**: `onDomandaGirata` in
  `continuaStore.ts`/`continuaApi.ts` — chiamato quando una domanda viene
  girata a una persona, non collegato a nulla per default (nessun invio
  esterno, email o webhook, in questo passo).

## 3quinquies. «Dalla sala al progetto»

- **Chi scrive e chi legge**: dal vivo, `/live/<id>/seguito` con il token di
  regia, solo nell'intestazione; dopo, `/seguito/*` con la chiave di
  amministrazione, sessione, CSRF, stessa origine e limiti come le altre
  pagine. Chi ha solo il token non apre la pagina.
- **Il pubblico non vede nulla**: ciò che si segna vive solo in
  `SeguitoStore`. Non entra negli eventi della sala, nel materiale delle
  risposte automatiche o nei link personali.
- **Esce solo ciò che è approvato**: email, esportazioni e connettore passano
  tutti da `documentoSeguito`. Si approva la versione letta: se la voce è
  cambiata nel frattempo, il server rifiuta (409). Una modifica torna da
  approvare.
- **Dati minimi**: domande senza autore, sondaggi solo come totali. Le domande
  scartate non si salvano. File 0600, 90 giorni predefiniti, cancellazione
  vera. Nei registri solo codici di errore.
- **Testo del pubblico**: mai come HTML; nel CSV le formule diventano testo,
  anche a metà cella dopo «;», «,» o tabulazione (Excel in italiano divide sul
  punto e virgola); nel Markdown link e formattazione sono neutralizzati.
- **Modello**: riceve solo il testo approvato di promesse e decisioni, che può
  contenere una domanda del pubblico («Rispondo dopo»). Non decide nulla:
  `controllaRiscrittura` accetta una frase solo se ha le stesse parole, nello
  stesso ordine, con in più articoli, «di/a/vi» e l'infinito portato alla prima
  persona. Responsabili, scadenze, saluti e sondaggi li scrive il codice.

## 3sexies. La regia che ascolta

- **Accensione**: spenta all'avvio e se manca un motore; in quel caso il
  pannello lo dice e non mostra il pulsante del microfono. La accende solo
  il relatore con un tocco; una barra rossa con «Ferma» resta visibile su ogni
  sua pagina, anche sopra i pannelli. Si spegne con quel tocco, chiudendo la
  pagina, alla fine della sessione, con la revoca della regia o dopo 45 secondi
  senza notizie dal microfono.
- **Audio**: il browser taglia pezzi di 7 secondi al massimo e non manda il
  silenzio. Il server li tiene in memoria (3 in fila al massimo) e li passa a
  `whisper-cli` dallo standard input: nessun file temporaneo, nemmeno se il
  processo cade. Attenzione al proxy: nginx scrive su disco i corpi più grandi
  del suo buffer, perciò in `deploy/` quella rotta ha un buffer che li contiene.
- **Testo**: solo parole degli ultimi 14 secondi; allo stop si cancella tutto e
  la trascrizione in corso si interrompe. Mai nei registri, negli errori o
  negli stati inviati.
- **Nessun fornitore**: senza motore c'è un errore, mai un ripiego. Il motore
  si sceglie solo dall'ambiente: locale, con percorsi assoluti, oppure remoto.
  Configurarli entrambi impedisce l'avvio.
- **Servizio remoto** (`trascrittoreRemoto.ts`, `deploy/trascrizione/`): l'audio
  lascia il server di Live e arriva a un'altra macchina di chi lo gestisce; il
  relatore lo legge prima di accendere. Che quella macchina sia davvero sua
  lo garantisce chi scrive l'indirizzo, il codice non può verificarlo.
  - Verso il servizio: `https://`, o `http://` solo su loopback; nessuna
    credenziale nell'indirizzo, nessun reindirizzamento seguito, nessun proxy
    dell'ambiente; token solo nell'intestazione, mai in errori o registri; 10
    secondi al massimo, 2 richieste insieme, 16 KB di risposta.
  - Nel servizio: token obbligatorio a tempo costante, 8 secondi di audio, coda
    corta e poi 503, audio e testo solo in memoria, registri senza contenuti.
    L'unità di sistema d'esempio vieta anche rete esterna, swap e core dump.
  - Se cade: avviso al relatore, pezzi persi e non accumulati, si riprova con
    l'audio nuovo. Slide, voti e schermi non ne dipendono.
  - Limite: con il tunnel giù, un altro utente locale del server di Live può
    occuparne la porta e ricevere audio e token. Su un server con utenti non
    fidati serve `https://`.
- **Verso il pubblico**: lo stato dell'ascolto si aggiunge solo allo stream
  `/regia`, fuori dagli snapshot. Accendere o ascoltare non sveglia `/eventi`.
  Un cambio di slide deciso dalla regia si vede, com'è giusto, come ogni altro.
- **Permesso del browser**: `Permissions-Policy` nega microfono, camera e
  posizione ovunque; il microfono si apre solo sulla vista relatore valida.
- **Altri siti**: serve un'intestazione con il token, più il controllo
  dell'origine. L'audio entra solo con l'id del microfono attivo.
- **Processo**: `execFile` con argomenti in array, ambiente ridotto, 15 secondi
  al massimo, 2 processi insieme in tutto il servizio, 12 pezzi ogni 10 secondi
  per sessione, 8 secondi di audio per pezzo.
- **Memoria**: 16 ascolti accesi insieme al massimo, ognuno con 7 pezzi fra
  arrivo, fila e trascrizione: meno di 32 MB di audio nel caso peggiore.
- **Chi parla vicino al microfono** può far proporre una slide, o farla
  avanzare di un passo se il relatore ha scelto «Avanza da sola»: è annullabile
  e non va mai su una slide lontana.
- **Limite**: chi amministra il server, o la macchina che trascrive, può leggere la memoria del processo. Le
  persone in sala vanno informate che il microfono è acceso.

## 3septies. Demo: lo schermo di chi presenta in sala

- **Il video non passa da qui.** Va dal dispositivo agli schermi con WebRTC,
  cifrato (DTLS-SRTP). Il servizio inoltra solo i messaggi per collegarsi, in
  memoria, senza scriverli nei registri. Ci si fida del servizio per le impronte
  delle chiavi: chi lo controllasse potrebbe mettersi in mezzo.
- **Chi trasmette**: solo chi ha il token di regia, nell'intestazione, dalla
  stessa origine e con JSON. Token e sala si ricontrollano dopo aver letto il
  corpo. Una demo per sala; una nuova ferma la precedente. I messaggi della demo
  vogliono anche il suo id casuale; «Ferma» vale da ogni dispositivo con la regia.
- **Chi riceve**: solo schermi già abbinati a quella sala e scelti uno per uno,
  al massimo quattro. Ogni schermo parla solo con la regia e vede solo i propri
  messaggi. Pubblico e schermo pubblico non ricevono né video né la notizia che
  c'è una demo.
- **Messaggi**: 24 KB per richiesta, SDP fino a 20 KB con soli audio e video
  cifrati (niente canali dati), candidati ICE rifatti campo per campo, 20 per
  messaggio, 40 messaggi e 64 KB per tentativo e direzione, 20 tentativi al minuto per
  schermo. Il resto è rifiutato.
- **Fine immediata**: «Ferma», revoca, sala chiusa, schermo scollegato o un altro
  comando dato allo schermo chiudono il video sui collegamenti già aperti. Se la
  regia sparisce la demo finisce entro 30 secondi. Uno schermo o una regia
  senza notizie dal servizio per 45 secondi smettono da soli: è il massimo per
  cui una revoca può non arrivare a chi è rimasto senza rete.
- **Mostrare per sbaglio le note**: la scheda della regia si riconosce e si
  rifiuta; se ci si arriva mentre la si mostra, scatta la pausa nera. Per una
  finestra o per lo schermo intero serve una conferma su un'anteprima. Limite:
  dentro una finestra o uno schermo il browser non dice che cosa c'è, e
  riconoscere la scheda funziona solo nei browser basati su Chromium.
- **Pausa**: dal PC non partono più fotogrammi né audio, non è solo coperta. Agli
  schermi va una copia della cattura, che si ferma nello stesso istante del tocco:
  nulla di catturato dopo arriva in sala, nemmeno a uno schermo che si ricollega.
  Ciò che era già in viaggio si vede ancora, fino a circa mezzo secondo con un
  computer molto carico. La pausa automatica quando nella scheda mostrata si apre
  la regia parte solo quando il browser lo segnala: prima può passare qualche fotogramma.
- **Permessi del browser**: `display-capture` è negato ovunque tranne che sulla
  vista relatore valida. La CSP non cambia. La cattura chiede sempre il gesto e
  la scelta della persona: la pagina non può avviarla da sola.
- **TURN**: credenziali per ogni tentativo, a scadenza, solo per regia e schermi
  scelti (schema TURN REST, HMAC-SHA1). Il segreto sta nell'ambiente. Fino alla
  scadenza valgono anche dopo la fine della demo: sul server TURN vanno messi
  limiti di porte e di banda e il divieto di raggiungere la rete interna.
- **Tetto al TURN**: `DIFFEREN_LIVE_TURN_MAX` collegamenti con credenziali insieme,
  in tutto il servizio (predefinito 4: di solito 16 porte, 32 al massimo). Oltre,
  solo strada diretta, e la regia lo legge. Protegge un server condiviso dall'uso
  normale, non da chi conserva le credenziali: conto e quote in SPECCHIO.md. Una
  sola demo con quattro schermi può occupare tutti i posti.
- **Indirizzi IP**: regia e schermo si vedono a vicenda l'indirizzo. Un PC di
  sala ostile può leggerlo, registrare ciò che riceve, e far mandare al browser
  della regia piccoli pacchetti di prova verso indirizzi scelti da lui.

## 3octies. La mano di chi presenta

Laser, faro, lente, inchiostro e sipario (`server/src/mano.ts`).

- `POST /live/<id>/mano` e `GET /live/<id>/mazzo` chiedono il token di regia,
  come i comandi, e smettono con la sua revoca o scadenza. `mazzo` dà tutte le
  slide, anche quelle non ancora mostrate, mai le note.
- Verso la sala viaggiano solo numeri interi dentro il foglio, un identificativo
  `[\w-]{1,24}` e nomi da un elenco chiuso. Il browser li scrive con
  `setAttribute`, mai come HTML.
- Limiti: 500 messaggi in 10 secondi per indirizzo, separati dai comandi; 200
  tratti e 12.000 coordinate per slide, 120.000 per sala, 1.200 per messaggio.
  L'inchiostro sta solo in memoria e finisce con la sala.
- La punta non passa dallo stato e può perdersi; inchiostro e sipario hanno una
  revisione, e chi ne salta una riceve tutto da capo. Chi legge piano non fa
  crescere la memoria. I telefoni del pubblico non ricevono la punta.
- Chiunque sia collegato al flusso pubblico può chiedere anche la punta
  (`?punta=1`): è ciò che si vede già in sala.
- Quando uno schermo abbinato mostra altro (una slide scelta, un'immagine, la
  Demo) non riceve né segni né sipario.

## 4. Rischi e mitigazioni

### Controllo degli accessi (Broken Access Control)
- **Chiunque crea sessioni Live / legge il registro destinatari.**
  Mitigazione: `X-Admin-Key` richiesta su `/sessione`, `/revoca-regia`,
  `/verifica-copia` (confronto a tempo costante, `safeEqual`). Test:
  `security-http.test.ts`, `pdf.test.ts`.
- **Un token di regia rubato resta valido per sempre.**
  Mitigazione: scadenza (TTL configurabile, default 8h) + revoca esplicita
  che chiude anche lo stream SSE `/regia` già aperto entro il prossimo
  heartbeat (non solo le nuove richieste). Limite noto: revocare non
  rilascia un nuovo token — richiede di ricreare la sessione (reset slide
  e sondaggio). Accettato per questa fase, vedi §6.
- **Pagina relatore che trapela le note senza token valido.**
  Mitigazione: verificata a monte sia per l'HTML sia per la SSE; le note
  non sono mai incorporate nell'HTML statico (arrivano solo via `/regia`
  dopo la verifica). Test espliciti in `livePages.test.ts`.

### Schermi abbinati con un codice
Lo schermo può essere di terzi: si tratta come un estraneo che può solo guardare.
- **Che cosa riceve.** Lo stato si costruisce campo per campo in `schermi.ts`:
  la slide che deve mostrare e, se segue la sala, mappa e sondaggio. Mai note,
  token, elenco delle domande (nemmeno approvate), proposte o slide successive.
  Uno schermo bloccato, nero o con il timer non sa nemmeno che la sala va avanti.
  Una slide non ancora mostrata ci arriva solo se il relatore la sceglie.
- **Indovinare un codice.** Serve già un token di regia: il codice da solo non
  vale nulla. Sei lettere da `crypto.randomInt` su 20 (64 milioni), monouso,
  cinque minuti. Dieci errori ogni dieci minuti per presentazione (riaprire la
  sala non azzera). Nel caso peggiore, 200 schermi in attesa e otto ore di
  tentativi, chi prova ha circa lo 0,15% di prenderne uno, e otterrebbe di
  mostrare le proprie slide, non di vedere quelle altrui.
- **Il QR.** Contiene solo indirizzo e codice, dopo il «#»: non arriva al
  server né ai registri. La pagina che apre può abbinare solo se quel browser
  ha aperto la regia, e chiede conferma. Lo riconosce da un cookie `HttpOnly`,
  `SameSite=Strict`, derivato dal token con HMAC: permette solo di abbinare
  schermi a quella sala e muore con il token.
- **Schermo sbagliato.** Dopo l'abbinamento la stessa parola compare grande
  sullo schermo e sul telefono, che offre subito «No, scollega».
- **Il segreto dello schermo.** 256 bit casuali in un cookie `HttpOnly`,
  `SameSite=Strict`, limitato a `/schermo`; il server ne tiene solo l'impronta.
  Nasce con lo schermo e prima dell'abbinamento apre solo il proprio codice.
  Dopo vale per la sola visualizzazione di quella sala e smette con lo
  scollegamento, la chiusura della sala, la revoca o la scadenza della regia.
- **Schermo acceso da ore.** Il cookie si rinnova finché lo schermo dà segni di
  vita, sempre con lo stesso segreto: a chiuderlo sono la sala e la regia.
- **Comando in volo durante una revoca.** Regia e sala si ricontrollano dopo aver
  letto il corpo, qui e in `/live/<id>/seguito`: una richiesta lenta partita
  prima non lega uno schermo e non scrive nulla.
- **Altre origini.** I comandi chiedono il token nell'intestazione (qui
  nell'indirizzo non vale), la stessa origine e un corpo JSON.
- **Esaurire i posti.** 200 schermi in attesa, 20 per IP, 40 nuovi ogni dieci
  minuti per IP; chi si scollega libera il posto dopo un minuto. 20 schermi per
  sala, 4 collegamenti per schermo.
- **Pagine web esterne sullo schermo.** Non previste: molti siti vietano di
  essere incorniciati (`X-Frame-Options`, `frame-ancestors`), e aprire indirizzi
  a piacere vorrebbe dire allargare la CSP e portare contenuti e tracciamento
  altrui sul PC di qualcuno.

### Iniezione / XSS
- **Testo libero (domande, opzioni, titoli/slide) renderizzato nel browser.**
  Mitigazione: ogni inserimento in HTML passa da `escapeHtml` (server e
  client, stessa funzione riusata via `.toString()`); nessun `innerHTML` con
  dati non passati da `escapeHtml`. CSP (`script-src 'self'`) rende
  comunque inerte un eventuale escaping dimenticato: niente inline, niente
  `eval`, nessuno script di terze parti può essere iniettato ed eseguito.
- **CSP con inline script/style.**
  Mitigazione: niente `<script>`/`<style>` inline in nessuna pagina; CSS/JS
  da `/live/assets/*`, dati per-richiesta in
  `<script type="application/json">` (non eseguibile, CSP non lo riguarda).

### Sala di prova e modello (prompt injection)
Stessa logica delle domande dal vivo, applicata al testo che il relatore
scrive («ciò che direi a voce») e alla sua risposta all'interruzione:
entrambi sono dati non fidati passati al modello.
- **Far uscire le note del relatore.** Impossibile per costruzione: il
  materiale dato al pubblico finto (`materialeProvaDa`) contiene solo
  titolo e testo pubblico delle slide già mostrate, mai `ParsedSlide.notes`.
  Test: `salaProva.test.ts` verifica con la presentazione d'esempio che ha
  una parola d'ordine nelle note (`examples/biblioteca-quartiere.hype.md`).
- **Un'osservazione che cita una slide non ancora mostrata, un testo
  inventato o un numero non presente nel materiale.** Mitigazione:
  controllo deterministico della citazione (parola per parola, come
  `controllaBozza` di domandaSlide.ts) e dei numeri; se non regge dopo due
  stesure, l'esito è il silenzio di quella persona per quella slide, mai un
  dato inventato mostrato al relatore.
- **Più di un'interruzione per slide, o un'interruzione su una domanda già
  risolta.** Mitigazione: `tentate` (un tentativo per slide) e lo stato del
  round (`cercando`/`in-attesa-risposta`/`generando-reazione`/`errore`)
  impediscono di avviarne una seconda finché la prima non è conclusa.
- **La reazione inventa un fatto non detto da nessuno.** Mitigazione:
  stesso controllo di numeri/dati estranei applicato alla reazione; se non
  regge, un testo di riserva deterministico («non ha una reazione
  utilizzabile») sostituisce quello del modello — questo non blocca mai la
  prova, a differenza di una citazione inventata nella domanda stessa.
- **Un guasto del fornitore durante la ricerca dell'interruzione.**
  Trattato come un errore vero (messaggio leggibile, tempo massimo,
  annullabile), non confuso con il silenzio legittimo del pubblico.

### Domande del pubblico e modello (prompt injection)
La domanda è testo non fidato che arriva a un modello. Si parte dall'idea che
il modello possa ubbidirle: le difese principali stanno nel codice.
- **Far uscire le note del relatore.**
  Mitigazione: le note non sono nel materiale dato al modello, tranne le righe
  «Fonte: …». Test: `domande.test.ts` controlla i prompt inviati.
  Conseguenza: ciò che si scrive dopo «Fonte:» va considerato pubblicabile.
- **Far dire cose false o scrivere testo a piacere sullo schermo.**
  Mitigazione: citazioni parola per parola e numeri verificati dal codice,
  email, link e percorsi estranei respinti, poi un secondo passaggio del
  Verificatore; «Non abbiamo questo dato» è un testo fisso. Nulla va a schermo
  senza «Mostra», legato all'id esatto della proposta vista.
- **Far uscire dati dell'ambiente del modello.** Vedi §6, punto 7.
- **Usare strumenti.** Il modello non ne ha.
- **Rompere pagina o file esportato** (HTML, commenti, separatori, immagini).
  Mitigazione: `testoSicuro` prima, `escapeHtml` e CSP dopo.
- **Domande offensive visibili a tutti.**
  Mitigazione: moderazione attiva all'avvio; caratteri invisibili e di
  direzione tolti, così chi modera vede il testo vero.
- **Capire dal canale pubblico che il relatore prepara qualcosa.**
  Mitigazione: `/eventi` scrive solo se lo stato pubblico cambia.

### Denial of Service / abuso di risorse
- **Domande a raffica o preparazioni senza fine.**
  Mitigazione: 200 caratteri, 5 domande per persona, 200 in attesa e 50
  pubbliche per sessione; 6 richieste ogni 10 s per persona e 400 per IP. Solo il
  relatore avvia il modello: una preparazione per sessione, 4 nel processo, 45
  secondi al massimo. Annullamento, tempo scaduto e revoca della regia fermano
  anche i processi figli.
- **Sala di prova: interruzioni senza fine o troppe insieme.**
  Mitigazione: al massimo un'interruzione per slide (`tentate`), un solo
  round attivo per sessione, 4 chiamate al modello in corso in tutto il
  processo (contatore proprio, separato da quello delle slide dal vivo),
  60 s massimo per decidere un'interruzione e 40 s per la reazione;
  annullamento, scadenza del token e sostituzione della sessione fermano
  sempre la chiamata in corso.
- **Limite per IP aggirato scrivendo un `X-Forwarded-For` falso.**
  Corretto il 27/12/2026: si usa l'ultimo valore, quello aggiunto da nginx.
- **Una sala intera dietro un solo indirizzo, o una persona che finge di esserlo.**
  Mitigazione: i limiti per IP sono misurati su 400 persone, quelli stretti
  sono per persona. L'identità è un cookie firmato dal servizio: chi lo
  cancella o se ne inventa uno conta come persona nuova, al massimo 400 ogni
  10 minuti per IP. Per ogni sondaggio, da un IP si accettano 10 voti più il
  doppio dei telefoni collegati insieme. Di un IPv6 conta la rete /64.
- **Molte connessioni agli eventi, o connessioni che non leggono.**
  Mitigazione: 1500 spettatori in tutto e 400 per IP. A chi non legge non si
  accodano altri stati, e dopo due battiti la connessione si chiude.
- **Link inventati o aperture a raffica che riempiono disco e processore.**
  Mitigazione: 60 aperture o PDF ogni 10 s per IP; dei link non validi si
  scrivono 60 righe al minuto, gli altri si contano nella riga seguente
  (`omessi`). Il registro si legge una riga alla volta.
- **Sessioni Live create senza limite (memoria).**
  Mitigazione: `LiveRegistry` rifiuta nuove sessioni oltre `MAX_SESSIONS`
  (100); ricreare una sessione esistente resta permesso.
- **Un sondaggio con migliaia/milioni di opzioni o un testo enorme.**
  Mitigazione: `MAX_POLL_OPTIONS` (10), `MAX_QUESTION_LENGTH` (300),
  `MAX_OPTION_LENGTH` (120).
- **Un sondaggio "votato" all'infinito (stesso processo, tanta RAM).**
  Mitigazione: `MAX_VOTERS_PER_POLL` (20000) per sessione/sondaggio.
- **Corpo delle richieste enorme (memoria).**
  Mitigazione: `readJsonBodyLimited` (16KB) lato applicazione,
  `client_max_body_size 32k` lato nginx (difesa in profondità).
- **Flood di comandi/voti da un singolo IP.**
  Mitigazione: `RateLimiter` in memoria per IP (default 30/10s comandi,
  400/10s voti, più 10/10s per persona) + `limit_req` nginx come seconda
  linea: le sue soglie devono lasciar passare una sala intera. Le mappe in
  memoria hanno un tetto di 50.000 chiavi.
- **Una connessione SSE per client che non chiude mai, decine di migliaia
  di spettatori.**
  Limite noto, non mitigato qui: niente tetto sul numero di connessioni SSE
  simultanee. Per un evento/conferenza (centinaia, non milioni, di
  spettatori) non è un problema pratico; da rivedere per un pubblico molto
  più grande (vedi §6).

### Errata configurazione di sicurezza
- **Segreto HMAC/chiave admin deboli o assenti.**
  Mitigazione: il servizio si rifiuta di partire (`ConfigError`, mai un
  default silenzioso) se mancano o sono più corti di 32/16 byte.
- **Stack trace o messaggi interni nella risposta di errore.**
  Mitigazione: ogni richiesta è avvolta in try/catch (+ `.catch()` sulle
  promise); un'eccezione inattesa diventa un 500 generico
  (`{"ok":false,"message":"errore interno"}`), il dettaglio va solo su
  stderr (log del processo, mai nella risposta).
- **Intestazioni di sicurezza mancanti.**
  Mitigazione: CSP, `X-Content-Type-Options: nosniff`,
  `Referrer-Policy: no-referrer`, `X-Frame-Options: DENY` su ogni risposta
  (HTML, JSON, SVG, asset).
- **Il processo gira con privilegi eccessivi.**
  Mitigazione: utente di sistema dedicato (`differen-live`, nessuna shell),
  `NoNewPrivileges`, `ProtectSystem=strict`, `ProtectHome`, `PrivateTmp`,
  `ReadWritePaths` limitato alla sola cartella dati, `MemoryMax=256M`
  (vedi `deploy/differen-live.service`).

### Esposizione di dati sensibili
- **Link di vista/PDF indovinabili.**
  Invariato rispetto a prima dell'esposizione pubblica: token firmato HMAC
  (non un ID incrementale), verificato con `verifySignedLink`; nessun
  endpoint elenca i link esistenti.
- **Registro aperture (nomi dei destinatari) raggiungibile da chiunque.**
  Mitigazione: vedi "Controllo degli accessi" sopra (chiave admin).
- **Cookie del votante.**
  `HttpOnly`, `SameSite=Lax`, scope limitato al path `/live/<id>`; contiene
  solo un ID opaco generato dal server e la sua firma, non un nome né un'email.
- **Una revoca persa o ignorata.**
  Mitigazione: il file si riscrive in modo atomico e si rilegge quando cambia,
  anche per mano di un altro processo. Se è illeggibile il servizio non parte
  e i link rispondono con un errore: mai «nessuna revoca».

### Contenuto ostile in una presentazione
Una presentazione può arrivare da altri. L'HTML nel Markdown si mostra come
testo. Gli SVG si leggono e si riscrivono da zero con soli elementi, attributi e
riferimenti interni ammessi (`client/src/viewer/svg.ts`); gli SVG come file si
usano solo in `<img>` e, aperti da soli, hanno una CSP che non esegue nulla. La
CSP delle pagine resta senza `unsafe-inline`: gli stili calcolati si impostano da
script. Le direttive e il marchio sono dati, con valori controllati.

### File fuori dalla cartella
Id di presentazione, media, marchio e caratteri sono nomi, mai percorsi. Dopo
la risoluzione dei link simbolici il file deve stare nella sua cartella
(`fileConfinato`), entro un limite di dimensione.

### Chiavi dei modelli
- **Lettura del file o di una sua copia.**
  Mitigazione: AES-256-GCM con chiave derivata da
  `DIFFEREN_LIVE_MODELLI_SECRET`, che sta solo nell'ambiente; file 0600. Senza
  segreto il salvataggio è rifiutato. Chi legge anche l'ambiente o la memoria
  del processo ha tutto: qui la cifratura non aiuta.
- **Chiave restituita da API, eventi, registri, esportazione o errori.**
  Mitigazione: lo stato si compone campo per campo e dice solo se una chiave
  c'è. Il testo di errore di un fornitore non si riporta mai; una risposta che
  contiene la chiave si scarta. Test: `impostazioni.test.ts` la cerca in tutti
  questi punti.
- **Farsi spedire la chiave cambiando l'indirizzo.**
  Mitigazione: cambiando tipo o indirizzo va riscritta; nel file è legata al
  suo indirizzo e spostarla la rende illeggibile.
- **Uso della sessione di amministrazione da un altro sito (CSRF).**
  Mitigazione: cookie `HttpOnly`, `SameSite=Strict`, limitato a
  `/impostazioni`, più codice per sessione, controllo dell'origine e solo JSON.
  Scade dopo 30 minuti fermi o 8 ore. Cinque tentativi di accesso al minuto per IP;
  120 richieste al minuto per IP per tutta l'API, tentativi con `X-Admin-Key` compresi.
- **Eseguire comandi dal pannello.**
  Mitigazione: il comando esterno si imposta solo nell'ambiente.

### Dove vanno i dati
Al fornitore arrivano solo nome del modello, istruzioni e testo del compito: i
test confrontano corpo e intestazioni con un elenco chiuso. «Resta in casa» si
ricava dall'indirizzo e si ricontrolla a ogni richiesta: se il nome ora porta su
Internet, non parte nulla. Da un modello di casa, o dal comando esterno, la
riserva può essere solo un modello di casa.

### SSRF / richieste lato server verso l'esterno
Gli indirizzi dei modelli li scrive l'amministratore, e il server li chiama.
- **Raggiungere la rete interna o i metadati cloud da un servizio condiviso.**
  Mitigazione: modo `pubblica`, predefinito di `serve.ts`: solo HTTPS e solo
  indirizzi pubblici, qualunque sia la forma in cui sono scritti (decimale,
  ottale, IPv4 dentro IPv6, NAT64). Basta un indirizzo interno fra quelli del
  nome per rifiutare.
- **Rinvii verso l'interno.** Mai seguiti.
- **DNS che cambia fra controllo e connessione.**
  Mitigazione: una sola risoluzione per richiesta; ci si collega agli stessi
  indirizzi controllati. I proxy dell'ambiente si ignorano.
- **Installazione propria** (modo `locale`): la rete di casa è ammessa, anche
  in HTTP. Metadati cloud, indirizzi speciali e HTTP verso Internet no.
- **Server lenti o risposte enormi.** Tempo massimo totale, 2 MB, annullamento.

### Manutenzione durante un aggiornamento
- **Superficie**: `/gestione/api/manutenzione` (stato, entra, esci),
  l'intestazione `x-prova-manutenzione`, il file indicato da
  `DIFFEREN_LIVE_MANUTENZIONE_FILE`.
- **Rischio**: chi non amministra chiude il servizio a tutti, oppure un
  aggiornamento interrompe una sala.
- **Mitigazione**: serve la chiave di amministrazione (la sessione del browser
  non basta) e una richiesta diretta: connessione da loopback, `Host` locale e
  nessuna intestazione da proxy. Dietro il vhost d'esempio il comando risponde
  404. Un proxy diverso, che non aggiunge quelle intestazioni e riscrive `Host`,
  non si distingue da un programma locale: lì resta la sola chiave.
  Si entra solo se non c'è nessuna sala, e il controllo sta nello stesso passo
  che la aprirebbe: una richiesta lenta a cavallo riceve 503.
- **Lasciapassare**: casuale, nuovo a ogni manutenzione, dato solo a chi la
  accende. Permette di aprire una sala di prova anche passando da nginx. Quella
  sala, finché dura, è visibile a chi ne conosce l'indirizzo, come ogni sala; si
  chiude all'uscita.
- **Non resta chiuso per sempre**: 15 minuti, contati dal file per chi riparte.
  Chi può scrivere quel file può solo tenere chiuso il servizio, non aprirlo.
- **Resta fuori**: una risposta di un modello ancora in preparazione dopo che
  il browser si è scollegato non risulta fra le richieste in corso.

## 5. Verifiche fatte prima di questo passo

- Compatibilità Node 22.23.2: suite completa
  eseguita per davvero su Node 22.23.2, zero modifiche di codice necessarie (vedi README).
- Round-trip di decodifica reale del QR (CoreImage/Swift, già presenti sul
  Mac, nessuna installazione) per v1, v9 (multi-blocco), v10 (max).
- Test automatici per ciascun punto di indurimento elencato sopra
  (`server/test/security.test.ts`, `security-http.test.ts`, `serve.test.ts`,
  `live.test.ts`).

## 6. Limiti noti / rischi residui (non bloccanti per questo passo)

1. Revocare il token di regia non ne emette uno nuovo: l'unica via per
   tornare operativi è ricreare la sessione (si perdono slide corrente e
   sondaggio). Accettabile per un incidente raro; da migliorare se diventa
   un'operazione frequente.
2. Nessun tetto sul numero di connessioni SSE simultanee per sessione.
3. Oltre 400 persone dietro lo stesso indirizzo, le successive restano fuori.
   Chi è nella stessa rete della sala può consumarne i posti.
4. Le sessioni Live restano solo in memoria: un riavvio del servizio le
   azzera (slide, sondaggio, token di regia) — già documentato come limite
   noto del canale Live prima di questo passo (vedi README). Fermando il servizio
   con SIGTERM, domande senza risposta e sondaggi passano prima al seguito; con
   un arresto brusco (memoria esaurita, SIGKILL) restano solo le voci segnate.
5. Nessuna revisione di sicurezza indipendente è ancora stata fatta:
   serve prima di qualunque esposizione reale.
6. Le voci di un elenco «a passi» non ancora mostrate, e i titoli dei luoghi
   di una tela, sono già nella pagina del pubblico: nascosti, non segreti.
   Una vista `/p/<link>` già aperta resta visibile dopo la revoca, finché non
   si ricarica.

7. **Bloccante per un evento pubblico** se si usa questo comando, non per i
   modelli collegati dal pannello: `copione/scripts/llm-claude.sh` usa la
   CLI locale, che passa al modello l'email dell'account e la cartella di
   lavoro, senza un'opzione per toglierle (verificato il 27/12/2026). I
   controlli e l'anteprima riducono il rischio ma non lo azzerano: un dato
   riscritto a parole sfugge al filtro. In pubblico serve un modello senza
   contesto personale.
8. L'identità del pubblico è un cookie: chi lo cancella può votare di nuovo o
   riempire le domande in attesa, entro i limiti per IP. Un programma che tiene
   aperti molti collegamenti finti ottiene altrettanti voti. I voti danno un
   ordine, non un risultato certo.
9. Il Verificatore può sbagliare su frasi senza numeri: l'ultima parola è del
   relatore. Codice, immagini e grafici non sono nel materiale, quindi una
   risposta che sta solo lì risulta «non abbiamo questo dato».
10. Le domande possono contenere dati personali e vanno al fornitore del
    modello: da valutare con chi segue la conformità, con un'informativa sulla
    pagina, prima dell'uso con persone esterne.

11. «Resta in casa» descrive l'indirizzo chiamato. Un server locale può
    inoltrare altrove: riconosciamo solo i modelli il cui nome finisce in
    `cloud`, come quelli di Ollama.
16. «La presentazione che continua da sola» non ha ancora una revisione di
    sicurezza indipendente oltre ai test automatici e a una prova con un
    modello reale (27/12/2026): risposte corrette e nessuna nota uscita
    nelle domande provate, ma il campione è qualitativo, non statistico.
    Il codice controlla citazioni, numeri e link; che la frase dica il vero
    su ciò che cita lo giudica un secondo passaggio del modello.
15. Sala di prova: nessuna revisione di sicurezza indipendente oltre i test
    automatici e una prova con un modello reale (27/12/2026, risposte e
    citazioni coerenti, nessuna nota riservata uscita). Con un fornitore
    lento, il tempo di ricerca/reazione osservato (8-21 s) si è avvicinato
    ai tempi massimi configurati (60 s / 40 s): da rivedere se capita
    spesso in pratica. Il token della sala di prova usa lo stesso
    meccanismo (non lo stesso segreto) del token di regia del Live, con
    scadenza più breve (2 ore): un link condiviso per errore resta valido
    fino alla scadenza o alla revoca esplicita.
12. Il tetto si controlla prima di ogni richiesta: l'ultima, o più richieste
    insieme, possono superarlo. Senza consumi dichiarati non vale.
13. Chi ha la chiave di amministrazione gestisce i modelli di tutto il
    servizio: non ci sono ancora utenti, organizzazioni o scelte personali.
14. Le tre API sono provate con server finti, non ancora con fornitori veri.

17. «Seguito»: domande e sondaggi si salvano alla chiusura della sala. Se il
    servizio si ferma prima si perdono; promesse e decisioni no. Nessuna
    revisione di sicurezza indipendente e nessuna prova con un modello vero.
    Ciò che la persona scrive a mano nella bozza non viene controllato.

18. Schermi abbinati: chi controlla il PC della sala può fotografare o salvare
    ciò che vede, e il cookie resta nel suo browser finché vale. Le voci «a
    passi» e i titoli dei luoghi di una mappa ci arrivano prima di essere
    mostrati (punto 6). Due finestre dello stesso browser sono lo stesso
    schermo. Chi dispone di molti indirizzi può occupare tutti i posti in
    attesa: gli schermi già abbinati non ne risentono. Un riavvio del servizio
    scollega tutto. Nessuna revisione indipendente, nessuna prova su televisori.

19. Demo: provata con video vero fra istanze separate di Chrome sullo stesso
    computer. Il passaggio dal relay è provato con un server TURN minimo di prova,
    non con coturn. Non provati reti diverse, televisori, Firefox e Safari. Le
    persone in sala e chi compare in ciò che si mostra vanno informate da chi presenta.

## 7. Riferimenti

- `copione/src/modelli/` — indirizzi ammessi, API, cifratura, scelte e limiti.
- `server/src/impostazioni.ts` — accesso, CSRF e API del pannello.

- `copione/src/domandaSlide.ts`, `server/src/domande.ts` — domande e slide dal vivo.
- `copione/src/salaProva.ts`, `server/src/salaProva.ts`, `server/src/provaPages.ts` — sala di prova.
- `copione/src/seguito.ts`, `server/src/seguito*.ts` — «dalla sala al progetto».
- `copione/src/continua.ts`, `server/src/continuaStore.ts`, `server/src/continuaApi.ts` — «la presentazione che continua da sola».

- `server/src/mano.ts`, `manoRegia.js`, `client/src/viewer/mano.js` — laser, inchiostro, sipario, griglia e comandi.
- `server/src/schermi.ts`, `schermiApi.ts`, `schermiPagine.ts` — schermi abbinati con un codice.
- `server/src/specchio.ts`, `specchioApi.ts`, `ice.ts` — la «Demo»; protocollo in `SPECCHIO.md`.
- `server/src/security.ts` — primitive (segreti, rate limit, corpo limitato, intestazioni).
- `server/src/live.ts` — scadenza/revoca token, limiti sondaggio/voti, limite sessioni.
- `server/src/httpServer.ts` — gate di amministrazione, CSP, try/catch, revoca-regia.
- `server/src/serve.ts` — entrypoint di produzione, ascolto 127.0.0.1.
- `server/src/trascrittore.ts`, `trascrittoreRemoto.ts` — motore locale e servizio remoto.
- `server/src/manutenzione.ts` — ingresso chiuso durante un aggiornamento.
- `deploy/` — unità systemd, vhost nginx, env di esempio, demo pubblica.
