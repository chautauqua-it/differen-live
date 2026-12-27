// Controlli in stile `hype check`: segnalano problemi senza bloccare,
// come fa lo strumento reale ("warns when a slide holds so much text...").

import type { Presentation } from './types.ts';

const LIST_OR_QUOTE_RE = /^(\s*([-*+]\s|\d+[.)]\s|>|\|))/;

export interface HardWrapIssue {
  slideIndex: number;
  blockId: string;
  text: string;
}

/**
 * Trova paragrafi di testo con un "a capo" fisico in mezzo a una frase —
 * tipico di chi scrive a mano andando a capo per leggibilità nell'editor
 * (è successo a noi: ESITO 26/12/2026, "slide 1 va a capo dopo "la prima virgola"").
 * Hype non reimpagina mai il testo: quell'a capo diventa una riga spezzata
 * VISIBILE sulla slide (`hype help format`: "Ordinary line
 * breaks stay visible on the slide"). Non segnala elenchi, citazioni o
 * tabelle multi-riga: quelli sono a capo intenzionali.
 */
export function findHardWrappedParagraphs(presentation: Presentation): HardWrapIssue[] {
  const issues: HardWrapIssue[] = [];
  presentation.slides.forEach((slide, slideIndex) => {
    for (const block of slide.blocks) {
      if (block.type !== 'text') continue;
      const lines = block.markdown.split('\n');
      if (lines.length < 2) continue;
      const allPlain = lines.every((l) => !LIST_OR_QUOTE_RE.test(l));
      if (allPlain) {
        issues.push({ slideIndex, blockId: block.id, text: block.markdown });
      }
    }
  });
  return issues;
}
