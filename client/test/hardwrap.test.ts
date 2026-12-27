import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { importHype } from '../src/hype/hype.ts';
import { findHardWrappedParagraphs } from '../src/schema/checks.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));

test('findHardWrappedParagraphs segnala un paragrafo spezzato a mano (bug reale)', () => {
  const md = [
    '# Titolo',
    '',
    'Questa frase si spezza qui,',
    'anche se è un unico paragrafo.',
  ].join('\n');
  const p = importHype(md, 'pres-wrap', 'Prova');
  const issues = findHardWrappedParagraphs(p);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].slideIndex, 0);
});

test('findHardWrappedParagraphs NON segnala un elenco puntato multi-riga (a capo intenzionale)', () => {
  const md = ['# Titolo', '', '- punto uno', '- punto due', '- punto tre'].join('\n');
  const p = importHype(md, 'pres-list', 'Prova lista');
  assert.deepEqual(findHardWrappedParagraphs(p), []);
});

test('findHardWrappedParagraphs NON segnala una tabella pipe multi-riga', () => {
  const md = ['# Prezzi', '', '| Plan | Price |', '| --- | --- |', '| Basic | $9 |'].join('\n');
  const p = importHype(md, 'pres-table', 'Prova tabella');
  assert.deepEqual(findHardWrappedParagraphs(p), []);
});

test("l'esempio neutro non ha paragrafi spezzati a mano (fix ESITO 26/12 punto 1)", () => {
  const mdPath = join(__dirname, '..', '..', 'examples', 'neutral-presentation.hype.md');
  const md = readFileSync(mdPath, 'utf8');
  const p = importHype(md, 'demo-neutra', 'Demo neutra');
  assert.deepEqual(findHardWrappedParagraphs(p), []);
});
