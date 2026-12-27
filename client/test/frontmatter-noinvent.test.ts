import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { importHype, exportHype } from '../src/hype/hype.ts';
import type { Presentation } from '../src/schema/types.ts';

const __dirname = dirname(fileURLToPath(import.meta.url));

test('export: senza theme/font nel frontMatter importato, non vengono inventati nell\'export (bug reale: hype segnalava "Theme tokyo-night is not installed")', () => {
  const md = ['---', 'title: "Solo titolo"', 'color_accent: #7aa2f7', '---', '', '# Slide'].join('\n');
  const p = importHype(md, 'pres-no-invent', 'default');

  assert.equal(p.frontMatter?.theme, undefined, 'niente theme non dichiarato nel sorgente');
  assert.equal(p.frontMatter?.font, undefined, 'niente font non dichiarato nel sorgente');

  const exported = exportHype(p);
  assert.doesNotMatch(exported, /\ntheme:/);
  assert.doesNotMatch(exported, /\nfont:/);
  assert.match(exported, /color_accent: #7aa2f7/, 'i color_* dichiarati restano, non dipendono da un tema installato');
});

test('export: con theme/font impostati esplicitamente, vengono scritti (comportamento normale, non "mai scritti")', () => {
  const p: Presentation = {
    formatVersion: '0.1.0',
    id: 'pres-explicit',
    title: 'Con tema esplicito',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    frontMatter: { theme: 'nord', font: 'Inter' },
    slides: [{ id: 's1', blocks: [{ id: 'b1', type: 'title', text: 'Ciao', level: 1 }] }],
  };
  const exported = exportHype(p);
  assert.match(exported, /theme: nord/);
  assert.match(exported, /font: "Inter"/);
});

test('la presentazione d\'esempio non ha più un theme/font inventato', () => {
  const mdPath = join(__dirname, '..', '..', 'examples', 'neutral-presentation.hype.md');
  const md = readFileSync(mdPath, 'utf8');
  const p = importHype(md, 'demo-neutra', 'Demo neutra');
  assert.equal(p.frontMatter?.theme, undefined);
  assert.equal(p.frontMatter?.font, undefined);
  assert.equal(p.frontMatter?.colors?.accent, '#7aa2f7', 'il colore hex resta, non dipende da temi installati');
});
