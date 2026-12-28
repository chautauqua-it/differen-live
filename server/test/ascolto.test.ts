import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { AscoltoLive, type ModoAscolto } from '../src/ascolto.ts';
import { applyLiveCommand, LiveSession, type LiveCommand } from '../src/live.ts';
import { FilePresentationSource, loadParsedPresentation } from '../src/presentationContent.ts';
import { BYTE_AL_SECONDO, TrascrizioneError, type Trascrittore } from '../src/trascrittore.ts';

/** Un pezzo di «voce»: basta che non sia silenzio, il testo lo decide il trascrittore finto. */
export const VOCE = Buffer.alloc(BYTE_AL_SECONDO, Buffer.from([0x00, 0x10, 0x00, 0xf0]));

const fatto = () => new Promise((r) => setImmediate(r));

async function prepara(slide: number, modo: ModoAscolto = 'suggerisci') {
  const parco = loadParsedPresentation(new FilePresentationSource(join(import.meta.dirname, '../../examples')), 'parco-fiumelento')!;
  const session = new LiveSession({ presentationId: 'p', slides: parco.slides, title: parco.title, regiaToken: 'tok' });
  const orologio = { ora: Date.now() };
  const risposte: (string | Error | Promise<string>)[] = [];
  const chiamate: AbortSignal[] = [];
  const trascrittore: Trascrittore = {
    problema: async () => undefined,
    trascrivi: async (_, { segnale }) => {
      chiamate.push(segnale);
      const r = await risposte.shift();
      if (r instanceof Error) throw r;
      return r ?? '';
    },
  };
  const ascolto = new AscoltoLive(session, { trascrittore, onChange: () => {}, adesso: () => orologio.ora, controlloMs: 5 });
  const regia = (c: LiveCommand) => assert.ok(applyLiveCommand(session, c).ok);
  regia({ azione: 'vai-a-slide', numero: slide });
  const esito = await ascolto.accendi(modo);
  assert.ok(esito.ok);
  const di = async (testo: string | Error | Promise<string>, netto = false) => {
    orologio.ora += 3000;
    risposte.push(testo);
    assert.ok(ascolto.senti(esito.id, VOCE, netto));
    await fatto();
    return ascolto.stato();
  };
  const slideOra = () => session.viewerSnapshot().currentIndex + 1;
  return { session, ascolto, orologio, chiamate, di, regia, slideOra, id: esito.id };
}
const MULINO = 'Passiamo al mulino, che è la porta di ingresso più usata del parco.';

test('Ascolto: spento di default, senza motore dice che cosa manca e non ripiega', async () => {
  const session = new LiveSession({ presentationId: 'p', slides: [{ index: 0, title: 'Uno', text: '', notes: [] }], regiaToken: 'tok' });
  const ascolto = new AscoltoLive(session, { onChange: () => {} });
  assert.deepEqual(ascolto.stato(), { acceso: false, disponibile: false });
  const esito = await ascolto.accendi('suggerisci');
  assert.ok(!esito.ok && /motore di trascrizione locale/.test(esito.message));
  assert.equal(ascolto.acceso, false);
});

test('Suggerisci: propone, non si muove; un tocco conferma', async () => {
  const { ascolto, di, slideOra } = await prepara(4);
  const s = (await di(MULINO)).suggerimento!;
  assert.deepEqual([s.tipo, s.numero, s.titolo], ['slide', 5, 'Il mulino è la porta più usata']);
  assert.equal(slideOra(), 4, 'senza conferma non cambia nulla');
  assert.equal(ascolto.comando({ azione: 'conferma', id: 'vecchio' }).ok, false);
  assert.ok(ascolto.comando({ azione: 'conferma', id: s.id }).ok);
  assert.equal(slideOra(), 5);
  assert.equal(ascolto.stato().suggerimento, null);
});

test('Avanza da sola: si muove di un passo, e «Annulla» riporta indietro senza riprovarci', async () => {
  const { ascolto, di, slideOra, orologio } = await prepara(4, 'da-sola');
  const s = await di(MULINO);
  assert.equal(slideOra(), 5);
  assert.equal(s.mossa!.numero, 5);
  assert.ok(ascolto.comando({ azione: 'annulla', id: s.mossa!.id }).ok);
  assert.equal(slideOra(), 4);
  orologio.ora += 60_000;
  assert.equal((await di(MULINO)).suggerimento, null, 'annullato vuol dire no');
  assert.equal(slideOra(), 4);
});

test('Cambio di argomento: conta l’ultima frase, le parole della slide lasciata non richiamano indietro', async () => {
  const { ascolto, di } = await prepara(10);
  await di('Il parco copre quasi tutti i suoi costi, l’ottantasette per cento da entrate proprie.');
  const s = (await di('Quanto costa tenerlo aperto: la manutenzione del verde, l’energia, il personale.')).suggerimento!;
  assert.equal(s.numero, 11);
  const b = await prepara(7);
  await b.di('La spiaggia apre in primavera, ad aprile, e la passerella accessibile è già pronta.');
  await b.di('Le docce sono in ritardo di due settimane, ma l’apertura no.');
  const c = (await b.di('I sensori li può leggere chiunque.')).suggerimento!;
  assert.equal(c.numero, 8);
  b.ascolto.comando({ azione: 'conferma', id: c.id });
  assert.notEqual((await b.di('L’officina è gestita da volontari, e tutto il codice sta in una pagina.')).suggerimento?.numero, 7);
  ascolto.spegni();
});

test('Avanza da sola: per un salto lontano chiede comunque', async () => {
  const { di, slideOra } = await prepara(5, 'da-sola');
  const s = await di('Guardiamo quanto costa tenerlo aperto, la manutenzione del verde e il personale.');
  assert.equal(slideOra(), 5);
  assert.equal(s.suggerimento!.numero, 11);
});

test('Un comando manuale vince: annulla il suggerimento, ferma la guida e scarta le parole di prima', async () => {
  const { ascolto, di, regia, slideOra, orologio } = await prepara(4, 'da-sola');
  // Il pezzo è già in trascrizione quando il relatore torna alla mappa da solo.
  let finisci!: (t: string) => void;
  void di(new Promise((r) => { finisci = r; }));
  await fatto();
  orologio.ora += 500;
  regia({ azione: 'indietro' });
  assert.equal(slideOra(), 3);
  finisci(MULINO);
  await fatto();
  await fatto();
  assert.equal(slideOra(), 3, 'parole di prima del comando: non spostano');
  assert.equal(ascolto.stato().suggerimento, null);
  // Subito dopo un comando manuale propone soltanto, anche se è sicurissima.
  await di('Il ponte regge altri cinquant’anni: abbiamo rifatto l’appoggio, non la forma.');
  assert.equal(slideOra(), 3);
  assert.equal(ascolto.stato().suggerimento!.numero, 4);
  regia({ azione: 'vai-a-slide', numero: 9 });
  assert.equal(ascolto.stato().suggerimento, null, 'il comando manuale lo toglie');
});

test('Un voto o un sondaggio non contano come comando manuale', async () => {
  const { ascolto, di, regia } = await prepara(4);
  await di(MULINO);
  regia({ azione: 'apri-sondaggio', domanda: 'Sì?', opzioni: ['a', 'b'] });
  assert.equal(ascolto.stato().suggerimento!.numero, 5);
});

test('Voci di un elenco: propone di aprire quella di cui si parla', async () => {
  const { session, ascolto, di } = await prepara(2);
  const s = (await di('un percorso che si possa fare a piedi o con il passeggino')).suggerimento!;
  assert.deepEqual([s.tipo, s.numero], ['voce', 2]);
  assert.ok(ascolto.comando({ azione: 'conferma', id: s.id }).ok);
  assert.equal(session.viewerSnapshot().passo, 2);
});

test('Punti: detti, da dire, e quelli rimasti indietro; finiti tutti propone la prossima', async () => {
  const { ascolto, di, regia } = await prepara(6);
  assert.deepEqual(ascolto.stato().punti!.map((p) => p.detto), [false, false]);
  let s = await di('La soglia è settantacinque.');
  assert.deepEqual(s.punti!.map((p) => p.detto), [true, false]);
  assert.equal(s.suggerimento, null);
  s = await di('A monte non cambia nulla, il merito è delle canne e non della pioggia.');
  assert.deepEqual(s.punti!.map((p) => p.detto), [true, true]);
  assert.deepEqual([s.suggerimento!.tipo, s.suggerimento!.numero], ['finita', 7]);
  assert.ok(ascolto.comando({ azione: 'conferma', id: s.suggerimento!.id }).ok);
  assert.deepEqual(ascolto.stato().indietro, []);
  await di('Qui parliamo di altro per un momento.');
  regia({ azione: 'avanti' });
  assert.deepEqual(ascolto.stato().indietro!.map((x) => [x.numero, x.punti.length]), [[7, 1]]);
});

test('Numero diverso: avviso al relatore, tolto se si corregge o lo chiude, mai ripetuto', async () => {
  const { ascolto, di } = await prepara(9);
  const n = (await di('Le panchine da riparare sono quaranta.')).numero!;
  assert.deepEqual([n.detto, n.scritto, n.che], ['40', '11', 'Panchine da riparare']);
  assert.equal((await di('Scusate, undici.')).numero, null);
  assert.equal((await di('Le panchine da riparare sono quaranta.')).numero, null);
  const altro = (await di('I volontari attivi sono dodici.')).numero!;
  ascolto.comando({ azione: 'ignora', id: altro.id });
  assert.equal(ascolto.stato().numero, null);
});

test('Numero tagliato a metà fra due pezzi: aspetta il seguito prima di giudicare', async () => {
  const { di } = await prepara(5);
  assert.equal((await di('Le visite al mulino sono state quarantotto', true)).numero, null);
  assert.equal((await di('mila duecento.')).numero, null);
});

test('Ritmo: usa il tempo residuo già indicato, e cambia con il percorso ridotto', async () => {
  const { session, ascolto, regia } = await prepara(4);
  assert.equal(ascolto.stato().margine, null, 'il relatore non ha detto quanto resta');
  regia({ azione: 'tempo-proponi', minuti: 60 });
  assert.equal(ascolto.stato().margine, null, 'solo una proposta');
  regia({ azione: 'tempo-conferma' });
  assert.ok(ascolto.stato().margine! > 1800);
  regia({ azione: 'tempo-proponi', minuti: 1 });
  regia({ azione: 'tempo-conferma' });
  const conSalti = ascolto.stato().margine!;
  const p = session.perAscolto();
  const tenute = p.slides.slice(p.indice).filter((s) => !s.chiusa).reduce((t, s) => t + s.secondi, 0);
  assert.ok(Math.abs(conSalti - (60 - tenute)) <= 16, `${conSalti} contro ${60 - tenute}`);
});

test('Spegnere cancella tutto e ferma la trascrizione in corso; un secondo dispositivo subentra', async () => {
  const { ascolto, di, chiamate, id } = await prepara(9);
  await di('Le panchine da riparare sono quaranta.');
  void di(new Promise(() => {}));
  await fatto();
  assert.equal(chiamate.at(-1)!.aborted, false);
  ascolto.spegni();
  assert.equal(chiamate.at(-1)!.aborted, true);
  assert.deepEqual(ascolto.stato(), { acceso: false, disponibile: true });
  // Nell'oggetto non resta nulla di ciò che si è sentito.
  const { session: _s, o: _o, ...interno } = ascolto as unknown as Record<string, unknown>;
  assert.doesNotMatch(JSON.stringify(interno, (_, v) => (v instanceof Map || v instanceof Set ? [...v] : v)), /panch|ripar|quaranta|"40"|#40/i);
  assert.equal(ascolto.senti(id, VOCE, false), false, 'il vecchio microfono non entra più');
  const nuovo = await ascolto.accendi('suggerisci');
  assert.ok(nuovo.ok && nuovo.id !== id);
  assert.equal(ascolto.battito(id), false);
  assert.equal(ascolto.stato().numero, null);
  ascolto.spegni();
});

test('Fine della sessione, regia revocata, microfono muto a lungo: si spegne da sola', async () => {
  const a = await prepara(4);
  a.session.chiudi();
  assert.equal(a.ascolto.acceso, false);
  const b = await prepara(4);
  b.session.revokeRegiaToken();
  assert.equal(b.ascolto.acceso, false);
  const c = await prepara(4);
  c.orologio.ora += 46_000;
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(c.ascolto.acceso, false);
  assert.match(c.ascolto.stato().avviso!, /microfono non risponde/);
});

test('Motore che sbaglia: lo dice, e dopo tre errori di fila si spegne; il silenzio non lo chiama', async () => {
  const { ascolto, di, chiamate, id } = await prepara(4);
  assert.ok(ascolto.senti(id, Buffer.alloc(BYTE_AL_SECONDO), false));
  await fatto();
  assert.equal(chiamate.length, 0, 'silenzio: niente trascrizione, niente frasi inventate');
  assert.equal((await di(new TrascrizioneError('Il motore ha dato errore.'))).avviso, 'Il motore ha dato errore.');
  assert.equal((await di('Tutto bene.')).avviso, undefined);
  for (let i = 0; i < 3; i += 1) if (ascolto.acceso) await di(new Error('/percorso/segreto con il testo detto'));
  assert.deepEqual(ascolto.stato(), { acceso: false, disponibile: true, avviso: 'La trascrizione non riesce. Ascolto spento.' });
});

test('Motore lento: la coda è corta e si perde l’audio più vecchio', async () => {
  const { ascolto, di, chiamate, id } = await prepara(4);
  let finisci!: (t: string) => void;
  void di(new Promise((r) => { finisci = r; }));
  for (let i = 0; i < 20; i += 1) ascolto.senti(id, VOCE, false);
  finisci('');
  for (let i = 0; i < 20; i += 1) await fatto();
  assert.equal(chiamate.length, 4);
});
