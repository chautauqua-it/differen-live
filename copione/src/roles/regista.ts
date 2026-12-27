// Ruolo Regista: scaletta CON CONTENUTO (titolo, scopo e minuti per ogni
// slide), non solo titoli segnaposto. Con un LLM vero chiede un piano JSON
// validato («Piano», vedi piano.ts) che tiene conto della richiesta
// originale, del piano precedente e di ogni messaggio umano in sospeso
// (letto come istruzione libera, non solo come comando riconosciuto da una
// regex). Con il provider finto (usato nei test, offline) usa invece una
// regola deterministica equivalente, con le STESSE regex di prima
// ("aggiungi slide: <titolo>", "aggiungi slide su/sulle <tema>",
// "accorcia a N slide") come riserva — quella via resta solo per i test.
//
// Le slide della Presentation vengono ricostruite dal Piano. Quando il
// piano è rifatto da zero con l'LLM (replan: prima volta o umano che
// chiede qualcosa), le slide ripartono SOLO col titolo: è voluto, così
// l'Autore riscrive davvero il contenuto invece di lasciare testo vecchio
// non più coerente (es. "cambia il pubblico" deve cambiare gli esempi,
// non lasciarli). Quando non c'è nulla da ripianificare, i blocchi
// esistenti (testo, note, media) restano intatti.

import type { Presentation, Slide, TitleBlock } from '../../../client/src/schema/types.ts';
import type { RunContext } from '../context.ts';
import { narrate } from '../llmText.ts';
import { generateValidatedJson } from '../llmJson.ts';
import { cleanTitle, type Piano, type PianoSlide } from '../piano.ts';
import type { ScriptMessage } from '../transcript.ts';

export const SYSTEM_PROMPT = `Sei il Regista di una squadra che prepara una presentazione.
Decidi la scaletta (numero e ordine delle slide), il loro scopo e i tempi,
a partire dalla richiesta dell'umano (tema, durata, pubblico). Non scrivi i
testi delle slide: quello tocca all'Autore. Se l'umano chiede di cambiare
qualcosa (aggiungere/togliere slide, cambiare pubblico, accorciare), hai la
precedenza su tutto il resto nel giro successivo, qualunque sia la forma
in cui lo chiede.`;

const PLAN_SYSTEM_PROMPT = `Sei il Regista di una squadra che prepara una presentazione.
Rispondi SOLO con un oggetto JSON valido, nessun testo intorno, nessun
blocco di codice markdown:
{"title": string, "slides": [{"titolo": string, "scopo": string, "minuti": number}, ...]}
Regole: "title" è il titolo pulito della presentazione (niente virgola o
altra punteggiatura pendente alla fine, massimo 70 caratteri, in italiano
semplice). "slides" ha tra 3 e 20 elementi. Ogni "titolo" di slide è breve
(massimo 80 caratteri). Ogni "scopo" è una riga che dice all'Autore cosa
deve raccontare in quella slide (niente testo finale, solo l'istruzione).
Ogni "minuti" è un numero positivo; la somma di tutti i "minuti" deve
avvicinarsi alla durata complessiva richiesta (se indicata). Tieni conto di
TUTTE le richieste dell'umano, anche se formulate in modo libero e diverso
da un comando fisso: accorciare, allungare, aggiungere un argomento,
cambiare pubblico o taglio, sono tutte istruzioni valide da applicare al
piano.`;

const ADD_SLIDE_RE = /^aggiungi slide:\s*(.+)$/i;
const ADD_SLIDE_TOPIC_RE =
  /^aggiungi\s+(?:una\s+)?slide\s+(?:su|sul|sull['a]|sulla|sulle|sui|sugli|riguardo a)\s+(.+)$/i;
const SHRINK_RE = /^accorcia(?:la)? a\s+(\d+)\s*slide/i;

function makeSlide(id: string, title: string, level: 1 | 2 = 2): Slide {
  const titleBlock: TitleBlock = { id: `${id}-title`, type: 'title', text: title, level };
  return { id, blocks: [titleBlock] };
}

function slideCountFor(minutes: number | undefined): number {
  if (!minutes) return 5;
  return Math.max(4, Math.round(minutes / 1.5));
}

/** Percorso di riserva (provider finto, offline): stessa logica di prima,
 * ma produce comunque un Piano con scopo/minuti plausibili, per restare
 * simmetrico col percorso reale. Usato SOLO quando non c'è ancora un
 * piano (prima stesura). */
function deterministicPlan(ctx: RunContext): Piano {
  const n = slideCountFor(ctx.brief.temaMinuti);
  const minutiPerSlide = Number(((ctx.brief.temaMinuti ?? n * 1.5) / n).toFixed(1));
  const titoloIniziale = cleanTitle(ctx.presentation.title || ctx.brief.testo);
  const slides: PianoSlide[] = [];
  for (let i = 0; i < n; i += 1) {
    if (i === 0) {
      slides.push({ id: `slide-${i}`, titolo: titoloIniziale, scopo: 'Apertura: presentare il tema.', minuti: minutiPerSlide });
    } else if (i === n - 1) {
      slides.push({ id: `slide-${i}`, titolo: 'Grazie, domande?', scopo: 'Chiusura e spazio per le domande.', minuti: minutiPerSlide });
    } else {
      slides.push({ id: `slide-${i}`, titolo: `Punto ${i}`, scopo: `Approfondire il punto ${i} del tema.`, minuti: minutiPerSlide });
    }
  }
  return { title: titoloIniziale, slides };
}

/** Applica ai piani esistenti SOLO i comandi riconosciuti dalle regex
 * (riserva per il provider finto): aggiunge o toglie slide rispetto al
 * piano corrente, mantenendo intatte le altre. Un messaggio può unire più
 * richieste con " e ". */
function applyRegexCommands(piano: Piano, pendingHuman: ScriptMessage[], messages: string[]): Piano {
  let slides = piano.slides;
  for (const human of pendingHuman) {
    const clausole = human.testo
      .split(/\s+e\s+/i)
      .map((c) => c.trim())
      .filter((c) => c.length > 0);

    for (const clausola of clausole) {
      const shrink = clausola.match(SHRINK_RE);
      if (shrink) {
        const n = Number(shrink[1]);
        if (n >= 2 && slides.length > n) {
          const prima = slides[0];
          const ultima = slides[slides.length - 1];
          const quanteDiMezzo = Math.max(0, n - 2);
          const mezzo = slides.slice(1, slides.length - 1).slice(0, quanteDiMezzo);
          slides = [prima, ...mezzo, ultima];
          messages.push(`Scaletta accorciata a ${n} slide su richiesta dell'umano.`);
        }
        continue;
      }

      const add = clausola.match(ADD_SLIDE_RE) ?? clausola.match(ADD_SLIDE_TOPIC_RE);
      if (add) {
        const titolo = add[1].trim().replace(/[.!?]+$/, '');
        const idx = slides.length;
        const nuova: PianoSlide = {
          id: `slide-${idx}-umano`,
          titolo,
          scopo: `Richiesta dall'umano: ${titolo}.`,
          minuti: 1,
        };
        const copia = [...slides];
        copia.splice(Math.max(0, copia.length - 1), 0, nuova);
        slides = copia;
        messages.push(`Aggiunta la slide richiesta: "${titolo}".`);
      }
    }
  }
  return { ...piano, slides };
}

interface PlanSlideRaw {
  titolo?: unknown;
  scopo?: unknown;
  minuti?: unknown;
}
interface PlanRaw {
  title?: unknown;
  slides?: unknown;
}

function validatePlanJson(
  raw: unknown,
  temaMinuti: number | undefined,
): { ok: true; value: Piano } | { ok: false; error: string } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, error: 'il JSON deve essere un oggetto con "title" e "slides"' };
  }
  const r = raw as PlanRaw;
  if (typeof r.title !== 'string' || r.title.trim().length === 0) {
    return { ok: false, error: 'manca "title" (stringa non vuota)' };
  }
  if (!Array.isArray(r.slides)) {
    return { ok: false, error: 'manca "slides" (deve essere un array)' };
  }
  if (r.slides.length < 3 || r.slides.length > 20) {
    return { ok: false, error: `"slides" deve avere tra 3 e 20 elementi (trovati ${r.slides.length})` };
  }

  const slides: PianoSlide[] = [];
  let sommaMinuti = 0;
  for (let i = 0; i < r.slides.length; i += 1) {
    const s = r.slides[i] as PlanSlideRaw;
    if (typeof s !== 'object' || s === null) return { ok: false, error: `slide ${i}: non è un oggetto` };
    if (typeof s.titolo !== 'string' || s.titolo.trim().length === 0) {
      return { ok: false, error: `slide ${i}: manca "titolo" (stringa non vuota)` };
    }
    if (s.titolo.length > 80) {
      return { ok: false, error: `slide ${i}: "titolo" supera 80 caratteri (${s.titolo.length})` };
    }
    if (typeof s.scopo !== 'string' || s.scopo.trim().length === 0) {
      return { ok: false, error: `slide ${i}: manca "scopo" (stringa non vuota)` };
    }
    if (typeof s.minuti !== 'number' || !Number.isFinite(s.minuti) || s.minuti <= 0) {
      return { ok: false, error: `slide ${i}: "minuti" deve essere un numero positivo` };
    }
    sommaMinuti += s.minuti;
    slides.push({ id: `slide-${i}`, titolo: s.titolo.trim(), scopo: s.scopo.trim(), minuti: s.minuti });
  }

  if (temaMinuti) {
    const low = temaMinuti * 0.8;
    const high = temaMinuti * 1.2;
    if (sommaMinuti < low || sommaMinuti > high) {
      return {
        ok: false,
        error: `la somma dei "minuti" (${sommaMinuti.toFixed(1)}) è fuori dal range atteso [${low.toFixed(1)}, ${high.toFixed(1)}] per ${temaMinuti} minuti richiesti`,
      };
    }
  }

  return { ok: true, value: { title: cleanTitle(r.title), slides } };
}

async function planWithLlm(ctx: RunContext): Promise<Piano> {
  const pendingText = ctx.pendingHuman.map((h) => `- ${h.testo}`).join('\n');
  const pianoAttuale =
    ctx.piano.slides.length > 0
      ? `Piano attuale (da aggiornare secondo le richieste sotto, non ripartire da zero se la richiesta non lo impone):\n${ctx.piano.slides
          .map((s) => `- ${s.titolo} (${s.minuti} min): ${s.scopo}`)
          .join('\n')}`
      : 'Nessun piano precedente: è la prima stesura.';

  const prompt = [
    `Richiesta originale: ${ctx.brief.testo}`,
    ctx.brief.temaMinuti
      ? `Durata richiesta: ${ctx.brief.temaMinuti} minuti.`
      : 'Durata non specificata: scegli tu un numero ragionevole di slide (tra 4 e 8).',
    pianoAttuale,
    pendingText
      ? `Richieste nuove da un umano, da applicare ORA (hanno precedenza su tutto il resto, qualunque sia la forma in cui sono scritte):\n${pendingText}`
      : '',
    'Rispondi SOLO con il JSON richiesto dal tuo ruolo di sistema.',
  ]
    .filter((s) => s.length > 0)
    .join('\n\n');

  return generateValidatedJson({
    provider: ctx.provider,
    system: PLAN_SYSTEM_PROMPT,
    prompt,
    validate: (raw) => validatePlanJson(raw, ctx.brief.temaMinuti),
  });
}

export async function runRegista(ctx: RunContext): Promise<{ message: string; presentation: Presentation; piano: Piano }> {
  const isFake = ctx.provider.name === 'fake-deterministic';
  const messages: string[] = [];
  let piano: Piano;
  let fullRebuild: boolean;

  if (isFake) {
    if (ctx.piano.slides.length === 0) {
      piano = deterministicPlan(ctx);
      fullRebuild = true;
      messages.push(
        `Scaletta: ${piano.slides.length} slide per ${ctx.brief.temaMinuti ?? '~7.5'} minuti.`,
      );
    } else {
      piano = applyRegexCommands(ctx.piano, ctx.pendingHuman, messages);
      fullRebuild = false;
    }
  } else {
    const shouldReplan = ctx.piano.slides.length === 0 || ctx.pendingHuman.length > 0;
    if (shouldReplan) {
      piano = await planWithLlm(ctx);
      fullRebuild = true;
      messages.push(
        ctx.piano.slides.length === 0
          ? `Prima scaletta pronta: ${piano.slides.length} slide su "${piano.title}".`
          : `Scaletta aggiornata su richiesta: ora ${piano.slides.length} slide su "${piano.title}".`,
      );
    } else {
      piano = ctx.piano;
      fullRebuild = false;
    }
  }

  if (messages.length === 0) messages.push('Scaletta confermata, nessun cambiamento.');

  piano = { ...piano, title: cleanTitle(piano.title || ctx.presentation.title || ctx.brief.testo) };

  let slides: Slide[];
  if (fullRebuild) {
    // Ripianificazione vera: le slide ripartono SOLO col titolo, l'Autore
    // riscrive il contenuto da zero (coerente col nuovo piano/pubblico).
    slides = piano.slides.map((p, i) => makeSlide(p.id, p.titolo, i === 0 ? 1 : 2));
  } else {
    // Aggiustamento incrementale (riserva regex): le slide già presenti
    // mantengono i loro blocchi (testo, note, media); solo gli id nuovi
    // (aggiunte dall'umano) partono con solo il titolo.
    const existingById = new Map(ctx.presentation.slides.map((s) => [s.id, s]));
    slides = piano.slides.map((p, i) => existingById.get(p.id) ?? makeSlide(p.id, p.titolo, i === 0 ? 1 : 2));
  }

  const presentation: Presentation = {
    ...ctx.presentation,
    title: piano.title,
    slides,
    updatedAt: new Date().toISOString(),
  };

  const summary = messages.join(' ');
  const message = await narrate({ provider: ctx.provider, system: SYSTEM_PROMPT, summary, giro: ctx.giro });
  return { message, presentation, piano };
}
