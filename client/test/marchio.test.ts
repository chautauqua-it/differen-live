import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { caricaMarchio, fileConfinato, leggiMarchio, logoPerFondo, MarchioError } from '../src/brand/marchio.ts';
import { coloriEffettivi, contrasto, TEMI } from '../src/viewer/temi.ts';

const CARTELLA = join(import.meta.dirname, '..', '..', 'examples', 'marchi', 'fiumelento');
const RAW = JSON.parse(readFileSync(join(CARTELLA, 'marchio.json'), 'utf8'));

test('il marchio d\'esempio è valido e sceglie il logo per il proprio fondo', () => {
  const m = caricaMarchio(CARTELLA);
  assert.equal(m.id, 'fiumelento');
  assert.equal(logoPerFondo(m)?.file, 'fiumelento.svg');
  for (const k of ['foreground', 'accent', 'dark_foreground', 'green', 'red', 'magenta', 'cyan']) {
    assert.ok(contrasto(m.colori[k], m.colori.background) >= 4.4, `${k}: ${contrasto(m.colori[k], m.colori.background)}`);
  }
});

test('contrasto insufficiente, colori sconosciuti, percorsi e licenze mancanti: rifiutato, con tutti i motivi', () => {
  const cattivo = structuredClone(RAW);
  cattivo.colori.foreground = '#c8c4b8';
  cattivo.colori.rosso = '#ff0000';
  cattivo.loghi[0].file = '../../segreto.svg';
  delete cattivo.caratteri.testo.licenza;
  assert.throws(() => leggiMarchio(cattivo), (e: Error) => {
    assert.ok(e instanceof MarchioError);
    for (const re of [/contrasto di "foreground"/, /colore sconosciuto: "rosso"/, /senza percorsi/, /manca la "licenza"/]) assert.match(e.message, re);
    return true;
  });
  assert.throws(() => leggiMarchio(null), MarchioError);
});

test('file confinati: niente percorsi, link simbolici verso fuori, nascosti o cartelle', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dl-marchio-'));
  try {
    const dentro = join(dir, 'm');
    mkdirSync(join(dentro, 'sub.svg'), { recursive: true });
    writeFileSync(join(dir, 'segreto.svg'), 'x');
    writeFileSync(join(dentro, 'ok.svg'), 'x');
    writeFileSync(join(dentro, '.env'), 'x');
    symlinkSync(join(dir, 'segreto.svg'), join(dentro, 'link.svg'));
    assert.ok(fileConfinato(dentro, 'ok.svg'));
    for (const n of ['../segreto.svg', 'link.svg', '.env', 'sub.svg', '', '..', 'manca.svg', 'a\0.svg']) assert.equal(fileConfinato(dentro, n), undefined, n);
    assert.equal(fileConfinato(dentro, 'ok.svg', 0), undefined, 'troppo grande');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('colori: tema di Omarchy, poi front matter, poi marchio; valori non #rrggbb ignorati', () => {
  assert.equal(coloriEffettivi('nord').background, TEMI.nord.background);
  assert.equal(coloriEffettivi('nord', { accent: '#ABCDEF', background: 'url(x)' }).accent, '#abcdef');
  assert.equal(coloriEffettivi('nord', { background: 'url(x)' }).background, TEMI.nord.background);
  assert.equal(coloriEffettivi('nord', { accent: '#abcdef' }, { accent: '#111111' }).accent, '#111111');
  for (const [nome, t] of Object.entries(TEMI)) {
    assert.ok(contrasto(t.foreground, t.background) >= 4.5, nome);
    assert.ok(contrasto(t.dark_foreground, t.background) >= 4.5, `${nome}: testo secondario ${contrasto(t.dark_foreground, t.background)}`);
  }
});
