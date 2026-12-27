import { strict as assert } from 'node:assert';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createEmptyPresentation } from '../../client/src/schema/types.ts';
import type { Presentation, SpeakerNotesBlock, TextBlock } from '../../client/src/schema/types.ts';
import { addHumanMessage, runRound } from '../src/orchestrator.ts';
import { parseBrief } from '../src/context.ts';
import { ensureTranscript, lastAgentGiro, pendingHumanMessages, readTranscript, type ScriptMessage } from '../src/transcript.ts';
import { ExternalCommandProvider, type GenerateOptions, type LlmProvider } from '../src/provider.ts';
import { narrate, MAX_MESSAGE_LENGTH, LlmNarrationError } from '../src/llmText.ts';
import { generateValidatedJson } from '../src/llmJson.ts';
import { cleanTitle, emptyPiano, type Piano } from '../src/piano.ts';
import { withoutOrdinalMarkers } from '../src/roles/verificatore.ts';
import { verifica } from '../src/roles/verificatore.ts';
import { runAutore } from '../src/roles/autore.ts';
import { runClienteDifficile } from '../src/roles/clienteDifficile.ts';
import { runDati } from '../src/roles/dati.ts';
import { runGrafico } from '../src/roles/grafico.ts';
import type { RunContext } from '../src/context.ts';

function newWorkDir(): string {
  return mkdtempSync(join(tmpdir(), 'copione-test-llm-'));
}

/** Provider finto che fallisce sempre, per simulare un comando esterno che
 * non risponde (LLM giù, timeout, errore di rete). */
class FailingProvider implements LlmProvider {
  readonly name = 'failing-test-provider';
  async generate(_opts: GenerateOptions): Promise<string> {
    throw new Error('simulato: il comando esterno non ha risposto');
  }
}

/** Provider finto che risponde sempre con testo molto lungo (per narrate()). */
class LongProvider implements LlmProvider {
  readonly name = 'long-test-provider';
  async generate(_opts: GenerateOptions): Promise<string> {
    return 'x'.repeat(MAX_MESSAGE_LENGTH * 5);
  }
}

/** Provider finto che restituisce sempre testo che NON è JSON valido:
 * serve a dimostrare "un tentativo di retry, poi stop" contando le
 * chiamate davvero fatte. */
class BadJsonProvider implements LlmProvider {
  readonly name = 'bad-json-test-provider';
  calls = 0;
  async generate(_opts: GenerateOptions): Promise<string> {
    this.calls += 1;
    return 'questo non è JSON, è solo una frase.';
  }
}

/** Provider finto che restituisce, per la chiamata di contenuto
 * dell'Autore, un JSON valido secondo lo schema ma con un numero senza
 * fonte dichiarata nelle note: serve a dimostrare che il Verificatore
 * blocca comunque il rinvio, e che la correzione tramite scrub funziona
 * anche su contenuto arrivato da un LLM. */
class UnsourcedNumberContentProvider implements LlmProvider {
  readonly name = 'unsourced-number-test-provider';
  async generate(opts: GenerateOptions): Promise<string> {
    // Riconosce la chiamata di "contenuto" dell'Autore dal prompt (elenca
    // id di slide): restituisce testo con un numero e note SENZA fonte.
    const idMatch = opts.prompt.match(/id "([^"]+)"/);
    const id = idMatch ? idMatch[1] : 'slide-0';
    return JSON.stringify({
      slides: [
        {
          id,
          testo: 'Il mercato vale 999 milioni di euro, fidatevi.',
          note: 'Parlare con calma, senza fretta.',
        },
      ],
    });
  }
}

test(
  'lastAgentGiro ignora un giro interrotto a metà (mai arrivato al Cliente difficile): un messaggio umano in sospeso non va perso al retry',
  () => {
    const transcript: ScriptMessage[] = [
      { autore: 'umano', testo: 'richiesta iniziale', ts: 't0', giro: 0 },
      { autore: 'regista', testo: 'scaletta', ts: 't1', giro: 1 },
      { autore: 'autore', testo: 'testi', ts: 't2', giro: 1 },
      { autore: 'grafico', testo: 'layout', ts: 't3', giro: 1 },
      { autore: 'dati', testo: 'dati', ts: 't4', giro: 1 },
      { autore: 'verificatore', testo: 'ok', ts: 't5', giro: 1 },
      { autore: 'cliente-difficile', testo: 'domande', ts: 't6', giro: 1 }, // giro 1 COMPLETO
      { autore: 'umano', testo: 'cambia pubblico', ts: 't7', giro: 1 }, // in sospeso per il giro 2
      { autore: 'regista', testo: 'nuova scaletta', ts: 't8', giro: 2 },
      { autore: 'autore', testo: '[ERRORE LLM] fallito', ts: 't9', giro: 2 }, // giro 2 FALLITO a metà
    ];
    assert.equal(lastAgentGiro(transcript), 1, 'il giro 2, fallito a metà, non deve contare come completato');
    const pending = pendingHumanMessages(transcript, lastAgentGiro(transcript));
    assert.equal(pending.length, 1, 'il messaggio umano per il giro 2 deve restare in sospeso, non perso');
    assert.equal(pending[0].testo, 'cambia pubblico');
  },
);

/** Provider finto che, per la chiamata di contenuto dell'Autore, ripete il
 * titolo come prima riga del testo (bug osservato davvero con Sonnet). */
class TitoloRipetutoProvider implements LlmProvider {
  readonly name = 'titolo-ripetuto-test-provider';
  async generate(opts: GenerateOptions): Promise<string> {
    const idMatch = opts.prompt.match(/id "([^"]+)"/);
    const id = idMatch ? idMatch[1] : 'slide-0';
    return JSON.stringify({
      slides: [{ id, testo: 'Titolo di prova\nContenuto vero della slide.', note: 'Nota qualsiasi.' }],
    });
  }
}

/** Provider finto che scrive un elenco con pallini letterali "•"/"·"/"*". */
class ElencoConPalliniProvider implements LlmProvider {
  readonly name = 'elenco-pallini-test-provider';
  async generate(opts: GenerateOptions): Promise<string> {
    const idMatch = opts.prompt.match(/id "([^"]+)"/);
    const id = idMatch ? idMatch[1] : 'slide-0';
    return JSON.stringify({
      slides: [{ id, testo: 'Punti chiave:\n• primo punto\n· secondo punto\n* terzo punto', note: 'Nota.' }],
    });
  }
}

/** Provider finto che scrive un numero preso dalla richiesta/da un
 * messaggio umano (fonte valida, non va tolto). La chiamata reale
 * dell'Autore chiede il contenuto di PIÙ slide in un colpo solo: qui si
 * leggono TUTTI gli id dal prompt (match globale), non solo il primo. */
class NumeroDaFontiTestualiProvider implements LlmProvider {
  readonly name = 'numero-fonti-testuali-test-provider';
  async generate(opts: GenerateOptions): Promise<string> {
    const ids = Array.from(opts.prompt.matchAll(/id "([^"]+)"/g)).map((m) => m[1]);
    const testi: Record<string, string> = {
      'slide-0': 'La presentazione dura 8 minuti.',
      'slide-1': 'Alla fine accorciamo a 6 slide.',
    };
    const slides = (ids.length > 0 ? ids : ['slide-0']).map((id) => ({
      id,
      testo: testi[id] ?? 'Contenuto qualsiasi, senza numeri.',
      note: 'Tono diretto.',
    }));
    return JSON.stringify({ slides });
  }
}

/** Provider finto che mette una critica DENTRO la domanda invece che nel
 * campo separato "attenzione" (comportamento sbagliato da correggere). */
class DomandaConCriticaProvider implements LlmProvider {
  readonly name = 'domanda-critica-test-provider';
  async generate(): Promise<string> {
    return JSON.stringify({
      domande: [
        {
          domanda: 'Quanto costa davvero aderire?',
          risposta: "Il costo dipende dal progetto, le slide non danno una cifra.",
          attenzione: 'Le slide non dicono mai una cifra precisa: troppo vago.',
        },
        {
          domanda: 'Chi decide in assemblea?',
          risposta: "Decide l'assemblea condominiale, come dicono le note.",
          attenzione: null,
        },
        {
          domanda: 'Perché scegliere voi e non un concorrente?',
          risposta: 'Le slide non confrontano con la concorrenza: va verificato.',
          attenzione: 'Manca un confronto con la concorrenza nelle slide.',
        },
      ],
    });
  }
}

test("Autore: se la prima riga del testo ripete il titolo della slide, viene tolta deterministicamente", async () => {
  const titleBlock = { id: 't', type: 'title' as const, text: 'Titolo di prova', level: 1 as const };
  const presentation: Presentation = {
    ...createEmptyPresentation('titolo-rip-01', 'Titolo di prova'),
    slides: [{ id: 'slide-0', blocks: [titleBlock] }],
  };
  const ctx: RunContext = {
    brief: { testo: 'prova', temaMinuti: undefined },
    presentation,
    transcript: [],
    pendingHuman: [],
    giro: 1,
    issuesAperte: [],
    provider: new TitoloRipetutoProvider(),
    piano: { title: 'Titolo di prova', slides: [{ id: 'slide-0', titolo: 'Titolo di prova', scopo: 'test', minuti: 1 }] },
  };
  const result = await runAutore(ctx);
  const text = result.presentation.slides[0].blocks.find((b) => b.type === 'text') as TextBlock;
  assert.ok(
    !text.markdown.toLowerCase().startsWith('titolo di prova'),
    `il testo non deve ripetere il titolo come prima riga: ${JSON.stringify(text.markdown)}`,
  );
  assert.ok(text.markdown.includes('Contenuto vero della slide.'));
});

test('Autore: i punti elenco scritti con "•"/"·"/"*" diventano "- " (markdown vero per Hype)', async () => {
  const titleBlock = { id: 't', type: 'title' as const, text: 'Punti chiave', level: 1 as const };
  const presentation: Presentation = {
    ...createEmptyPresentation('elenco-01', 'Punti chiave'),
    slides: [{ id: 'slide-0', blocks: [titleBlock] }],
  };
  const ctx: RunContext = {
    brief: { testo: 'prova', temaMinuti: undefined },
    presentation,
    transcript: [],
    pendingHuman: [],
    giro: 1,
    issuesAperte: [],
    provider: new ElencoConPalliniProvider(),
    piano: { title: 'Punti chiave', slides: [{ id: 'slide-0', titolo: 'Punti chiave', scopo: 'test', minuti: 1 }] },
  };
  const result = await runAutore(ctx);
  const text = result.presentation.slides[0].blocks.find((b) => b.type === 'text') as TextBlock;
  assert.ok(!/[•·*]/.test(text.markdown), `non devono restare simboli di elenco letterali: ${JSON.stringify(text.markdown)}`);
  assert.ok(text.markdown.includes('- primo punto'));
  assert.ok(text.markdown.includes('- secondo punto'));
  assert.ok(text.markdown.includes('- terzo punto'));
});

test(
  'un numero che compare testualmente nella richiesta o in un messaggio umano è una fonte valida ("Fonte: richiesta."/"Fonte: messaggio umano."), il Verificatore lo accetta',
  async () => {
    const slide0Title = { id: 't0', type: 'title' as const, text: 'Apertura', level: 1 as const };
    const slide1Title = { id: 't1', type: 'title' as const, text: 'Chiusura', level: 2 as const };
    const presentation: Presentation = {
      ...createEmptyPresentation('fonti-testuali-01', 'Prova fonti testuali'),
      slides: [
        { id: 'slide-0', blocks: [slide0Title] },
        { id: 'slide-1', blocks: [slide1Title] },
      ],
    };
    const richiesta = 'Presentazione di 8 minuti su un tema qualsiasi.';
    const messaggioUmano = 'Va bene, ma accorcia a 6 slide.';
    const ctx: RunContext = {
      brief: { testo: richiesta, temaMinuti: 8 },
      presentation,
      transcript: [
        { autore: 'umano', testo: richiesta, ts: 't0', giro: 0 },
        { autore: 'umano', testo: messaggioUmano, ts: 't1', giro: 1 },
      ],
      pendingHuman: [],
      giro: 2,
      issuesAperte: [],
      provider: new NumeroDaFontiTestualiProvider(),
      piano: {
        title: 'Prova fonti testuali',
        slides: [
          { id: 'slide-0', titolo: 'Apertura', scopo: 'test', minuti: 1 },
          { id: 'slide-1', titolo: 'Chiusura', scopo: 'test', minuti: 1 },
        ],
      },
    };

    const result = await runAutore(ctx);
    const text0 = result.presentation.slides[0].blocks.find((b) => b.type === 'text') as TextBlock;
    const text1 = result.presentation.slides[1].blocks.find((b) => b.type === 'text') as TextBlock;
    assert.ok(text0.markdown.includes('8'), 'il numero dalla richiesta deve restare, non diventare "[dato da fornire]"');
    assert.ok(text1.markdown.includes('6'), 'il numero dal messaggio umano deve restare');

    const notes0 = result.presentation.slides[0].blocks.filter((b) => b.type === 'speaker-notes') as SpeakerNotesBlock[];
    const notes1 = result.presentation.slides[1].blocks.filter((b) => b.type === 'speaker-notes') as SpeakerNotesBlock[];
    assert.ok(notes0.some((n) => /fonte\s*:\s*richiesta/i.test(n.markdown)), 'deve comparire "Fonte: richiesta."');
    assert.ok(notes1.some((n) => /fonte\s*:\s*messaggio umano/i.test(n.markdown)), 'deve comparire "Fonte: messaggio umano."');

    const fontiTestuali = { richiesta, messaggiUmani: [richiesta, messaggioUmano] };
    const check = verifica(result.presentation, undefined, fontiTestuali);
    assert.equal(check.ok, true, `il Verificatore deve accettare numeri coperti dalla richiesta/messaggio umano: ${check.issues.join('; ')}`);
  },
);

test(
  'Cliente difficile: la domanda resta SOLO la domanda; un\'eventuale critica va nel campo separato "attenzione" -> nota "Attenzione: ..."',
  async () => {
    const presentation: Presentation = {
      ...createEmptyPresentation('cd-pulita-01', 'Prova cliente difficile'),
      slides: [0, 1, 2, 3].map((i) => ({
        id: `slide-${i}`,
        blocks: [
          { id: `t${i}`, type: 'title' as const, text: `Slide ${i}`, level: (i === 0 ? 1 : 2) as 1 | 2 },
          { id: `x${i}`, type: 'text' as const, markdown: 'Contenuto qualsiasi, senza numeri.' },
        ],
      })),
    };
    const ctx: RunContext = {
      brief: { testo: 'prova', temaMinuti: undefined },
      presentation,
      transcript: [],
      pendingHuman: [],
      giro: 1,
      issuesAperte: [],
      provider: new DomandaConCriticaProvider(),
      piano: emptyPiano(),
    };
    const result = await runClienteDifficile(ctx);
    const noteDomande = result.presentation.slides.flatMap((s) =>
      s.blocks.filter((b) => b.type === 'speaker-notes' && b.markdown.includes('Domanda difficile')),
    ) as SpeakerNotesBlock[];
    assert.ok(noteDomande.length > 0, 'devono esserci note con le domande scomode');
    for (const n of noteDomande) {
      const domandaParte = n.markdown.split(' / ')[0];
      assert.ok(
        !/troppo vago|mai una cifra|confronto con la concorrenza/i.test(domandaParte),
        `la domanda non deve contenere la critica del Cliente difficile: ${domandaParte}`,
      );
    }
    assert.ok(
      noteDomande.some((n) => n.markdown.includes('Attenzione:')),
      'almeno una nota deve avere la critica separata come "Attenzione: ..."',
    );
  },
);

test('ExternalCommandProvider: un comando esterno che fallisce produce un errore leggibile', async () => {
  const provider = new ExternalCommandProvider('/bin/false', 5000);
  await assert.rejects(
    () => provider.generate({ system: 'sistema', prompt: 'prompt' }),
    (err: unknown) => err instanceof Error && /ExternalCommandProvider ".*\/bin\/false" fallito/.test(err.message),
  );
});

test('ExternalCommandProvider: un comando inesistente produce un errore leggibile (non un crash muto)', async () => {
  const provider = new ExternalCommandProvider('/percorso/che/non/esiste/llm.sh', 5000);
  await assert.rejects(() => provider.generate({ system: 's', prompt: 'p' }), /fallito/);
});

test('narrate: un provider che fallisce solleva LlmNarrationError con il motivo', async () => {
  await assert.rejects(
    () =>
      narrate({
        provider: new FailingProvider(),
        system: 'sistema',
        summary: 'riassunto deterministico',
        giro: 1,
      }),
    (err: unknown) =>
      err instanceof LlmNarrationError && err.message.includes('simulato: il comando esterno non ha risposto'),
  );
});

test('narrate: un output troppo lungo viene troncato entro il limite previsto', async () => {
  const text = await narrate({
    provider: new LongProvider(),
    system: 'sistema',
    summary: 'riassunto breve',
    giro: 1,
  });
  assert.ok(text.length <= MAX_MESSAGE_LENGTH, `lunghezza ${text.length} oltre il limite ${MAX_MESSAGE_LENGTH}`);
  assert.ok(text.endsWith('…'), 'il testo troncato deve finire con il segno di troncamento');
});

test('generateValidatedJson: un JSON non valido fa un solo nuovo tentativo, poi si ferma (exit leggibile)', async () => {
  const provider = new BadJsonProvider();
  await assert.rejects(
    () =>
      generateValidatedJson({
        provider,
        system: 'sistema',
        prompt: 'rispondi con JSON',
        validate: () => ({ ok: false, error: 'mai valido in questo test' }),
      }),
    (err: unknown) => err instanceof LlmNarrationError && /JSON non valido dopo 2 tentativi/.test(err.message),
  );
  // Un tentativo iniziale + un solo retry = esattamente 2 chiamate, non di
  // più: non deve ritentare all'infinito.
  assert.equal(provider.calls, 2);
});

test("un giro con un ruolo il cui provider fallisce si ferma, lascia un errore leggibile nel copione e non produce una presentazione aggiornata", async () => {
  const dir = newWorkDir();
  const transcriptPath = join(dir, 'copione.jsonl');
  ensureTranscript(transcriptPath);
  const richiesta = 'Presentazione di prova, 9 minuti, tema test di errore.';
  addHumanMessage(transcriptPath, richiesta);
  const brief = parseBrief(richiesta);
  const presentation = createEmptyPresentation('err-01', 'Prova errore LLM');

  await assert.rejects(
    () => runRound(transcriptPath, presentation, emptyPiano(), brief, new FailingProvider()),
    /Giro 1 interrotto: il ruolo "regista" ha fallito/,
  );

  // L'errore è leggibile nel copione, attribuito al ruolo che ha fallito.
  const transcript = readTranscript(transcriptPath);
  const erroreRegista = transcript.find((m) => m.autore === 'regista' && m.giro === 1);
  assert.ok(erroreRegista, 'deve esserci un messaggio del regista anche in caso di errore');
  assert.ok(erroreRegista!.testo.includes('[ERRORE LLM]'));
  assert.ok(erroreRegista!.testo.includes('simulato: il comando esterno non ha risposto'));

  // Nessun ruolo successivo (autore, grafico, ...) ha scritto nulla: il
  // giro si è fermato subito al primo fallimento, non ha proseguito a metà.
  assert.equal(transcript.filter((m) => m.giro === 1).length, 1);
});

test('cleanTitle: toglie la punteggiatura pendente e taglia a 70 caratteri', () => {
  assert.equal(cleanTitle('Un titolo con virgola,'), 'Un titolo con virgola');
  assert.equal(cleanTitle('Un titolo con punto.'), 'Un titolo con punto');
  assert.equal(cleanTitle('  spazi attorno  '), 'spazi attorno');
  const lungo = 'x'.repeat(100);
  assert.equal(cleanTitle(lungo).length, 70);
  assert.equal(cleanTitle(''), 'Presentazione');
  assert.equal(cleanTitle(undefined), 'Presentazione');
});

test('il Verificatore NON considera "numero" il puntatore di un elenco ("1. ", "2) "): un elenco numerato non deve mai bloccarsi in un rinvio senza uscita', () => {
  const text: TextBlock = {
    id: 't1',
    type: 'text',
    markdown: 'Come iniziare:\n1. Analisi dei consumi\n2. Ricerca dei partner\n3. Studio di fattibilità',
  };
  const notes: SpeakerNotesBlock = { id: 'n1', type: 'speaker-notes', markdown: 'Note senza fonte.' };
  const presentation: Presentation = {
    ...createEmptyPresentation('elenco-01', 'Prova elenco numerato'),
    slides: [{ id: 'slide-0', blocks: [text, notes] }],
  };
  const check = verifica(presentation, undefined);
  assert.equal(check.ok, true, `un elenco numerato non deve far scattare "numero senza fonte": ${check.issues.join('; ')}`);

  // La funzione condivisa toglie solo l'ordinale, non altri numeri nella
  // stessa riga.
  assert.equal(withoutOrdinalMarkers('1. Un dato vero: 42%'), ' Un dato vero: 42%');
});

test('il Verificatore blocca un titolo sporco (virgola finale o troppo lungo)', () => {
  const base = createEmptyPresentation('titolo-01', 'Titolo pulito');
  const sporco: Presentation = { ...base, title: 'Un titolo che finisce con una virgola,' };
  const check = verifica(sporco, undefined);
  assert.equal(check.ok, false);
  assert.ok(check.issues.some((i) => i.includes('titolo') && i.includes('punteggiatura')));

  const troppoLungo: Presentation = { ...base, title: 'x'.repeat(80) };
  const check2 = verifica(troppoLungo, undefined);
  assert.equal(check2.ok, false);
  assert.ok(check2.issues.some((i) => i.includes('titolo') && i.includes('70 caratteri')));
});

test(
  'un numero senza fonte scritto dall\'Autore (anche con contenuto arrivato da un LLM) causa un rinvio del Verificatore, e la correzione toglie il numero SENZA inventare una fonte',
  async () => {
    const titleBlock = { id: 't', type: 'title' as const, text: 'Prova anti-numero', level: 1 as const };
    const basePresentation: Presentation = {
      ...createEmptyPresentation('numero-01', 'Prova anti-numero'),
      slides: [{ id: 'slide-0', blocks: [titleBlock] }],
    };
    const piano: Piano = { title: 'Prova anti-numero', slides: [{ id: 'slide-0', titolo: 'Prova anti-numero', scopo: 'test', minuti: 2 }] };

    const ctx: RunContext = {
      brief: { testo: 'prova', temaMinuti: undefined },
      presentation: basePresentation,
      transcript: [],
      pendingHuman: [],
      giro: 1,
      issuesAperte: [],
      provider: new UnsourcedNumberContentProvider(),
      piano,
    };

    // Primo passaggio: l'Autore scrive il contenuto (dal provider), che
    // contiene un numero senza fonte dichiarata.
    const primoGiro = await runAutore(ctx);
    const slide0 = primoGiro.presentation.slides[0];
    const text = slide0.blocks.find((b) => b.type === 'text') as TextBlock;
    assert.ok(text.markdown.includes('999'), 'il contenuto generato deve essere arrivato davvero dal provider');

    const check1 = verifica(primoGiro.presentation, undefined);
    assert.equal(check1.ok, false, 'il Verificatore deve bloccare un numero senza fonte, anche se scritto da un LLM');
    const issue = check1.issues.find((i) => i.includes('slide-0') && i.includes('fonte'));
    assert.ok(issue);

    // Rinvio: l'Autore corregge SOLO togliendo il numero (scrub), senza
    // inventare una fonte finta.
    const ctxRinvio: RunContext = { ...ctx, presentation: primoGiro.presentation, issuesAperte: [issue!] };
    const secondoGiro = await runAutore(ctxRinvio);
    const slide0corretta = secondoGiro.presentation.slides[0];
    const textCorretto = slide0corretta.blocks.find((b) => b.type === 'text') as TextBlock;
    assert.ok(!/999/.test(textCorretto.markdown), 'il numero senza fonte deve essere tolto');
    assert.ok(textCorretto.markdown.includes('[dato da fornire]'), 'il numero tolto diventa "[dato da fornire]"');

    const notes = slide0corretta.blocks.filter((b) => b.type === 'speaker-notes') as SpeakerNotesBlock[];
    assert.ok(
      !notes.some((n) => /fonte\s*:/i.test(n.markdown)),
      'la correzione NON deve inventare una riga "Fonte: ..." finta',
    );

    const check2 = verifica(secondoGiro.presentation, undefined);
    assert.equal(check2.ok, true, `dopo la correzione la verifica deve passare: ${check2.issues.join('; ')}`);
  },
);

test('Dati e Grafico non aggiungono blocchi (niente "n/d", niente segnaposto immagine) se la richiesta non dichiara una fonte o un file', async () => {
  const base = createEmptyPresentation('pulita-01', 'Slide pulite');
  const textConDato: TextBlock = { id: 't1', type: 'text', markdown: 'Qui parliamo di un dato interessante per il pubblico.' };
  const presentation: Presentation = {
    ...base,
    slides: [
      { id: 'slide-0', blocks: [{ id: 'tt', type: 'title', text: 'Apertura', level: 1 }] },
      { id: 'slide-1', blocks: [{ id: 'tt2', type: 'title', text: 'Un punto', level: 2 }, textConDato] },
      { id: 'slide-2', blocks: [{ id: 'tt3', type: 'title', text: 'Chiusura', level: 2 }] },
    ],
  };
  const piano = emptyPiano();
  const ctx: RunContext = {
    brief: { testo: 'Presentazione generica, nessun dato o file dichiarato.', temaMinuti: undefined },
    presentation,
    transcript: [],
    pendingHuman: [],
    giro: 1,
    issuesAperte: [],
    provider: new (class implements LlmProvider {
      readonly name = 'fake-deterministic';
      async generate(): Promise<string> {
        return '';
      }
    })(),
    piano,
  };

  const datiResult = await runDati(ctx);
  assert.ok(
    !datiResult.presentation.slides.some((s) => s.blocks.some((b) => b.type === 'live-data')),
    'senza fonte dichiarata non deve comparire nessun blocco dato vivo',
  );

  const graficoResult = await runGrafico({ ...ctx, presentation: datiResult.presentation });
  assert.ok(
    !graficoResult.presentation.slides.some((s) => s.blocks.some((b) => b.type === 'media')),
    'senza un file dichiarato non deve comparire nessun segnaposto immagine',
  );
});

test('Dati aggiunge un blocco dato vivo SOLO quando la richiesta dichiara una fonte esplicita', async () => {
  const base = createEmptyPresentation('con-fonte-01', 'Slide con fonte');
  const textConDato: TextBlock = { id: 't1', type: 'text', markdown: 'Qui parliamo di un dato interessante.' };
  const presentation: Presentation = {
    ...base,
    slides: [{ id: 'slide-0', blocks: [{ id: 'tt', type: 'title', text: 'Un punto', level: 1 }, textConDato] }],
  };
  const ctx: RunContext = {
    brief: { testo: 'Presentazione con un dato. Fonte: ISTAT, rapporto 2026.', temaMinuti: undefined },
    presentation,
    transcript: [],
    pendingHuman: [],
    giro: 1,
    issuesAperte: [],
    provider: new (class implements LlmProvider {
      readonly name = 'fake-deterministic';
      async generate(): Promise<string> {
        return '';
      }
    })(),
    piano: emptyPiano(),
  };

  const result = await runDati(ctx);
  const liveData = result.presentation.slides[0].blocks.find((b) => b.type === 'live-data');
  assert.ok(liveData, 'con una fonte dichiarata il blocco dato vivo deve comparire');
  if (liveData && liveData.type === 'live-data') {
    assert.ok(liveData.source.toLowerCase().includes('istat'));
  }
});
