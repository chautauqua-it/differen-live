// Ruolo Dati: segnaposto dato vivo CON fonte dichiarata — ma solo se la
// richiesta originale o un messaggio umano hanno davvero dichiarato un
// dato con una fonte (o un file). Senza una fonte dichiarata non si
// inventa niente: nessun blocco dato vivo, nessun "n/d", la slide resta
// pulita.

import type { LiveDataBlock, Presentation } from '../../../client/src/schema/types.ts';
import type { RoleResult, RunContext } from '../context.ts';
import { narrate } from '../llmText.ts';

export const SYSTEM_PROMPT = `Sei il ruolo Dati. Prepari i segnaposto SOLO
per i dati che la richiesta o un messaggio umano hanno dichiarato con una
fonte precisa (o un file). Non inventi mai un numero o un placeholder "n/d"
senza una fonte dichiarata: se non c'è, la slide resta pulita, senza
blocco dato vivo.`;

/** Riconosce una fonte dichiarata esplicitamente nel testo originale o in
 * un messaggio umano: "fonte: ...", un riferimento a un file di dati, o
 * la parola "allegato". Non è NLP: un pattern semplice e dichiarato. */
const SOURCE_HINT_RE = /\bfonte\s*:\s*([^\n]{3,160})|\ballegat[oa]\b[^\n]{0,100}|\bfile\s*:\s*([^\n]{2,160})|\b[\w./-]+\.(?:csv|xlsx?|json|pdf|txt)\b/i;

function declaredSource(ctx: RunContext): string | undefined {
  const testi = [ctx.brief.testo, ...ctx.transcript.filter((m) => m.autore === 'umano').map((m) => m.testo)];
  for (const t of testi) {
    const m = t.match(SOURCE_HINT_RE);
    if (m) return (m[1] ?? m[2] ?? m[0]).trim();
  }
  return undefined;
}

function slideMentionsData(slide: Presentation['slides'][number]): boolean {
  return slide.blocks.some((b) => b.type === 'text' && /\bdat[oi]\b/i.test(b.markdown));
}

function hasLiveData(slide: Presentation['slides'][number]): boolean {
  return slide.blocks.some((b) => b.type === 'live-data');
}

export async function runDati(ctx: RunContext): Promise<RoleResult> {
  const messages: string[] = [];
  const fonte = declaredSource(ctx);

  const slides = ctx.presentation.slides.map((slide) => {
    if (hasLiveData(slide) || !slideMentionsData(slide) || !fonte) return slide;
    const block: LiveDataBlock = {
      id: `${slide.id}-live-data`,
      type: 'live-data',
      source: fonte,
      fallbackValue: 'n/d',
    };
    messages.push(`Dato vivo con fonte dichiarata ("${fonte}") aggiunto a "${slide.id}".`);
    return { ...slide, blocks: [...slide.blocks, block] };
  });

  const presentation: Presentation = { ...ctx.presentation, slides, updatedAt: new Date().toISOString() };
  if (messages.length === 0) {
    messages.push(
      fonte
        ? 'Nessuna slide richiede un dato vivo in questo giro.'
        : 'Nessuna fonte dati dichiarata nella richiesta: nessun blocco dato vivo, slide pulite.',
    );
  }
  const summary = messages.join(' ');
  const message = await narrate({ provider: ctx.provider, system: SYSTEM_PROMPT, summary, giro: ctx.giro });
  return { message, presentation };
}
