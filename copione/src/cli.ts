#!/usr/bin/env node
// CLI `copione`: nuova presentazione da richiesta, aggiungi messaggio
// umano, rigira. Ogni presentazione vive in una cartella propria:
//   <dir>/presentation.json   — stato interno (formato a blocchi)
//   <dir>/piano.json          — scaletta con contenuto (titolo/scopo/minuti per slide)
//   <dir>/copione.jsonl       — cronologia del copione (append-only)
//   <dir>/presentation.md     — esportazione Hype (scritta a ogni rigiro)
//   <dir>/marchio/            — pacchetto marchio da rispettare (facoltativo)
//
// `verifica <file.md>` controlla un file Hype qualsiasi, senza copione:
// formato, direttive e marchio. Uscita 0 se è a posto, 1 se ci sono rilievi.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { createEmptyPresentation, type Presentation } from '../../client/src/schema/types.ts';
import { exportHype, importHype } from '../../client/src/hype/hype.ts';
import { findHardWrappedParagraphs } from '../../client/src/schema/checks.ts';
import { controllaDirettive } from '../../client/src/viewer/vista.ts';
import { caricaMarchio } from '../../client/src/brand/marchio.ts';
import { controllaMarchio, correggiMarkdown } from './roles/verificatoreMarchio.ts';
import { parseBrief } from './context.ts';
import { addHumanMessage, runRound } from './orchestrator.ts';
import { fornitoreCopione, gestoreDaAmbiente } from './modelli/gestore.ts';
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
  const gestore = gestoreDaAmbiente(process.env, 'locale');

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
    fornitoreCopione(gestore, 'scrittura', presentation.id, process.env),
    existsSync(join(dir, 'marchio', 'marchio.json')) ? caricaMarchio(join(dir, 'marchio')) : undefined,
    fornitoreCopione(gestore, 'verifica', presentation.id, process.env),
  );
  savePresentation(dir, updated);
  savePiano(dir, pianoAggiornato);
  writeFileSync(mdPath(dir), exportHype(updated), 'utf8');

  console.log(`Giro ${report.giro} completato (verifica: ${report.verificaOk ? 'OK' : 'con rilievi non risolti'}, rinvii: ${report.rinvii}).`);
  for (const m of report.messaggi) console.log(`  [${m.autore}] ${m.testo}`);
  console.log(`Esportato: ${mdPath(dir)}`);
}

function cmdVerifica(file: string, opzioni: string[]): void {
  const i = opzioni.indexOf('--marchio');
  const marchio = i === -1 ? undefined : caricaMarchio(opzioni[i + 1] ?? '');
  let markdown = readFileSync(file, 'utf8');
  if (opzioni.includes('--correggi')) {
    if (!marchio) throw new Error('--correggi richiede --marchio <cartella>');
    const corretto = correggiMarkdown(markdown, marchio);
    if (corretto !== markdown) writeFileSync(file, corretto, 'utf8');
    markdown = corretto;
  }
  const p = importHype(markdown, 'verifica', '');
  const rilievi = [
    ...findHardWrappedParagraphs(p).map((r) => ({
      slide: r.slideIndex + 1,
      regola: 'formato',
      problema: 'un paragrafo va a capo a metà: in Hype l\'a capo si vede',
      proposta: 'scrivere il paragrafo su una riga, se l\'a capo non è voluto',
      automatica: false,
      avviso: true,
    })),
    ...controllaDirettive(p).map((r) => ({ ...r, regola: 'direttive', automatica: false, avviso: false })),
    ...(marchio ? controllaMarchio(p, marchio).map((r) => ({ ...r, avviso: false })) : []),
  ].sort((a, b) => a.slide - b.slide);
  const ok = rilievi.every((r) => r.avviso);
  if (opzioni.includes('--json')) {
    console.log(JSON.stringify({ ok, slide: p.slides.length, rilievi }, null, 2));
  } else {
    for (const r of rilievi) {
      console.log(`${r.slide === 0 ? 'presentazione' : `slide ${r.slide}`} [${r.regola}${r.avviso ? ', avviso' : ''}] ${r.problema}\n  → ${r.proposta}`);
    }
    console.log(ok ? `Verifica superata: ${p.slides.length} slide.` : `Verifica non superata: ${rilievi.filter((r) => !r.avviso).length} rilievi.`);
  }
  if (!ok) process.exitCode = 1;
}

async function main(): Promise<void> {
  const [, , cmd, dir, ...rest] = process.argv;
  if (!cmd || !dir) {
    console.error('Uso: copione <nuova|umano|rigira> <cartella> [testo...]\n     copione verifica <file.md> [--marchio <cartella>] [--correggi] [--json]');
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
    case 'verifica':
      cmdVerifica(dir, rest);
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
