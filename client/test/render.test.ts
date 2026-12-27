import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderStaticHtml } from '../src/renderer/render.ts';
import type { Presentation } from '../src/schema/types.ts';

function samplePresentation(): Presentation {
  return {
    formatVersion: '0.1.0',
    id: 'pres-render',
    title: 'Presentazione & <test>',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    slides: [
      { id: 's1', blocks: [{ id: 'b1', type: 'title', text: 'Slide uno', level: 1 }] },
      { id: 's2', blocks: [{ id: 'b2', type: 'title', text: 'Slide due', level: 1 }] },
      { id: 's3', blocks: [{ id: 'b3', type: 'title', text: 'Slide tre', level: 1 }] },
    ],
  };
}

test('renderStaticHtml produce una sezione per slide', () => {
  const html = renderStaticHtml(samplePresentation());
  const matches = html.match(/class="dl-slide"/g) ?? [];
  assert.equal(matches.length, 3);
});

test('renderStaticHtml include la navigazione da tastiera (frecce)', () => {
  const html = renderStaticHtml(samplePresentation());
  assert.match(html, /ArrowRight/);
  assert.match(html, /ArrowLeft/);
});

test('renderStaticHtml fa l\'escape dell\'HTML nel titolo', () => {
  const html = renderStaticHtml(samplePresentation());
  assert.match(html, /Presentazione &amp; &lt;test&gt;/);
  assert.doesNotMatch(html, /<title>Presentazione & <test><\/title>/);
});

test('renderStaticHtml nasconde le note del relatore allo spettatore', () => {
  const p = samplePresentation();
  p.slides[0].blocks.push({ id: 'n1', type: 'speaker-notes', markdown: 'nota segreta' });
  const html = renderStaticHtml(p);
  assert.match(html, /dl-speaker-notes" hidden/);
});

test('renderStaticHtml rende un blocco media immagine con <img> e data-options', () => {
  const p = samplePresentation();
  p.slides[0].blocks.push({
    id: 'm1',
    type: 'media',
    kind: 'image',
    url: 'https://example.com/foto.png',
    options: ['fit', 'background=#ffffff'],
  });
  const html = renderStaticHtml(p);
  assert.match(html, /<img src="https:\/\/example\.com\/foto\.png">/);
  assert.match(html, /data-options="fit background=#ffffff"/);
});

test('renderStaticHtml rende un blocco media video con loop/muted da options (autoplay di default, come da README Hype)', () => {
  const p = samplePresentation();
  p.slides[0].blocks.push({
    id: 'm2',
    type: 'media',
    kind: 'video',
    url: 'demo.mp4',
    options: ['loop', 'muted'],
  });
  const html = renderStaticHtml(p);
  assert.match(html, /<video src="demo\.mp4" autoplay loop muted controls>/);
});

test('renderStaticHtml rispetta autoplay=false nelle options del video', () => {
  const p = samplePresentation();
  p.slides[0].blocks.push({
    id: 'm3',
    type: 'media',
    kind: 'video',
    url: 'demo2.mp4',
    options: ['autoplay=false'],
  });
  const html = renderStaticHtml(p);
  assert.match(html, /<video src="demo2\.mp4" controls>/);
  assert.doesNotMatch(html, /demo2\.mp4" autoplay/);
});

test('renderStaticHtml rende un blocco code con l\'escape del contenuto', () => {
  const p = samplePresentation();
  p.slides[0].blocks.push({ id: 'c1', type: 'code', lang: 'ruby', code: 'a < b && "x"' });
  const html = renderStaticHtml(p);
  assert.match(html, /data-lang="ruby"/);
  assert.match(html, /a &lt; b &amp;&amp; &quot;x&quot;/);
});

test('renderStaticHtml rende un blocco svg senza escape (markup vettoriale fidato)', () => {
  const p = samplePresentation();
  p.slides[0].blocks.push({
    id: 'sv1',
    type: 'svg',
    markup: '<svg viewBox="0 0 10 10"><rect fill="var(--accent)"/></svg>',
  });
  const html = renderStaticHtml(p);
  assert.match(html, /<div class="dl-block dl-svg"><svg viewBox="0 0 10 10">/);
});
