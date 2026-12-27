#!/usr/bin/env node
// CLI `copione`: nuova presentazione da richiesta, aggiungi messaggio
// umano, rigira. Ogni presentazione vive in una cartella propria:
//   <dir>/presentation.json   — stato interno (formato a blocchi)
//   <dir>/piano.json          — scaletta con contenuto (titolo/scopo/minuti per slide)
//   <dir>/copione.jsonl       — cronologia del copione (append-only)
//   <dir>/presentation.md     — esportazione Hype (scritta a ogni rigiro)

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { createEmptyPresentation, type Presentation } from '../../client/src/schema/types.ts';
import { exportHype } from '../../client/src/hype/hype.ts';
import { parseBrief } from './context.ts';
import { addHumanMessage, runRound } from './orchestrator.ts';
import { emptyPiano, type Piano } from './piano.ts';
import { ensureTranscript } from './transcript.ts';

function presentationPath(dir: string): string {
  return join(dir, 'presentation.json');
}
function transcriptPath(dir: string): string {
  return join(dir, 'copione.jsonl');
}
function mdPath(dir: string): string {
  return join(dir, 'presentation.md');
}
function pianoPath(dir: string): string {
  return join(dir, 'piano.json');
}

function loadPresentation(dir: string): Presentation {
  return JSON.parse(readFileSync(presentationPath(dir), 'utf8')) as Presentation;
}
function savePresentation(dir: string, presentation: Presentation): void {
  writeFileSync(presentationPath(dir), JSON.stringify(presentation, null, 2), 'utf8');
}
function loadPiano(dir: string): Piano {
  if (!existsSync(pianoPath(dir))) return emptyPiano();
  return JSON.parse(readFileSync(pianoPath(dir), 'utf8')) as Piano;
}
function savePiano(dir: string, piano: Piano): void {
  writeFileSync(pianoPath(dir), JSON.stringify(piano, null, 2), 'utf8');
}

function cmdNuova(dir: string, richiesta: string): void {
  mkdirSync(dir, { recursive: true });
  const id = dir.split('/').filter(Boolean).pop() ?? 'presentazione';
  const titleLine = richiesta.split('\n')[0].slice(0, 80) || 'Presentazione';
  const presentation = createEmptyPresentation(id, titleLine);
  savePresentation(dir, presentation);
  ensureTranscript(transcriptPath(dir));
  addHumanMessage(transcriptPath(dir), richiesta);
  console.log(`Creata presentazione in ${dir}. Richiesta registrata nel copione; usa "rigira" per far partire la squadra.`);
}

function cmdUmano(dir: string, testo: string): void {
  addHumanMessage(transcriptPath(dir), testo);
  console.log('Messaggio umano aggiunto al copione; sarà letto al prossimo "rigira".');
}

async function cmdRigira(dir: string): Promise<void> {
  const presentation = loadPresentation(dir);
  const piano = loadPiano(dir);
  // La richiesta iniziale è il primo messaggio umano del copione (giro 0).
  const transcript = readFileSync(transcriptPath(dir), 'utf8')
    .split('\n')
    .filter((l) => l.trim().length > 0)
    .map((l) => JSON.parse(l));
  const primaRichiesta = transcript.find((m) => m.autore === 'umano')?.testo ?? presentation.title;
  const brief = parseBrief(primaRichiesta);

  // Se runRound fallisce (es. l'LLM esterno non risponde o il JSON non è
  // valido dopo i tentativi previsti), l'eccezione propaga a main() PRIMA
  // di savePresentation/savePiano/writeFileSync qui sotto: nessun file
  // presentation.json, piano.json o presentation.md viene toccato, mai a
  // metà. L'errore è già stato scritto, leggibile, in copione.jsonl da
  // runRound stesso.
  const { presentation: updated, piano: pianoAggiornato, report } = await runRound(
    transcriptPath(dir),
    presentation,
    piano,
    brief,
  );
  savePresentation(dir, updated);
  savePiano(dir, pianoAggiornato);
  writeFileSync(mdPath(dir), exportHype(updated), 'utf8');

  console.log(`Giro ${report.giro} completato (verifica: ${report.verificaOk ? 'OK' : 'con rilievi non risolti'}, rinvii: ${report.rinvii}).`);
  for (const m of report.messaggi) console.log(`  [${m.autore}] ${m.testo}`);
  console.log(`Esportato: ${mdPath(dir)}`);
}

async function main(): Promise<void> {
  const [, , cmd, dir, ...rest] = process.argv;
  if (!cmd || !dir) {
    console.error('Uso: copione <nuova|umano|rigira> <cartella> [testo...]');
    process.exitCode = 1;
    return;
  }
  switch (cmd) {
    case 'nuova':
      if (existsSync(presentationPath(dir))) {
        console.error(`Esiste già una presentazione in ${dir}.`);
        process.exitCode = 1;
        return;
      }
      cmdNuova(dir, rest.join(' '));
      break;
    case 'umano':
      cmdUmano(dir, rest.join(' '));
      break;
    case 'rigira':
      await cmdRigira(dir);
      break;
    default:
      console.error(`Comando sconosciuto: ${cmd}`);
      process.exitCode = 1;
  }
}

main().catch((err) => {
  const dettaglio = err instanceof Error ? err.message : String(err);
  console.error(`copione: ${dettaglio}`);
  process.exitCode = 1;
});
