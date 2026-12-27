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
- `GET /live/<id>/qr-voto.svg` — QR dell'URL di voto.
- `GET /p/<link-firmato>`, `/p/<link-firmato>/pdf` — vista/PDF con link
  firmato HMAC (nessun endpoint di enumerazione: senza il link, nulla).

Endpoint con token di regia (nel link, non autenticazione forte):
- `GET /live/<id>/relatore?token=...` — pagina + SSE con note del relatore.
- `POST /live/<id>/comando` — cambia slide, apre/chiude sondaggi.

Endpoint con chiave di amministrazione (header `X-Admin-Key`):
- `POST /live/<id>/sessione` — crea una sessione Live.
- `POST /live/<id>/revoca-regia` — invalida il token di regia corrente.
- `GET /verifica-copia/<codice>` — risale al destinatario di un PDF.

## 2. Dati trattati (classificazione)

| Dato | Dove | Personale? | Esposto a |
|---|---|---|---|
| Nome/ID del destinatario di un PDF | `AccessLog` (append-only, `aperture.jsonl`) | **Sì** | Solo chi ha la chiave di amministrazione (`/verifica-copia`) |
| Voti ai sondaggi | `LiveSession` (in memoria) | **No** (anonimi: un `voterId` opaco da cookie, non legato a un nome) | Chiunque guardi lo schermo/i risultati (aggregati, mai per persona) |
| Note del relatore | `ParsedSlide.notes` | No (contenuto editoriale) | Solo con token di regia valido |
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

### Denial of Service / abuso di risorse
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
  10/10s voti) + `limit_req` nginx come seconda linea.
  Limite noto: per IP, non per sessione: un proxy/NAT condiviso (più
  persone dietro lo stesso IP aziendale) può essere penalizzato insieme.
  Accettabile per un evento con pubblico non enorme; da rivedere se questo
  smette di essere vero.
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
  solo un ID opaco generato dal server, non un nome né un'email.

### SSRF / richieste lato server verso l'esterno
Non applicabile: il servizio non effettua mai richieste HTTP verso URL
fornite da un chiamante (l'unico uso di un URL esterno è la costruzione
dell'URL di voto per il QR, usando l'header `Host` della richiesta stessa
per comporre un percorso locale — non una richiesta in uscita).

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
3. Rate limit per IP, non per sessione/utente: un NAT condiviso può essere
   penalizzato insieme ad altri dietro lo stesso IP.
4. Le sessioni Live restano solo in memoria: un riavvio del servizio le
   azzera (slide, sondaggio, token di regia) — già documentato come limite
   noto del canale Live prima di questo passo (vedi README).
5. Nessuna revisione di sicurezza indipendente è ancora stata fatta:
   serve prima di qualunque esposizione reale.
6. Il parser Hype lato server resta minimo (titolo/testo/note): le pagine
   pubbliche non mostrano ancora media/codice/grafici delle slide, solo
   testo (vedi README, "Cosa manca").

## 7. Riferimenti

- `server/src/security.ts` — primitive (segreti, rate limit, corpo limitato, intestazioni).
- `server/src/live.ts` — scadenza/revoca token, limiti sondaggio/voti, limite sessioni.
- `server/src/httpServer.ts` — gate di amministrazione, CSP, try/catch, revoca-regia.
- `server/src/serve.ts` — entrypoint di produzione, ascolto 127.0.0.1.
- `deploy/` — unità systemd, vhost nginx, env di esempio, demo pubblica.
