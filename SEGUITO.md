# Seguito: formato e connettori

Dopo l'incontro, la pagina `/seguito/<id>` raccoglie promesse, decisioni,
domande senza risposta ed esiti dei sondaggi. All'esterno arrivano solo le
voci che chi presenta ha approvato.

## JSON, versione 1

```json
{
  "formato": "differen-live/seguito",
  "versione": 1,
  "esportato": "2026-12-28T10:42:00.000Z",
  "presentazione": { "id": "parco-fiumelento", "titolo": "Il fiume torna in città" },
  "sessione": { "id": "1666cf74-…", "iniziata": "2026-12-28T09:30:00.000Z", "chiusa": "2026-12-28T10:30:00.000Z" },
  "voci": [
    {
      "id": "82a4e0dd-…",
      "tipo": "promessa",
      "testo": "Mandare il piano dei costi del mulino",
      "responsabile": "Anna Verdi",
      "scadenza": "2027-01-15",
      "slide": { "numero": 2, "titolo": "Volevamo tre cose, in quest'ordine" },
      "quando": "2026-12-28T09:41:12.000Z",
      "opzioni": null
    }
  ]
}
```

| Campo | Significato |
|---|---|
| `versione` | Cresce solo se un campo cambia senso o sparisce. Campi nuovi possono arrivare nella stessa versione: chi legge ignora quelli che non conosce. |
| `sessione.id`, `voci[].id` | Stabili fra un'esportazione e l'altra. Usali per aggiornare invece di creare doppioni. Unire due voci ne crea una con un id nuovo. |
| `sessione.chiusa` | `null` se la sala è ancora aperta. |
| `tipo` | `promessa`, `decisione`, `domanda` (rimasta senza risposta), `sondaggio`. |
| `responsabile` | Testo libero scritto da chi presenta, o `null`. Non è un utente di nessun sistema. |
| `scadenza` | Giorno `AAAA-MM-GG`, o `null`. |
| `slide` | La slide aperta quando la voce è nata, o `null` (le domande non ce l'hanno). Se dal vivo si sono aggiunte slide, il numero può differire dal file: fa fede il titolo. |
| `quando` | Momento in cui la voce è stata segnata; per una domanda, la chiusura della sala. |
| `opzioni` | Solo per i sondaggi: `[{ "testo", "voti" }]`. |

I testi possono venire dal pubblico: trattali come non fidati. CSV e Markdown
hanno gli stessi dati. Nel CSV una cella che un foglio di calcolo eseguirebbe
come formula comincia con un apostrofo.

## Connettori

Un connettore porta le voci approvate in un altro strumento. Parte solo quando
chi presenta tocca «Consegna».

```ts
import type { ConnettoreSeguito } from './server/src/seguitoEsporta.ts';

const connettore: ConnettoreSeguito = {
  nome: 'elenco attività',            // sul pulsante: dice dove vanno i dati
  async consegna(documento, { signal }) {
    // `documento` è il JSON descritto sopra. Rispetta `signal`: scade in 30 secondi.
    // Lancia un'eccezione se la consegna non è riuscita.
  },
};
// createHttpServer({ …, connettoreSeguito: connettore })
```

- La stessa sessione può arrivare più volte: aggiorna in base agli `id`.
- Il messaggio di un'eccezione non arriva alla pagina né ai registri, dove si
  scrive solo l'eventuale codice (`ECONNREFUSED`, …).
- La copia consegnata esce dalla conservazione di differen live!: cancellarla
  spetta a chi la riceve.

`ConnettoreFile`, nello stesso file, è l'esempio: scrive un JSON per sessione
in una cartella locale. Sul server si accende con `DIFFEREN_LIVE_SEGUITO_DIR`.
