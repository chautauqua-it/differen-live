// Ruolo Autore: scrive il CONTENUTO reale delle slide (testo visibile +
// note per il relatore). Con un LLM vero chiede un JSON validato, un
// elemento per slide da scrivere; con il provider finto (test, offline)
// resta un abbozzo segnaposto come prima — le due vie restano separate,
// mai un parsing libero dell'output che cambi la struttura dei blocchi.
//
// Ogni numero che il testo contiene deve avere una fonte: o una riga
// dichiarata nelle note ("Fonte: ..."), o il fatto che quel numero compaia
// testualmente nella richiesta iniziale o in un messaggio umano (la
// richiesta stessa È una fonte valida: "Fonte: richiesta."/"Fonte:
// messaggio umano."). Un numero senza nessuna delle due cose non si
// inventa una fonte finta: si toglie (sostituito con "[dato da fornire]"),
// in modo deterministico, con o senza LLM.
//
// Altre due pulizie deterministiche, sempre sul testo che arriva da un
// LLM, mai sulla struttura dei blocchi: (1) se la prima riga del testo
// ripete il titolo della slide, si toglie; (2) i punti elenco scritti con
// "•"/"·"/"*" diventano "- " (markdown vero per Hype).

import type { Presentation, SpeakerNotesBlock, TextBlock } from '../../../client/src/schema/types.ts';
import type { RoleResult, RunContext } from '../context.ts';
import { applicaMarchio, istruzioniMarchio } from './verificatoreMarchio.ts';
import { narrate } from '../llmText.ts';
import { generateValidatedJson } from '../llmJson.ts';
import { NUMBER_RE, withoutOrdinalMarkers, type FontiTestuali } from './verificatore.ts';

export const SYSTEM_PROMPT = `Sei l'Autore. Scrivi il testo di ogni slide e le
note per il relatore. Ogni numero che scrivi deve avere una fonte: una riga
dichiarata nelle note ("Fonte: ...") oppure il fatto che compaia già nella
richiesta o in un messaggio umano. Se il Verificatore ti rimanda indietro
una slide, correggi solo quella, aggiungendo la fonte mancante o
accorciando il testo.`;

const CONTENT_SYSTEM_PROMPT = `Sei l'Autore di una squadra che prepara una
presentazione. Rispondi SOLO con un oggetto JSON valido, nessun testo
intorno, nessun blocco di codice markdown:
{"slides": [{"id": string, "testo": string, "note": string}, ...]}
Un elemento per OGNI id di slide che ti viene indicato (stesso id, non
inventarne altri). "testo" è il contenuto visibile della slide: massimo
350 caratteri, 1-4 righe (va bene anche un breve elenco puntato scritto con
"- " a inizio riga, non altri simboli), in linguaggio semplice adatto al
pubblico indicato nella richiesta. NON ripetere il titolo della slide come
prima riga del testo: il titolo è già visibile da solo, il testo è il
contenuto sotto. "note" sono le note per il relatore: massimo 600
caratteri. REGOLA SUI NUMERI: se non hai un numero, una percentuale o un
importo VERO con una fonte dichiarata nella richiesta o in un messaggio
umano, NON INVENTARLO MAI; scrivi la frase senza numeri, oppure usa
testualmente la stringa "[dato da fornire]" al posto del numero mancante.
Se invece un numero è stato fornito nella richiesta o in un messaggio
umano (es. una durata, un pubblico), scrivilo pure e dichiara la fonte
nelle note con "Fonte: richiesta." o "Fonte: messaggio umano.".`;

function slideHasBlockType(slide: Presentation['slides'][number], type: string): boolean {
  return slide.blocks.some((b) => b.type === type);
}

function titoloSlide(slide: Presentation['slides'][number]): string | undefined {
  const t = slide.blocks.find((b) => b.type === 'title');
  return t && t.type === 'title' ? t.text : undefined;
}

interface ContentRaw {
  id?: unknown;
  testo?: unknown;
  note?: unknown;
}

const MAX_TESTO_CHARS = 350;
const MAX_TESTO_RIGHE = 4;
const MAX_NOTE_CHARS = 600;

/** Taglia un testo troppo lungo o con troppe righe. Deterministico, non un
 * motivo di rifiuto+retry: la STRUTTURA del JSON (id noto, campi presenti,
 * tipi giusti) è quello che fa fallire la validazione; una lunghezza oltre
 * il limite si accorcia, come narrate() tronca già i messaggi di chat. */
function clamp(testo: string, maxChars: number, maxRighe?: number): string {
  let t = testo;
  if (maxRighe) {
    const righe = t.split('\n').filter((r) => r.trim().length > 0);
    if (righe.length > maxRighe) t = righe.slice(0, maxRighe).join('\n');
  }
  if (t.length > maxChars) t = `${t.slice(0, maxChars - 1).trim()}…`;
  return t;
}

/** Punti elenco scritti con "•", "·" o "*" a inizio riga diventano "- ":
 * markdown vero, non un simbolo che Hype mostra come carattere letterale. */
function normalizzaElenchi(markdown: string): string {
  return markdown
    .split('\n')
    .map((riga) => riga.replace(/^(\s*)[•·*]\s+/, '$1- '))
    .join('\n');
}

/** Se la prima riga del testo ripete il titolo della slide (stesso
 * contenuto, ignorando maiuscole/punteggiatura finale), la toglie: il
 * titolo è già visibile da solo sulla slide, non va ripetuto nel testo. */
function togliTitoloRipetuto(testo: string, titolo: string | undefined): string {
  if (!titolo) return testo;
  const righe = testo.split('\n');
  if (righe.length === 0) return testo;
  const normalizza = (s: string) => s.trim().replace(/[.!?:]+$/, '').toLowerCase();
  if (normalizza(righe[0]) !== normalizza(titolo)) return testo;
  const resto = righe.slice(1).join('\n').replace(/^\n+/, '');
  return resto.trim().length > 0 ? resto : testo;
}

/** Pulizie deterministiche applicate a OGNI testo prima di salvarlo,
 * arrivi da un LLM vero o dal segnaposto del provider finto. */
function rifinisciTesto(testo: string, titolo: string | undefined): string {
  return normalizzaElenchi(togliTitoloRipetuto(testo, titolo));
}

function validateContentJson(
  raw: unknown,
  slideIds: string[],
): { ok: true; value: Map<string, { testo: string; note: string }> } | { ok: false; error: string } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, error: 'il JSON deve essere un oggetto con "slides"' };
  }
  const r = raw as { slides?: unknown };
  if (!Array.isArray(r.slides)) return { ok: false, error: 'manca "slides" (deve essere un array)' };

  const map = new Map<string, { testo: string; note: string }>();
  for (let i = 0; i < r.slides.length; i += 1) {
    const s = r.slides[i] as ContentRaw;
    if (typeof s !== 'object' || s === null) return { ok: false, error: `elemento ${i}: non è un oggetto` };
    if (typeof s.id !== 'string' || !slideIds.includes(s.id)) {
      return { ok: false, error: `elemento ${i}: "id" mancante o non tra quelli richiesti (${slideIds.join(', ')})` };
    }
    if (typeof s.testo !== 'string' || s.testo.trim().length === 0) {
      return { ok: false, error: `slide ${s.id}: manca "testo" (stringa non vuota)` };
    }
    if (typeof s.note !== 'string' || s.note.trim().length === 0) {
      return { ok: false, error: `slide ${s.id}: manca "note" (stringa non vuota)` };
    }
    map.set(s.id, {
      testo: clamp(s.testo.trim(), MAX_TESTO_CHARS, MAX_TESTO_RIGHE),
      note: clamp(s.note.trim(), MAX_NOTE_CHARS),
    });
  }
  return { ok: true, value: map };
}

async function contentFromLlm(
  ctx: RunContext,
  slideIds: string[],
): Promise<Map<string, { testo: string; note: string }>> {
  const pianoById = new Map(ctx.piano.slides.map((p) => [p.id, p]));
  const pendingText = ctx.pendingHuman.map((h) => `- ${h.testo}`).join('\n');
  const elenco = slideIds
    .map((id) => {
      const p = pianoById.get(id);
      return `- id "${id}": titolo "${p?.titolo ?? id}", scopo: ${p?.scopo ?? 'n/d'}, minuti previsti: ${p?.minuti ?? '?'}`;
    })
    .join('\n');

  const daRifare = ctx.issuesAperte.filter((i) => slideIds.some((id) => i.startsWith(`slide ${id}:`)));
  const prompt = [
    `Richiesta originale: ${ctx.brief.testo}`,
    daRifare.length > 0 ? `Il Verificatore ha respinto la stesura precedente:\n${daRifare.join('\n')}` : '',
    pendingText ? `Istruzioni aggiuntive dall'umano (hanno precedenza su tutto il resto):\n${pendingText}` : '',
    `Scrivi il contenuto per queste slide:\n${elenco}`,
  ]
    .filter((s) => s.length > 0)
    .join('\n\n');

  return generateValidatedJson({
    provider: ctx.provider,
    system: ctx.marchio ? `${CONTENT_SYSTEM_PROMPT}\n${istruzioniMarchio(ctx.marchio)}` : CONTENT_SYSTEM_PROMPT,
    prompt,
    validate: (raw) => validateContentJson(raw, slideIds),
  });
}

function fontiTestualiFrom(ctx: RunContext): FontiTestuali {
  return {
    richiesta: ctx.brief.testo,
    messaggiUmani: ctx.transcript.filter((m) => m.autore === 'umano').map((m) => m.testo),
  };
}

/** Quali numeri del testo sono "coperti" perché compaiono testualmente
 * nella richiesta o in un messaggio umano (stessa regola del Verificatore,
 * vedi verificatore.ts): non un dato inventato, una fonte valida. */
function fontiPerTesto(markdown: string, fonti: FontiTestuali): Set<'richiesta' | 'messaggio umano'> {
  const numeri = (withoutOrdinalMarkers(markdown).match(new RegExp(NUMBER_RE.source, 'g')) ?? [])
    .map((n) => n.trim())
    .filter((n) => n.length > 0);
  const trovate = new Set<'richiesta' | 'messaggio umano'>();
  for (const n of numeri) {
    if (fonti.richiesta.includes(n)) trovate.add('richiesta');
    else if (fonti.messaggiUmani.some((m) => m.includes(n))) trovate.add('messaggio umano');
  }
  return trovate;
}

/** Aggiunge "Fonte: richiesta."/"Fonte: messaggio umano." alle note se ci
 * sono numeri coperti da quelle fonti e non c'è già una riga "Fonte:".
 * Non duplica se una fonte è già dichiarata (anche diversa). */
function aggiungiNoteFonte(noteMarkdown: string, fontiUsate: Set<'richiesta' | 'messaggio umano'>): string {
  if (fontiUsate.size === 0 || /fonte\s*:/i.test(noteMarkdown)) return noteMarkdown;
  const pezzi: string[] = [];
  if (fontiUsate.has('richiesta')) pezzi.push('Fonte: richiesta.');
  if (fontiUsate.has('messaggio umano')) pezzi.push('Fonte: messaggio umano.');
  return `${noteMarkdown} ${pezzi.join(' ')}`;
}

/** Toglie (non sostituisce con una fonte finta) ogni numero/percentuale
 * SENZA fonte — né dichiarata nelle note, né presente testualmente nella
 * richiesta/messaggio umano — scrivendo "[dato da fornire]" al posto suo.
 * Un numero puntatore di elenco a inizio riga ("1. ", "2) ") non è un dato
 * (vedi `withoutOrdinalMarkers` in verificatore.ts): resta com'è, si tocca
 * solo il resto della riga. Ritorna anche quali fonti testuali hanno
 * "salvato" un numero, per dichiararle nelle note. */
function scrubUnsourcedNumbers(
  markdown: string,
  fonti: FontiTestuali,
): { testo: string; fontiUsate: Set<'richiesta' | 'messaggio umano'> } {
  const fontiUsate = new Set<'richiesta' | 'messaggio umano'>();
  const ordinaleRe = /^(\s*)(\d+)([.)])(\s+)/;
  const righe = markdown.split('\n').map((riga) => {
    const m = riga.match(ordinaleRe);
    const prefix = m ? `${m[1]}${m[2]}${m[3]}${m[4]}` : '';
    const resto = m ? riga.slice(m[0].length) : riga;
    const restoSostituito = resto.replace(new RegExp(NUMBER_RE.source, 'g'), (match) => {
      const pulito = match.trim();
      if (pulito.length === 0) return match;
      if (fonti.richiesta.includes(pulito)) {
        fontiUsate.add('richiesta');
        return match;
      }
      if (fonti.messaggiUmani.some((msg) => msg.includes(pulito))) {
        fontiUsate.add('messaggio umano');
        return match;
      }
      return '[dato da fornire]';
    });
    return `${prefix}${restoSostituito}`;
  });
  return { testo: righe.join('\n'), fontiUsate };
}

export async function runAutore(ctx: RunContext): Promise<RoleResult> {
  const isFake = ctx.provider.name === 'fake-deterministic';
  const messages: string[] = [];
  const fontiTestuali = fontiTestualiFrom(ctx);

  // Tono e lunghezza non si correggono con una regola: la slide si riscrive.
  const daRiscrivere = new Set(
    isFake ? [] : ctx.presentation.slides.filter((s) => ctx.issuesAperte.some((i) => i.startsWith(`slide ${s.id}: marchio`))).map((s) => s.id),
  );
  const slidesNeedingContent = ctx.presentation.slides.filter((s) => !slideHasBlockType(s, 'text') || daRiscrivere.has(s.id));
  let contentById = new Map<string, { testo: string; note: string }>();
  if (slidesNeedingContent.length > 0 && !isFake) {
    contentById = await contentFromLlm(
      ctx,
      slidesNeedingContent.map((s) => s.id),
    );
  }

  const slides = ctx.presentation.slides.map((slide) => {
    const hasText = slideHasBlockType(slide, 'text');
    const hasNotes = slideHasBlockType(slide, 'speaker-notes');
    const needsSourceFix = ctx.issuesAperte.some((i) => i.includes(slide.id) && i.includes('fonte'));

    const riscritta = daRiscrivere.has(slide.id) ? contentById.get(slide.id) : undefined;
    if (hasText && hasNotes && !needsSourceFix && !riscritta) return slide;

    const blocks = [...slide.blocks];
    const generated = contentById.get(slide.id);
    const titolo = titoloSlide(slide);

    if (hasText && riscritta) {
      // Solo il primo testo libero: tabelle e direttive portano dati, non prosa.
      const i = blocks.findIndex((b) => b.type === 'text' && !b.markdown.trimStart().startsWith('|'));
      if (i >= 0) {
        blocks[i] = { ...(blocks[i] as TextBlock), markdown: rifinisciTesto(riscritta.testo, titolo) };
        messages.push(`Testo di "${slide.id}" riscritto secondo il marchio.`);
      }
    }

    if (!hasText) {
      const testoRifinito = rifinisciTesto(
        generated?.testo ?? 'Contenuto da sviluppare: punto chiave per il pubblico, una frase, senza dati non verificati.',
        titolo,
      );
      const text: TextBlock = { id: `${slide.id}-text`, type: 'text', markdown: testoRifinito };
      blocks.push(text);
      messages.push(`Testo scritto per "${slide.id}".`);
    }
    if (!hasNotes) {
      const testoAppenaScritto = (blocks.find((b) => b.type === 'text') as TextBlock | undefined)?.markdown ?? '';
      const fontiUsate = fontiPerTesto(testoAppenaScritto, fontiTestuali);
      const notesMarkdown = aggiungiNoteFonte(
        generated?.note ?? 'Parlare con calma, mantenere il ritmo previsto dalla scaletta.',
        fontiUsate,
      );
      const notes: SpeakerNotesBlock = { id: `${slide.id}-notes`, type: 'speaker-notes', markdown: notesMarkdown };
      blocks.push(notes);
    }

    if (needsSourceFix) {
      const textIdx = blocks.findIndex((b) => b.type === 'text');
      let fontiUsate = new Set<'richiesta' | 'messaggio umano'>();
      let numeroTolto = false;
      if (textIdx >= 0) {
        const t = blocks[textIdx] as TextBlock;
        const { testo: scrubbed, fontiUsate: usate } = scrubUnsourcedNumbers(t.markdown, fontiTestuali);
        fontiUsate = usate;
        numeroTolto = scrubbed !== t.markdown;
        if (numeroTolto) {
          blocks[textIdx] = { ...t, markdown: scrubbed };
          messages.push(`Numero senza fonte tolto da "${slide.id}" (sostituito con "[dato da fornire]").`);
        } else if (fontiUsate.size > 0) {
          messages.push(`Confermata la fonte (dalla richiesta/messaggio umano) dei numeri di "${slide.id}".`);
        }
      }
      const notesIdx = blocks.findIndex((b) => b.type === 'speaker-notes');
      if (notesIdx >= 0 && (numeroTolto || fontiUsate.size > 0)) {
        const n = blocks[notesIdx] as SpeakerNotesBlock;
        const giaSpiegato = /numero è stato tolto|dato da fornire|fonte\s*:/i.test(n.markdown);
        if (!giaSpiegato) {
          const pezzi: string[] = [];
          if (fontiUsate.has('richiesta')) pezzi.push('Fonte: richiesta.');
          if (fontiUsate.has('messaggio umano')) pezzi.push('Fonte: messaggio umano.');
          if (numeroTolto) pezzi.push('Nota: un numero è stato tolto dal testo perché non aveva una fonte dichiarata.');
          blocks[notesIdx] = { ...n, markdown: `${n.markdown} ${pezzi.join(' ')}` };
        }
      }
    }
    return { ...slide, blocks };
  });

  const scritta: Presentation = { ...ctx.presentation, slides, updatedAt: new Date().toISOString() };
  const presentation = ctx.marchio ? applicaMarchio(scritta, ctx.marchio) : scritta;
  if (messages.length === 0) messages.push('Testi e note già completi, nessuna modifica.');
  const summary = messages.join(' ');
  const message = await narrate({ provider: ctx.provider, system: SYSTEM_PROMPT, summary, giro: ctx.giro });
  return { message, presentation };
}
