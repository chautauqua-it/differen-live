import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';

import { exportHype, importHype } from '../src/hype/hype.ts';
import { pulisciSvg } from '../src/viewer/svg.ts';
import { codiceHtml, inlineHtml, leggiTabella, testoHtml } from '../src/viewer/markdown.ts';
import { dataLettura, leggiNumero } from '../src/viewer/widget.ts';
import { controllaDirettive, vistaSlide } from '../src/viewer/vista.ts';

const ESEMPIO = readFileSync(join(import.meta.dirname, '..', '..', 'examples', 'parco-fiumelento.hype.md'), 'utf8');
const vistaDi = (md: string, i = 0) => vistaSlide(importHype(md, 'p', 'P').slides[i], i);

test('svg: script, gestori, link esterni, foreignObject e stili pericolosi spariscono', () => {
  const ostili = [
    '<svg viewBox="0 0 1 1"><script>alert(1)</script><rect width="1"/></svg>',
    '<svg onload="alert(1)"><rect width="1" onclick=\'alert(1)\'/></svg>',
    '<svg><a href="javascript:alert(1)"><rect width="1"/></a><rect width="1"/></svg>',
    '<svg><foreignObject><iframe src="https://male.example"></iframe></foreignObject><rect width="1"/></svg>',
    '<svg><image href="https://male.example/x.png"/><use href="https://male.example/x.svg#a"/><rect width="1"/></svg>',
    '<svg><rect width="1" style="background:url(https://male.example)" fill="url(https://male.example#a)"/></svg>',
    '<svg><style>@import "https://male.example";</style><rect width="1"/></svg>',
    '<svg><animate attributeName="href" values="javascript:alert(1)"/><set attributeName="onclick" to="x"/><rect width="1"/></svg>',
    '<svg><rect width="1"/><text>&lt;script&gt;alert(1)&lt;/script&gt;</text></svg>',
    '<svg><title><![CDATA[<script>alert(1)</script>]]></title><rect width="1"/></svg>',
    '<svg><scr<script>ipt>alert(1)</script><rect width="1"/></svg>',
    '<svg><rect width="1"/></svg><img src=x onerror=alert(1)>',
    '<svg><rect fill="&#106;avascript:alert(1)" width="1"/></svg>',
    '<SVG><rect/></SVG><script>alert(1)</script>',
  ];
  for (const s of ostili) {
    const p = pulisciSvg(s);
    assert.doesNotMatch(p, /<script|<iframe|<img|<image|<a[ >]|<style|<foreign|<animate|<set|\son\w+=|javascript:|male\.example|@import/i, `${s}\n-> ${p}`);
  }
  assert.equal(pulisciSvg('testo'), '');
  assert.equal(pulisciSvg(`<svg>${'<g>'.repeat(5000)}</svg>`), '', 'troppi elementi');
});

test('svg: disegno normale intatto, id resi unici, elementi non chiusi richiusi, stile ammesso come attributo', () => {
  assert.equal(
    pulisciSvg('<svg viewBox="0 0 9 9"><defs><linearGradient id="g"><stop offset="0" stop-color="var(--accent)"/></linearGradient></defs><rect fill="url(#g)" style="stroke: red; position: fixed"/><g><path d="M0 0"', 's1-'),
    '<svg viewBox="0 0 9 9"><defs><linearGradient id="s1-g"><stop offset="0" stop-color="var(--accent)"></stop></linearGradient></defs><rect fill="url(#s1-g)" stroke="red"></rect><g></g></svg>',
  );
});

test('markdown: HTML mostrato come testo, stile di Hype, tabelle, elenchi annidati', () => {
  assert.equal(inlineHtml('<img src=x onerror=alert(1)> **a** *b* _c_ `<d>` snake_case_ok'), '&lt;img src=x onerror=alert(1)&gt; <strong>a</strong> <em>b</em> <u>c</u> <code>&lt;d&gt;</code> snake_case_ok');
  assert.equal(inlineHtml('[qui](javascript:alert`1`)').includes('href'), false);
  assert.equal(testoHtml('- a\n  - b\n- c'), '<ul><li>a<ul><li>b</li></ul></li><li>c</li></ul>');
  assert.equal(testoHtml('> uno\n> due'), '<blockquote>uno<br>due</blockquote>');
  assert.deepEqual(leggiTabella('| A | B |\n| :-: | ---: |\n| x \\| y | 2 |'), { intestazioni: ['A', 'B'], allineamenti: ['centro', 'destra'], righe: [['x | y', '2']] });
  assert.equal(leggiTabella('| solo una riga |'), undefined);
  assert.match(codiceHtml('x = "<b>" # nota', 'python'), /<span class="dl-k-stringa">&quot;&lt;b&gt;&quot;<\/span> <span class="dl-k-commento"># nota<\/span>/);
});

test('numeri e date italiane; date impossibili rifiutate', () => {
  assert.deepEqual(['18.400', '63 %', '3,5 m', '€ 1.234,50', '−7', '1.5', 'ferma'].map(leggiNumero), [18400, 63, 3.5, 1234.5, -7, 1.5, undefined]);
  assert.equal(dataLettura('2026-11-30T09:15'), '30/11/2026, 09:15');
  for (const d of ['2026-02-30', '30/11/2026', '2026-11-30T25:00', 5, undefined]) assert.equal(dataLettura(d), undefined);
});

test('widget: dati dalla tabella, fonte e data visibili, nessuno stile in linea; dati rotti = tabella normale', () => {
  const v = vistaDi('## T\n\n<!-- differen-live:barre {"fonte":"Conteggio <b>","letto":"2026-11-30"} -->\n\n| A | N |\n| --- | --- |\n| uno | 10 |\n| due | 5 |');
  assert.equal(v.layout, 'dati');
  assert.match(v.html, /Fonte: Conteggio &lt;b&gt; · letto il 30\/11\/2026/);
  assert.match(v.html, /class="dl-pieno" width="50"/);
  assert.doesNotMatch(v.html, /style=/);
  const rotto = vistaDi('## T\n\n<!-- differen-live:barre {"fonte":"x","letto":"2026-11-30"} -->\n\n| A | N |\n| --- | --- |\n| uno | boh |');
  assert.match(rotto.html, /<table/);
  assert.match(vistaDi('## T\n\n<!-- differen-live:numeri {} -->\n\n| A | N |\n| --- | --- |\n| uno | 3 |').html, /Fonte non dichiarata · data di lettura non dichiarata/);
});

test('vista: le note del relatore e le direttive non entrano mai nell\'HTML pubblico', () => {
  const p = importHype(`${ESEMPIO}\n\n---\n\n## X\n\n<!-- differen-live:boh {rotto -->\n\n<!-- SEGRETO-42 -->`, 'p', 'P');
  p.slides.forEach((s, i) => {
    const note = s.blocks.filter((b) => b.type === 'speaker-notes').map((b) => (b.type === 'speaker-notes' ? b.markdown : ''));
    const v = JSON.stringify(vistaSlide(s, i));
    for (const n of note) assert.ok(!v.includes(n.slice(0, 25)), `nota nella vista della slide ${i + 1}`);
    assert.doesNotMatch(v, /differen-live:|SEGRETO/);
  });
});

test('passi: conta le voci di primo livello e quelle di un widget', () => {
  const v = vistaDi('## T\n\n<!-- differen-live:passi {} -->\n\n- a\n  - a1\n- b');
  assert.equal(v.passi, 2);
  assert.match(v.html, /<li data-passo="1">a<ul><li>a1/);
  assert.equal(vistaDi('## T\n\n<!-- differen-live:passi {} -->\n\n<!-- differen-live:numeri {"fonte":"f","letto":"2026-01-01"} -->\n\n| A | N |\n| --- | --- |\n| u | 1 |\n| d | 2 |').passi, 2);
  assert.equal(vistaDi('## T\n\n- a\n- b').passi, 0);
});

test('media: solo nomi di file, mai percorsi o indirizzi; opzioni di Hype rispettate', () => {
  for (const cattivo of ['../../etc/passwd.png', 'https://male.example/a.png', '/etc/a.png', '.nascosto.png', 'a%2f..%2fb.png']) {
    assert.deepEqual(vistaDi(`## T\n\n![](${cattivo})`).media, [], cattivo);
  }
  const v = vistaDi('## T\n\n![position=top-left size=20%](logo.png)');
  assert.deepEqual(v.media, ['logo.png']);
  assert.match(v.html, /dl-p-top-left" data-quota="20"/);
  assert.equal(vistaDi('## Titolo\n\n![](a.jpg)').layout, 'immagine', 'come Hype: con un titolo riempie la slide');
  assert.equal(vistaDi('![](a.jpg)').layout, 'figura');
});

test('direttive: andata e ritorno identico, ">" non chiude il commento, quelle rotte si conservano e si segnalano', () => {
  const md = '# T\n\n<!-- differen-live:tela {"id":"m","nota":"a --> b"} -->'.replace('-->"', '--\\u003e"').replace('a --> b', 'a --\\u003e b');
  const p = importHype(md, 'p', 'P');
  const d = p.slides[0].blocks[1];
  assert.ok(d.type === 'direttiva' && d.dati.nota === 'a --> b');
  const uscita = exportHype(p);
  assert.equal(uscita.match(/-->/g)?.length, 1);
  assert.equal(exportHype(importHype(uscita, 'p', 'P')), uscita);
  const rotta = importHype('# T\n\n<!-- differen-live:tela {id: m} -->', 'p', 'P');
  assert.match(exportHype(rotta), /<!-- differen-live:tela \{id: m\} -->/);
  assert.match(controllaDirettive(rotta)[0].problema, /illeggibile/);
});

test('sondaggio e dato vivo: riesportare un file riletto non ripete il testo di riserva', () => {
  const md = '# T\n\n<!-- differen-live:poll {"question":"Sì?","options":["a","b"]} -->\n\n<!-- differen-live:live-data {"source":"s","fallbackValue":"12"} -->';
  const uno = exportHype(importHype(md, 'p', 'P'));
  assert.equal(exportHype(importHype(uno, 'p', 'P')), uno);
});

test('tela: segnala luoghi fuori, sovrapposti, orfani, tela vuota o senza alternativa statica', () => {
  const problemi = (md: string) => controllaDirettive(importHype(md, 'p', 'P')).map((r) => `${r.slide}: ${r.problema}`).join('\n');
  const tela = '## M\n\n<!-- differen-live:tela {"id":"m"} -->\n\n- uno\n- due';
  const luogo = (x: number, l = 20, t = 'm') => `## L${x}\n\n<!-- differen-live:luogo {"tela":"${t}","x":${x},"y":10,"l":${l}} -->\n\nTesto.`;
  const unisci = (...s: string[]) => s.join('\n\n---\n\n');
  assert.equal(problemi(unisci(tela, luogo(5), luogo(40))), '');
  assert.match(problemi(unisci(tela, luogo(5), luogo(10))), /3: luogo sovrapposto a quello della slide 2/);
  assert.match(problemi(unisci(tela, luogo(90))), /2: luogo: posizione mancante o fuori/);
  assert.match(problemi(unisci(tela, luogo(5, 20, 'altra'))), /non è dichiarata prima/);
  assert.match(problemi(tela), /1: tela "m" senza luoghi/);
  assert.match(problemi(unisci('## M\n\n<!-- differen-live:tela {"id":"m"} -->', luogo(5))), /manca l'alternativa statica/);
  assert.match(problemi(unisci('## M\n\n<!-- differen-live:tela {"id":"m","sfondo":true} -->\n\n```svg\n<svg viewBox="0 0 4 3"><title>t</title><path d="M0 0"/></svg>\n```', luogo(5))), /non è 16:9/);
});

test('presentazione d\'esempio: il parser Hype la accetta, esportata e riletta è identica, nessun rilievo', () => {
  const p = importHype(ESEMPIO, 'p', '');
  assert.equal(p.slides.length, 14);
  assert.deepEqual(controllaDirettive(p), []);
  const uno = exportHype(p);
  assert.equal(exportHype(importHype(uno, 'p', '')), uno);
  // Chi non conosce le direttive (Hype) trova comunque contenuto visibile in ogni slide.
  const senza = importHype(ESEMPIO.replace(/<!--[\s\S]*?-->/g, ''), 'p', '');
  assert.ok(senza.slides.every((s) => s.blocks.length > 0));
  assert.equal(senza.slides[4].blocks.some((b) => b.type === 'text' && /48\.200/.test(b.markdown)), true);
});

test('camera: il volo parte e arriva esattamente dove deve e, fra luoghi lontani, si allontana', () => {
  const finestra: Record<string, unknown> = {};
  vm.runInNewContext(readFileSync(join(import.meta.dirname, '..', 'src', 'viewer', 'palco.js'), 'utf8'), { window: finestra, Math });
  const { volo } = finestra.DifferenPalco as { volo: (a: object, b: object) => { S: number; a: (s: number) => { x: number; y: number; w: number } } };
  const a = { x: 300, y: 300, w: 384 };
  for (const b of [{ x: 1600, y: 500, w: 384 }, { x: 960, y: 540, w: 1920 }, { x: 300, y: 300, w: 1920 }]) {
    const f = volo(a, b);
    for (const [s, meta] of [[0, a], [f.S, b]] as const) {
      const c = f.a(s);
      assert.ok(Math.abs(c.x - meta.x) < 0.5 && Math.abs(c.y - meta.y) < 0.5 && Math.abs(c.w - meta.w) < 0.5, JSON.stringify([c, meta]));
    }
  }
  const lontano = volo(a, { x: 1600, y: 500, w: 384 });
  assert.ok(lontano.a(lontano.S / 2).w > 800, 'a metà strada si vede da dove a dove si va');
});
