import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  mkdtempSync,
  rmSync,
  existsSync,
  writeFileSync,
  readFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { exportHypeToDirectory, HypeExportError } from '../src/hype/exportDirectory.ts';
import type { Presentation } from '../src/schema/types.ts';

function presentationWithMedia(url: string, kind: 'image' | 'video' = 'image'): Presentation {
  return {
    formatVersion: '0.1.0',
    id: 'pres-mediastore',
    title: 'Prova MediaStore',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    slides: [
      {
        id: 's1',
        blocks: [{ id: 'b1', type: 'media', kind, url, options: [] }],
      },
    ],
  };
}

test('exportHypeToDirectory senza mediaSources: comportamento storico, cartelle create ma vuote (retrocompatibile)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dl-mediastore-legacy-'));
  try {
    const p = presentationWithMedia('logo.png');
    const result = exportHypeToDirectory(p, dir);
    assert.ok(existsSync(result.imagesDir));
    assert.ok(!existsSync(join(result.imagesDir, 'logo.png')), 'nessun file copiato senza mediaSources');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('exportHypeToDirectory con mediaSources: copia i byte veri in images/', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dl-mediastore-copy-'));
  const srcDir = mkdtempSync(join(tmpdir(), 'dl-mediastore-src-'));
  try {
    const srcPath = join(srcDir, 'logo-vero.png');
    writeFileSync(srcPath, 'contenuto finto del logo (byte reali per il test)');

    const p = presentationWithMedia('logo.png');
    const result = exportHypeToDirectory(p, dir, { 'logo.png': srcPath });

    const destPath = join(result.imagesDir, 'logo.png');
    assert.ok(existsSync(destPath), 'il file deve essere stato copiato in images/');
    assert.equal(readFileSync(destPath, 'utf8'), readFileSync(srcPath, 'utf8'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(srcDir, { recursive: true, force: true });
  }
});

test('exportHypeToDirectory con mediaSources: copia un video in videos/', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dl-mediastore-video-'));
  const srcDir = mkdtempSync(join(tmpdir(), 'dl-mediastore-videosrc-'));
  try {
    const srcPath = join(srcDir, 'clip-sorgente.mp4');
    writeFileSync(srcPath, 'bytes finti di un video');

    const p = presentationWithMedia('demo.mp4', 'video');
    const result = exportHypeToDirectory(p, dir, { 'demo.mp4': srcPath });

    assert.ok(existsSync(join(result.videosDir, 'demo.mp4')));
    assert.ok(!existsSync(join(result.imagesDir, 'demo.mp4')), 'un video non deve finire in images/');
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(srcDir, { recursive: true, force: true });
  }
});

test('exportHypeToDirectory con mediaSources: errore chiaro se un media referenziato non è nella mappa', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dl-mediastore-missing-entry-'));
  try {
    const p = presentationWithMedia('mancante.png');
    assert.throws(
      () => exportHypeToDirectory(p, dir, {}),
      (err: unknown) => err instanceof HypeExportError && /mancante\.png/.test((err as Error).message),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('exportHypeToDirectory con mediaSources: errore chiaro se il file sorgente non esiste sul disco', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dl-mediastore-missing-file-'));
  try {
    const p = presentationWithMedia('logo.png');
    assert.throws(
      () => exportHypeToDirectory(p, dir, { 'logo.png': '/percorso/che/non/esiste/logo.png' }),
      (err: unknown) => err instanceof HypeExportError && /non esiste/.test((err as Error).message),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
