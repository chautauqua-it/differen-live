import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

import { importHype } from '../src/hype/hype.ts';
import { abbinaMossa, leggiPassiRighe, normalizzaTesto, spogliaPrefisso } from '../src/viewer/mossa.ts';
import { controllaDirettive, vistaSlide } from '../src/viewer/vista.ts';

const rilievi = (md: string) => controllaDirettive(importHype(md, 'p', 'P'));

const ESEMPIO_MOSSA = readFileSync(join(import.meta.dirname, '..', '..', 'examples', 'mossa.hype.md'), 'utf8');

test('esempio mossa.hype.md: il Verificatore non trova rilievi', () => {
  const p = importHype(ESEMPIO_MOSSA, 'mossa', 'Il piccolo laboratorio di quartiere');
  assert.deepEqual(controllaDirettive(p), []);
  assert.ok(p.slides.length >= 5);
});

test('normalizzaTesto: spazi e maiuscole non contano', () => {
  assert.equal(normalizzaTesto('  Ciao   Mondo  '), 'ciao mondo');
  assert.equal(normalizzaTesto('Ciao\nMondo'), 'ciao mondo');
});

test('spogliaPrefisso: toglie il prefisso di vista.ts', () => {
  assert.equal(spogliaPrefisso('s3-foo', 's3-'), 'foo');
  assert.equal(spogliaPrefisso('s12-bar'), 'bar');
  assert.equal(spogliaPrefisso('senza-prefisso'), 'senza-prefisso');
});

test('abbinaMossa: stesso media vince su tutto', () => {
  const prima = [{ indice: 0, src: 'foto.jpg', testo: 'Titolo vecchio' }];
  const dopo = [{ indice: 0, src: 'foto.jpg', testo: 'Titolo nuovo' }];
  const m = abbinaMossa(prima, dopo);
  assert.deepEqual(m, [{ da: 0, a: 0, chiave: 'src' }]);
});

test('abbinaMossa: testo normalizzato uguale si abbina anche se cambia spaziatura', () => {
  const prima = [{ indice: 0, testo: 'Vendite 2026' }];
  const dopo = [{ indice: 0, testo: '  vendite   2026 ' }];
  const m = abbinaMossa(prima, dopo);
  assert.deepEqual(m, [{ da: 0, a: 0, chiave: 'testo' }]);
});

test('abbinaMossa: id dentro gli svg, dopo aver tolto il prefisso', () => {
  const prima = [{ indice: 0, id: 'freccia' }];
  const dopo = [{ indice: 0, id: 'freccia' }];
  const m = abbinaMossa(prima, dopo);
  assert.deepEqual(m, [{ da: 0, a: 0, chiave: 'id' }]);
});

test('abbinaMossa: riga di codice uguale, come ultima risorsa', () => {
  const prima = [{ indice: 0, codice: 'const x = 1;' }];
  const dopo = [{ indice: 0, codice: 'const x = 1;' }];
  const m = abbinaMossa(prima, dopo);
  assert.deepEqual(m, [{ da: 0, a: 0, chiave: 'codice' }]);
});

test('abbinaMossa: nessun elemento in comune -> array vuoto', () => {
  const prima = [{ indice: 0, testo: 'Uno' }];
  const dopo = [{ indice: 0, testo: 'Due' }];
  assert.deepEqual(abbinaMossa(prima, dopo), []);
});

test('abbinaMossa: ogni elemento si abbina una volta sola, ambiguità = ordine nel documento', () => {
  const prima = [
    { indice: 0, testo: 'A' },
    { indice: 1, testo: 'A' },
  ];
  const dopo = [
    { indice: 0, testo: 'A' },
    { indice: 1, testo: 'A' },
    { indice: 2, testo: 'A' },
  ];
  const m = abbinaMossa(prima, dopo);
  assert.deepEqual(m, [
    { da: 0, a: 0, chiave: 'testo' },
    { da: 1, a: 1, chiave: 'testo' },
  ]);
});

test('abbinaMossa: priorità in ordine, media prima del testo anche se più lontano nel documento', () => {
  const prima = [
    { indice: 0, testo: 'Grafico' },
    { indice: 1, src: 'grafico.png' },
  ];
  const dopo = [
    { indice: 0, src: 'grafico.png' },
    { indice: 1, testo: 'Grafico' },
  ];
  const m = abbinaMossa(prima, dopo);
  assert.deepEqual(m.sort((a, b) => a.a - b.a), [
    { da: 1, a: 0, chiave: 'src' },
    { da: 0, a: 1, chiave: 'testo' },
  ]);
});

// --- Nel browser: la funzione vera del palco ---
const finestra: any = {};
vm.runInNewContext(readFileSync(new URL('../src/viewer/palco.js', import.meta.url), 'utf8'), { window: finestra, Math, Object });
const comuni = (a: string[], b: string[]) => JSON.parse(JSON.stringify(finestra.DifferenPalco.comuni(a, b)));

test('righe comuni: scivolano senza incrociarsi, anche con righe ripetute', () => {
  const [x, y] = [['a', '}', 'b', '}'], ['b', '}', 'a', '}']];
  const c = comuni(x, y) as [number, number][];
  assert.equal(c.length, 2);
  assert.ok(c.every(([i, j]) => x[i] === y[j]) && c[0][0] < c[1][0] && c[0][1] < c[1][1]);
  assert.deepEqual(comuni(['def', 'x', 'return'], ['def', 'y', 'z', 'return']), [[0, 0], [2, 3]]);
  assert.deepEqual(comuni([], ['a']), []);
  assert.deepEqual(comuni(['a'], ['b']), []);
  assert.deepEqual(comuni(Array(301).fill('x'), ['x']), [], 'oltre il tetto non si vola');
});

test('codice: una riga per span, tag bilanciati anche con un commento su più righe', () => {
  const p = importHype('# T\n\n```js\nlet a = 1; /* uno\ndue */ let b;\n\nfine();\n```\n', 'p', 'P');
  const { html } = vistaSlide(p.slides[0], 0);
  const righe = html.match(/<code>([\s\S]*)<\/code>/)![1].split('\n');
  assert.equal(righe.length, 4);
  for (const r of righe) {
    assert.ok(r.startsWith('<span class="dl-riga"'));
    assert.equal(r.match(/<span/g)!.length, r.match(/<\/span>/g)!.length, r);
  }
  assert.match(righe[1], /dl-k-commento">due \*\//);
});

test('leggiPassiRighe: range semplici e composti', () => {
  assert.deepEqual(leggiPassiRighe(['1-3', '5', '7-9,12'], 12), [
    [1, 2, 3],
    [5],
    [7, 8, 9, 12],
  ]);
});

test('leggiPassiRighe: non è un array -> undefined', () => {
  assert.equal(leggiPassiRighe('1-3', 10), undefined);
  assert.equal(leggiPassiRighe(undefined, 10), undefined);
  assert.equal(leggiPassiRighe({}, 10), undefined);
});

test('leggiPassiRighe: più di 20 passi -> undefined (rilievo, non errore a monte)', () => {
  const tanti = Array.from({ length: 21 }, (_, i) => String(i + 1));
  assert.equal(leggiPassiRighe(tanti, 100), undefined);
  assert.notEqual(leggiPassiRighe(Array.from({ length: 20 }, (_, i) => String(i + 1)), 100), undefined);
});

test('leggiPassiRighe: riga fuori dal codice -> undefined', () => {
  assert.equal(leggiPassiRighe(['1-3', '99'], 10), undefined);
});

test('leggiPassiRighe: stringa malformata nell\'array -> undefined', () => {
  assert.equal(leggiPassiRighe(['1-3', 'abc'], 10), undefined);
  assert.equal(leggiPassiRighe(['3-1'], 10), undefined);
  assert.equal(leggiPassiRighe([''], 10), undefined);
});

test('controllaDirettive: mossa sulla prima slide è un rilievo', () => {
  const md = `# P\n\n## Uno\n\n<!-- differen-live:mossa {} -->\n\nTesto.\n`;
  const r = rilievi(md);
  assert.ok(r.some((x) => x.problema.includes('mossa') && x.problema.includes('prima slide')));
});

test('controllaDirettive: mossa senza nulla in comune con la slide precedente è un rilievo', () => {
  const md = `# P\n\n## Uno\n\nAlfa.\n\n---\n\n## Due\n\n<!-- differen-live:mossa {} -->\n\nBeta completamente diverso.\n`;
  const r = rilievi(md);
  assert.ok(r.some((x) => x.problema.includes('mossa') && x.problema.includes('comune')));
});

test('controllaDirettive: mossa con un titolo uguale non dà rilievo', () => {
  const md = `# P\n\n## Uno\n\nAlfa.\n\n---\n\n## Uno\n\n<!-- differen-live:mossa {} -->\n\nBeta.\n`;
  const r = rilievi(md);
  assert.ok(!r.some((x) => x.problema.includes('mossa')));
});

test('controllaDirettive: righe senza codice sotto è un rilievo', () => {
  const md = `# P\n\n## Uno\n\n<!-- differen-live:righe {"passi": ["1"]} -->\n\nNon è codice.\n`;
  const r = rilievi(md);
  assert.ok(r.some((x) => x.problema.includes('righe') && x.problema.includes('codice')));
});

test('controllaDirettive: righe con una riga fuori dal blocco è un rilievo', () => {
  const md = `# P\n\n## Uno\n\n<!-- differen-live:righe {"passi": ["1-3", "99"]} -->\n\n\`\`\`js\nconst a = 1;\nconst b = 2;\n\`\`\`\n`;
  const r = rilievi(md);
  assert.ok(r.some((x) => x.problema.includes('righe') && x.problema.includes('valido')));
});

test('controllaDirettive: righe valida non dà rilievo', () => {
  const md = `# P\n\n## Uno\n\n<!-- differen-live:righe {"passi": ["1", "2"]} -->\n\n\`\`\`js\nconst a = 1;\nconst b = 2;\n\`\`\`\n`;
  const r = rilievi(md);
  assert.ok(!r.some((x) => x.problema.includes('righe')));
});
