// Markdown di Hype -> HTML, per il visualizzatore: paragrafi, elenchi,
// citazioni, tabelle, codice in linea. Tutto il testo è sottoposto a escape:
// l'HTML scritto nel contenuto si vede come testo, non viene mai interpretato.

import { escapeHtml } from '../renderer/render.ts';

/** Oltre, il testo resta com'è: su righe enormi le espressioni qui sotto diventano lentissime. */
const MAX_INLINE = 10_000;
const MAX_CODICE = 20_000;

/** `*corsivo*`, `**grassetto**`, `_sottolineato_`, `` `codice` ``, come in `hype help format`. */
export function inlineHtml(testo: string): string {
  if (testo.length > MAX_INLINE) return escapeHtml(testo);
  const codici: string[] = [];
  const s = escapeHtml(testo.replace(/\u0001/g, '').replace(/`([^`\n]+)`/g, (_t, c: string) => {
    codici.push(c);
    return `\u0001${codici.length - 1}\u0001`;
  }))
    // Un link resta testo: sullo schermo della sala non si clicca.
    .replace(/\[([^\]\n]+)\]\([^)\s]*\)/g, '$1')
    .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, '<strong>$1</strong>')
    .replace(/\*(?=\S)(.+?)(?<=\S)\*/g, '<em>$1</em>')
    .replace(/(^|[^\w])_(?=\S)(.+?)(?<=\S)_(?!\w)/g, '$1<u>$2</u>');
  return s.replace(/\u0001(\d+)\u0001/g, (_t, i: string) => `<code>${escapeHtml(codici[Number(i)] ?? '')}</code>`);
}

export interface Tabella {
  intestazioni: string[];
  allineamenti: ('sinistra' | 'centro' | 'destra')[];
  righe: string[][];
}

function celle(riga: string): string[] {
  return riga
    .trim()
    .replace(/^\||(?<!\\)\|$/g, '')
    .split(/(?<!\\)\|/)
    .map((c) => c.trim().replace(/\\\|/g, '|'));
}

/** Legge una tabella `| a | b |`; undefined se il testo non è una tabella. */
export function leggiTabella(markdown: string): Tabella | undefined {
  const righe = markdown.split('\n').filter((r) => r.trim() !== '');
  if (righe.length < 2 || !righe.every((r) => r.includes('|'))) return undefined;
  const separatore = celle(righe[1]);
  if (!separatore.every((c) => /^:?-+:?$/.test(c))) return undefined;
  const intestazioni = celle(righe[0]);
  return {
    intestazioni,
    allineamenti: intestazioni.map((_, i) => {
      const s = separatore[i] ?? '';
      if (s.endsWith(':')) return s.startsWith(':') ? 'centro' : 'destra';
      return 'sinistra';
    }),
    righe: righe.slice(2).map((r) => {
      const c = celle(r);
      return intestazioni.map((_, i) => c[i] ?? '');
    }),
  };
}

export function tabellaHtml(t: Tabella): string {
  const cella = (tag: string, i: number, v: string) => `<${tag} class="dl-a-${t.allineamenti[i]}">${inlineHtml(v)}</${tag}>`;
  return `<table class="dl-tabella"><thead><tr>${t.intestazioni.map((h, i) => cella('th', i, h)).join('')}</tr></thead><tbody>${t.righe
    .map((r) => `<tr>${r.map((v, i) => cella('td', i, v)).join('')}</tr>`)
    .join('')}</tbody></table>`;
}

const VOCE_RE = /^(\s*)(?:[-*+]|(\d+)[.)])\s+(.*)$/;

function elencoHtml(righe: string[]): string {
  // Due livelli bastano: oltre, la slide non si legge più.
  let html = '';
  let dentro = false;
  let aperta = false;
  const ordinato = /^\s*\d/.test(righe[0]);
  const tag = ordinato ? 'ol' : 'ul';
  for (const r of righe) {
    const m = r.match(VOCE_RE);
    if (!m) {
      html += `<br>${inlineHtml(r.trim())}`;
      continue;
    }
    const annidata = m[1].length >= 2 && aperta;
    if (annidata && !dentro) html += '<ul>';
    if (!annidata && dentro) html += '</li></ul>';
    if (annidata ? dentro : aperta) html += '</li>';
    dentro = annidata;
    aperta = true;
    html += `<li>${inlineHtml(m[3])}`;
  }
  html += dentro ? '</li></ul></li>' : '</li>';
  return `<${tag}>${html}</${tag}>`;
}

/** Un blocco di testo di Hype (già separato da righe vuote) in HTML. */
export function testoHtml(markdown: string): string {
  const t = leggiTabella(markdown);
  if (t) return tabellaHtml(t);
  let html = '';
  let gruppo: string[] = [];
  let tipo: 'p' | 'elenco' | 'cita' = 'p';
  const chiudi = () => {
    if (gruppo.length === 0) return;
    if (tipo === 'elenco') html += elencoHtml(gruppo);
    else if (tipo === 'cita') html += `<blockquote>${gruppo.map((r) => inlineHtml(r.replace(/^\s*>\s?/, ''))).join('<br>')}</blockquote>`;
    else html += `<p>${gruppo.map((r) => inlineHtml(r)).join('<br>')}</p>`;
    gruppo = [];
  };
  for (const riga of markdown.split('\n')) {
    if (riga.trim() === '') {
      chiudi();
      tipo = 'p';
      continue;
    }
    const nuovo = VOCE_RE.test(riga) ? 'elenco' : /^\s*>/.test(riga) ? 'cita' : tipo === 'elenco' && /^\s+/.test(riga) ? 'elenco' : 'p';
    if (nuovo !== tipo) chiudi();
    tipo = nuovo;
    gruppo.push(riga);
  }
  chiudi();
  return html;
}

const PAROLE = new Set(
  `abstract and as async await break case catch class const continue def default defer do elif else end enum export
   extends false final fn for from func function if impl import in interface is lambda let match module mut new nil
   none not null of or package pass private protected pub public puts raise require return self static struct super
   switch then this throw true try type undefined unless until use var void where while with yield select insert
   update delete create table join group order by limit echo print`.split(/\s+/),
);

/** Colori della sintassi: quanto basta per leggere un esempio breve, senza librerie. */
export function codiceHtml(codice: string, lang: string): string {
  const l = lang.toLowerCase();
  const commento = /^(py|python|rb|ruby|sh|bash|zsh|yaml|yml|toml|r|perl|make|dockerfile)$/.test(l)
    ? '#[^\\n]*'
    : /^(sql|lua|haskell|hs)$/.test(l)
      ? '--[^\\n]*'
      : '\\/\\/[^\\n]*|\\/\\*[\\s\\S]*?\\*\\/';
  if (l === '' || l === 'text' || l === 'txt' || codice.length > MAX_CODICE) return escapeHtml(codice);
  const re = new RegExp(
    `(${commento})|("(?:\\\\.|[^"\\\\\\n])*"|'(?:\\\\.|[^'\\\\\\n])*'|\`[^\`]*\`)|\\b(\\d[\\d_]*(?:\\.\\d+)?)\\b|([A-Za-z_][\\w]*)`,
    'g',
  );
  let out = '';
  let ultimo = 0;
  for (const m of codice.matchAll(re)) {
    out += escapeHtml(codice.slice(ultimo, m.index));
    ultimo = m.index + m[0].length;
    const classe = m[1] ? 'commento' : m[2] ? 'stringa' : m[3] ? 'numero' : PAROLE.has(m[4].toLowerCase()) ? 'parola' : '';
    out += classe ? `<span class="dl-k-${classe}">${escapeHtml(m[0])}</span>` : escapeHtml(m[0]);
  }
  return out + escapeHtml(codice.slice(ultimo));
}
