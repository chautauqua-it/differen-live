// Export su cartella compatibile con Hype reale: `presentation.md` più
// `images/` e `videos/` accanto (`hype help format`, "Layout
// on disk"). I media si riferiscono SOLO per nome file: niente URL, niente
// sottocartelle nel riferimento markdown (li determina Hype stesso in base
// a `images/`/`videos/`).

import { mkdirSync, writeFileSync, copyFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

import { exportHype } from './hype.ts';
import type { MediaKind, Presentation } from '../schema/types.ts';

export class HypeExportError extends Error {}

const URL_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;
const PATH_SEPARATOR_RE = /[\\/]/;

function validateMediaFilenames(presentation: Presentation): void {
  presentation.slides.forEach((slide, slideIndex) => {
    for (const block of slide.blocks) {
      if (block.type !== 'media') continue;
      if (URL_SCHEME_RE.test(block.url)) {
        throw new HypeExportError(
          `slide ${slideIndex + 1}: il media "${block.url}" è un URL; Hype vuole solo il nome del file (lo cerca in images/ o videos/)`,
        );
      }
      if (PATH_SEPARATOR_RE.test(block.url)) {
        throw new HypeExportError(
          `slide ${slideIndex + 1}: il media "${block.url}" contiene un percorso; serve solo il nome del file, senza sottocartelle`,
        );
      }
    }
  });
}

export interface ExportDirectoryResult {
  mdPath: string;
  imagesDir: string;
  videosDir: string;
}

/**
 * MediaStore minimo: nome file COSI' COM'E' SCRITTO nel markdown (quello
 * validato da `validateMediaFilenames`) -> percorso assoluto del file vero
 * sul disco. Nessuna astrazione oltre a questa mappa; copia un file alla
 * volta con `copyFileSync` (nessuna rete, nessun processo in background).
 */
export type MediaSourceMap = Record<string, string>;

function collectMediaBlocks(
  presentation: Presentation,
): Array<{ url: string; kind: MediaKind; slideIndex: number }> {
  const result: Array<{ url: string; kind: MediaKind; slideIndex: number }> = [];
  presentation.slides.forEach((slide, slideIndex) => {
    for (const block of slide.blocks) {
      if (block.type === 'media') result.push({ url: block.url, kind: block.kind, slideIndex });
    }
  });
  return result;
}

/**
 * Copia i byte veri dei media in `images/`/`videos/`, in base alla mappa
 * `mediaSources` (nome file -> percorso sorgente sul disco). Se omessa,
 * resta il comportamento storico (cartelle create ma vuote): è pensato per
 * chi vuole solo lo scheletro Markdown senza media reali. Se fornita,
 * OGNI media referenziato deve avere una voce nella mappa E il file deve
 * esistere sul disco: altrimenti `HypeExportError` con un messaggio
 * chiaro, invece di lasciare silenziosamente una cartella vuota (bug
 * segnalato dal parent il 26/12: il logo mancante è stato scoperto solo
 * copiandolo a mano durante la prova con Hype vero).
 */
function copyMediaFiles(
  presentation: Presentation,
  mediaSources: MediaSourceMap | undefined,
  imagesDir: string,
  videosDir: string,
): void {
  if (!mediaSources) return;

  for (const { url, kind, slideIndex } of collectMediaBlocks(presentation)) {
    const sourcePath = mediaSources[url];
    if (!sourcePath) {
      throw new HypeExportError(
        `slide ${slideIndex + 1}: il media "${url}" non ha una voce in mediaSources (nessun file sorgente indicato)`,
      );
    }
    if (!existsSync(sourcePath)) {
      throw new HypeExportError(
        `slide ${slideIndex + 1}: il media "${url}" ha come sorgente "${sourcePath}", ma quel file non esiste`,
      );
    }
    const destDir = kind === 'video' ? videosDir : imagesDir;
    copyFileSync(sourcePath, join(destDir, url));
  }
}

/**
 * Esporta la presentazione in `outputDir/presentation.md` creando anche le
 * cartelle `images/` e `videos/` accanto. Senza `mediaSources` restano
 * vuote (solo lo scheletro Markdown); con `mediaSources` copia i byte
 * veri — vedi `copyMediaFiles`.
 */
export function exportHypeToDirectory(
  presentation: Presentation,
  outputDir: string,
  mediaSources?: MediaSourceMap,
): ExportDirectoryResult {
  validateMediaFilenames(presentation);

  mkdirSync(outputDir, { recursive: true });
  const imagesDir = join(outputDir, 'images');
  const videosDir = join(outputDir, 'videos');
  mkdirSync(imagesDir, { recursive: true });
  mkdirSync(videosDir, { recursive: true });

  const mdPath = join(outputDir, 'presentation.md');
  writeFileSync(mdPath, exportHype(presentation), 'utf8');

  copyMediaFiles(presentation, mediaSources, imagesDir, videosDir);

  return { mdPath, imagesDir, videosDir };
}
