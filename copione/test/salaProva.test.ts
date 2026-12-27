// Sala di prova: decisione di interrompere, reazione alla risposta e
// resoconto finale. Provider finti, nessuna rete.

import { strict as assert } from 'node:assert';
import test from 'node:test';

import type { GenerateOptions, LlmProvider } from '../src/provider.ts';
import {
  NOME_PERSONA,
  decidiInterruzione,
  generaRapportoMarkdown,
  reagisciARisposta,
  reazioneDiRiserva,
  type MaterialePubblico,
  type VoceRegistro,
} from '../src/salaProva.ts';

const MATERIALE: MaterialePubblico = {
  titolo: 'Prova',
  slide: [
    { numero: 1, titolo: 'Apertura', testo: "Benvenuti alla presentazione di prova." },
    { numero: 2, titolo: 'I numeri', testo: 'Il progetto costa 1200 euro e dura 3 mesi.' },
    { numero: 3, titolo: 'Chiusura', testo: "Grazie per l'attenzione." },
  ],
};

class FnProvider implements LlmProvider {
  readonly name = 'fn-test-provider';
  chiamate: GenerateOptions[] = [];
  private readonly fn: (opts: GenerateOptions, numeroChiamata: number) => string;
  constructor(fn: (opts: GenerateOptions, numeroChiamata: number) => string) {
    this.fn = fn;
  }
  async generate(opts: GenerateOptions): Promise<string> {
    this.chiamate.push(opts);
    return this.fn(opts, this.chiamate.length);
  }
}

class FailingProvider implements LlmProvider {
  readonly name = 'failing-test-provider';
  async generate(): Promise<string> {
    throw new Error('simulato: nessuna risposta dal comando esterno');
  }
}

function eInterruzione(opts: GenerateOptions): boolean {
  return opts.system.startsWith('Sei il pubblico di una sala di prova');
}

test('decidiInterruzione: "interrompe": false produce silenzio con una sola chiamata', async () => {
  const p = new FnProvider(() => JSON.stringify({ interrompe: false }));
  const esito = await decidiInterruzione({ slideCorrente: 2, materiale: MATERIALE, provider: p });
  assert.equal(esito, null);
  assert.equal(p.chiamate.length, 1);
});

test('decidiInterruzione: una citazione valida produce un\'interruzione con i campi del ruolo giusto', async () => {
  const p = new FnProvider(() =>
    JSON.stringify({
      interrompe: true,
      persona: 'scettico',
      slide: 2,
      punto: 'Il progetto costa 1200 euro e dura 3 mesi.',
      domanda: 'Chi paga se slitta oltre i 3 mesi?',
      modifica: 'Aggiungere chi copre un eventuale ritardo.',
    }),
  );
  const esito = await decidiInterruzione({ slideCorrente: 2, materiale: MATERIALE, provider: p });
  assert.ok(esito);
  assert.equal(esito!.persona, 'scettico');
  assert.equal(esito!.slide, 2);
  assert.equal(esito!.domanda, 'Chi paga se slitta oltre i 3 mesi?');
  assert.equal(p.chiamate.length, 1);
});

test('decidiInterruzione: una citazione introvabile nel materiale si scarta (silenzio), non è un errore; al massimo due tentativi', async () => {
  const p = new FnProvider(() =>
    JSON.stringify({
      interrompe: true,
      persona: 'tecnico',
      slide: 2,
      punto: 'Questa frase non è scritta da nessuna parte nelle slide mostrate.',
      domanda: 'Come fate a dirlo?',
      modifica: 'Aggiungere una fonte.',
    }),
  );
  const esito = await decidiInterruzione({ slideCorrente: 2, materiale: MATERIALE, provider: p });
  assert.equal(esito, null, 'una citazione inventata deve risolversi in silenzio, non in un\'interruzione');
  assert.equal(p.chiamate.length, 2, 'due stesure, come preparaSlideDaDomanda');
});

test('decidiInterruzione: cita una slide non ancora mostrata -> scartata (silenzio)', async () => {
  const p = new FnProvider(() =>
    JSON.stringify({
      interrompe: true,
      persona: 'chi-firma',
      slide: 3, // la slide corrente è la 2: la 3 non è ancora stata mostrata
      punto: "Grazie per l'attenzione.",
      domanda: 'Perché chiudere così?',
      modifica: 'Aggiungere i prossimi passi.',
    }),
  );
  const esito = await decidiInterruzione({ slideCorrente: 2, materiale: MATERIALE, provider: p });
  assert.equal(esito, null);
});

test('decidiInterruzione: un numero nella domanda che non è nel materiale si scarta (silenzio), mai inventato', async () => {
  const p = new FnProvider(() =>
    JSON.stringify({
      interrompe: true,
      persona: 'scettico',
      slide: 2,
      punto: 'Il progetto costa 1200 euro e dura 3 mesi.',
      domanda: 'Ma non erano 9999 euro il mese scorso?',
      modifica: 'Chiarire la cifra esatta.',
    }),
  );
  const esito = await decidiInterruzione({ slideCorrente: 2, materiale: MATERIALE, provider: p });
  assert.equal(esito, null, 'un numero inventato (9999) non deve mai comparire in un\'osservazione');
});

test('decidiInterruzione: un numero detto a voce (non scritto nelle slide) è una fonte valida', async () => {
  const p = new FnProvider(() =>
    JSON.stringify({
      interrompe: true,
      persona: 'tecnico',
      slide: 1,
      punto: 'Benvenuti alla presentazione di prova.',
      domanda: 'Perché proprio 42 partecipanti attesi?',
      modifica: 'Spiegare come si arriva a quella stima.',
    }),
  );
  const esito = await decidiInterruzione({
    slideCorrente: 1,
    materiale: MATERIALE,
    narrazione: 'Ci aspettiamo 42 partecipanti alla serata.',
    provider: p,
  });
  assert.ok(esito, 'un numero detto a voce deve restare, non essere scartato come inventato');
  assert.equal(esito!.domanda.includes('42'), true);
});

test('decidiInterruzione: un errore del provider (rete, tempo scaduto) propaga come errore vero, non come silenzio', async () => {
  await assert.rejects(
    () => decidiInterruzione({ slideCorrente: 1, materiale: MATERIALE, provider: new FailingProvider() }),
    /generazione JSON fallita/,
  );
});

test('decidiInterruzione: un JSON mai valido propaga un errore leggibile dopo i tentativi previsti', async () => {
  const p = new FnProvider(() => 'questo non è JSON.');
  await assert.rejects(() => decidiInterruzione({ slideCorrente: 1, materiale: MATERIALE, provider: p }), /JSON non valido/);
});

test('decidiInterruzione: al pubblico non arriva mai una slide oltre quella corrente (il materiale passato è già filtrato)', async () => {
  let vistoProibito = false;
  const p = new FnProvider((opts) => {
    if (eInterruzione(opts) && opts.prompt.includes("Grazie per l'attenzione")) vistoProibito = true;
    return JSON.stringify({ interrompe: false });
  });
  await decidiInterruzione({ slideCorrente: 1, materiale: MATERIALE, provider: p });
  assert.equal(vistoProibito, false, 'la slide 3 (non ancora mostrata, slideCorrente=1) non deve mai comparire nel prompt');
});

test('reagisciARisposta: reazione valida, breve e coerente con quanto detto', async () => {
  const p = new FnProvider(() => JSON.stringify({ reazione: 'Ok, risposta chiara: il dubbio sui 3 mesi è sciolto.' }));
  const reazione = await reagisciARisposta({
    interruzione: { slide: 2, persona: 'scettico', punto: 'dura 3 mesi', domanda: 'Chi paga se slitta?', modifica: 'spiegare meglio' },
    materiale: MATERIALE,
    risposta: 'Se slitta copriamo noi i primi 15 giorni extra.',
    provider: p,
  });
  assert.equal(reazione, 'Ok, risposta chiara: il dubbio sui 3 mesi è sciolto.');
});

test('reagisciARisposta: il provider fallisce -> reazione di riserva, MAI un errore che blocca la prova', async () => {
  const reazione = await reagisciARisposta({
    interruzione: { slide: 1, persona: 'tecnico', punto: 'Benvenuti alla presentazione di prova.', domanda: 'd', modifica: 'm' },
    materiale: MATERIALE,
    risposta: 'una risposta qualsiasi',
    provider: new FailingProvider(),
  });
  assert.equal(reazione, reazioneDiRiserva('tecnico'));
});

test('reagisciARisposta: un numero inventato nella reazione (non nel materiale, non detto, non risposto) -> reazione di riserva', async () => {
  const p = new FnProvider(() => JSON.stringify({ reazione: 'Peccato, pensavo foste a 3000 euro.' }));
  const reazione = await reagisciARisposta({
    interruzione: { slide: 2, persona: 'scettico', punto: 'costa 1200 euro', domanda: 'd', modifica: 'm' },
    materiale: MATERIALE,
    risposta: 'confermo il costo indicato',
    provider: p,
  });
  assert.equal(reazione, reazioneDiRiserva('scettico'), 'il numero 3000 non è né nel materiale né nella risposta: va scartato');
});

test('reagisciARisposta: un numero detto nella risposta del relatore è una fonte valida', async () => {
  const p = new FnProvider(() => JSON.stringify({ reazione: 'Bene, 15 giorni di margine bastano.' }));
  const reazione = await reagisciARisposta({
    interruzione: { slide: 2, persona: 'scettico', punto: 'costa 1200 euro', domanda: 'd', modifica: 'm' },
    materiale: MATERIALE,
    risposta: 'Copriamo noi fino a 15 giorni di ritardo.',
    provider: p,
  });
  assert.equal(reazione, 'Bene, 15 giorni di margine bastano.');
});

test('generaRapportoMarkdown: senza interruzioni lo dice chiaramente', () => {
  const md = generaRapportoMarkdown('La mia presentazione', [], false);
  assert.match(md, /Resoconto della sala di prova/);
  assert.match(md, /La mia presentazione/);
  assert.match(md, /prova ancora in corso/);
  assert.match(md, /Nessuna interruzione registrata/);
});

test('generaRapportoMarkdown: slide per slide, con modifica proposta e persone mai intervenute', () => {
  const voci: VoceRegistro[] = [
    { slide: 3, persona: 'scettico', punto: 'p3', domanda: 'd3', modifica: 'm3', reazione: 'r3' },
    { slide: 1, persona: 'scettico', punto: 'p1', domanda: 'd1', modifica: 'm1', risposta: 'risp1', reazione: 'r1' },
  ];
  const md = generaRapportoMarkdown('X', voci, true);
  // In ordine di slide, non di arrivo.
  assert.ok(md.indexOf('## Slide 1') < md.indexOf('## Slide 3'));
  assert.match(md, /Modifica proposta: m1/);
  assert.match(md, /Risposta di chi presenta: risp1/);
  assert.match(md, /\(nessuna, o data a voce senza trascriverla\)/);
  assert.match(md, new RegExp(`Non sono mai intervenuti: ${NOME_PERSONA.tecnico}, ${NOME_PERSONA['chi-firma']}\\.`));
});

test('decidiInterruzione: si può citare ciò che è detto a voce, ma solo per la slide corrente', async () => {
  const risposta = (slide: number) =>
    JSON.stringify({ interrompe: true, persona: 'scettico', slide, punto: 'lo garantiamo a tutti da subito', domanda: 'Chi lo garantisce?', modifica: 'Dire chi lo garantisce.' });
  const chiedi = (slide: number) =>
    decidiInterruzione({
      slideCorrente: 2,
      materiale: MATERIALE,
      narrazione: 'Questo lo garantiamo a tutti da subito.',
      provider: { name: 'voce', generate: async () => risposta(slide) },
    });
  assert.equal((await chiedi(2))?.punto, 'lo garantiamo a tutti da subito');
  assert.equal(await chiedi(1), null);
});

test('decidiInterruzione: le domande già fatte arrivano al pubblico, senza le risposte', async () => {
  let visto = '';
  const precedenti = [{ persona: 'tecnico' as const, domanda: 'Serve la tessera?', risposta: 'RISPOSTA-PRIVATA' }];
  await decidiInterruzione({
    slideCorrente: 1,
    materiale: MATERIALE,
    precedenti,
    provider: { name: 'memoria', generate: async (o) => { visto = o.prompt; return '{"interrompe": false}'; } },
  });
  assert.match(visto, /Serve la tessera\?/);
  assert.doesNotMatch(visto, /RISPOSTA-PRIVATA/);
});
