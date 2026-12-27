# Formato di differen live!

Versione 1. Descrive **solo** ciò che differen live! aggiunge a una
presentazione [Hype](https://github.com/omacom/hype). Per tutto il resto vale
`hype help format`.

## La regola

Una presentazione differen live! è un file Hype valido. Le aggiunte sono
commenti HTML su una riga, che Hype nasconde:

```markdown
<!-- differen-live:<nome> {"chiave": "valore"} -->
```

- Il contenuto fra graffe è JSON. Nel JSON `>` si scrive `>`.
- La direttiva vale per il **blocco che la segue** (tabella, elenco, disegno).
- Quel blocco è l'**alternativa statica**: Markdown normale, che Hype e il PDF
  mostrano così com'è. I dati di un widget stanno nella tabella, non nel
  commento: un solo posto, nessuna copia che invecchia.
- Una direttiva sconosciuta o rotta non si perde e non rompe la slide: si vede
  l'alternativa statica e il Verificatore la segnala.

## Le direttive

| Direttiva | Alternativa statica | Che cosa diventa dal vivo |
| --- | --- | --- |
| `marchio` | nessuna, sta nella prima slide | colori, caratteri, logo e piè di pagina del pacchetto |
| `sinottico` | tabella Voce, Valore, Stato, Andamento | quadro con stato, numero e andamento |
| `numeri` | tabella Voce, Valore, Nota | numeri grandi |
| `barre` | tabella Voce, Valore | barre a confronto |
| `linea` | tabella Periodo e una colonna per serie | grafico nel tempo |
| `tappe` | tabella Tappa, Quando, Stato | percorso con lo stato di ogni tappa |
| `passi` | elenco, o un widget | le voci compaiono una alla volta con «Avanti» |
| `tela` | disegno, immagine, tabella o elenco | la mappa su cui si entra con lo zoom |
| `luogo` | la slide stessa | il punto della tela in cui si trova la slide |
| `versione` | nessuna, sta nella prima slide | provenienza della versione (vedi sotto) |

`live-data` e `poll` restano come prima.

### Versione

Una versione (durata, pubblico, lingua) nasce da un originale che non cambia
mai: `<!-- differen-live:versione {...} -->` sta nella prima slide del file
generato, prima di tutto il resto, senza un'alternativa statica (come
`marchio`). Il JSON porta:

| Campo | Contenuto |
| --- | --- |
| `originale` | id della presentazione di partenza |
| `improntaOriginale` | sha256 (16 esadecimali) del file originale al momento della generazione |
| `durataMinutiRichiesti`, `durataMinutiStimata` | quanto chiesto e quanto stimato dal codice |
| `pubblico`, `lingua` | la richiesta che ha generato questa versione |
| `slideOriginali` | numeri (1-based) delle slide dell'originale incluse, in ordine |
| `generato` | data e ora ISO della generazione |

Se l'originale cambia dopo, l'impronta non corrisponde più: la versione
risulta «da aggiornare» (`node copione/src/cli.ts versione stato <versione> <originale>`),
ma resta leggibile e presentabile: non si rompe nulla, si sa solo che non
è più allineata.

### Widget

```markdown
<!-- differen-live:barre {"fonte":"Conteggio ai varchi","letto":"2026-11-30","unita":"visite"} -->

| Ingresso | Visite |
| --- | ---: |
| Mulino | 18.400 |
| Ponte | 12.900 |
```

- `fonte` e `letto` (`AAAA-MM-GG` oppure `AAAA-MM-GGTHH:MM`) sono
  **obbligatori**: un dato vivo senza data di lettura non si presenta.
- `lingua` è facoltativa: con `"en"` i numeri della tabella si leggono in formato
  inglese (`18,400`, `1.8`) e la didascalia è in inglese. Le versioni la
  scrivono da sole.
- `unita` è facoltativa. In `barre`, `evidenza` è la voce da far risaltare.
- Stati ammessi in `sinottico` e `tappe`: `in linea`, `fatto`, `in corso`,
  `attenzione`, `critico`, `fermo`, `previsto`; in inglese `on track`, `done`,
  `in progress`, `warning`, `critical`, `stopped`, `planned`. Lo stato si vede sempre con una
  forma e una parola, mai solo con il colore.
- `Andamento` è una serie di numeri separati da spazi: `12 14 13 18`.

### Passi

`<!-- differen-live:passi {} -->` prima di un elenco o di un widget. Le voci non
ancora mostrate sono nascoste, non segrete: chi ispeziona la pagina le trova.

### Tela

La tela si usa **solo se dichiarata**. Serve per mappe, processi e architetture:
dove conta sapere *dove* si è. Una presentazione lineare resta lineare.

```markdown
## Il parco in una mappa

<!-- differen-live:tela {"id":"parco","sfondo":true} -->

(disegno svg: la mappa, leggibile da sola in Hype)

---

## Il mulino

<!-- differen-live:luogo {"tela":"parco","x":8,"y":22,"l":24} -->

Testo della slide, normale.
```

- `x`, `y`: angolo in alto a sinistra; `l`: larghezza. In percento della tela,
  che è 16:9. Il luogo è 16:9 anche lui, quindi è alto `l` percento.
- `sfondo: true` tiene il disegno sotto i luoghi (serve un `viewBox` 16:9);
  altrimenti dal vivo si vedono solo i luoghi e il percorso.
- Dal vivo il titolo sta in alto a sinistra: lasciare libera quella fascia.
- `movimento: "dissolvenza"` toglie i voli a tutti. Chi ha chiesto al proprio
  dispositivo meno movimento vede comunque dissolvenze.
- L'ordine delle slide è il percorso guidato. La regia può aprire la «vista
  d'insieme», entrare in un altro luogo e poi «tornare al filo».

## Che cosa vede chi apre lo stesso file in Hype

| Nel file | In Hype e in `hype export` | In differen live! |
| --- | --- | --- |
| widget | la tabella | il widget, con fonte e data |
| passi | l'elenco intero | una voce alla volta |
| tela | la slide con il disegno | la mappa con i luoghi |
| luogo | una slide normale, in ordine | la stessa slide, raggiunta con lo zoom |
| marchio | i colori e il carattere del front matter | anche logo e piè di pagina |

Il PDF marchiato di differen live! contiene testi, tabelle ed elenco dei luoghi;
i disegni vi compaiono solo con il loro `<title>`.

## Pacchetto marchio

Una cartella con `marchio.json` e i file che cita (loghi, caratteri), senza
sottocartelle. Esempio completo: `examples/marchi/fiumelento/`.

| Campo | Contenuto |
| --- | --- |
| `formato` | `"differen-live/marchio@1"` |
| `id`, `nome` | identificatore (minuscole, cifre, trattini) e nome leggibile |
| `colori` | gli stessi nomi di Hype senza `color_`: `background`, `foreground`, `accent`, `dark_foreground` obbligatori; `green`, `red`, `yellow`, `magenta`, `cyan` |
| `caratteri` | `titoli`, `testo`, `codice`: `famiglia`, `ripieghi`, `licenza`, `file` e `grassetto` facoltativi (woff2, ttf, otf) |
| `loghi` | `file`, `uso` (`chiaro` o `scuro`: il fondo su cui sta), `rispetto` (spazio libero, in altezze del logo), `larghezzaMinima` in percento della slide |
| `posizioneLogo` | come `position` di Hype, oppure `nessuna` |
| `tono` | `indicazioni` per chi scrive, `evitare` (parole vietate), `esclamativi` |
| `layout` | layout ammessi: `copertina`, `testo`, `figura`, `immagine`, `dati`, `codice`, `citazione`, `tela` |
| `limiti` | per slide: `titolo` (caratteri), `parole`, `righe` |
| `piePagina` | `testo`, `numero` |

Il contrasto si controlla al caricamento: almeno 4,5:1 fra testo e fondo (anche
per `dark_foreground`), 3:1 per `accent`. Un pacchetto che non lo rispetta viene
rifiutato.

La presentazione dichiara il marchio nella prima slide con
`<!-- differen-live:marchio {"id":"fiumelento"} -->` e ne ripete colori e
carattere nel front matter, così anche Hype la mostra giusta. Lo fa il comando:

```sh
node copione/src/cli.ts verifica presentazione.md --marchio cartella --correggi
```

I temi di Omarchy si riusano così come sono: con `theme: tokyo-night` e senza
marchio valgono i colori del tema, e ogni `color_*` del front matter vince.

## Cartelle

Il servizio legge `<cartella>/<id>.hype.md` con `images/`, `videos/` e `marchi/`
accanto, oppure la disposizione di Hype: `<cartella>/<id>/presentation.md` con
`images/`, `videos/` e `marchi/` dentro `<id>/`.
