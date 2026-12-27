import { test } from 'node:test';
import assert from 'node:assert/strict';
import { importHype, exportHype, HypeImportError } from '../src/hype/hype.ts';
import type { Presentation } from '../src/schema/types.ts';

test('import: slide separator "---" con riga vuota prima e dopo', () => {
  const md = [
    '# Prima slide',
    '',
    'Testo della prima slide.',
    '',
    '---',
    '',
    '# Seconda slide',
    '',
    'Testo della seconda.',
  ].join('\n');

  const p = importHype(md, 'pres-1', 'Prova');
  assert.equal(p.slides.length, 2);
  assert.equal(p.slides[0].blocks[0].type, 'title');
  assert.equal((p.slides[0].blocks[0] as any).text, 'Prima slide');
  assert.equal(p.slides[1].blocks[0].type, 'title');
  assert.equal((p.slides[1].blocks[0] as any).text, 'Seconda slide');
});

test('import: commento nascosto senza prefisso diventa nota del relatore (sintassi confermata nel README Hype)', () => {
  const md = [
    '# Slide con nota',
    '',
    'Testo visibile.',
    '',
    '<!-- Ricordati di menzionare il cliente X -->',
  ].join('\n');

  const p = importHype(md, 'pres-2', 'Prova note');
  const notes = p.slides[0].blocks.filter((b) => b.type === 'speaker-notes');
  assert.equal(notes.length, 1);
  assert.equal((notes[0] as any).markdown, 'Ricordati di menzionare il cliente X');
});

test('import: media nativo senza opzioni diventa blocco media (non più un alt-text)', () => {
  const md = '![](https://example.com/gatto.png)';
  const p = importHype(md, 'pres-3', 'Prova immagine');
  assert.equal(p.slides[0].blocks[0].type, 'media');
  const media = p.slides[0].blocks[0] as any;
  assert.equal(media.url, 'https://example.com/gatto.png');
  assert.equal(media.kind, 'image');
  assert.deepEqual(media.options, []);
});

test('import: opzioni di layout tra le quadre vengono conservate come token, non come alt-text', () => {
  const md = '![fit background=#ffffff](diagram.png)';
  const p = importHype(md, 'pres-opts', 'Prova opzioni');
  const media = p.slides[0].blocks[0] as any;
  assert.equal(media.type, 'media');
  assert.deepEqual(media.options, ['fit', 'background=#ffffff']);
});

test('import: video riconosciuto da estensione, opzioni loop/muted conservate', () => {
  const md = '![loop muted](demo.mp4)';
  const p = importHype(md, 'pres-video', 'Prova video');
  const media = p.slides[0].blocks[0] as any;
  assert.equal(media.kind, 'video');
  assert.deepEqual(media.options, ['loop', 'muted']);
});

test('import: più di un media nella stessa slide è un errore (Hype: un solo media per slide)', () => {
  const md = ['![](uno.png)', '', '![](due.png)'].join('\n');
  assert.throws(() => importHype(md, 'pres-multi', 'Due media'), HypeImportError);
});

test('import: estensione differen-live (poll) in commento viene recuperata', () => {
  const payload = { question: 'Vi piace?', options: ['Sì', 'No'] };
  const md = `# Sondaggio\n\n<!-- differen-live:poll ${JSON.stringify(payload)} -->`;
  const p = importHype(md, 'pres-4', 'Prova sondaggio');
  const poll = p.slides[0].blocks.find((b) => b.type === 'poll');
  assert.ok(poll, 'il blocco poll deve essere stato ricostruito');
  assert.equal((poll as any).question, 'Vi piace?');
  assert.deepEqual((poll as any).options, ['Sì', 'No']);
});

test('REGRESSIONE (26/12): un "---" dentro un code fence NON spezza la slide', () => {
  // Verificato manualmente che il codice del commit precedente fallisse
  // proprio su questo caso (2 slide invece di 1) prima di questa correzione.
  const md = ['# Slide unica', '', '```text', 'prima', '', '---', '', 'dopo', '```'].join('\n');

  const p = importHype(md, 'pres-regression', 'Regressione fence');
  assert.equal(p.slides.length, 1, 'il --- dentro il fence non deve creare una seconda slide');
  const code = p.slides[0].blocks.find((b) => b.type === 'code');
  assert.ok(code, 'il blocco code deve esistere');
  assert.equal((code as any).code, 'prima\n\n---\n\ndopo');
});

test('import: fence ```svg diventa blocco svg, markup intatto (var(--accent) ecc.)', () => {
  const md = [
    '# Grafico',
    '',
    '```svg',
    '<svg viewBox="0 0 300 120">',
    '  <rect fill="var(--accent)"/>',
    '</svg>',
    '```',
  ].join('\n');

  const p = importHype(md, 'pres-svg', 'Prova svg');
  const svg = p.slides[0].blocks.find((b) => b.type === 'svg');
  assert.ok(svg);
  assert.match((svg as any).markup, /var\(--accent\)/);
  assert.match((svg as any).markup, /<svg viewBox="0 0 300 120">/);
});

test('import: tabella pipe GitHub resta intatta dentro il testo', () => {
  const md = [
    '# Prezzi',
    '',
    '| Plan | Price | Seats |',
    '| --- | :---: | ---: |',
    '| Basic | $9 | 1 |',
    '| Team | $29 | 10 |',
  ].join('\n');

  const p = importHype(md, 'pres-table', 'Prova tabella');
  const text = p.slides[0].blocks.find(
    (b) => b.type === 'text' && (b as any).markdown.includes('| Plan |'),
  );
  assert.ok(text, 'la tabella deve comparire intatta nel blocco di testo');
  assert.match((text as any).markdown, /\| Basic \| \$9 \| 1 \|/);
  assert.match((text as any).markdown, /\| --- \| :---: \| ---: \|/);
});

test('andata e ritorno: export(import(x)) preserva i blocchi semanticamente', () => {
  const original = [
    '# Titolo',
    '',
    'Un paragrafo con **grassetto** e testo normale.',
    '',
    '![fit](https://example.com/foto.png)',
    '',
    '<!-- Nota solo per il relatore -->',
    '',
    '---',
    '',
    '## Seconda slide',
    '',
    'Altro testo.',
  ].join('\n');

  const imported = importHype(original, 'pres-rt', 'Round trip');
  const exported = exportHype(imported);
  const reimported = importHype(exported, 'pres-rt-2', 'Round trip 2');

  function simplify(p: Presentation) {
    return p.slides.map((s) => s.blocks.map(({ id, ...rest }) => rest));
  }
  assert.deepEqual(simplify(reimported), simplify(imported));
});

test('andata e ritorno completo: tutte le forme del README Hype (opzioni media, svg, tabella, code con "---", gif, nota)', () => {
  const original = [
    '# Requests per second',
    '',
    '```svg',
    '<svg viewBox="0 0 300 120">',
    '  <rect x="20" y="60" width="60" height="60" fill="var(--dark-foreground)"/>',
    '  <rect x="120" y="20" width="60" height="100" fill="var(--accent)"/>',
    '</svg>',
    '```',
    '',
    '---',
    '',
    '# Show the code',
    '',
    '```ruby',
    'class Presentation',
    '',
    '---',
    '',
    '  def next_slide',
    '    slides.next',
    '  end',
    'end',
    '```',
    '',
    '---',
    '',
    '# Prices',
    '',
    '| Plan | Price | Seats |',
    '| --- | :---: | ---: |',
    '| Basic | $9 | 1 |',
    '| Team | $29 | 10 |',
    '',
    '---',
    '',
    '![fit background=#ffffff](diagram.png)',
    '',
    '# A headline over a background',
    '',
    '---',
    '',
    '![loop muted](demo.mp4)',
    '',
    '---',
    '',
    '![](funny.gif)',
    '',
    '<!-- Nota: aspettare la risata prima di andare avanti -->',
  ].join('\n');

  const imported = importHype(original, 'kitchen-sink', 'Tutte le forme');
  assert.equal(imported.slides.length, 6);

  // slide 1: svg preservato intatto
  const svgBlock = imported.slides[0].blocks.find((b) => b.type === 'svg');
  assert.ok(svgBlock);
  assert.match((svgBlock as any).markup, /var\(--accent\)/);

  // slide 2: il code block contiene un "---" che NON deve spezzare la slide
  const codeBlock = imported.slides[1].blocks.find((b) => b.type === 'code');
  assert.ok(codeBlock, 'il code block deve esistere nella sua slide');
  assert.equal((codeBlock as any).lang, 'ruby');
  assert.match((codeBlock as any).code, /\n---\n/);

  // slide 3: tabella preservata così com'è
  const textWithTable = imported.slides[2].blocks.find(
    (b) => b.type === 'text' && (b as any).markdown.includes('| Plan |'),
  );
  assert.ok(textWithTable);
  assert.match((textWithTable as any).markdown, /\| Basic \| \$9 \| 1 \|/);

  // slide 4: media con opzioni di layout (non testo alternativo)
  const mediaBg = imported.slides[3].blocks.find((b) => b.type === 'media') as any;
  assert.deepEqual(mediaBg.options, ['fit', 'background=#ffffff']);
  assert.equal(mediaBg.kind, 'image');

  // slide 5: video con loop+muted
  const mediaVideo = imported.slides[4].blocks.find((b) => b.type === 'media') as any;
  assert.equal(mediaVideo.kind, 'video');
  assert.deepEqual(mediaVideo.options, ['loop', 'muted']);

  // slide 6: gif come media immagine + nota nascosta
  const mediaGif = imported.slides[5].blocks.find((b) => b.type === 'media') as any;
  assert.equal(mediaGif.kind, 'image');
  const note = imported.slides[5].blocks.find((b) => b.type === 'speaker-notes');
  assert.equal((note as any).markdown, 'Nota: aspettare la risata prima di andare avanti');

  // andata e ritorno: esporta e reimporta, verifica coerenza strutturale
  const exported = exportHype(imported);
  const reimported = importHype(exported, 'kitchen-sink-2', 'Tutte le forme 2');
  function simplify(p: Presentation) {
    return p.slides.map((s) => s.blocks.map(({ id, ...rest }) => rest));
  }
  assert.deepEqual(simplify(reimported), simplify(imported));
});

test('andata e ritorno: blocco dato-vivo (estensione differen-live) sopravvive a export+import', () => {
  const p: Presentation = {
    formatVersion: '0.1.0',
    id: 'pres-live',
    title: 'Dati vivi',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    slides: [
      {
        id: 's1',
        blocks: [
          { id: 'b1', type: 'title', text: 'Demo', level: 1 },
          {
            id: 'b2',
            type: 'live-data',
            source: 'erp-margine',
            lastFetchedAt: '2026-12-26T10:00:00.000Z',
            fallbackValue: '42%',
          },
        ],
      },
    ],
  };

  const exported = exportHype(p);
  const reimported = importHype(exported, p.id, p.title);
  const liveData = reimported.slides[0].blocks.find((b) => b.type === 'live-data') as any;
  assert.equal(liveData.source, 'erp-margine');
  assert.equal(liveData.fallbackValue, '42%');
});
