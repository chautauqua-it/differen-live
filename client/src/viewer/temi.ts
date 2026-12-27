// Colori del visualizzatore. I nomi sono quelli di Hype (`color_*`) e i temi
// quelli di Omarchy: qui c'è solo ciò che serve quando il file dichiara
// `theme:` senza riportarne i colori. Se il front matter ha `color_*`, vince.

export type Colori = Record<string, string>;

export const CHIAVI_COLORE = [
  'background', 'foreground', 'accent', 'dark_foreground', 'green', 'red', 'yellow', 'magenta', 'cyan',
] as const;

const riga = (v: string): Colori => Object.fromEntries(v.split(' ').map((c, i) => [CHIAVI_COLORE[i], `#${c}`]));

export const TEMI: Record<string, Colori> = {
  'tokyo-night': riga('1a1b26 c0caf5 7aa2f7 8f98c4 9ece6a f7768e e0af68 bb9af7 7dcfff'),
  catppuccin: riga('1e1e2e cdd6f4 89b4fa a6adc8 a6e3a1 f38ba8 f9e2af f5c2e7 94e2d5'),
  'catppuccin-latte': riga('eff1f5 4c4f69 1e66f5 5c5f77 40a02b d20f39 df8e1d ea76cb 179299'),
  gruvbox: riga('282828 ebdbb2 d8a657 a89984 a9b665 ea6962 d8a657 d3869b 89b482'),
  everforest: riga('2d353b d3c6aa a7c080 9da9a0 a7c080 e67e80 dbbc7f d699b6 83c092'),
  nord: riga('2e3440 eceff4 88c0d0 aeb8c8 a3be8c bf616a ebcb8b b48ead 8fbcbb'),
  kanagawa: riga('1f1f28 dcd7ba 7e9cd8 a6a28c 98bb6c e46876 e6c384 957fb8 7aa89f'),
};

export const COLORE_RE = /^#[0-9a-f]{6}$/i;

/** Colori di stato per un fondo chiaro, quando nessuno li dichiara: quelli di un tema scuro non si leggerebbero. */
const STATI_SU_CHIARO: Colori = { green: '#2f7432', red: '#b3261e', yellow: '#8f5f00', magenta: '#7b3f8c', cyan: '#1f6a86' };

/** Colori effettivi: tema, poi front matter, poi marchio. Ignora ciò che non è #rrggbb. */
export function coloriEffettivi(tema?: string, frontMatter?: Colori, marchio?: Colori): Colori {
  const out: Colori = { ...(TEMI[tema ?? ''] ?? TEMI['tokyo-night']) };
  const fondo = [marchio?.background, frontMatter?.background].find((c) => c !== undefined && COLORE_RE.test(c));
  if (fondo && contrasto(fondo, '#000000') > contrasto(fondo, '#ffffff')) Object.assign(out, STATI_SU_CHIARO);
  for (const fonte of [frontMatter, marchio]) {
    for (const k of CHIAVI_COLORE) {
      const v = fonte?.[k];
      if (typeof v === 'string' && COLORE_RE.test(v)) out[k] = v.toLowerCase();
    }
  }
  return out;
}

export function luminanza(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Rapporto di contrasto WCAG fra due colori #rrggbb. */
export function contrasto(a: string, b: string): number {
  const [x, y] = [luminanza(a), luminanza(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}
