import { strict as assert } from 'node:assert';
import test from 'node:test';

import { createEmptyPresentation } from '../../client/src/schema/types.ts';
import type { MediaBlock, Presentation, SpeakerNotesBlock, TextBlock } from '../../client/src/schema/types.ts';
import { verifica } from '../src/roles/verificatore.ts';

function presentationWith(slides: Presentation['slides']): Presentation {
  const p = createEmptyPresentation('verif-01', 'Prova verifica');
  return { ...p, slides };
}

test('il Verificatore blocca una slide con due media (Hype ne ammette uno solo)', () => {
  const media1: MediaBlock = { id: 'm1', type: 'media', kind: 'image', url: 'a.png', options: [] };
  const media2: MediaBlock = { id: 'm2', type: 'media', kind: 'image', url: 'b.png', options: [] };
  const presentation = presentationWith([{ id: 'slide-0', blocks: [media1, media2] }]);

  const result = verifica(presentation, undefined);
  assert.equal(result.ok, false);
  assert.ok(result.issues.some((i) => i.includes('slide-0') && i.includes('media')));
});

test('il Verificatore blocca un numero nel testo senza fonte dichiarata nelle note', () => {
  const text: TextBlock = { id: 't1', type: 'text', markdown: 'Il mercato vale 42 milioni di euro.' };
  const presentation = presentationWith([{ id: 'slide-0', blocks: [text] }]);

  const result = verifica(presentation, undefined);
  assert.equal(result.ok, false);
  assert.ok(result.issues.some((i) => i.includes('slide-0') && i.includes('fonte')));
});

test('il Verificatore accetta un numero con fonte dichiarata nelle note', () => {
  const text: TextBlock = { id: 't1', type: 'text', markdown: 'Il mercato vale 42 milioni di euro.' };
  const notes: SpeakerNotesBlock = { id: 'n1', type: 'speaker-notes', markdown: 'Fonte: rapporto di settore 2026.' };
  const presentation = presentationWith([{ id: 'slide-0', blocks: [text, notes] }]);

  const result = verifica(presentation, undefined);
  assert.equal(result.ok, true, result.issues.join('; '));
});

test('il Verificatore segnala una durata non rispettata (slide troppo poche per i minuti richiesti)', () => {
  const presentation = presentationWith([{ id: 'slide-0', blocks: [] }]);
  const result = verifica(presentation, 12); // 12 minuti -> attese ~8 slide
  assert.equal(result.ok, false);
  assert.ok(result.issues.some((i) => i.includes('durata')));
});
