// Ruolo Cliente difficile: pone 3 domande scomode PERTINENTI al contenuto
// reale delle slide (non generiche) e le trasforma in note per il
// relatore, con una risposta suggerita basata SOLO su quello che le slide
// dicono — mai un fatto o un numero inventato nella risposta. Con il
// provider finto (test, offline) resta lo schema di domande fisse di
// prima (costi/concorrenza/numeri), per restare deterministico.

import type { Presentation, SpeakerNotesBlock, TextBlock } from '../../../client/src/schema/types.ts';
import type { RoleResult, RunContext } from '../context.ts';
import { narrate } from '../llmText.ts';
import { generateValidatedJson } from '../llmJson.ts';

export const SYSTEM_PROMPT = `Sei il Cliente difficile. Fai tre domande
scomode PERTINENTI al contenuto effettivo delle slide (costi, tempi,
rischi, perché voi e non un concorrente) e proponi una risposta breve,
onesta, basata SOLO su quello che le slide dicono — non sul testo
visibile, ma nelle note del relatore della slide più pertinente.`;

const CONTENT_SYSTEM_PROMPT = `Sei il Cliente difficile. Hai letto SOLO il
contenuto delle slide che ti viene passato qui sotto. Rispondi SOLO con un
oggetto JSON valido, nessun testo intorno, nessun blocco di codice
markdown, ESATTAMENTE 3 elementi:
{"domande": [{"domanda": string, "risposta": string, "attenzione": string|null}, ...]} (3 elementi)
Ogni "domanda" (massimo 150 caratteri) è SOLO LA DOMANDA, una frase che
finisce con un punto interrogativo: scomoda ma pertinente al contenuto
letto (costi, tempi, rischi, perché voi e non un concorrente). NON mettere
dentro la domanda un tuo commento o una critica (es. "è troppo vago",
"non lo dite mai"): se hai un'osservazione del genere, mettila nel campo
separato "attenzione" (massimo 200 caratteri), altrimenti lascialo a
null. Ogni "risposta" (massimo 250 caratteri) è una risposta breve e
onesta basata SOLO su quello che hai letto nelle slide: se le slide non
dicono un numero o un fatto preciso, NON INVENTARLO nella risposta — resta
generico o scrivi che va verificato con dati reali.`;

const DOMANDE_BASE = [
  (tema: string) => `Quanto costa davvero "${tema}" e chi paga se slitta?`,
  (tema: string) => `Perché dovremmo credere a "${tema}" invece che a un concorrente?`,
  (tema: string) => `Cosa succede se "${tema}" non raggiunge i numeri promessi?`,
];
const RISPOSTA_BASE = 'dati e tempi verificati prima di rispondere, mai promesse non coperte.';

interface DomandaRaw {
  domanda?: unknown;
  risposta?: unknown;
  attenzione?: unknown;
}

export interface Domanda {
  domanda: string;
  risposta: string;
  attenzione?: string;
}

const MAX_DOMANDA_CHARS = 150;
const MAX_RISPOSTA_CHARS = 250;
const MAX_ATTENZIONE_CHARS = 200;

function clampLen(testo: string, maxChars: number): string {
  return testo.length > maxChars ? `${testo.slice(0, maxChars - 1).trim()}…` : testo;
}

function validateDomande(raw: unknown): { ok: true; value: Domanda[] } | { ok: false; error: string } {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return { ok: false, error: 'il JSON deve essere un oggetto con "domande"' };
  }
  const r = raw as { domande?: unknown };
  if (!Array.isArray(r.domande) || r.domande.length !== 3) {
    return { ok: false, error: `"domande" deve essere un array di ESATTAMENTE 3 elementi (trovati ${Array.isArray(r.domande) ? r.domande.length : 'non un array'})` };
  }
  const result: Domanda[] = [];
  for (let i = 0; i < r.domande.length; i += 1) {
    const d = r.domande[i] as DomandaRaw;
    if (typeof d !== 'object' || d === null) return { ok: false, error: `elemento ${i}: non è un oggetto` };
    if (typeof d.domanda !== 'string' || d.domanda.trim().length === 0) {
      return { ok: false, error: `elemento ${i}: manca "domanda" (stringa non vuota)` };
    }
    if (typeof d.risposta !== 'string' || d.risposta.trim().length === 0) {
      return { ok: false, error: `elemento ${i}: manca "risposta" (stringa non vuota)` };
    }
    const attenzione =
      typeof d.attenzione === 'string' && d.attenzione.trim().length > 0
        ? clampLen(d.attenzione.trim(), MAX_ATTENZIONE_CHARS)
        : undefined;
    result.push({
      domanda: clampLen(d.domanda.trim(), MAX_DOMANDA_CHARS),
      risposta: clampLen(d.risposta.trim(), MAX_RISPOSTA_CHARS),
      attenzione,
    });
  }
  return { ok: true, value: result };
}

function contenutoSlide(presentation: Presentation): string {
  return presentation.slides
    .map((s) => {
      const titolo = s.blocks.find((b) => b.type === 'title');
      const testo = s.blocks.find((b) => b.type === 'text');
      const t = titolo && titolo.type === 'title' ? titolo.text : s.id;
      const m = testo && testo.type === 'text' ? (testo as TextBlock).markdown : '(senza testo)';
      return `- ${t}: ${m}`;
    })
    .join('\n');
}

async function domandeFromLlm(ctx: RunContext): Promise<Domanda[]> {
  const prompt = `Contenuto delle slide:\n${contenutoSlide(ctx.presentation)}\n\nScrivi le 3 domande scomode e le risposte come richiesto dal tuo ruolo di sistema.`;
  return generateValidatedJson({
    provider: ctx.provider,
    system: CONTENT_SYSTEM_PROMPT,
    prompt,
    validate: validateDomande,
  });
}

export async function runClienteDifficile(ctx: RunContext): Promise<RoleResult> {
  const isFake = ctx.provider.name === 'fake-deterministic';
  const tema = ctx.presentation.title;
  const slides = ctx.presentation.slides.map((slide) => slide);
  const already = slides.some((s) =>
    s.blocks.some((b) => b.type === 'speaker-notes' && b.markdown.includes('Domanda difficile')),
  );
  if (already) {
    const summary = 'Domande scomode già inserite, nessuna ripetizione.';
    const message = await narrate({ provider: ctx.provider, system: SYSTEM_PROMPT, summary, giro: ctx.giro });
    return { message, presentation: ctx.presentation };
  }

  const domande = isFake
    ? DOMANDE_BASE.map((f) => ({ domanda: f(tema), risposta: RISPOSTA_BASE }))
    : await domandeFromLlm(ctx);

  // Le tre domande vanno sulla seconda slide (contenuto), sulla penultima
  // (bilancio) e sull'ultima (chiusura) quando esistono, altrimenti si
  // distribuiscono sulle slide disponibili.
  const targets = Array.from(new Set([1, Math.max(1, slides.length - 2), slides.length - 1])).filter(
    (i) => i >= 0 && i < slides.length,
  );

  const newSlides = slides.map((slide, idx) => slide);
  const messages: string[] = [];
  targets.forEach((idx, i) => {
    const { domanda, risposta, attenzione } = domande[i % domande.length];
    // La domanda resta SOLO la domanda; un'eventuale critica del Cliente
    // difficile va in una frase separata "Attenzione: ...", mai dentro la
    // domanda stessa.
    const markdown = [`Domanda difficile: ${domanda}`, `Risposta suggerita: ${risposta}`]
      .concat(attenzione ? [`Attenzione: ${attenzione}`] : [])
      .join(' / ');
    const extra: SpeakerNotesBlock = {
      id: `${newSlides[idx].id}-domanda-scomoda-${i}`,
      type: 'speaker-notes',
      markdown,
    };
    newSlides[idx] = { ...newSlides[idx], blocks: [...newSlides[idx].blocks, extra] };
    messages.push(`Domanda scomoda ${i + 1} su "${newSlides[idx].id}".`);
  });

  const presentation: Presentation = { ...ctx.presentation, slides: newSlides, updatedAt: new Date().toISOString() };
  const summary = messages.join(' ');
  const message = await narrate({ provider: ctx.provider, system: SYSTEM_PROMPT, summary, giro: ctx.giro });
  return { message, presentation };
}
