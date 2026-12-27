// «Una storia, molte versioni»: provider finto, nessuna rete.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { leggiNumero } from '../../client/src/viewer/widget.ts';
import { vistaSlide } from '../../client/src/viewer/vista.ts';
import { convertiNumeri } from '../src/etichette.ts';
import { importHype, exportHype } from '../../client/src/hype/hype.ts';
import type { GenerateOptions, LlmProvider } from '../src/provider.ts';
import {
  analizzaPresentazione,
  controllaSlideProposta,
  costruisciPresentazioneVersione,
  direttivaVersioneDi,
  durataConRitocchi,
  linguaDi,
  improntaOriginale,
  minimoRaggiungibileSecondi,
  nomeFileVersione,
  numeriScomparsi,
  proponiVersione,
  scriviVersione,
  statoAggiornamento,
  stimaDurataSecondi,
  SovrascritturaNonConfermataError,
  type RichiestaVersione,
} from '../src/versioni.ts';
import { timeoutPerCompito } from '../src/modelli/gestore.ts';

const MARKDOWN_ORIGINALE = `---
title: "Decisione sul parco"
---

# Apertura

Benvenuti alla presentazione sul parco di Fiumelento.

---

# I numeri del parco

Il parco ha 420 alberi e 3 sentieri, aperto dalle 8 alle 20.

---

# Visite ai varchi

<!-- differen-live:barre {"fonte":"Conteggio ai varchi","letto":"2026-11-30","unita":"visite"} -->

| Ingresso | Visite |
| --- | ---: |
| Mulino | 18.400 |
| Ponte | 12.900 |

---

# La mappa del parco

<!-- differen-live:tela {"id":"parco","sfondo":true} -->

\`\`\`svg
<svg viewBox="0 0 1600 900"><title>Mappa del parco</title><rect width="1600" height="900" fill="#eee"/></svg>
\`\`\`

---

# Il mulino

<!-- differen-live:luogo {"tela":"parco","x":8,"y":22,"l":24} -->

Il mulino storico, costruito nel 1890.

<!-- Nota riservata: non dirlo al pubblico. -->

---

# Conclusione

Grazie per l'attenzione: per informazioni scrivete a info@fiumelento.example.`;

function presentazione() {
  return importHype(MARKDOWN_ORIGINALE, 'fiumelento', 'Decisione sul parco');
}

function richiesta(parz: Partial<RichiestaVersione> = {}): RichiestaVersione {
  return { durataMinuti: 5, pubblico: 'chi decide', lingua: 'it', ...parz };
}

/** Risponde in ordine: una bozza per ogni chiamata (al massimo due stesure). */
class Copione implements LlmProvider {
  readonly name = 'copione-di-prova';
  chiamate: GenerateOptions[] = [];
  etichette: GenerateOptions[] = [];
  traduzioni: Record<string, string> = {};
  private readonly bozze: unknown[];
  constructor(bozze: unknown[]) {
    this.bozze = [...bozze];
  }
  async generate(opts: GenerateOptions): Promise<string> {
    if (opts.system.startsWith('Traduci in')) {
      this.etichette.push(opts);
      const voci = JSON.parse(opts.prompt.split('\n')[1]) as { id: number; testo: string }[];
      return JSON.stringify({ etichette: voci.map((v) => ({ id: v.id, testo: this.traduzioni[v.testo] ?? 'inventata 777' })) });
    }
    this.chiamate.push(opts);
    return JSON.stringify(this.bozze.length > 1 ? this.bozze.shift() : this.bozze[0]);
  }
}

test('analizzaPresentazione: mandatorie, contenuto fisso, note e gruppi tela riconosciuti', () => {
  const analisi = analizzaPresentazione(presentazione());
  assert.equal(analisi.length, 6);
  assert.equal(analisi[0].mandatoria, true); // apertura
  assert.equal(analisi[5].mandatoria, true); // conclusione
  assert.equal(analisi[1].mandatoria, false);
  assert.equal(analisi[2].haContenutoFisso, true, 'slide con la tabella delle visite');
  assert.equal(analisi[3].haContenutoFisso, true, 'slide con lo svg della mappa');
  assert.equal(analisi[3].telaId, 'parco');
  assert.equal(analisi[4].luogoTela, 'parco');
  assert.equal(analisi[4].haNote, true, 'il mulino ha una nota del relatore');
  assert.match(analisi[1].testoModificabile, /420 alberi/);
});

test('senza modello: solo la durata conta, apertura e chiusura sempre tenute, avviso chiaro', async () => {
  const proposta = await proponiVersione({ presentazione: presentazione(), markdownOriginale: MARKDOWN_ORIGINALE, richiesta: richiesta({ durataMinuti: 0.5, pubblico: 'consiglio comunale', lingua: 'en' }) });
  assert.equal(proposta.slide[0].esito, 'tenuta');
  assert.equal(proposta.slide.at(-1)!.esito, 'tenuta');
  assert.ok(proposta.avvisiGenerali.some((a) => /[Nn]essun modello/.test(a) && /pubblico e lingua restano/.test(a)));
  // Senza modello il testo non cambia MAI: nessuna traduzione.
  assert.equal(proposta.slide[0].testoProposto, 'Benvenuti alla presentazione sul parco di Fiumelento.');
});

test('tempo impossibile (sotto apertura+chiusura): segnalato, non un errore nascosto', async () => {
  const analisi = analizzaPresentazione(presentazione());
  const minimo = minimoRaggiungibileSecondi(analisi);
  assert.ok(minimo > 0);
  const proposta = await proponiVersione({ presentazione: presentazione(), markdownOriginale: MARKDOWN_ORIGINALE, richiesta: richiesta({ durataMinuti: 0.01 }) });
  assert.equal(proposta.raggiungibile, false);
  assert.ok(proposta.avvisiGenerali.some((a) => /[Ii]mpossibile/.test(a)));
  assert.equal(proposta.slide.filter((s) => s.esito !== 'tolta').every((s) => s.numero === 1 || s.numero === proposta.slide.length), true);
});

test('con modello: selezione, accorciamento, traduzione; widget/tela/note mai toccati; avvisi sulle etichette', async () => {
  const bozza = {
    slide: [
      { numero: 1, esito: 'tenuta', titolo: 'Welcome', testo: 'Welcome to the presentation about Fiumelento park.', motivo: 'apertura' },
      { numero: 2, esito: 'accorciata', titolo: 'Park numbers', testo: 'The park has 420 trees.', motivo: 'meno dettagli' },
      { numero: 3, esito: 'tenuta', titolo: 'Entry visits', testo: 'See the chart below.', motivo: 'solo introduzione, il widget resta' },
      { numero: 4, esito: 'tenuta', titolo: 'Park map', testo: 'The map of the park.', motivo: 'la tela resta' },
      { numero: 5, esito: 'tenuta', titolo: 'The mill', testo: 'The historic mill, built in 1890.', motivo: 'luogo della tela' },
      { numero: 6, esito: 'tenuta', titolo: 'Conclusion', testo: 'Thank you: write to info@fiumelento.example for information.', motivo: 'chiusura' },
    ],
  };
  const provider = new Copione([bozza]);
  const proposta = await proponiVersione({
    presentazione: presentazione(),
    markdownOriginale: MARKDOWN_ORIGINALE,
    richiesta: richiesta({ durataMinuti: 5, lingua: 'en' }),
    provider,
  });
  assert.equal(provider.chiamate.length, 1, 'una sola stesura quando tutto passa i controlli');
  assert.equal(proposta.slide[1].esito, 'accorciata');
  assert.equal(proposta.slide[1].testoProposto, 'The park has 420 trees.');
  // Traduzioni che inventano un numero: scartate due volte, restano in italiano e si dice.
  assert.equal(provider.etichette.length, 2);
  assert.ok(proposta.slide[2].avvisi.some((a) => /etichette/i.test(a)));
  assert.ok(proposta.slide[3].avvisi.some((a) => /etichette/i.test(a)));
  // Slide con note: avviso che le note non sono tradotte.
  assert.ok(proposta.slide[4].avvisi.some((a) => /note del relatore/.test(a)));

  const finale = costruisciPresentazioneVersione(presentazione(), proposta);
  const markdownFinale = exportHype(finale);
  // Struttura e valori del widget sono dell'originale; i numeri li porta in formato inglese il codice.
  assert.match(markdownFinale, /\| Mulino \| 18,400 \|/);
  assert.doesNotMatch(markdownFinale, /777/);
  assert.match(markdownFinale, /<svg viewBox="0 0 1600 900"><title>Mappa del parco<\/title>/);
  // La nota del relatore resta copiata, invariata (mai tradotta).
  assert.match(markdownFinale, /Nota riservata: non dirlo al pubblico\./);
  // Il testo libero è stato riscritto in inglese.
  assert.match(markdownFinale, /The park has 420 trees\./);
  assert.doesNotMatch(markdownFinale, /420 alberi/);
});

test('numero inventato dopo due stesure: ripiego sul testo originale, segnalato, mai silenzioso', async () => {
  const inventata = { numero: 2, esito: 'tenuta', titolo: 'Numbers', testo: 'The park has 9999 trees.', motivo: 'x' };
  const bozza = (n: unknown) => ({
    slide: [
      { numero: 1, esito: 'tenuta', titolo: 'A', testo: 'a', motivo: 'x' },
      n,
      { numero: 3, esito: 'tenuta', titolo: 'C', testo: 'c', motivo: 'x' },
      { numero: 4, esito: 'tenuta', titolo: 'D', testo: 'd', motivo: 'x' },
      { numero: 5, esito: 'tenuta', titolo: 'E', testo: 'e', motivo: 'x' },
      { numero: 6, esito: 'tenuta', titolo: 'F', testo: 'f', motivo: 'x' },
    ],
  });
  const provider = new Copione([bozza(inventata), bozza(inventata)]);
  const proposta = await proponiVersione({ presentazione: presentazione(), markdownOriginale: MARKDOWN_ORIGINALE, richiesta: richiesta({ lingua: 'en' }), provider });
  assert.equal(provider.chiamate.length, 2, 'due stesure, come dichiarato');
  const slide2 = proposta.slide[1];
  assert.equal(slide2.esito, 'tenuta');
  assert.equal(slide2.testoProposto, 'Il parco ha 420 alberi e 3 sentieri, aperto dalle 8 alle 20.', 'ripiego sul testo originale');
  assert.ok(slide2.avvisi.some((a) => /[Tt]esto originale mantenuto/.test(a)), 'il ripiego è segnalato, mai silenzioso');
  assert.doesNotMatch(JSON.stringify(proposta), /9999/, 'il numero inventato non arriva mai alla proposta finale');
});

test('coerenza tela: se il modello toglie la tela ma tiene un luogo, la tela si ripristina', async () => {
  const bozza = {
    slide: [
      { numero: 1, esito: 'tenuta', titolo: '', testo: '', motivo: 'x' },
      { numero: 2, esito: 'tolta', titolo: '', testo: '', motivo: 'x' },
      { numero: 3, esito: 'tolta', titolo: '', testo: '', motivo: 'x' },
      { numero: 4, esito: 'tolta', titolo: '', testo: '', motivo: 'il modello vuole togliere la tela' },
      { numero: 5, esito: 'tenuta', titolo: 'Il mulino', testo: 'Il mulino storico, costruito nel 1890.', motivo: 'il luogo resta' },
      { numero: 6, esito: 'tenuta', titolo: '', testo: '', motivo: 'x' },
    ],
  };
  const proposta = await proponiVersione({
    presentazione: presentazione(),
    markdownOriginale: MARKDOWN_ORIGINALE,
    richiesta: richiesta({ durataMinuti: 60 }),
    provider: new Copione([bozza]),
  });
  const telaSlide = proposta.slide[3];
  assert.equal(telaSlide.esito, 'tenuta', 'la tela torna, perché un suo luogo resta');
  assert.match(telaSlide.motivo, /coerenza/);
});

test('coerenza tela: id come "__proto__" non rompe la mappa dei gruppi (uso di Map, non un oggetto semplice)', async () => {
  const markdownConId = MARKDOWN_ORIGINALE.replace('"id":"parco"', '"id":"__proto__"').replace('"tela":"parco"', '"tela":"__proto__"');
  const p = importHype(markdownConId, 'fiumelento', 'Decisione sul parco');
  const analisi = analizzaPresentazione(p);
  assert.equal(analisi[3].telaId, '__proto__');
  const bozza = {
    slide: [
      { numero: 1, esito: 'tenuta', titolo: '', testo: '', motivo: 'x' },
      { numero: 2, esito: 'tolta', titolo: '', testo: '', motivo: 'x' },
      { numero: 3, esito: 'tolta', titolo: '', testo: '', motivo: 'x' },
      { numero: 4, esito: 'tolta', titolo: '', testo: '', motivo: 'x' },
      { numero: 5, esito: 'tenuta', titolo: 'Il mulino', testo: 'Il mulino storico, costruito nel 1890.', motivo: 'x' },
      { numero: 6, esito: 'tenuta', titolo: '', testo: '', motivo: 'x' },
    ],
  };
  const proposta = await proponiVersione({ presentazione: p, markdownOriginale: markdownConId, richiesta: richiesta({ durataMinuti: 60 }), provider: new Copione([bozza]) });
  assert.equal(proposta.slide[3].esito, 'tenuta', 'il gruppo con id "__proto__" si tratta come un gruppo normale');
});

test('numeri: il formato delle migliaia può cambiare in inglese, il valore no; un valore diverso è invenzione', () => {
  assert.deepEqual(controllaSlideProposta({ testo: 'Sono 12.000 persone.' }, { testo: 'There are 12,000 people.' }, 'it', 'en'), []);
  assert.deepEqual(
    controllaSlideProposta({ testo: 'Sono 12.000 persone.' }, { testo: 'There are 13,000 people.' }, 'it', 'en'),
    ['numeri che non sono nell\'originale: 13000'],
  );
  assert.deepEqual(numeriScomparsi({ testo: '420 alberi e 3 sentieri' }, { testo: '420 trees' }, 'it', 'en'), ['3']);
});

test('nomeFileVersione: costruito dal codice, sempre confinabile; scriviVersione non sovrascrive senza conferma', () => {
  const nome = nomeFileVersione('fiumelento', richiesta({ durataMinuti: 5, pubblico: 'Consiglio Comunale!', lingua: 'it' }));
  assert.match(nome, /^fiumelento--5min-consiglio-comunale-it\.hype\.md$/);
  const dir = mkdtempSync(join(tmpdir(), 'versioni-'));
  try {
    const p1 = scriviVersione(dir, nome, '# v1', false);
    assert.ok(p1.endsWith(nome));
    assert.throws(() => scriviVersione(dir, nome, '# v2', false), SovrascritturaNonConfermataError);
    const p2 = scriviVersione(dir, nome, '# v2', true);
    assert.equal(p2, p1);
    assert.throws(() => scriviVersione(dir, '../fuori.hype.md', '# x', true));
    assert.throws(() => scriviVersione(dir, 'nome-senza-estensione', '# x', true));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('statoAggiornamento: la versione sa se l\'originale è cambiato dopo', async () => {
  const proposta = await proponiVersione({ presentazione: presentazione(), markdownOriginale: MARKDOWN_ORIGINALE, richiesta: richiesta({ durataMinuti: 60 }) });
  const finale = costruisciPresentazioneVersione(presentazione(), proposta);
  const markdownVersione = exportHype(finale);
  const dati = direttivaVersioneDi(finale);
  assert.equal(dati?.improntaOriginale, improntaOriginale(MARKDOWN_ORIGINALE));

  const statoOk = statoAggiornamento(markdownVersione, MARKDOWN_ORIGINALE);
  assert.equal(statoOk.èVersione, true);
  assert.equal(statoOk.aggiornata, true);

  const originaleCambiato = `${MARKDOWN_ORIGINALE}\n\n---\n\n# Slide aggiunta dopo\n\nNuovo contenuto.`;
  const statoVecchio = statoAggiornamento(markdownVersione, originaleCambiato);
  assert.equal(statoVecchio.aggiornata, false);
  assert.match(statoVecchio.motivo ?? '', /cambiato/);
});

test('un file che non è una versione generata: nessuna direttiva, nessun falso "da aggiornare"', () => {
  const stato = statoAggiornamento(MARKDOWN_ORIGINALE, MARKDOWN_ORIGINALE);
  assert.equal(stato.èVersione, false);
  assert.equal(stato.aggiornata, true);
});

test('difetto evitato (trovato con GPT vero il 27/12): una tabella SENZA direttiva widget resta intatta, mai riassunta dal modello', async () => {
  const markdownConTabellaSemplice = `---
title: "x"
---

# Apertura

Benvenuti.

---

# Quanto costa

| Voce | 2025 | 2026 |
| --- | ---: | ---: |
| Manutenzione | € 62.000 | € 58.500 |
| **Totale** | **€ 157.400** | **€ 149.600** |

---

# Conclusione

Grazie.`;
  const p = importHype(markdownConTabellaSemplice, 'x', 'x');
  const analisi = analizzaPresentazione(p);
  assert.equal(analisi[1].haContenutoFisso, true, 'una tabella senza direttiva conta comunque come contenuto fisso');
  assert.equal(analisi[1].testoModificabile, '', 'la tabella non è testo modificabile: non va data al modello');

  // Anche se il modello (finto, qui) provasse a riassumerla, non avrebbe materiale da riscrivere per quella slide:
  // il codice ricostruisce comunque il blocco originale, byte per byte.
  const bozza = {
    slide: [
      { numero: 1, esito: 'tenuta', titolo: 'Welcome', testo: 'Welcome.', motivo: 'x' },
      { numero: 2, esito: 'tenuta', titolo: 'What it costs', testo: '', motivo: 'x' },
      { numero: 3, esito: 'tenuta', titolo: 'Thanks', testo: 'Thanks.', motivo: 'x' },
    ],
  };
  const proposta = await proponiVersione({ presentazione: p, markdownOriginale: markdownConTabellaSemplice, richiesta: richiesta({ durataMinuti: 60, lingua: 'en' }), provider: new Copione([bozza]) });
  const finale = costruisciPresentazioneVersione(p, proposta);
  const md = exportHype(finale);
  assert.match(md, /\| \*\*Totale\*\* \| \*\*€ 157,400\*\* \| \*\*€ 149,600\*\* \|/, 'la tabella resta, con gli stessi valori in formato inglese');
});

test('stimaDurataSecondi: una regola dichiarata, non un numero a caso; più testo, più secondi', () => {
  const corta = analizzaPresentazione(importHype('---\ntitle: "x"\n---\n\n# T\n\nPoco testo.', 'x', 'x'));
  const lunga = analizzaPresentazione(
    importHype(`---\ntitle: "x"\n---\n\n# T\n\n${'Molto testo ripetuto. '.repeat(60)}`, 'x', 'x'),
  );
  assert.ok(stimaDurataSecondi(lunga) > stimaDurataSecondi(corta));
});

test("timeoutPerCompito: «versioni» (come scrittura/verifica) non eredita il tetto corto di dal-vivo/sala-prova (due stesure vogliono tempo)", () => {
  const base = 120_000;
  assert.equal(timeoutPerCompito('versioni', base), base);
  assert.equal(timeoutPerCompito('scrittura', base), base);
  assert.ok(timeoutPerCompito('dal-vivo', base) < base);
  assert.ok(timeoutPerCompito('sala-prova', base) < base);
  // Se la base è già più stretta del tetto corto, resta la base: niente sorpresa al rialzo.
  assert.equal(timeoutPerCompito('dal-vivo', 1000), 1000);
});

const COMPLETA = `---
title: "Il parco"
---

# Il parco

Benvenuti al parco.

<!-- differen-live:marchio {"id":"prova"} -->

---

## Le priorità

<!-- differen-live:passi {} -->

- Acqua pulita
- Un percorso di 3,5 km

---

## Lo stato

<!-- differen-live:sinottico {"fonte":"registro","letto":"2026-10-05"} -->

| Voce | Valore | Stato | Andamento |
| --- | ---: | --- | --- |
| Visite | 7.350 | in linea | 5100 5600 7350 |
| Livello | 1,8 m | critico | 1,2 1,8 |
| Qualità | 82 su 100 | in linea | 80 82 |

---

## La mappa

<!-- differen-live:tela {"id":"m","sfondo":true} -->

\`\`\`svg
<svg viewBox="0 0 10 10"><title>Mappa</title><text x="1">Acqua &amp; terra</text></svg>
\`\`\`

---

## Il mulino

<!-- differen-live:luogo {"tela":"m","x":8,"y":22,"l":24} -->

Il mulino è aperto.

---

# Domande?`;

const TRADUZIONI = {
  'Il parco': 'The park', 'Acqua pulita': 'Clean water', 'Un percorso di 3,5 km': 'A 3.5 km path', registro: 'register', Voce: 'Item', Valore: 'Value', Stato: 'Status',
  Andamento: 'Trend', Qualità: 'Quality', '82 su 100': '82 out of 100', Visite: 'Visits', Livello: 'Level', Mappa: 'Map', 'Acqua & terra': 'Water & land',
};

function bozzaCompleta(esiti: Record<number, string> = {}) {
  const testi: Record<number, [string, string]> = {
    1: ['The park', 'Welcome to the park.'], 2: ['Priorities', 'Here is what we wanted.'], 3: ['Status', 'Here is where we stand.'],
    4: ['The map', 'Let us explore.'], 5: ['The mill', 'The mill is open.'], 6: ['Questions?', 'Ask away.'],
  };
  return { slide: Object.entries(testi).map(([n, [titolo, testo]]) => ({ numero: Number(n), esito: esiti[Number(n)] ?? 'tenuta', titolo, testo, motivo: 'x' })) };
}

async function proponiCompleta(esiti: Record<number, string> = {}) {
  const p = importHype(COMPLETA, 'parco', 'Il parco');
  const provider = new Copione([bozzaCompleta(esiti)]);
  provider.traduzioni = TRADUZIONI;
  const proposta = await proponiVersione({ presentazione: p, markdownOriginale: COMPLETA, richiesta: richiesta({ durataMinuti: 60, lingua: 'en' }), provider });
  return { p, provider, proposta };
}

test('versione inglese: elenchi, tabelle, disegni e titolo tradotti; numeri e stati convertiti; niente frasi aggiunte', async () => {
  const { p, proposta } = await proponiCompleta();
  const md = exportHype(costruisciPresentazioneVersione(p, proposta));
  assert.match(md, /title: "The park"/);
  assert.match(md, /- Clean water\n- A 3\.5 km path/);
  assert.match(md, /\| Visits \| 7,350 \| on track \| 5100 5600 7350 \|/);
  assert.match(md, /\| Level \| 1\.8 m \| critical \| 1\.2 1\.8 \|/);
  assert.match(md, /\| Quality \| 82 out of 100 \|/);
  assert.match(md, /<title>Map<\/title><text x="1">Water &amp; land<\/text>/);
  assert.doesNotMatch(md, /what we wanted|where we stand|Let us explore|Ask away/, 'dove l\'originale non ha testo non se ne aggiunge');
  assert.ok(proposta.slide.every((s) => !s.avvisi.some((a) => /Etichette/.test(a))));
  // Il widget legge i numeri inglesi e parla inglese.
  const html = importHype(md, 'v', 'v').slides.map((s, i) => vistaSlide(s, i).html).join('');
  assert.match(html, /Source: register · read on 5 October 2026/);
  assert.match(html, /Trend: 1\.2, 1\.8/);
  assert.equal(leggiNumero('7,350', true), 7350);
});

test('slide rimessa a mano: identica all\'originale, tabella una volta sola, durata aggiornata', async () => {
  const { p, proposta } = await proponiCompleta({ 3: 'tolta' });
  const ritocchi = new Map([[3, true]]);
  const finale = costruisciPresentazioneVersione(p, proposta, ritocchi);
  assert.deepEqual(finale.slides[2], p.slides[2]);
  assert.equal(durataConRitocchi(proposta, ritocchi), proposta.durataStimataSecondi + proposta.slide[2].secondiOriginali);
});

test('slide tolte a mano: il marchio resta anche senza l\'apertura, un luogo non resta senza la sua tela', async () => {
  const { p, proposta } = await proponiCompleta();
  const md = exportHype(costruisciPresentazioneVersione(p, proposta, new Map([[1, false], [4, false]])));
  assert.equal(md.match(/differen-live:marchio/g)?.length, 1);
  assert.doesNotMatch(md, /differen-live:luogo/);
  assert.match(md, /The mill is open/);
});

test('un originale inglese si riconosce: verso l\'inglese non si traduce, verso l\'italiano i numeri si convertono', async () => {
  const { p, proposta } = await proponiCompleta();
  const inglese = costruisciPresentazioneVersione(p, proposta);
  assert.equal(linguaDi(p), 'it');
  assert.equal(linguaDi(inglese), 'en');
  const senzaDirettiva = importHype(exportHype(inglese).replace(/<!-- differen-live:versione .*-->/, ''), 'v', 'v');
  assert.equal(linguaDi(senzaDirettiva), 'en');
  assert.equal(convertiNumeri('€ 157,400 and 1.8 m', 'en', 'it'), '€ 157.400 and 1,8 m');
});

test('convertiNumeri: date, orari e versioni non cambiano', () => {
  assert.equal(convertiNumeri('12.03.2026 alle 14:30, 1.234.567,8 e 12.000.', 'it', 'en'), '12.03.2026 alle 14:30, 1,234,567.8 e 12,000.');
});

test('seconda stesura fallita: la prima resta, solo la slide con problemi torna originale', async () => {
  const b = bozzaCompleta();
  b.slide[4].testo = 'The mill has 99 rooms.';
  let giro = 0;
  const provider: LlmProvider = {
    name: 'cade',
    generate: async (o) => {
      if (o.system.startsWith('Traduci in')) throw new Error('giù');
      giro += 1;
      if (giro > 1) throw new Error('giù');
      return JSON.stringify(b);
    },
  };
  const proposta = await proponiVersione({ presentazione: importHype(COMPLETA, 'parco', 'x'), markdownOriginale: COMPLETA, richiesta: richiesta({ durataMinuti: 60, lingua: 'en' }), provider });
  assert.equal(proposta.slide[0].testoProposto, 'Welcome to the park.');
  assert.equal(proposta.slide[4].testoProposto, 'Il mulino è aperto.');
});

test('senza modello il file non dichiara una lingua o un pubblico che non ha', async () => {
  const p = presentazione();
  const proposta = await proponiVersione({ presentazione: p, markdownOriginale: MARKDOWN_ORIGINALE, richiesta: richiesta({ lingua: 'en' }) });
  const dati = direttivaVersioneDi(costruisciPresentazioneVersione(p, proposta))!;
  assert.equal(dati.lingua, 'it');
  assert.equal(dati.pubblico, '');
});
