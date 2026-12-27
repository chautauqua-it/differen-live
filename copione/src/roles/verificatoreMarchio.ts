// Il Verificatore e il marchio: regole nel codice, non nel giudizio di un
// modello. Ogni rilievo dice dove, che cosa e come si sistema; quando la
// correzione è certa (un colore, un punto esclamativo) il codice la fa.

import type { Block, FrontMatter, Presentation, Slide } from '../../../client/src/schema/types.ts';
import { importHype } from '../../../client/src/hype/hype.ts';
import { fileMarchio, type Marchio } from '../../../client/src/brand/marchio.ts';
import { COLORE_RE, type Colori } from '../../../client/src/viewer/temi.ts';
import { leggiTabella } from '../../../client/src/viewer/markdown.ts';
import { vistaSlide } from '../../../client/src/viewer/vista.ts';

export interface RilievoMarchio {
  /** Slide 1-based; 0 per l'intera presentazione. */
  slide: number;
  slideId?: string;
  regola: 'dichiarazione' | 'colori' | 'carattere' | 'tono' | 'limiti' | 'layout' | 'logo';
  problema: string;
  proposta: string;
  /** La correzione è certa e la applica il codice. */
  automatica: boolean;
}

const NOMI_COLORE: Record<string, string> = {
  white: '#ffffff', black: '#000000', red: '#ff0000', green: '#008000', blue: '#0000ff', yellow: '#ffff00',
  orange: '#ffa500', gray: '#808080', grey: '#808080', purple: '#800080', pink: '#ffc0cb', navy: '#000080', teal: '#008080',
};
const VAR_COLORE: [string, string][] = [
  ['background', '--background'], ['foreground', '--foreground'], ['accent', '--accent'], ['dark_foreground', '--dark-foreground'],
  ['green', '--green'], ['red', '--red'], ['yellow', '--yellow'], ['magenta', '--magenta'], ['cyan', '--cyan'],
];
const COLORE_SVG_RE = /((?:fill|stroke|stop-color|color)\s*(?:=\s*["']|:)\s*)(#[0-9a-fA-F]{3,8}|[a-zA-Z]+|rgba?\([^)]*\))/g;
const NEUTRI = new Set(['none', 'currentcolor', 'transparent', 'inherit', 'var', 'url']);

function esadecimale(v: string): string | undefined {
  const s = v.toLowerCase();
  if (COLORE_RE.test(s)) return s;
  if (/^#[0-9a-f]{3}$/.test(s)) return `#${[...s.slice(1)].map((c) => c + c).join('')}`;
  if (/^#[0-9a-f]{8}$/.test(s)) return s.slice(0, 7);
  return NOMI_COLORE[s];
}

/** Nome del colore del marchio più vicino a un colore qualsiasi. */
export function colorePiuVicino(hex: string, colori: Colori): string {
  const rgb = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const [r, g, b] = rgb(hex);
  let migliore = 'foreground';
  let minima = Infinity;
  for (const [k, v] of Object.entries(colori)) {
    const [r2, g2, b2] = rgb(v);
    const d = 2 * (r - r2) ** 2 + 4 * (g - g2) ** 2 + 3 * (b - b2) ** 2;
    if (d < minima) [minima, migliore] = [d, k];
  }
  return migliore;
}

function svgConColoriMarchio(markup: string, colori: Colori): { markup: string; estranei: string[] } {
  const estranei: string[] = [];
  const nuovo = markup.replace(COLORE_SVG_RE, (tutto, prima: string, valore: string) => {
    if (NEUTRI.has(valore.toLowerCase())) return tutto;
    estranei.push(valore);
    const hex = esadecimale(valore);
    if (!hex) return tutto;
    const nome = colorePiuVicino(hex, colori);
    return `${prima}var(${VAR_COLORE.find(([k]) => k === nome)?.[1] ?? '--foreground'})`;
  });
  return { markup: nuovo, estranei: [...new Set(estranei)] };
}

function senzaEsclamativi(testo: string): string {
  // `![…](…)` è un'immagine, `!=` è codice: si toccano solo i punti esclamativi della prosa.
  return testo.replace(/\?!+|!+\?/g, '?').replace(/!+(?=\s|$|["»”)*_])/g, '.').replace(/\.\.(?!\.)/g, '.');
}

/** Un blocco corretto dove la correzione è certa; lo stesso oggetto se non cambia. */
function correggiBlocco(b: Block, m: Marchio): Block {
  if (b.type === 'svg') {
    const { markup } = svgConColoriMarchio(b.markup, m.colori);
    return markup === b.markup ? b : { ...b, markup };
  }
  if (b.type === 'title' && !m.tono.esclamativi) {
    // Un titolo non finisce con il punto.
    const text = senzaEsclamativi(b.text).replace(/(?<!\.)\.$/, b.text.endsWith('.') ? '.' : '');
    return text === b.text ? b : { ...b, text };
  }
  if (b.type === 'text' && !m.tono.esclamativi) {
    const markdown = senzaEsclamativi(b.markdown);
    return markdown === b.markdown ? b : { ...b, markdown };
  }
  if (b.type === 'media') {
    const options = b.options.map((o) => {
      const hex = o.match(/^background=(#[0-9a-f]{6})$/i)?.[1];
      return hex && !Object.values(m.colori).includes(hex.toLowerCase()) ? `background=${m.colori[colorePiuVicino(hex, m.colori)]}` : o;
    });
    return options.every((o, i) => o === b.options[i]) ? b : { ...b, options };
  }
  return b;
}

/** Controlla una presentazione rispetto al pacchetto marchio. Non la modifica. */
export function controllaMarchio(p: Presentation, m: Marchio): RilievoMarchio[] {
  const out: RilievoMarchio[] = [];
  const nota = (slide: number, regola: RilievoMarchio['regola'], problema: string, proposta: string, automatica = false) =>
    out.push({ slide, ...(slide > 0 ? { slideId: p.slides[slide - 1].id } : {}), regola, problema, proposta, automatica });

  const dichiarati = p.slides.flatMap((s) => s.blocks).filter((b) => b.type === 'direttiva' && b.nome === 'marchio');
  if (!dichiarati.some((b) => b.type === 'direttiva' && b.dati.id === m.id)) {
    nota(0, 'dichiarazione', `la presentazione non dichiara il marchio "${m.id}"`, `aggiungere nella prima slide <!-- differen-live:marchio {"id":"${m.id}"} -->`, true);
  }
  const diversi = Object.entries(m.colori).filter(([k, v]) => p.frontMatter?.colors?.[k]?.toLowerCase() !== v);
  if (diversi.length > 0) {
    nota(0, 'colori', `colori del front matter diversi dal marchio: ${diversi.map(([k]) => `color_${k}`).join(', ')}`, `scrivere ${diversi.map(([k, v]) => `color_${k}: ${v}`).join(', ')}`, true);
  }
  if (p.frontMatter?.font !== m.caratteri.testo.famiglia) {
    nota(0, 'carattere', `carattere "${p.frontMatter?.font ?? 'non dichiarato'}" al posto di "${m.caratteri.testo.famiglia}"`, `scrivere font: "${m.caratteri.testo.famiglia}"`, true);
  }

  const famiglie = Object.values(m.caratteri).flatMap((c) => [c.famiglia, ...c.ripieghi]).map((f) => f.toLowerCase());
  const file = fileMarchio(m);
  p.slides.forEach((s, i) => {
    const n = i + 1;
    const vista = vistaSlide(s, i);
    if (!m.layout.includes(vista.layout)) nota(n, 'layout', `layout "${vista.layout}" non ammesso`, `usare uno di: ${m.layout.join(', ')}`);

    const prosa: string[] = [];
    for (const b of s.blocks) {
      if (b.type === 'title') {
        if (b.text.length > m.limiti.titolo) nota(n, 'limiti', `titolo di ${b.text.length} caratteri, massimo ${m.limiti.titolo}`, 'dire la conclusione in meno parole');
      }
      if (b.type === 'text' && !leggiTabella(b.markdown)) prosa.push(b.markdown);
      if (b.type === 'svg') {
        const { estranei } = svgConColoriMarchio(b.markup, m.colori);
        const sicuri = estranei.every((e) => esadecimale(e));
        if (estranei.length > 0) {
          nota(n, 'colori', `il disegno usa colori fuori dal marchio: ${estranei.join(', ')}`, `usare ${estranei.map((e) => {
            const hex = esadecimale(e);
            return hex ? `var(${VAR_COLORE.find(([k]) => k === colorePiuVicino(hex, m.colori))?.[1]}) per ${e}` : `un var(--…) per ${e}`;
          }).join(', ')}`, sicuri);
        }
        const caratteri = [...b.markup.matchAll(/font-family\s*(?:=\s*["']|:\s*)["']?([\w -]+)/g)].map((x) => x[1].trim());
        const altri = caratteri.filter((f) => !famiglie.includes(f.toLowerCase()));
        if (altri.length > 0) nota(n, 'carattere', `il disegno usa il carattere ${altri.join(', ')}`, 'togliere font-family: il testo prende il carattere della presentazione');
      }
      if (b.type === 'media') {
        const sfondo = b.options.find((o) => /^background=#/i.test(o));
        if (sfondo && !Object.values(m.colori).includes(sfondo.slice(11).toLowerCase())) nota(n, 'colori', `sfondo ${sfondo.slice(11)} fuori dal marchio`, `usare ${m.colori[colorePiuVicino(sfondo.slice(11).toLowerCase(), m.colori)]}`, true);
        if (/logo/i.test(b.url)) {
          if (!file.includes(b.url)) nota(n, 'logo', `"${b.url}" non è un logo del marchio`, `usare ${m.loghi.map((l) => l.file).join(' o ') || 'nessun logo'}, o toglierlo: dal vivo lo mette il pacchetto`);
          const logo = m.loghi.find((l) => l.file === b.url);
          const quota = parseInt(b.options.find((o) => o.startsWith('size='))?.slice(5) ?? '10', 10);
          if (logo && quota < logo.larghezzaMinima) nota(n, 'logo', `logo al ${quota}%, sotto il minimo di ${logo.larghezzaMinima}%`, `scrivere size=${logo.larghezzaMinima}%`);
        }
      }
    }
    const testo = prosa.join('\n');
    const parole = testo.split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
    const righe = testo.split('\n').filter((r) => r.trim()).length;
    if (parole > m.limiti.parole) nota(n, 'limiti', `${parole} parole, massimo ${m.limiti.parole}`, 'dividere in due slide o spostare il dettaglio nelle note');
    if (righe > m.limiti.righe) nota(n, 'limiti', `${righe} righe, massimo ${m.limiti.righe}`, 'tenere le righe che servono a decidere, il resto a voce');

    const tutto = s.blocks.map((b) => (b.type === 'title' ? b.text : b.type === 'text' ? b.markdown : '')).join('\n');
    for (const parola of m.tono.evitare) {
      const re = new RegExp(`(?<![\\p{L}\\p{N}])${parola.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'iu');
      if (re.test(tutto)) nota(n, 'tono', `"${parola}" è fra le parole da evitare`, 'riscrivere la frase con un fatto o un numero con fonte');
    }
    if (!m.tono.esclamativi && s.blocks.some((b) => (b.type === 'title' || b.type === 'text') && correggiBlocco(b, m) !== b)) {
      nota(n, 'tono', 'punto esclamativo', 'togliere il punto esclamativo', true);
    }
  });
  return out;
}

function frontMatterMarchio(attuale: FrontMatter | undefined, m: Marchio): FrontMatter {
  return { ...attuale, font: m.caratteri.testo.famiglia, colors: { ...attuale?.colors, ...m.colori } };
}

/** Una slide con le correzioni certe: colori dei disegni, sfondi, punti esclamativi. */
export function correggiSlide(s: Slide, m: Marchio): Slide {
  const blocks = s.blocks.map((b) => correggiBlocco(b, m));
  return blocks.every((b, i) => b === s.blocks[i]) ? s : { ...s, blocks };
}

/** Applica alla presentazione tutto ciò che si può correggere senza interpretare. */
export function applicaMarchio(p: Presentation, m: Marchio): Presentation {
  const slides = p.slides.map((s, i) => {
    const corretta = correggiSlide(s, m);
    const altre = corretta.blocks.filter((b) => !(b.type === 'direttiva' && b.nome === 'marchio'));
    return i === 0
      ? { ...corretta, blocks: [...altre, { id: 'marchio', type: 'direttiva' as const, nome: 'marchio', dati: { id: m.id } }] }
      : altre.length === corretta.blocks.length ? corretta : { ...corretta, blocks: altre };
  });
  return { ...p, slides, frontMatter: frontMatterMarchio(p.frontMatter, m) };
}

/**
 * Stesse correzioni direttamente sul file, riga per riga: tutto ciò che non
 * c'entra con il marchio (spazi, chiavi del front matter, commenti) resta
 * identico. Riesportare da capo toccherebbe il testo di chi scrive.
 */
export function correggiMarkdown(markdown: string, m: Marchio): string {
  const testo = markdown.replace(/\r\n/g, '\n');
  const p = importHype(testo, 'verifica', '');
  const fm = testo.match(/^---\n([\s\S]*?)\n---\n?/);
  const righe = (fm?.[1] ?? '').split('\n').filter((r) => r !== '');
  const metti = (chiave: string, valore: string) => {
    const i = righe.findIndex((r) => r.startsWith(`${chiave}:`));
    if (i === -1) righe.push(`${chiave}: ${valore}`);
    else righe[i] = `${chiave}: ${valore}`;
  };
  metti('font', `"${m.caratteri.testo.famiglia}"`);
  for (const [k, v] of Object.entries(m.colori)) metti(`color_${k}`, v);

  let corpo = testo.slice(fm?.[0].length ?? 0).replace(/^\n+/, '');
  let da = 0;
  for (const s of p.slides) {
    for (const b of s.blocks) {
      const fonte = b.type === 'svg' ? b.markup : b.type === 'title' ? b.text : b.type === 'text' ? b.markdown : undefined;
      const c = correggiBlocco(b, m);
      const vecchio = b.type === 'media' ? `![${b.options.join(' ')}](${b.url})` : fonte;
      const nuovo = c.type === 'media' ? `![${c.options.join(' ')}](${c.url})` : c.type === 'svg' ? c.markup : c.type === 'title' ? c.text : c.type === 'text' ? c.markdown : undefined;
      if (vecchio === undefined || nuovo === undefined || vecchio === '') continue;
      const i = corpo.indexOf(vecchio, da);
      if (i === -1) continue;
      corpo = corpo.slice(0, i) + nuovo + corpo.slice(i + vecchio.length);
      da = i + nuovo.length;
    }
  }
  const dichiarazione = `<!-- differen-live:marchio {"id":"${m.id}"} -->`;
  const senza = corpo.replace(/<!--\s*differen-live:marchio\b[^\n]*?-->\n*/g, '');
  // In coda alla prima slide: non sposta il titolo, che Hype legge per primo.
  const fine = senza.search(/\n\n---\n\n/);
  const punto = fine === -1 ? senza.trimEnd().length : fine;
  corpo = `${senza.slice(0, punto).trimEnd()}\n\n${dichiarazione}${senza.slice(punto)}`;
  return `---\n${righe.join('\n')}\n---\n\n${corpo}`;
}

/** Indicazioni di marchio per chi scrive, da aggiungere alle istruzioni di un modello. */
export function istruzioniMarchio(m: Marchio): string {
  return [
    `Marchio "${m.nome}". Regole che il Verificatore controlla:`,
    `- titolo massimo ${m.limiti.titolo} caratteri; testo massimo ${m.limiti.parole} parole e ${m.limiti.righe} righe`,
    m.tono.evitare.length > 0 ? `- parole vietate: ${m.tono.evitare.join(', ')}` : '',
    m.tono.esclamativi ? '' : '- niente punti esclamativi',
    ...m.tono.indicazioni.map((t) => `- ${t}`),
  ].filter(Boolean).join('\n');
}
