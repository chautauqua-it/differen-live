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
import { basename, dirname, join, resolve } from 'node:path';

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
import {
  SovrascritturaNonConfermataError,
  costruisciPresentazioneVersione,
  durataConRitocchi,
  nomeFileVersione,
  proponiVersione,
  scriviVersione,
  statoAggiornamento,
  type Lingua,
  type Overrides,
  type Proposta,
} from './versioni.ts';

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

function idDaFile(file: string): string {
  return basename(file).replace(/\.hype\.md$|\.md$/, '');
}

function parseLista(s: string | undefined): number[] {
  if (!s) return [];
  return s
    .split(',')
    .map((x) => Number(x.trim()))
    .filter((n) => Number.isInteger(n) && n > 0);
}

function opzione(argv: string[], nome: string): string | undefined {
  const i = argv.indexOf(nome);
  return i === -1 ? undefined : argv[i + 1];
}

async function costruisciProposta(file: string, minutiStr: string, pubblico: string, linguaStr: string): Promise<{ presentazione: Presentation; proposta: Proposta }> {
  const markdown = readFileSync(file, 'utf8');
  const id = idDaFile(file);
  const presentazione = importHype(markdown, id, id);
  const durataMinuti = Number(minutiStr);
  if (!Number.isFinite(durataMinuti) || durataMinuti <= 0) throw new Error('i minuti devono essere un numero maggiore di zero');
  if (linguaStr !== 'it' && linguaStr !== 'en') throw new Error('la lingua deve essere "it" o "en"');
  const gestore = gestoreDaAmbiente(process.env, 'locale');
  const provider = fornitoreCopione(gestore, 'versioni', id, process.env);
  const proposta = await proponiVersione({
    presentazione,
    markdownOriginale: markdown,
    richiesta: { durataMinuti, pubblico, lingua: linguaStr as Lingua },
    provider,
  });
  return { presentazione, proposta };
}

async function cmdVersioneProponi(argv: string[]): Promise<void> {
  const [file, minuti, pubblico, lingua, ...opzioni] = argv;
  if (!file || !minuti || !pubblico || !lingua) {
    console.error('Uso: copione versione proponi <file.hype.md> <minuti> <pubblico> <it|en> [--json]');
    process.exitCode = 1;
    return;
  }
  const { proposta } = await costruisciProposta(file, minuti, pubblico, lingua);
  if (opzioni.includes('--json')) {
    console.log(JSON.stringify(proposta, null, 2));
    return;
  }
  const minutiStimati = Math.round((proposta.durataStimataSecondi / 60) * 10) / 10;
  console.log(`Proposta ${proposta.id} — durata stimata ${minutiStimati} min (richiesti ${proposta.richiesta.durataMinuti}).`);
  if (!proposta.raggiungibile) console.log('ATTENZIONE: il tempo richiesto è impossibile da raggiungere, vedi avvisi.');
  for (const a of proposta.avvisiGenerali) console.log(`  ! ${a}`);
  for (const s of proposta.slide) {
    console.log(`  slide ${s.numero} [${s.esito}] ${s.titoloProposto ?? s.titoloOriginale ?? '(senza titolo)'} — ${s.motivo}`);
    for (const a of s.avvisi) console.log(`      avviso: ${a}`);
  }
}

async function cmdVersioneScrivi(argv: string[]): Promise<void> {
  const [file, minuti, pubblico, lingua, ...opzioni] = argv;
  if (!file || !minuti || !pubblico || !lingua) {
    console.error('Uso: copione versione scrivi <file.hype.md> <minuti> <pubblico> <it|en> [--includi n,n] [--escludi n,n] [--conferma] [--json]');
    process.exitCode = 1;
    return;
  }
  const { presentazione, proposta } = await costruisciProposta(file, minuti, pubblico, lingua);
  const overrides: Overrides = new Map();
  for (const n of parseLista(opzione(opzioni, '--includi'))) overrides.set(n, true);
  for (const n of parseLista(opzione(opzioni, '--escludi'))) overrides.set(n, false);
  const finale = costruisciPresentazioneVersione(presentazione, proposta, overrides);
  const markdownFinale = exportHype(finale);
  const cartella = dirname(resolve(file));
  const nomeFile = nomeFileVersione(idDaFile(file), proposta.richiesta);
  const conferma = opzioni.includes('--conferma');
  try {
    const percorso = scriviVersione(cartella, nomeFile, markdownFinale, conferma);
    const minutiStimati = Math.round((durataConRitocchi(proposta, overrides) / 60) * 10) / 10;
    if (opzioni.includes('--json')) {
      console.log(JSON.stringify({ ok: true, file: percorso, slide: finale.slides.length, durataStimataMinuti: minutiStimati }));
    } else {
      console.log(`Scritto: ${percorso} (${finale.slides.length} slide, circa ${minutiStimati} minuti).`);
    }
  } catch (err) {
    if (err instanceof SovrascritturaNonConfermataError) {
      console.error(`${err.message}. Aggiungi --conferma per sovrascrivere.`);
      process.exitCode = 1;
      return;
    }
    throw err;
  }
}

function cmdVersioneStato(argv: string[]): void {
  const [fileVersione, fileOriginale, ...opzioni] = argv;
  if (!fileVersione || !fileOriginale) {
    console.error('Uso: copione versione stato <versione.hype.md> <originale.hype.md> [--json]');
    process.exitCode = 1;
    return;
  }
  const markdownVersione = readFileSync(fileVersione, 'utf8');
  const markdownOriginale = readFileSync(fileOriginale, 'utf8');
  const stato = statoAggiornamento(markdownVersione, markdownOriginale);
  if (opzioni.includes('--json')) {
    console.log(JSON.stringify(stato));
    return;
  }
  if (!stato.èVersione) {
    console.log(stato.motivo);
    return;
  }
  console.log(stato.aggiornata ? "Aggiornata: corrisponde all'originale attuale." : `Da aggiornare: ${stato.motivo}`);
}

async function cmdVersione(argv: string[]): Promise<void> {
  const [sotto, ...resto] = argv;
  switch (sotto) {
    case 'proponi':
      await cmdVersioneProponi(resto);
      return;
    case 'scrivi':
      await cmdVersioneScrivi(resto);
      return;
    case 'stato':
      cmdVersioneStato(resto);
      return;
    default:
      console.error('Uso: copione versione <proponi|scrivi|stato> ...');
      process.exitCode = 1;
  }
}

async function main(): Promise<void> {
  const [, , cmd, ...resto] = process.argv;
  if (cmd === 'versione') {
    await cmdVersione(resto);
    return;
  }
  const [dir, ...rest] = resto;
  if (!cmd || !dir) {
    console.error(
      'Uso: copione <nuova|umano|rigira> <cartella> [testo...]\n     copione verifica <file.md> [--marchio <cartella>] [--correggi] [--json]\n     copione versione <proponi|scrivi|stato> ...',
    );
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
