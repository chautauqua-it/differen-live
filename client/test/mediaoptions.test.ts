import { test } from 'node:test';
import assert from 'node:assert/strict';
import { importHype, HypeImportError } from '../src/hype/hype.ts';

test('import: opzioni overlay e poster vengono lette come token validi', () => {
  const md = ['![overlay=0.5](photo.jpg)', '', '---', '', '![poster=still.png](demo.mp4)'].join(
    '\n',
  );
  const p = importHype(md, 'pres-overlay', 'Prova overlay/poster');
  const media1 = p.slides[0].blocks.find((b) => b.type === 'media') as any;
  const media2 = p.slides[1].blocks.find((b) => b.type === 'media') as any;
  assert.deepEqual(media1.options, ['overlay=0.5']);
  assert.deepEqual(media2.options, ['poster=still.png']);
});

test('import: placement (position/size) combinato con fit è un errore (non combinabile, spec Hype)', () => {
  const md = '![position=top-right fit](logo.png)';
  assert.throws(() => importHype(md, 'pres-bad-1', 'Prova'), HypeImportError);
});

test('import: placement combinato con span è un errore', () => {
  const md = '![size=20% span](logo.png)';
  assert.throws(() => importHype(md, 'pres-bad-2', 'Prova'), HypeImportError);
});

test('import: placement combinato con background è un errore', () => {
  const md = '![position=bottom-left background=#ffffff](logo.png)';
  assert.throws(() => importHype(md, 'pres-bad-3', 'Prova'), HypeImportError);
});

test('import: placement combinato con overlay è un errore', () => {
  const md = '![position=center overlay=0.3](logo.png)';
  assert.throws(() => importHype(md, 'pres-bad-4', 'Prova'), HypeImportError);
});

test('import: placement da solo (senza fit/span/background/overlay) è valido', () => {
  const md = '![position=top-right size=10%](logo.png)';
  const p = importHype(md, 'pres-ok-placement', 'Prova placement valido');
  const media = p.slides[0].blocks.find((b) => b.type === 'media') as any;
  assert.deepEqual(media.options, ['position=top-right', 'size=10%']);
});

test('import: fit/span/background/overlay senza placement restano validi', () => {
  const md = '![fit background=blur overlay=0.5](photo.jpg)';
  const p = importHype(md, 'pres-ok-fit', 'Prova fit valido');
  const media = p.slides[0].blocks.find((b) => b.type === 'media') as any;
  assert.deepEqual(media.options, ['fit', 'background=blur', 'overlay=0.5']);
});
