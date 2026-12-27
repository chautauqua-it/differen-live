// Test del parser minimo lato server: titolo/testo per slide, note del
// relatore, e i due bug noti del formato Hype (--- e commenti dentro un
// fence non vanno interpretati come struttura del documento).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { parsePresentationMarkdown, InMemoryPresentationSource, loadParsedPresentation } from '../src/presentationContent.ts';

test('parsePresentationMarkdown: divide le slide e trova titolo/testo', () => {
  const md = `# Titolo generale

Testo introduttivo.

---

## Seconda slide

Corpo della seconda slide.
`;
  const result = parsePresentationMarkdown(md);
  assert.equal(result.slides.length, 2);
  assert.equal(result.title, 'Titolo generale');
  assert.equal(result.slides[0].title, 'Titolo generale');
  assert.equal(result.slides[0].text, 'Testo introduttivo.');
  assert.equal(result.slides[1].title, 'Seconda slide');
  assert.equal(result.slides[1].text, 'Corpo della seconda slide.');
});

test('parsePresentationMarkdown: note del relatore estratte, estensione differen-live: esclusa', () => {
  const md = `# Slide unica

Testo visibile.

<!-- Questa è una nota del relatore. -->
<!-- differen-live:poll {"question":"test","options":["a","b"]} -->
`;
  const result = parsePresentationMarkdown(md);
  assert.equal(result.slides.length, 1);
  assert.deepEqual(result.slides[0].notes, ['Questa è una nota del relatore.']);
  assert.ok(!result.slides[0].text.includes('differen-live:'));
});

test('parsePresentationMarkdown: una riga --- dentro un fence non separa le slide', () => {
  const md = `# Slide con codice

\`\`\`text
prima riga
---
dopo il separatore finto
\`\`\`

Testo dopo il fence.
`;
  const result = parsePresentationMarkdown(md);
  assert.equal(result.slides.length, 1, 'il --- dentro il fence non deve creare una seconda slide');
  assert.ok(result.slides[0].text.includes('Testo dopo il fence.'));
});

test('parsePresentationMarkdown: un commento dentro un fence non è una nota del relatore', () => {
  const md = `# Slide

\`\`\`svg
<svg><!-- non è una nota --></svg>
\`\`\`

Testo normale.
`;
  const result = parsePresentationMarkdown(md);
  assert.equal(result.slides.length, 1);
  assert.deepEqual(result.slides[0].notes, []);
});

test('parsePresentationMarkdown: righe media vengono escluse dal testo', () => {
  const md = `# Slide con media

![fit](foto.jpg)

Testo della slide.
`;
  const result = parsePresentationMarkdown(md);
  assert.equal(result.slides[0].text, 'Testo della slide.');
});

test('InMemoryPresentationSource + loadParsedPresentation: carica per id, undefined se assente', () => {
  const source = new InMemoryPresentationSource({ 'pres-1': '# Solo slide\n\nTesto.\n' });
  const parsed = loadParsedPresentation(source, 'pres-1');
  assert.ok(parsed);
  assert.equal(parsed?.slides.length, 1);

  const missing = loadParsedPresentation(source, 'non-esiste');
  assert.equal(missing, undefined);
});
