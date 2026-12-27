import { strict as assert } from 'node:assert';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { createEmptyPresentation } from '../../client/src/schema/types.ts';
import { exportHype, importHype } from '../../client/src/hype/hype.ts';
import { addHumanMessage, runRound } from '../src/orchestrator.ts';
import { parseBrief } from '../src/context.ts';
import { ensureTranscript, readTranscript } from '../src/transcript.ts';
import { FakeDeterministicProvider } from '../src/provider.ts';
import { emptyPiano } from '../src/piano.ts';
import { verifica } from '../src/roles/verificatore.ts';

function newWorkDir(): string {
  return mkdtempSync(join(tmpdir(), 'copione-test-'));
}

test('un giro completo con il provider finto produce una presentazione esportabile e valida', async () => {
  const dir = newWorkDir();
  const transcriptPath = join(dir, 'copione.jsonl');
  ensureTranscript(transcriptPath);
  const richiesta = 'Presentazione per un cliente, 12 minuti, tema efficienza energetica.';
  addHumanMessage(transcriptPath, richiesta);
  const brief = parseBrief(richiesta);

  let presentation = createEmptyPresentation('inv-01', 'Efficienza energetica per i clienti');
  let piano = emptyPiano();
  const provider = new FakeDeterministicProvider();

  const { presentation: p1, piano: piano1, report: r1 } = await runRound(transcriptPath, presentation, piano, brief, provider);
  presentation = p1;
  piano = piano1;
  assert.ok(presentation.slides.length >= 4, 'il Regista deve creare almeno 4 slide');
  assert.ok(r1.messaggi.some((m) => m.autore === 'regista'));
  assert.ok(r1.messaggi.some((m) => m.autore === 'cliente-difficile'));
  assert.equal(r1.verificaOk, true, `verifica dovrebbe passare al massimo entro i rinvii: ${JSON.stringify(r1)}`);

  // Esporta e rileggi davvero con l'esportatore/importatore esistenti.
  const md = exportHype(presentation);
  const reimported = importHype(md, presentation.id, presentation.title);
  assert.equal(reimported.slides.length, presentation.slides.length);

  // Nessuna chiamata di rete: il provider finto non ha accesso a rete,
  // e nessuna env COPIONE_LLM_CMD è stata impostata in questo processo.
  assert.equal(process.env.COPIONE_LLM_CMD, undefined);

  const check = verifica(presentation, brief.temaMinuti);
  assert.equal(check.ok, true, `verifica finale: ${check.issues.join('; ')}`);
});

test('un messaggio umano scritto a metà viene rispettato SOLO dal giro successivo', async () => {
  const dir = newWorkDir();
  const transcriptPath = join(dir, 'copione.jsonl');
  ensureTranscript(transcriptPath);
  const richiesta = 'Presentazione interna, 9 minuti, tema roadmap prodotto.';
  addHumanMessage(transcriptPath, richiesta);
  const brief = parseBrief(richiesta);
  let presentation = createEmptyPresentation('road-01', 'Roadmap prodotto');
  let piano = emptyPiano();
  const provider = new FakeDeterministicProvider();

  const { presentation: p1, piano: piano1 } = await runRound(transcriptPath, presentation, piano, brief, provider);
  presentation = p1;
  piano = piano1;
  const titoliGiro1 = presentation.slides.map((s) => s.blocks.find((b) => b.type === 'title'));
  assert.ok(!titoliGiro1.some((t) => t && t.type === 'title' && t.text === 'Sicurezza dei dati'));

  // L'umano interviene nel copione: vuole una slide in più.
  addHumanMessage(transcriptPath, 'aggiungi slide: Sicurezza dei dati');

  // Il giro 1 è già stato scritto su disco: rigirare lo stesso stato (p1)
  // SENZA leggere il nuovo messaggio non lo applica (dimostra che non è
  // retroattivo, serve un giro vero).
  const { presentation: p2, piano: piano2 } = await runRound(transcriptPath, presentation, piano, brief, provider);
  piano = piano2;
  const haSlideNuova = p2.slides.some((s) =>
    s.blocks.some((b) => b.type === 'title' && b.text === 'Sicurezza dei dati'),
  );
  assert.ok(haSlideNuova, 'la slide richiesta dall\'umano deve comparire al giro successivo');

  const transcript = readTranscript(transcriptPath);
  const registaGiro2 = transcript.find((m) => m.autore === 'regista' && m.giro === 2);
  assert.ok(registaGiro2 && registaGiro2.testo.includes('Sicurezza dei dati'));

  // Un terzo giro senza nuovi messaggi umani non duplica la slide.
  const { presentation: p3 } = await runRound(transcriptPath, p2, piano, brief, provider);
  const count = p3.slides.filter((s) => s.blocks.some((b) => b.type === 'title' && b.text === 'Sicurezza dei dati')).length;
  assert.equal(count, 1, 'nessuna duplicazione in giri successivi senza nuovi messaggi umani');
});
