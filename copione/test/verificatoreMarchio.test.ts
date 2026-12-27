import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { caricaMarchio } from '../../client/src/brand/marchio.ts';
import { importHype } from '../../client/src/hype/hype.ts';
import { createEmptyPresentation } from '../../client/src/schema/types.ts';
import { preparaSlideDaDomanda } from '../src/domandaSlide.ts';
import { runRound, addHumanMessage } from '../src/orchestrator.ts';
import { parseBrief } from '../src/context.ts';
import { emptyPiano } from '../src/piano.ts';
import { FakeDeterministicProvider, type LlmProvider } from '../src/provider.ts';
import { ensureTranscript } from '../src/transcript.ts';
import { applicaMarchio, controllaMarchio, correggiMarkdown } from '../src/roles/verificatoreMarchio.ts';
import { verifica } from '../src/roles/verificatore.ts';

const RADICE = join(import.meta.dirname, '..', '..');
const CARTELLA = join(RADICE, 'examples', 'marchi', 'fiumelento');
const marchio = caricaMarchio(CARTELLA);
const leggi = (md: string) => importHype(md, 'p', '');

const FUORI = `---
title: "Prova"
theme: nord
autore: "resta com'è"
---

# Siamo rivoluzionari

Una soluzione a 360 gradi per tutti!

---

## Un disegno

\`\`\`svg
<svg viewBox="0 0 10 10"><title>Prova</title><rect width="5" height="5" fill="#0d6f6a"/><circle r="2" stroke="white" style="fill: #b33"/></svg>
\`\`\`

---

## Un titolo decisamente troppo lungo per stare bene sullo schermo di una sala

![position=top-left size=2%](logo-vecchio.png)

${'parola '.repeat(60).trim()}
`;

test('il Verificatore indica slide, regola, problema e proposta', () => {
  const r = controllaMarchio(leggi(FUORI), marchio);
  const trova = (slide: number, regola: string, re: RegExp) => assert.ok(r.some((x) => x.slide === slide && x.regola === regola && re.test(`${x.problema} → ${x.proposta}`)), `${slide} ${regola} ${re}\n${JSON.stringify(r, null, 1)}`);
  trova(0, 'dichiarazione', /non dichiara il marchio "fiumelento"/);
  trova(0, 'colori', /color_accent: #0b6b68/);
  trova(0, 'carattere', /font: "Inter"/);
  trova(1, 'tono', /"a 360 gradi"/);
  trova(1, 'tono', /punto esclamativo/);
  trova(2, 'colori', /#0d6f6a.*var\(--accent\) per #0d6f6a/);
  trova(3, 'limiti', /titolo di \d+ caratteri, massimo 60/);
  trova(3, 'limiti', /60 parole, massimo 50/);
  trova(3, 'logo', /"logo-vecchio.png" non è un logo del marchio/);
  assert.ok(!r.some((x) => /"rivoluzionario"/.test(x.problema)), 'solo parole intere, non derivati');
  assert.ok(r.filter((x) => x.slide > 0).every((x) => typeof x.slideId === 'string'));
});

test('correggiMarkdown sistema il certo, lascia il resto identico ed è stabile', () => {
  const uno = correggiMarkdown(FUORI, marchio);
  assert.match(uno, /^autore: "resta com'è"$/m);
  assert.match(uno, /^color_accent: #0b6b68$/m);
  assert.match(uno, /per tutti\.$/m);
  assert.match(uno, /fill="var\(--accent\)"/);
  assert.match(uno, /stroke="var\(--background\)" style="fill: var\(--red\)"/);
  assert.match(uno, /!\[position=top-left size=2%\]/, 'le immagini non sono punti esclamativi');
  assert.equal(correggiMarkdown(uno, marchio), uno);
  assert.ok(controllaMarchio(leggi(uno), marchio).every((r) => !r.automatica));
  assert.equal(correggiMarkdown(readFileSync(join(RADICE, 'examples', 'parco-fiumelento.hype.md'), 'utf8'), marchio), readFileSync(join(RADICE, 'examples', 'parco-fiumelento.hype.md'), 'utf8'));
  assert.deepEqual(controllaMarchio(applicaMarchio(leggi(FUORI), marchio), marchio).filter((r) => r.automatica), []);
});

test('verifica: marchio e direttive entrano nell\'esito; la fonte di un widget vale per i suoi numeri', () => {
  const p = leggi('# T\n\n<!-- differen-live:numeri {"fonte":"bilancio","letto":"2026-01-01"} -->\n\n| A | N |\n| --- | --- |\n| uno | 42 |');
  assert.deepEqual(verifica(p, undefined).issues, []);
  assert.equal(verifica(p, undefined, undefined, marchio).ok, false);
  assert.equal(verifica(applicaMarchio(p, marchio), undefined, undefined, marchio).ok, true);
  const senza = leggi('# T\n\n<!-- differen-live:numeri {} -->\n\n| A | N |\n| --- | --- |\n| uno | 42 |');
  assert.match(verifica(senza, undefined).issues.join(), /manca la fonte/);
});

test('Autore: un giro con marchio dà una presentazione che lo rispetta; il tono fuori marchio si riscrive', async () => {
  const giro = async (provider: LlmProvider) => {
    const dir = mkdtempSync(join(tmpdir(), 'copione-marchio-'));
    try {
      const t = join(dir, 'copione.jsonl');
      ensureTranscript(t);
      addHumanMessage(t, 'Presentazione sul parco, 6 minuti.');
      return await runRound(t, createEmptyPresentation('m', 'Il parco'), emptyPiano(), parseBrief('Presentazione sul parco, 6 minuti.'), provider, marchio);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const finto = await giro(new FakeDeterministicProvider());
  assert.deepEqual(controllaMarchio(finto.presentation, marchio), []);
  assert.equal(finto.report.verificaOk, true);

  const sistemi: string[] = [];
  let respinte = 0;
  const modello: LlmProvider = {
    name: 'prova',
    async generate(req) {
      const { system, prompt } = req as { system: string; prompt: string };
      if (/"testo": string, "note": string/.test(system)) {
        sistemi.push(system);
        const rifatto = /ha respinto la stesura/.test(prompt);
        if (rifatto) respinte += 1;
        const ids = [...prompt.matchAll(/id "([^"]+)"/g)].map((m) => m[1]);
        return JSON.stringify({ slides: ids.map((id) => ({ id, testo: rifatto ? 'Il parco è aperto a tutti.' : 'Un progetto rivoluzionario per tutti!', note: 'Dirlo con calma.' })) });
      }
      if (/"slides"/.test(system)) {
        return JSON.stringify({ title: 'Il parco', slides: ['Uno', 'Due', 'Tre', 'Quattro'].map((titolo, i) => ({ id: `slide-${i}`, titolo, scopo: 'mostrare', minuti: 1.5 })) });
      }
      if (/"domande"/.test(system)) return JSON.stringify({ domande: ['Chi paga?', 'Chi pulisce?', 'Quando apre?'].map((domanda) => ({ domanda, risposta: 'Lo dice la presentazione.' })) });
      return 'Fatto.';
    },
  };
  const vero = await giro(modello).catch((e: Error) => e);
  if (vero instanceof Error) assert.fail(vero.message);
  assert.ok(sistemi.every((s) => /Marchio "Parco Fiumelento"/.test(s) && /rivoluzionario/.test(s)), 'chi scrive conosce le regole prima');
  assert.ok(respinte >= 1);
  assert.ok(!JSON.stringify(vero.presentation).includes('rivoluzionario'));
});

test('slide nata dal vivo: esclamativi corretti, parola vietata respinta e riscritta', async () => {
  let stesure = 0;
  const provider: LlmProvider = {
    name: 'prova',
    async generate(req) {
      const { system } = req as { system: string };
      if (/Sei il Verificatore/.test(system)) return '{"ok": true, "problemi": []}';
      assert.match(system, /Marchio "Parco Fiumelento"/);
      stesure += 1;
      return JSON.stringify({ esito: 'presente', titolo: 'Ingresso libero!', testo: stesure === 1 ? 'Un ingresso rivoluzionario e gratuito.' : 'Entrare è gratuito!', note: 'Dirlo piano.', citazioni: [{ slide: 1, testo: "L'ingresso al parco è gratuito" }] });
    },
  };
  const s = await preparaSlideDaDomanda({
    domanda: 'Quanto costa entrare?', provider, marchio,
    materiale: { titolo: 'Parco', slide: [{ numero: 1, titolo: 'Ingresso', testo: "L'ingresso al parco è gratuito.", fonti: [] }] },
  });
  assert.equal(stesure, 2);
  assert.equal(s.titolo, 'Ingresso libero');
  assert.equal(s.testo, 'Entrare è gratuito.');
});

test('comando verifica: exit 1 con rilievi in JSON, --correggi li toglie, exit 0', () => {
  const dir = mkdtempSync(join(tmpdir(), 'verifica-'));
  try {
    const file = join(dir, 'p.md');
    writeFileSync(file, '# Ciao!\n\nTesto semplice.\n');
    const esegui = (...a: string[]) => spawnSync(process.execPath, [join(RADICE, 'copione', 'src', 'cli.ts'), 'verifica', file, ...a], { encoding: 'utf8' });
    const prima = esegui('--marchio', CARTELLA, '--json');
    assert.equal(prima.status, 1, prima.stderr);
    assert.ok(JSON.parse(prima.stdout).rilievi.length >= 4);
    assert.equal(esegui('--correggi').status, 1, '--correggi senza marchio è un errore');
    const dopo = esegui('--marchio', CARTELLA, '--correggi');
    assert.equal(dopo.status, 0, dopo.stdout + dopo.stderr);
    assert.match(readFileSync(file, 'utf8'), /^# Ciao$/m);
    copyFileSync(join(RADICE, 'examples', 'parco-fiumelento.hype.md'), file);
    assert.equal(esegui('--marchio', CARTELLA).status, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
