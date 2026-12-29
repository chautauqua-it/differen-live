import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { importHype } from '../src/hype/hype.ts';
import { abbinaMossa, lcsRighe, leggiPassiRighe, normalizzaTesto, spogliaPrefisso } from '../src/viewer/mossa.ts';
import { controllaDirettive } from '../src/viewer/vista.ts';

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

test('lcsRighe: righe comuni restano "uguale", le altre entrano/escono', () => {
  const prima = ['a', 'b', 'c', 'd'];
  const dopo = ['a', 'x', 'c', 'd'];
  const ops = lcsRighe(prima, dopo);
  assert.deepEqual(
    ops.map((o) => o.tipo),
    ['uguale', 'rimossa', 'aggiunta', 'uguale', 'uguale'],
  );
});

test('lcsRighe: righe aggiunte in mezzo', () => {
  const ops = lcsRighe(['a', 'b'], ['a', 'nuova', 'b']);
  assert.deepEqual(ops, [
    { tipo: 'uguale', riga: 'a' },
    { tipo: 'aggiunta', riga: 'nuova' },
    { tipo: 'uguale', riga: 'b' },
  ]);
});

test('lcsRighe: tutto tolto', () => {
  const ops = lcsRighe(['a', 'b'], []);
  assert.deepEqual(ops, [
    { tipo: 'rimossa', riga: 'a' },
    { tipo: 'rimossa', riga: 'b' },
  ]);
});

test('lcsRighe: tutto nuovo', () => {
  const ops = lcsRighe([], ['a', 'b']);
  assert.deepEqual(ops, [
    { tipo: 'aggiunta', riga: 'a' },
    { tipo: 'aggiunta', riga: 'b' },
  ]);
});

test('lcsRighe: codice identico', () => {
  const ops = lcsRighe(['a', 'b', 'c'], ['a', 'b', 'c']);
  assert.ok(ops.every((o) => o.tipo === 'uguale'));
});

test('lcsRighe: righe duplicate uguali, non si scambiano a sproposito', () => {
  const ops = lcsRighe(['x', 'x', 'y'], ['x', 'y', 'x']);
  // Una soluzione LCS valida di lunghezza 2; qui basta che il totale torni e niente si perda.
  const uguali = ops.filter((o) => o.tipo === 'uguale').length;
  assert.equal(uguali, 2);
});

test('lcsRighe: oltre il tetto, tutto rimosso/aggiunto senza esplodere', () => {
  const grossa1 = Array.from({ length: 500 }, (_, i) => `riga${i}`);
  const grossa2 = Array.from({ length: 500 }, (_, i) => `altra${i}`);
  const ops = lcsRighe(grossa1, grossa2);
  assert.equal(ops.length, 1000);
  assert.ok(ops.every((o) => o.tipo === 'rimossa' || o.tipo === 'aggiunta'));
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
