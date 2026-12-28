# Demo: protocollo per chi trasmette

La «Demo» mostra sugli schermi abbinati ciò che c'è sul dispositivo di chi
presenta. Oggi trasmette la vista relatore, da PC: i browser di iPhone e Android
non permettono di catturare lo schermo. Questa pagina descrive che cosa deve fare
un altro mittente, per esempio una futura app per telefono. L'app non esiste ancora.

Il video va dal mittente a ogni schermo con WebRTC, un collegamento per schermo. Il
servizio fa solo da postino: né video né audio passano da qui.

## Accesso

Il mittente usa il token di regia, lo stesso del link del relatore, sempre
nell'intestazione `x-regia-token` e mai nell'indirizzo. Un'app lo può ricevere dal
link o da un suo QR e non deve scriverlo nei registri. Il token vale 8 ore e può
essere revocato. Un'app nativa non manda `Origin`; se lo manda, dev'essere quello
del servizio. I corpi sono JSON, fino a 24 KB.

## Passi

1. **Schermi**: `GET /live/<id>/schermi` → `{ "schermi": [{ "id", "nome", "collegato", … }] }`.
2. **Cattura**: chiedere il permesso e ottenere il primo fotogramma *prima* di
   avviare. Così un rifiuto non cambia nulla in sala.
3. **Avvio**: `POST /live/<id>/specchio`

   ```json
   { "azione": "avvia", "schermi": ["a1b2c3d4e5f6"] }
   ```

   → `{ "ok": true, "id": "<demo>", "relay": false }`. Da uno a quattro schermi.
   `relay` dice se il servizio ha un server TURN. Una demo già in corso si ferma.
4. **Eventi**: `GET /live/<id>/specchio/eventi` con `x-regia-token` e
   `x-specchio: <demo>`. È un flusso `text/event-stream`, un JSON per evento:

   ```json
   { "id": "<demo>", "pausa": null, "n": 12,
     "schermi": [{ "id": "a1b2c3d4e5f6", "nome": "Palco", "stato": "in-onda", "relay": false }],
     "messaggi": [{ "n": 12, "schermo": "a1b2c3d4e5f6", "tratta": "…", "tipo": "pronto", "ice": [] }] }
   ```

   `relay`, per schermo, c'è solo se il servizio ha un server TURN: `false` vuol
   dire che i posti erano finiti e che questo collegamento prova solo la strada
   diretta. Va detto a chi presenta.

   Arriva a ogni cambiamento e almeno ogni 10 secondi. Se cade, riaprirlo: i
   messaggi ancora utili ritornano, quindi vanno ignorati quelli con `n` già visto.
   Va aperto entro 30 secondi dall'avvio, e la demo finisce se manca più a lungo.
5. **Collegamento**: comincia sempre lo schermo.

   | Da | Messaggio | Che cosa fare |
   |---|---|---|
   | schermo | `pronto` con `tratta` e `ice` | chiudere il collegamento precedente con quello schermo, crearne uno nuovo con quei server ICE, mandare l'offerta |
   | mittente | `{ "azione": "offerta", "id", "schermo", "tratta", "sdp" }` | |
   | schermo | `risposta` con `sdp` | impostarla come descrizione remota |
   | entrambi | `ice` con `candidati` (da 1 a 20) | aggiungerli |
   | mittente | `{ "azione": "rifai", "id", "schermo", "tratta" }` | quando il collegamento fallisce: lo schermo ricomincia con una `tratta` nuova |

   La `tratta` identifica un tentativo. I messaggi di una tratta superata si
   buttano. I `candidati` hanno la forma di `RTCIceCandidate.toJSON()`.
6. **Pausa**: smettere *prima* di mandare fotogrammi, poi avvisare. Nulla di
   catturato dopo il tocco deve uscire: va fermata nello stesso istante la traccia
   che alimenta i collegamenti, non basta chiedere di sostituirla. Quelli già in
   viaggio arrivano ancora, di solito entro mezzo secondo. Chi si ricollega durante
   la pausa non deve ricevere nulla. L'avviso è
   `{ "azione": "pausa", "id", "modo": "fermo" }` (ultima immagine) oppure
   `"nero"`. Per riprendere, `{ "azione": "riprendi", "id" }`.
7. **Fine**: `{ "azione": "ferma", "id" }`. Ogni schermo torna a ciò che mostrava.

## Che cosa deve fare il mittente

- Offrire un flusso video in sola uscita (`sendonly`) e al massimo uno audio. Niente
  canali dati: l'offerta verrebbe rifiutata. Le righe `m=` devono usare
  `UDP/TLS/RTP/SAVPF`. VP8 e H.264 sono i più compatibili.
- Stare intorno a 6 Mbit/s in tutto, divisi fra gli schermi, e a 1920×1080. Dare
  la precedenza alla nitidezza sulla fluidità.
- Mostrare sempre che si sta trasmettendo, con «Ferma» a portata di mano. Su
  telefono avvisare che si vedono anche le notifiche.
- Fermare subito la cattura quando un evento contiene `fine`, o quando il flusso
  risponde 403, 404 o 409. Fermarla anche dopo 45 secondi senza notizie dal servizio.

- Chiudere il collegamento con uno schermo che torna in `attesa`: è sparito da un
  minuto, e il collegamento terrebbe occupato il server TURN. Quando torna manda
  un nuovo `pronto`.
- Raccogliere audio e video su un trasporto solo (`bundlePolicy: "max-bundle"`):
  altrimenti chi offre può aprire una porta TURN per ciascuno.

`fine` vale `fermata`, `sostituita`, `senza-regia`, `senza-schermi` o `sala-chiusa`.
`stato` di uno schermo vale `attesa`, `collegamento`, `in-onda`, `senza-audio`
(serve un clic su quello schermo) o `non-supportato`.

## Risposte

| Codice | Significato |
|---|---|
| 400 | richiesta non valida, schermo non scelto o tratta superata |
| 403 | token mancante, scaduto o revocato, oppure richiesta da un altro sito |
| 404 | sala non aperta |
| 409 | la demo è finita |
| 413, 415 | corpo troppo grande, o non JSON |
| 429 | troppi messaggi: aspettare |

## TURN server: quanto ne usa la Demo

Un collegamento è una coppia regia-schermo. Le porte che apre sul server TURN sono

    2 lati × indirizzi in DIFFEREN_LIVE_TURN_URLS × 1 (IPv4) o 2 (anche IPv6)

| Indirizzi dichiarati | Per collegamento | Con il tetto predefinito di 4 |
|---|---|---|
| uno | 2, al massimo 4 | 8, al massimo 16 |
| due (per esempio UDP e TLS) | 4, al massimo 8 | 16, al massimo 32 |

Il browser le apre tutte all'inizio, anche se poi passa dalla strada diretta. Il
trasporto (UDP, TCP, TLS) conta solo perché è un indirizzo in più. Misurato con
Chrome: due porte con un indirizzo IPv4, audio e video insieme. Gli altri valori
sono calcolati. Un PC con più reti attive può aprirne di più.

`DIFFEREN_LIVE_TURN_MAX` limita i collegamenti che hanno credenziali nello stesso
momento, in tutto il servizio. Il posto resta allo stesso schermo anche quando
riprova. Si libera quando la demo finisce, la sala si chiude, lo schermo esce dalla
demo o non dà notizie da 60 secondi. Uno schermo rimasto senza posto lo trova al
tentativo successivo, se intanto si è liberato.

**Che cosa il tetto non fa.** Le credenziali già date funzionano fino a
`DIFFEREN_LIVE_TURN_TTL`, anche dopo che il posto è passato a un altro: con lo schema
TURN REST non si possono ritirare. I browser con questa pagina chiudono le porte
subito, ma un PC di sala ostile può conservarle e aprirne altre fino alla scadenza.
Anche una pagina che muore di colpo lascia le sue porte occupate finché il server
TURN non le fa scadere, di norma entro 10 minuti. Il limite vero sta quindi sul server TURN. In coturn:

- `user-quota`: porte per nome utente. Il nome è `scadenza:etichetta`; l'etichetta è
  una per schermo e una per la regia di ogni demo. 16 basta a una regia con quattro
  schermi e due indirizzi, anche con IPv6. Verificare che la versione in uso conti
  senza la scadenza.
- `total-quota`: porte in tutto. Su un server condiviso vale anche per gli altri servizi.
- `max-bps` e `denied-peer-ip` verso la rete interna.

Una scadenza più breve riduce la finestra. Prima di accorciarla sotto la durata di
una demo, provare che il server non chiuda i collegamenti già aperti: in quel caso lo
schermo riprende da solo con credenziali nuove, ma il video si interrompe.

L'interfaccia può ancora cambiare: è la prima versione.
