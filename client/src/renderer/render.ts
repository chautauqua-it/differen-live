// Renderer HTML statico: una pagina, una slide visibile alla volta,
// navigazione con le frecce (e Spazio per avanzare). Fase 1: nessuna
// interattività di rete (sondaggi/QR/Live restano fuori da questo motore).

import type { Block, Presentation } from '../schema/types.ts';

/**
 * Esportata (oltre all'uso interno del renderer statico) per lo stesso
 * motivo di `renderInlineMarkdown` sotto: il canale Live del server la
 * incorpora per davvero nelle pagine schermo/relatore/voto prendendo il
 * sorgente della funzione con `.toString()` (Node preserva il testo della
 * funzione dopo aver tolto i tipi) — zero duplicazione, zero bundler.
 */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * Markdown minimale: **grassetto**, *corsivo*, paragrafi su righe vuote.
 * Esportata (oltre all'uso interno del renderer statico) perché il canale
 * Live del server la riusa per le pagine schermo/relatore/voto (stesso
 * rendering del testo delle slide, zero duplicazione — vedi README "Canale
 * Live"). Non tocca l'import/export Hype: solo questa funzione di rendering.
 */
export function renderInlineMarkdown(markdown: string): string {
  const paragraphs = markdown.split(/\n{2,}/).map((p) => p.trim()).filter(Boolean);
  return paragraphs
    .map((p) => {
      const escaped = escapeHtml(p).replace(/\n/g, '<br>');
      const withBold = escaped.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
      const withItalic = withBold.replace(/\*(.+?)\*/g, '<em>$1</em>');
      return `<p>${withItalic}</p>`;
    })
    .join('\n');
}

function renderBlock(block: Block): string {
  switch (block.type) {
    case 'title': {
      const tag = `h${block.level ?? 1}`;
      return `<${tag} class="dl-block dl-title">${escapeHtml(block.text)}</${tag}>`;
    }
    case 'text':
      return `<div class="dl-block dl-text">${renderInlineMarkdown(block.markdown)}</div>`;
    case 'media': {
      // Opzioni di layout grezze (fit/span/loop/muted/autoplay=false/...):
      // qui onoriamo solo quelle che cambiano il markup HTML di base; le
      // altre restano leggibili in data-options per un guscio più ricco in
      // fase 2 (presenter view, PDF marchiato).
      const opts = block.options;
      if (block.kind === 'video') {
        const loop = opts.includes('loop');
        const muted = opts.includes('muted') || loop;
        const autoplayOff = opts.includes('autoplay=false');
        const attrs = [
          autoplayOff ? '' : 'autoplay',
          loop ? 'loop' : '',
          muted ? 'muted' : '',
          'controls',
        ]
          .filter(Boolean)
          .join(' ');
        return `<figure class="dl-block dl-media dl-video" data-options="${escapeHtml(
          opts.join(' '),
        )}"><video src="${escapeHtml(block.url)}" ${attrs}></video></figure>`;
      }
      return `<figure class="dl-block dl-media dl-image" data-options="${escapeHtml(
        opts.join(' '),
      )}"><img src="${escapeHtml(block.url)}"></figure>`;
    }
    case 'code':
      return `<pre class="dl-block dl-code" data-lang="${escapeHtml(
        block.lang,
      )}"><code>${escapeHtml(block.code)}</code></pre>`;
    case 'svg':
      // Markup non sottoposto a escape: è vettoriale fidato, scritto dai
      // nostri agenti (come in Hype). Da rivedere se un giorno il renderer
      // accetterà SVG da fonti non fidate (vedi README, "Cosa manca").
      return `<div class="dl-block dl-svg">${block.markup}</div>`;
    case 'live-data': {
      const frozen = block.lastFetchedAt
        ? `<span class="dl-live-timestamp">congelato: ${escapeHtml(block.lastFetchedAt)}</span>`
        : '<span class="dl-live-timestamp">non ancora risolto</span>';
      const value = block.fallbackValue ?? '—';
      return `<div class="dl-block dl-live-data"><span class="dl-live-value">${escapeHtml(
        value,
      )}</span>${frozen}</div>`;
    }
    case 'poll': {
      const options = block.options
        .map((o) => `<li>${escapeHtml(o)}</li>`)
        .join('\n');
      return `<div class="dl-block dl-poll"><p class="dl-poll-question">${escapeHtml(
        block.question,
      )}</p><ul class="dl-poll-options">${options}</ul></div>`;
    }
    case 'speaker-notes':
      // Non visibile nel renderer pubblico: resta nel markup per usi futuri
      // (presenter view) ma nascosto allo spettatore.
      return `<div class="dl-block dl-speaker-notes" hidden>${escapeHtml(block.markdown)}</div>`;
    default: {
      const exhaustive: never = block;
      throw new Error(`Tipo di blocco sconosciuto: ${JSON.stringify(exhaustive)}`);
    }
  }
}

const STYLE = `
  :root { color-scheme: light dark; }
  body { margin: 0; font-family: system-ui, sans-serif; background: #111; color: #eee; }
  .dl-slide { display: none; min-height: 100vh; box-sizing: border-box; padding: 8vh 10vw; }
  .dl-slide.dl-active { display: flex; flex-direction: column; justify-content: center; gap: 1rem; }
  .dl-title { margin: 0 0 0.5em 0; }
  .dl-image img, .dl-video video { max-width: 100%; max-height: 60vh; }
  .dl-code { overflow: auto; max-height: 60vh; background: #1a1a1a; padding: 1rem; border-radius: 0.5rem; }
  .dl-svg svg { max-width: 100%; max-height: 60vh; }
  .dl-poll-question { font-weight: bold; }
  .dl-live-timestamp { display: block; font-size: 0.75em; opacity: 0.6; }
  .dl-progress { position: fixed; bottom: 0.5rem; right: 1rem; font-size: 0.8rem; opacity: 0.6; }
`;

const SCRIPT = `
  (function () {
    var slides = Array.prototype.slice.call(document.querySelectorAll('.dl-slide'));
    var idx = 0;
    var progress = document.getElementById('dl-progress');
    function show(i) {
      if (i < 0 || i >= slides.length) return;
      slides[idx].classList.remove('dl-active');
      idx = i;
      slides[idx].classList.add('dl-active');
      if (progress) progress.textContent = (idx + 1) + ' / ' + slides.length;
    }
    document.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowRight' || e.key === ' ' || e.key === 'PageDown') {
        e.preventDefault();
        show(idx + 1);
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        show(idx - 1);
      }
    });
    show(0);
  })();
`;

/** Rende una presentazione in una singola pagina HTML statica e autonoma. */
export function renderStaticHtml(presentation: Presentation): string {
  const slidesHtml = presentation.slides
    .map(
      (slide, i) =>
        `<section class="dl-slide" data-slide-id="${escapeHtml(slide.id)}" data-index="${i}">\n${slide.blocks
          .map(renderBlock)
          .join('\n')}\n</section>`,
    )
    .join('\n');

  return `<!DOCTYPE html>
<html lang="it">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(presentation.title)}</title>
<style>${STYLE}</style>
</head>
<body>
${slidesHtml}
<div class="dl-progress" id="dl-progress"></div>
<script>${SCRIPT}</script>
</body>
</html>
`;
}
