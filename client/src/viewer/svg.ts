// Pulizia degli SVG del contenuto. Il markup non si «filtra»: si legge e si
// riscrive da zero con soli elementi, attributi e valori ammessi. Ciò che non
// è nell'elenco sparisce (script, foreignObject, animazioni, link esterni,
// gestori di eventi), quindi una sintassi strana non può passare intatta.

const MAX_SVG = 200_000;
const MAX_ELEMENTI = 4_000;

const ELEMENTI = new Set(
  `svg g path rect circle ellipse line polyline polygon text tspan title desc defs
   linearGradient radialGradient stop clipPath mask pattern marker symbol use`.split(/\s+/),
);

const ATTRIBUTI = new Set(
  `viewBox preserveAspectRatio width height x y x1 y1 x2 y2 cx cy r rx ry fx fy d points dx dy rotate
   transform fill fill-opacity fill-rule stroke stroke-width stroke-linecap stroke-linejoin stroke-dasharray
   stroke-dashoffset stroke-opacity stroke-miterlimit opacity color font-size font-weight font-style
   font-family letter-spacing text-anchor dominant-baseline id clip-path clip-rule mask offset stop-color stop-opacity
   gradientUnits gradientTransform spreadMethod patternUnits patternTransform patternContentUnits
   clipPathUnits maskUnits maskContentUnits markerWidth markerHeight markerUnits refX refY orient
   marker-start marker-mid marker-end pathLength href role aria-label`.split(/\s+/),
);

const ENTITA: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodifica(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#\d{1,7}|\w+);/gi, (tutto, e: string) => {
    if (e[0] !== '#') return ENTITA[e.toLowerCase()] ?? tutto;
    const n = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return n > 0 && n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '';
  });
}

function codifica(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/** Valore ammesso, con i riferimenti interni riscritti; null se da scartare. */
function valoreAmmesso(nome: string, grezzo: string, prefisso: string): string | null {
  // eslint-disable-next-line no-control-regex
  const v = decodifica(grezzo).replace(/[\u0000-\u001f]+/g, ' ').trim();
  if (nome === 'id') return /^[\w-]{1,80}$/.test(v) ? prefisso + v : null;
  if (nome === 'href') return /^#[\w-]{1,80}$/.test(v) ? `#${prefisso}${v.slice(1)}` : null;
  if (/url\s*\(/i.test(v)) {
    const m = v.match(/^url\(\s*["']?#([\w-]{1,80})["']?\s*\)$/i);
    return m ? `url(#${prefisso}${m[1]})` : null;
  }
  if (/[\\]|javascript:|data:|expression\s*\(|@import|image-set/i.test(v)) return null;
  return v;
}

function attributiPuliti(grezzi: string, prefisso: string): string {
  const trovati = new Map<string, string>();
  const aggiungi = (nome: string, grezzo: string) => {
    if (!ATTRIBUTI.has(nome)) return;
    const v = valoreAmmesso(nome, grezzo, prefisso);
    if (v !== null) trovati.set(nome, v);
  };
  for (const m of grezzi.matchAll(/([^\s=/"'<>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    const nome = m[1] === 'xlink:href' ? 'href' : m[1];
    const valore = m[2] ?? m[3] ?? '';
    if (nome === 'style') {
      // La CSP blocca gli stili inline: le dichiarazioni ammesse diventano attributi.
      for (const d of decodifica(valore).split(';')) {
        const i = d.indexOf(':');
        if (i > 0) aggiungi(d.slice(0, i).trim(), codifica(d.slice(i + 1).trim()));
      }
    } else {
      aggiungi(nome, valore);
    }
  }
  return [...trovati].map(([n, v]) => ` ${n}="${codifica(v)}"`).join('');
}

/**
 * SVG ripulito, o stringa vuota se non è un SVG utilizzabile. `prefisso`
 * rende unici gli id quando nella pagina convivono più disegni.
 */
export function pulisciSvg(markup: string, prefisso = ''): string {
  if (markup.length > MAX_SVG) return '';
  const sorgente = markup
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .replace(/<\?[\s\S]*?(?:\?>|$)/g, '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, (_t, c: string) => codifica(c))
    .replace(/<![^>]*>/g, '');
  const aperti: string[] = [];
  let scartati: string[] = [];
  let out = '';
  let elementi = 0;
  let ultimo = 0;
  const tag = /<(\/?)([A-Za-z][\w:.-]*)((?:"[^"]*"|'[^']*'|[^"'<>])*)>/g;
  const testo = (s: string) => {
    if (aperti.length > 0 && scartati.length === 0) out += codifica(decodifica(s));
  };
  for (const m of sorgente.matchAll(tag)) {
    testo(sorgente.slice(ultimo, m.index));
    ultimo = m.index + m[0].length;
    const [, chiude, nome, resto] = m;
    const autochiuso = /\/\s*$/.test(resto);
    if (scartati.length > 0) {
      if (chiude) {
        const i = scartati.lastIndexOf(nome);
        if (i !== -1) scartati = scartati.slice(0, i);
      } else if (!autochiuso) scartati.push(nome);
      continue;
    }
    if (chiude) {
      const i = aperti.lastIndexOf(nome);
      if (i === -1) continue;
      while (aperti.length > i) out += `</${aperti.pop()}>`;
      if (aperti.length === 0) break; // un solo <svg>: il resto si ignora
      continue;
    }
    const ammesso = ELEMENTI.has(nome) && (aperti.length > 0 || nome === 'svg');
    if (!ammesso) {
      if (!autochiuso) scartati.push(nome);
      continue;
    }
    elementi += 1;
    if (elementi > MAX_ELEMENTI) return '';
    out += `<${nome}${attributiPuliti(resto, prefisso)}>`;
    if (autochiuso) out += `</${nome}>`;
    else aperti.push(nome);
    if (aperti.length === 0) break;
  }
  while (aperti.length > 0) out += `</${aperti.pop()}>`;
  return out;
}

/** Titolo dichiarato di un disegno (`<title>`), per PDF e lettori di schermo. */
export function titoloSvg(markup: string): string | undefined {
  const m = markup.match(/<title[^<>]*>([^<]*)<\/title>/i);
  return m ? decodifica(m[1]).trim() || undefined : undefined;
}
