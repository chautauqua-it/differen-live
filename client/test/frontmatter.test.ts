import { test } from 'node:test';
import assert from 'node:assert/strict';
import { importHype, exportHype } from '../src/hype/hype.ts';
import type { Presentation } from '../src/schema/types.ts';

test('import: front matter title/theme/font/color_* letto e non lasciato come testo grezzo', () => {
  const md = [
    '---',
    'title: "La mia presentazione"',
    'theme: tokyo-night',
    'font: "JetBrains Mono"',
    'color_accent: #ff6600',
    'color_background: #111111',
    '---',
    '',
    '# Prima slide',
    '',
    'Testo normale.',
  ].join('\n');

  const p = importHype(md, 'pres-fm', 'titolo di default (non usato)');

  assert.equal(p.title, 'La mia presentazione', 'il title del front matter deve vincere sul default');
  assert.equal(p.frontMatter?.theme, 'tokyo-night');
  assert.equal(p.frontMatter?.font, 'JetBrains Mono');
  assert.equal(p.frontMatter?.colors?.accent, '#ff6600');
  assert.equal(p.frontMatter?.colors?.background, '#111111');

  // il front matter non deve "sporcare" la prima slide
  assert.equal(p.slides.length, 1);
  const rawTexts = p.slides[0].blocks
    .filter((b) => b.type === 'text')
    .map((b) => (b as any).markdown)
    .join(' ');
  assert.doesNotMatch(rawTexts, /theme:/);
  assert.doesNotMatch(rawTexts, /color_accent/);
});

test('import: un file senza front matter continua a funzionare con il title di default', () => {
  const md = ['# Senza front matter', '', 'Testo.'].join('\n');
  const p = importHype(md, 'pres-no-fm', 'Titolo di default');
  assert.equal(p.title, 'Titolo di default');
  assert.equal(p.frontMatter, undefined);
});

test('export: scrive sempre il front matter con almeno il title', () => {
  const p: Presentation = {
    formatVersion: '0.1.0',
    id: 'pres-export-fm',
    title: 'Titolo esportato',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    slides: [{ id: 's1', blocks: [{ id: 'b1', type: 'title', text: 'Ciao', level: 1 }] }],
  };
  const exported = exportHype(p);
  assert.match(exported, /^---\ntitle: "Titolo esportato"\n---\n\n/);
});

test('export: scrive theme/font/color_* quando presenti in frontMatter', () => {
  const p: Presentation = {
    formatVersion: '0.1.0',
    id: 'pres-export-fm-2',
    title: 'Con tema',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    frontMatter: { theme: 'tokyo-night', font: 'JetBrains Mono', colors: { accent: '#ff6600' } },
    slides: [{ id: 's1', blocks: [{ id: 'b1', type: 'title', text: 'Ciao', level: 1 }] }],
  };
  const exported = exportHype(p);
  assert.match(exported, /theme: tokyo-night/);
  assert.match(exported, /font: "JetBrains Mono"/);
  assert.match(exported, /color_accent: #ff6600/);
});

test('andata e ritorno: front matter completo sopravvive a export+import', () => {
  const original = [
    '---',
    'title: "Round trip"',
    'theme: nord',
    'font: "Inter"',
    'color_accent: #00ffcc',
    '---',
    '',
    '# Slide unica',
  ].join('\n');

  const imported = importHype(original, 'pres-rt-fm', 'default');
  const exported = exportHype(imported);
  const reimported = importHype(exported, 'pres-rt-fm-2', 'default');

  assert.equal(reimported.title, imported.title);
  assert.deepEqual(reimported.frontMatter, imported.frontMatter);
});
