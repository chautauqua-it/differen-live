// Ruolo Grafico: impaginazione Hype (layout, immagini). Aggiunge AL MASSIMO
// un media per slide (vincolo Hype) e SOLO se la richiesta o un messaggio
// umano hanno dichiarato un vero file immagine da usare — mai un
// segnaposto "segnaposto-slide-N.png" inventato: senza un file dichiarato
// la slide resta pulita, senza blocco media.

import type { MediaBlock, Presentation } from '../../../client/src/schema/types.ts';
import type { RoleResult, RunContext } from '../context.ts';
import { narrate } from '../llmText.ts';

export const SYSTEM_PROMPT = `Sei il Grafico. Decidi l'impaginazione Hype di
ogni slide: al massimo un'immagine o un video per slide (Hype non ne ammette
di più), e SOLO se un vero file immagine è stato dichiarato nella richiesta
o in un messaggio umano. Se il Verificatore segnala una slide con due
media, ne rimuovi uno, tenendo quello più rilevante.`;

/** Riconosce un vero file immagine dichiarato esplicitamente: "file:
 * .../foto.png", o un riferimento con estensione immagine, o la parola
 * "allegato" vicino a un'estensione immagine. */
const IMAGE_FILE_RE =
  /\bfile\s*:\s*([^\n]{2,200}\.(?:png|jpe?g|gif|svg|webp))\b|\ballegat[oa]\b[^\n]{0,80}?([\w./-]+\.(?:png|jpe?g|gif|svg|webp))|\b([\w./-]+\.(?:png|jpe?g|gif|svg|webp))\b/i;

function declaredImageFile(ctx: RunContext): string | undefined {
  const testi = [ctx.brief.testo, ...ctx.transcript.filter((m) => m.autore === 'umano').map((m) => m.testo)];
  for (const t of testi) {
    const m = t.match(IMAGE_FILE_RE);
    if (m) return (m[1] ?? m[2] ?? m[3] ?? '').trim();
  }
  return undefined;
}

function hasMedia(slide: Presentation['slides'][number]): boolean {
  return slide.blocks.some((b) => b.type === 'media');
}

export async function runGrafico(ctx: RunContext): Promise<RoleResult> {
  const messages: string[] = [];
  const fileImmagine = declaredImageFile(ctx);

  const slides = ctx.presentation.slides.map((slide, idx) => {
    const tooManyMedia = ctx.issuesAperte.some((i) => i.includes(slide.id) && i.includes('media'));
    if (tooManyMedia) {
      let removed = false;
      const blocks = slide.blocks.filter((b) => {
        if (b.type === 'media' && !removed) {
          removed = true;
          return false;
        }
        return true;
      });
      messages.push(`Rimosso un media in eccesso da "${slide.id}".`);
      return { ...slide, blocks };
    }

    // Niente media sulla slide di titolo (indice 0) né sull'ultima
    // (chiusura). Senza un file dichiarato, nessuna slide riceve un media.
    const isEdge = idx === 0 || idx === ctx.presentation.slides.length - 1;
    if (isEdge || hasMedia(slide) || !fileImmagine) return slide;

    const media: MediaBlock = {
      id: `${slide.id}-media`,
      type: 'media',
      kind: 'image',
      url: fileImmagine,
      options: ['fit'],
    };
    messages.push(`Aggiunta l'immagine dichiarata a "${slide.id}".`);
    return { ...slide, blocks: [...slide.blocks, media] };
  });

  const presentation: Presentation = { ...ctx.presentation, slides, updatedAt: new Date().toISOString() };
  if (messages.length === 0) {
    messages.push(
      fileImmagine ? 'Impaginazione invariata.' : 'Nessun file immagine dichiarato nella richiesta: nessun segnaposto, slide pulite.',
    );
  }
  const summary = messages.join(' ');
  const message = await narrate({ provider: ctx.provider, system: SYSTEM_PROMPT, summary, giro: ctx.giro });
  return { message, presentation };
}
