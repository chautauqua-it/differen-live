// Ruolo Verificatore: controlla che ogni numero abbia fonte, che la durata
// sia rispettata, al massimo un media per slide, e che l'export sia
// valido (riuso di exportHype + reimport, non un semplice "sembra giusto").
// Non modifica la presentazione: segnala soltanto. L'orchestratore decide
// se rimandare indietro (max 2 giri) in base a `ok`.

import { exportHype, importHype } from '../../../client/src/hype/hype.ts';
import type { Presentation } from '../../../client/src/schema/types.ts';
import type { RunContext } from '../context.ts';
import type { Marchio } from '../../../client/src/brand/marchio.ts';
import { leggiTabella } from '../../../client/src/viewer/markdown.ts';
import { controllaDirettive } from '../../../client/src/viewer/vista.ts';
import { controllaMarchio, type RilievoMarchio } from './verificatoreMarchio.ts';

export const SYSTEM_PROMPT = `Sei il Verificatore. Controlli, senza
modificare nulla: 1) ogni numero nel testo ha una fonte nelle note del
relatore; 2) il numero di slide rispetta la durata richiesta; 3) al
massimo un media per slide; 4) l'esportazione Hype è valida (si riesporta
e si rilegge senza errori); 5) le direttive e il marchio, se dichiarato. Se trovi un problema lo scrivi in modo che
l'Autore o il Grafico possano correggerlo, citando l'id della slide.`;

// Esportata: serve anche all'Autore per togliere (scrub) un numero senza
// fonte dichiarata, invece di inventarsi una fonte finta (vedi
// roles/autore.ts). Un numero, una percentuale o un importo contano come
// "dato" che richiede una fonte dichiarata nelle note del relatore.
// Lo spazio prima del "%" entra nel match SOLO se il "%" c'è davvero
// (`(?:\s*%)?`, non `\s*%?`): altrimenti "8 minuti" matcherebbe "8 " con lo
// spazio incluso, e uno scrub da sostituzione (vedi autore.ts) produrrebbe
// "[dato da fornire]minuti" senza spazio.
export const NUMBER_RE = /\b\d+(?:[.,]\d+)?(?:\s*%)?\b/;

/** Un numero puntatore di elenco a inizio riga ("1. ", "2) ") non è un dato
 * che richiede una fonte: è solo l'ordine dei passi. Tolto PRIMA di cercare
 * un numero, così un elenco numerato ("1. Analisi dei consumi...") non fa
 * scattare un rinvio che l'Autore non può mai risolvere (l'ordinale non è
 * un numero da togliere). Usata anche dallo scrub dell'Autore
 * (roles/autore.ts): le due logiche devono restare coerenti, altrimenti il
 * Verificatore continua a rimandare indietro una slide che l'Autore
 * considera già corretta. */
export function withoutOrdinalMarkers(markdown: string): string {
  return markdown
    .split('\n')
    .map((riga) => riga.replace(/^(\s*)(\d+)([.)])(\s+)/, '$1$4'))
    .join('\n');
}

export interface VerificaResult {
  ok: boolean;
  issues: string[];
  /** Rilievi sul marchio, con slide, regola e proposta; anche in `issues` come testo. */
  marchio: RilievoMarchio[];
}

/** Testi "di fonte valida" per un numero: la richiesta iniziale dell'umano
 * e ogni messaggio umano successivo. Se un numero che l'Autore scrive
 * compare testualmente là dentro (es. la durata "8 minuti" chiesta
 * dall'umano), non è un dato inventato: non serve una riga "Fonte: ..."
 * nelle note per essere accettato (l'Autore comunque la aggiunge, vedi
 * roles/autore.ts, ma il Verificatore non blocca anche se mancasse). */
export interface FontiTestuali {
  richiesta: string;
  messaggiUmani: string[];
}

const FONTI_VUOTE: FontiTestuali = { richiesta: '', messaggiUmani: [] };

function numeroCopertoDaTesti(numero: string, fonti: FontiTestuali): boolean {
  if (fonti.richiesta.includes(numero)) return true;
  return fonti.messaggiUmani.some((m) => m.includes(numero));
}

const MAX_TEXT_CHARS = 350;
const MAX_TEXT_RIGHE = 4;
/** Una tabella si legge per righe: oltre queste, su una slide non si segue. */
const MAX_RIGHE_TABELLA = 9;
const MAX_NOTE_CHARS = 600;
const MAX_TITOLO_PRESENTAZIONE_CHARS = 70;
/** Punteggiatura pendente a fine titolo: non un titolo "pulito". */
const TITOLO_SPORCO_RE = /[\s,;:.\-–—]$/;

export function verifica(
  presentation: Presentation,
  temaMinuti: number | undefined,
  fontiTestuali: FontiTestuali = FONTI_VUOTE,
  marchio?: Marchio,
): VerificaResult {
  const issues: string[] = [];

  presentation.slides.forEach((slide) => {
    const textBlocks = slide.blocks.filter((b) => b.type === 'text');
    const notesBlocks = slide.blocks.filter((b) => b.type === 'speaker-notes');
    // La fonte di un widget sta nella sua direttiva, accanto alla data di lettura.
    const hasSourceNote =
      notesBlocks.some((b) => b.type === 'speaker-notes' && /fonte\s*:/i.test(b.markdown)) ||
      slide.blocks.some((b) => b.type === 'direttiva' && typeof b.dati.fonte === 'string' && b.dati.fonte.trim() !== '');
    const haNumeroNonCoperto = textBlocks.some((b) => {
      if (b.type !== 'text') return false;
      if (hasSourceNote) return false;
      const numeri = (withoutOrdinalMarkers(b.markdown).match(new RegExp(NUMBER_RE.source, 'g')) ?? [])
        .map((n) => n.trim())
        .filter((n) => n.length > 0);
      return numeri.some((n) => !numeroCopertoDaTesti(n, fontiTestuali));
    });
    if (haNumeroNonCoperto) {
      issues.push(`slide ${slide.id}: contiene un numero senza fonte dichiarata nelle note`);
    }

    textBlocks.forEach((b) => {
      if (b.type !== 'text') return;
      const tabella = leggiTabella(b.markdown);
      if (tabella) {
        if (tabella.righe.length > MAX_RIGHE_TABELLA) {
          issues.push(`slide ${slide.id}: tabella di ${tabella.righe.length} righe, massimo ${MAX_RIGHE_TABELLA}`);
        }
        return;
      }
      if (b.markdown.length > MAX_TEXT_CHARS) {
        issues.push(`slide ${slide.id}: testo troppo lungo (${b.markdown.length} caratteri, massimo ${MAX_TEXT_CHARS})`);
      }
      const righe = b.markdown.split('\n').filter((r) => r.trim().length > 0);
      if (righe.length > MAX_TEXT_RIGHE) {
        issues.push(`slide ${slide.id}: testo con troppe righe (${righe.length}, massimo ${MAX_TEXT_RIGHE})`);
      }
    });
    notesBlocks.forEach((b) => {
      if (b.type !== 'speaker-notes') return;
      if (b.markdown.length > MAX_NOTE_CHARS) {
        issues.push(`slide ${slide.id}: note troppo lunghe (${b.markdown.length} caratteri, massimo ${MAX_NOTE_CHARS})`);
      }
    });

    const mediaCount = slide.blocks.filter((b) => b.type === 'media').length;
    if (mediaCount > 1) {
      issues.push(`slide ${slide.id}: ha ${mediaCount} media, Hype ne ammette uno solo (media)`);
    }
  });

  const titolo = presentation.title ?? '';
  if (titolo.length > MAX_TITOLO_PRESENTAZIONE_CHARS) {
    issues.push(`titolo: supera ${MAX_TITOLO_PRESENTAZIONE_CHARS} caratteri (${titolo.length}): "${titolo}"`);
  }
  if (TITOLO_SPORCO_RE.test(titolo)) {
    issues.push(`titolo: termina con punteggiatura pendente, va ripulito: "${titolo}"`);
  }

  if (temaMinuti) {
    const expected = Math.max(4, Math.round(temaMinuti / 1.5));
    // Tolleranza larga (0.5, non 0.3): il Regista con un LLM vero decide i
    // minuti slide per slide (non più un 1.5 min/slide rigido), quindi un
    // conteggio di slide un po' diverso dalla stima grezza qui sotto è
    // normale. Il controllo serio sulla durata è già fatto a monte, sul
    // piano validato (somma dei minuti ±20% della durata richiesta, vedi
    // roles/regista.ts); qui resta solo una rete di sicurezza per casi
    // palesemente fuori scala (es. 1 slide per 12 minuti).
    const tolerance = Math.max(1, Math.round(expected * 0.5));
    if (Math.abs(presentation.slides.length - expected) > tolerance) {
      issues.push(
        `durata: ${presentation.slides.length} slide per ${temaMinuti} minuti richiesti (atteso ~${expected}, tolleranza ±${tolerance})`,
      );
    }
  }

  try {
    const md = exportHype(presentation);
    importHype(md, presentation.id, presentation.title);
  } catch (err) {
    issues.push(`esportazione non valida: ${err instanceof Error ? err.message : String(err)}`);
  }

  for (const r of controllaDirettive(presentation)) {
    issues.push(`slide ${presentation.slides[r.slide - 1].id}: ${r.problema}; proposta: ${r.proposta}`);
  }
  const rilievi = marchio ? controllaMarchio(presentation, marchio) : [];
  for (const r of rilievi) {
    issues.push(`${r.slideId ? `slide ${r.slideId}` : 'presentazione'}: marchio, ${r.problema}; proposta: ${r.proposta}`);
  }

  return { ok: issues.length === 0, issues, marchio: rilievi };
}

export function runVerificatore(ctx: RunContext): { message: string; result: VerificaResult } {
  const fontiTestuali: FontiTestuali = {
    richiesta: ctx.brief.testo,
    messaggiUmani: ctx.transcript.filter((m) => m.autore === 'umano').map((m) => m.testo),
  };
  const result = verifica(ctx.presentation, ctx.brief.temaMinuti, fontiTestuali, ctx.marchio);
  const message = result.ok
    ? 'Verifica superata: fonti presenti, media al massimo uno per slide, durata rispettata, export valido.' + (ctx.marchio ? ' Marchio rispettato.' : '')
    : `Verifica NON superata: ${result.issues.join('; ')}.`;
  return { message, result };
}
