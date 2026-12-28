import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';

import { eNumero, leggi, scriviNumero, type Lingua } from '../src/ascoltoNumeri.ts';
import { Indice, linguaDelleSlide, numeriDiversi, puntiDelleNote, puntoToccato, radici } from '../src/ascoltoTesto.ts';
import { FilePresentationSource, loadParsedPresentation } from '../src/presentationContent.ts';

const parco = loadParsedPresentation(new FilePresentationSource(join(import.meta.dirname, '../../examples')), 'parco-fiumelento')!.slides.map((s) => ({ ...s, passi: s.vista!.passi }));
const numeri = (t: string, l: Lingua = 'it') => leggi(t, l).filter(eNumero).map((n) => `${n.valore}${n.unita ?? ''}${n.incerto ? '?' : ''}`).join(' ');

test('Numeri italiani: a parole, in cifre e misti danno lo stesso valore', () => {
  for (const t of ['quarantottomiladuecento', 'quarantotto mila duecento', '48 mila 200', '48.200']) assert.equal(numeri(t), '48200', t);
  assert.equal(numeri('ventuno'), '21');
  assert.equal(numeri('centotré'), '103');
  assert.equal(numeri('duemilaventisei'), '2026');
  assert.equal(numeri('mille duecento'), '1200');
  assert.equal(numeri('due milioni trecentomila'), '2300000');
  assert.equal(numeri('un milione e mezzo di euro'), '1500000€');
  assert.equal(numeri('uno virgola otto'), '1.8');
  assert.equal(numeri('tre virgola venticinque'), '3.25');
  assert.equal(numeri("cinquant'anni"), '50');
  assert.equal(numeri('ottantasette per cento, € 62.000, 14 dollari'), '87% 62000€ 14$');
});

test('Numeri inglesi, con il formato inglese', () => {
  assert.equal(numeri('forty-eight thousand two hundred', 'en'), '48200');
  assert.equal(numeri('one hundred and eleven thousand four hundred', 'en'), '111400');
  assert.equal(numeri('48,200 and then 1.8', 'en'), '48200 1.8');
  assert.equal(numeri('eighty seven percent', 'en'), '87%');
  assert.equal(numeri('one point eight', 'en'), '1.8');
  assert.equal(numeri('two and a half', 'en'), '2.5');
});

test('Numeri: ciò che è ambiguo si dichiara incerto, ciò che non è una quantità resta fuori', () => {
  assert.equal(numeri('trenta e quaranta'), '30? 40?', 'uno solo o due?');
  assert.equal(numeri('tre quattro'), '3? 4?');
  assert.equal(numeri('sei bravo'), '6?', 'è il verbo');
  assert.equal(numeri('una volta'), '1?');
  assert.equal(numeri('48,200'), '48.2?', 'separatore inglese in un testo italiano');
  assert.equal(numeri('alle 10:30 del 12/03, vent forti'), '');
  assert.equal(scriviNumero({ valore: 4200, unita: '€' }), '€ 4.200');
  assert.equal(scriviNumero({ valore: 1234.5 }, 'en'), '1,234.5');
});

test('Punti delle note: frasi da dire sì, istruzioni, fonti e note riservate no', () => {
  const punti = (...note: string[]) => puntiDelleNote(note, 'it').map((p) => p.testo);
  assert.deepEqual(punti('La soglia è 75. A monte non cambia nulla.'), ['La soglia è 75.', 'A monte non cambia nulla.']);
  assert.deepEqual(punti("Fonte: collaudo. Dire a voce che il ponte è stato chiuso solo d'inverno."), ["Il ponte è stato chiuso solo d'inverno."]);
  assert.deepEqual(punti('Aprire il pannello delle domande.'), []);
  assert.deepEqual(punti('Partire dal rosso: la pompa arriva a gennaio.'), ['La pompa arriva a gennaio.']);
  assert.deepEqual(punti('Fonte: registro. Riservato: la parola segreta è girasole blu. Anche questa frase resta fuori.'), []);
  assert.deepEqual(punti('Il direttore ha dubbi sulla sede, non dirlo in sala.'), []);
  assert.deepEqual(punti('Con calma, sorridendo alla sala.\n- Costi in calo\n- Volontari in crescita'), ['Costi in calo', 'Volontari in crescita'], 'un elenco vince sulle frasi');
});

test('Punto toccato: con parole proprie, non con una parola sola', () => {
  const [punto] = puntiDelleNote(['La soglia è 75.'], 'it');
  const sente = (t: string) => puntoToccato(punto, new Set(radici(leggi(t))));
  assert.ok(sente('superiamo la soglia di settantacinque punti'));
  assert.ok(!sente('siamo sopra la soglia'));
});

function meta(da: number, detto: string, passo = 0) {
  const indice = new Indice(parco, 'it');
  return indice.meta(new Set(radici(leggi(detto))), { indice: da - 1, passo, prossima: da }, () => true);
}

test('Segue il punto: la prossima slide, un salto, una voce; silenzio se si parla d’altro', () => {
  assert.deepEqual(meta(4, 'Passiamo al mulino, che è la porta di ingresso più usata del parco'), { indice: 4, forte: true });
  assert.deepEqual(meta(5, 'Guardiamo quanto costa tenerlo aperto, la manutenzione del verde e il personale'), { indice: 10, forte: false }, 'lontano: mai da sola');
  assert.deepEqual(meta(9, 'Il ponte ha un nuovo appoggio e la stessa forma di prima'), { indice: 3, forte: false }, 'indietro: mai da sola');
  assert.deepEqual(meta(2, 'un percorso che si possa fare a piedi o con il passeggino', 1), { indice: 1, voce: 2, forte: true });
  assert.equal(meta(2, 'un percorso a piedi o con il passeggino', 2), null, 'voce già aperta');
  assert.equal(meta(5, 'Il chiosco sta qui al mulino e non alla spiaggia'), null, 'parla ancora di questa');
  assert.equal(meta(6, 'A pranzo abbiamo mangiato molto bene con gli amici'), null);
  assert.equal(meta(1, 'Buongiorno a tutti, oggi vi racconto tre anni di lavori al parco'), null);
});

test('Segue il punto: non propone una slide non percorribile', () => {
  const indice = new Indice(parco, 'it');
  const sentite = new Set(radici(leggi('Passiamo al mulino, la porta di ingresso più usata')));
  assert.notEqual(indice.meta(sentite, { indice: 3, passo: 0, prossima: 5 }, (i) => i !== 4)?.indice, 4);
});

const diversi = (slide: number, detto: string) => numeriDiversi(detto, parco[slide - 1], 'it').map((d) => `${scriviNumero(d.detto)}≠${scriviNumero(d.scritto)} ${d.che}`);

test('Numero diverso: avvisa quando il dato è proprio quello', () => {
  assert.deepEqual(diversi(9, 'Le panchine da riparare sono quaranta.'), ['40≠11 Panchine da riparare']);
  assert.deepEqual(diversi(5, 'Le visite al mulino sono state ottantaquattromiladuecento.'), ['84.200≠48.200 Mulino']);
  assert.deepEqual(diversi(10, 'Le entrate proprie coprono il quaranta per cento dei costi.'), ['40%≠87% dei costi coperti da entrate proprie']);
  assert.deepEqual(diversi(11, 'Energia e pompe nel 2026 costano trentamila euro.'), ['€ 30.000≠€ 14.900 Energia e pompe, 2026']);
  const frase = { title: 'Alberi', text: 'Abbiamo piantato 14 alberi lungo la riva', notes: [], passi: 0 };
  assert.deepEqual(numeriDiversi('Qui abbiamo piantato quaranta alberi.', frase, 'it').map((d) => [d.detto.valore, d.scritto.valore]), [[40, 14]]);
  const inglese = { title: 'Trees', text: 'We planted 14 trees along the river', notes: [], passi: 0 };
  assert.deepEqual(numeriDiversi('We planted forty trees.', inglese, 'en').map((d) => [d.detto.valore, d.scritto.valore]), [[40, 14]]);
});

test('Numero diverso: nel dubbio tace', () => {
  for (const [slide, detto] of [
    [9, 'Le panchine da riparare sono undici.'],
    [9, "L'anno scorso le panchine da riparare erano quaranta."],
    [9, 'Le panchine da riparare non sono quaranta.'],
    [9, 'Vogliamo arrivare a quaranta panchine da riparare entro giugno.'],
    [9, 'Le panchine da riparare sono quaranta?'],
    [9, 'I volontari attivi sono circa settanta.'],
    [9, 'Abbiamo quaranta sedie nuove.'],
    [5, 'Dal mulino sono passate cinquantamila visite.'],
    [5, 'Al mulino abbiamo dodici volontari.'],
    [5, 'Al mulino i volontari sono dodici.'],
    [11, 'Energia e pompe costano trentamila euro.'], // 2025 o 2026?
    [10, 'Le entrate proprie coprono quaranta costi.'],
    [10, 'I costi coperti da entrate proprie erano il 31%.'],
    [9, 'Quaranta.'],
    [6, 'A giugno siamo a settantasei, a monte quarantasei.'],
  ] as const) assert.deepEqual(diversi(slide, detto), [], detto);
});

test('Lingua della presentazione, anche dalle note', () => {
  assert.equal(linguaDelleSlide(parco), 'it');
  assert.equal(linguaDelleSlide([{ title: 'The river is back', text: 'We are on the way to the sea', notes: [] }]), 'en');
});
