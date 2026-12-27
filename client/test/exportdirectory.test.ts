import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, statSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { exportHypeToDirectory, HypeExportError } from '../src/hype/exportDirectory.ts';
import type { Presentation } from '../src/schema/types.ts';

function presentationWith(blocks: Presentation['slides'][number]['blocks']): Presentation {
  return {
    formatVersion: '0.1.0',
    id: 'pres-dir',
    title: 'Prova cartella',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    slides: [{ id: 's1', blocks }],
  };
}

test('exportHypeToDirectory crea presentation.md + images/ + videos/ con media per nome file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dl-export-dir-'));
  try {
    const p = presentationWith([
      { id: 'b1', type: 'title', text: 'Logo', level: 1 },
      { id: 'b2', type: 'media', kind: 'image', url: 'logo.png', options: [] },
    ]);
    const result = exportHypeToDirectory(p, dir);

    assert.ok(existsSync(result.mdPath));
    assert.ok(statSync(result.imagesDir).isDirectory());
    assert.ok(statSync(result.videosDir).isDirectory());

    const md = readFileSync(result.mdPath, 'utf8');
    assert.match(md, /!\[\]\(logo\.png\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('exportHypeToDirectory rifiuta un media con URL (Hype vuole solo nomi file)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dl-export-dir-url-'));
  try {
    const p = presentationWith([
      { id: 'b1', type: 'media', kind: 'image', url: 'https://example.com/logo.png', options: [] },
    ]);
    assert.throws(() => exportHypeToDirectory(p, dir), HypeExportError);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('exportHypeToDirectory rifiuta un media con percorso (serve solo il nome del file)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dl-export-dir-path-'));
  try {
    const p = presentationWith([
      { id: 'b1', type: 'media', kind: 'image', url: 'sub/dir/logo.png', options: [] },
    ]);
    assert.throws(() => exportHypeToDirectory(p, dir), HypeExportError);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('exportHypeToDirectory accetta un video per nome file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dl-export-dir-video-'));
  try {
    const p = presentationWith([
      { id: 'b1', type: 'media', kind: 'video', url: 'demo.mp4', options: ['loop'] },
    ]);
    const result = exportHypeToDirectory(p, dir);
    const md = readFileSync(result.mdPath, 'utf8');
    assert.match(md, /!\[loop\]\(demo\.mp4\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
