import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exportHype, importHype } from '../src/hype/hype.ts';
import type { Presentation } from '../src/schema/types.ts';

function stripHiddenComments(markdown: string): string {
  return markdown.replace(/<!--[\s\S]*?-->/g, '').trim();
}

function presentationWith(blocks: Presentation['slides'][number]['blocks']): Presentation {
  return {
    formatVersion: '0.1.0',
    id: 'pres-fallback',
    title: 'Prova testo di riserva',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    slides: [{ id: 's1', blocks }],
  };
}

test('export: un blocco dato-vivo lascia testo visibile in Hype puro (non solo il commento nascosto)', () => {
  const p = presentationWith([
    { id: 'b1', type: 'title', text: 'Margine', level: 1 },
    { id: 'b2', type: 'live-data', source: 'erp-margine', fallbackValue: '42%' },
  ]);
  const exported = exportHype(p);
  const visible = stripHiddenComments(exported);
  // tolto il commento nascosto, deve restare qualcosa di leggibile: il
  // valore di riserva, non una slide vuota (ESITO 26/12, punto 3).
  assert.match(visible, /42%/);
});

test('export: un blocco dato-vivo SENZA fallbackValue lascia comunque un testo visibile (non vuoto)', () => {
  const p = presentationWith([
    { id: 'b1', type: 'title', text: 'Margine', level: 1 },
    { id: 'b2', type: 'live-data', source: 'erp-margine' },
  ]);
  const exported = exportHype(p);
  const visibleSlideText = stripHiddenComments(exported).replace(/^---[\s\S]*?---\s*/, '');
  // tolto titolo e front matter, resta comunque del testo leggibile
  const withoutTitle = visibleSlideText.replace('# Margine', '').trim();
  assert.ok(withoutTitle.length > 0, 'la slide non deve restare vuota in Hype puro');
});

test('export: un blocco sondaggio mostra domanda e opzioni visibili', () => {
  const p = presentationWith([
    { id: 'b1', type: 'poll', question: 'Vi piace questo formato?', options: ['Sì', 'No', 'Forse'] },
  ]);
  const exported = exportHype(p);
  const visible = stripHiddenComments(exported);
  assert.match(visible, /Vi piace questo formato\?/);
  assert.match(visible, /Sì/);
  assert.match(visible, /No/);
  assert.match(visible, /Forse/);
});

test('andata e ritorno: il blocco dato-vivo/sondaggio resta ricostruibile anche con il testo di riserva aggiunto', () => {
  const p = presentationWith([
    { id: 'b1', type: 'live-data', source: 'erp-margine', fallbackValue: '42%', lastFetchedAt: '2026-12-26T10:00:00.000Z' },
    { id: 'b2', type: 'poll', question: 'Vi piace?', options: ['Sì', 'No'] },
  ]);
  const exported = exportHype(p);
  const reimported = importHype(exported, p.id, p.title);

  const liveData = reimported.slides[0].blocks.find((b) => b.type === 'live-data') as any;
  const poll = reimported.slides[0].blocks.find((b) => b.type === 'poll') as any;
  assert.equal(liveData.source, 'erp-margine');
  assert.equal(liveData.fallbackValue, '42%');
  assert.equal(poll.question, 'Vi piace?');
  assert.deepEqual(poll.options, ['Sì', 'No']);
});
