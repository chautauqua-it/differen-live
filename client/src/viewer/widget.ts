// Widget: una tabella Markdown, letta dal vivo come quadro o grafico. I dati
// stanno solo nella tabella (l'alternativa statica che Hype mostra), quindi
// non possono divergere. Nessuno stile inline: le misure sono attributi SVG,
// così la CSP resta stretta e lo stesso HTML va bene su schermo e telefono.

import { escapeHtml } from '../renderer/render.ts';
import type { DirettivaBlock } from '../schema/types.ts';
import { inlineHtml, leggiTabella, type Tabella } from './markdown.ts';

export const WIDGET = ['sinottico', 'numeri', 'barre', 'linea', 'tappe'] as const;
export type NomeWidget = (typeof WIDGET)[number];

export function eWidget(nome: string): nome is NomeWidget {
  return (WIDGET as readonly string[]).includes(nome);
}

/** Stato -> colore e forma. La parola si vede sempre: mai solo il colore. */
export const STATI: Record<string, { tono: string; forma: string }> = {
  'in linea': { tono: 'ok', forma: '<circle cx="12" cy="12" r="9"/>' },
  fatto: { tono: 'ok', forma: '<path d="M4 13l5 5L20 6" fill="none" stroke-width="4"/>' },
  'in corso': { tono: 'accento', forma: '<circle cx="12" cy="12" r="8" fill="none" stroke-width="3"/><circle cx="12" cy="12" r="3.5"/>' },
  attenzione: { tono: 'attenzione', forma: '<path d="M12 2l11 20H1z"/>' },
  critico: { tono: 'critico', forma: '<path d="M3 3h18v18H3z"/>' },
  fermo: { tono: 'spento', forma: '<path d="M6 3h4v18H6zM14 3h4v18h-4z"/>' },
  previsto: { tono: 'spento', forma: '<circle cx="12" cy="12" r="8" fill="none" stroke-width="3"/>' },
};

/** Stati ammessi nelle versioni in inglese. */
for (const [en, it] of [['on track', 'in linea'], ['done', 'fatto'], ['in progress', 'in corso'], ['warning', 'attenzione'], ['critical', 'critico'], ['stopped', 'fermo'], ['planned', 'previsto']]) {
  STATI[en] = STATI[it];
}

/** `"lingua":"en"` nella direttiva: numeri della tabella e didascalia sono in inglese. */
const inInglese = (d: DirettivaBlock): boolean => d.dati.lingua === 'en';

function icona(stato: string): string {
  const s = STATI[stato.toLowerCase()];
  return s ? `<svg class="dl-icona dl-t-${s.tono}" viewBox="0 0 24 24" aria-hidden="true">${s.forma}</svg>` : '';
}

/** «18.400», «63 %», «3,5», «1.234,5 kWh» -> numero; undefined se non c'è. */
export function leggiNumero(testo: string, inglese = false): number | undefined {
  // `=== true`: usata anche come `map(leggiNumero)`, dove il secondo argomento è un indice.
  const italiano = inglese === true ? testo.replace(/[.,]/g, (c) => (c === ',' ? '.' : ',')) : testo;
  const m = italiano.replace(/[−–]/g, '-').match(/-?\d[\d.  ']*(?:,\d+)?/);
  if (!m) return undefined;
  let s = m[0].replace(/[  ']/g, '');
  if (s.includes(',')) s = s.replace(/\./g, '').replace(',', '.');
  else if (/^-?\d{1,3}(?:\.\d{3})+\.?$/.test(s)) s = s.replace(/\./g, '');
  const n = Number(s.replace(/\.$/, ''));
  return Number.isFinite(n) ? n : undefined;
}

function n2(v: number): string {
  return String(Math.round(v * 100) / 100);
}

const LETTO_RE = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::\d{2})?(?:Z|[+-]\d{2}:\d{2})?)?$/;

/** «2026-11-30T09:15» -> «30/11/2026, 09:15»; undefined se la data non è valida. */
export function dataLettura(letto: unknown, inglese = false): string | undefined {
  const m = typeof letto === 'string' ? letto.match(LETTO_RE) : null;
  if (!m) return undefined;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  if (d.getUTCMonth() !== Number(m[2]) - 1 || d.getUTCDate() !== Number(m[3])) return undefined;
  if (m[4] && (Number(m[4]) > 23 || Number(m[5]) > 59)) return undefined;
  // In inglese il mese si scrive a parole: 05/10 si leggerebbe in due modi.
  const giorno = inglese ? `${Number(m[3])} ${d.toLocaleString('en-GB', { month: 'long', timeZone: 'UTC' })} ${m[1]}` : `${m[3]}/${m[2]}/${m[1]}`;
  return `${giorno}${m[4] ? `, ${m[4]}:${m[5]}` : ''}`;
}

/** Problemi di un widget: tabella che manca, colonne, dati, fonte, data. Vuoto se è a posto. */
export function problemiWidget(d: DirettivaBlock, markdown: string | undefined): string[] {
  const p: string[] = [];
  if (typeof d.dati.fonte !== 'string' || d.dati.fonte.trim() === '') p.push('manca la fonte');
  if (!dataLettura(d.dati.letto)) p.push('manca la data di lettura ("letto", AAAA-MM-GG)');
  const t = markdown === undefined ? undefined : leggiTabella(markdown);
  if (!t || t.righe.length === 0) return [...p, 'manca la tabella con i dati, subito dopo la direttiva'];
  const minime = d.nome === 'tappe' || d.nome === 'sinottico' ? 3 : 2;
  if (t.intestazioni.length < minime) p.push(`la tabella richiede almeno ${minime} colonne`);
  if (d.nome === 'sinottico' || d.nome === 'tappe') {
    for (const r of t.righe) {
      if (!STATI[(r[2] ?? '').toLowerCase()]) p.push(`stato non ammesso: "${r[2] ?? ''}"`);
    }
  }
  if (d.nome === 'barre' || d.nome === 'linea' || d.nome === 'numeri') {
    for (const r of t.righe) {
      const valori = d.nome === 'linea' ? r.slice(1) : [r[1] ?? ''];
      if (valori.some((v) => leggiNumero(v, inInglese(d)) === undefined)) p.push(`"${r[0]}": manca un numero`);
      if (d.nome === 'barre' && (leggiNumero(r[1] ?? '', inInglese(d)) ?? 0) < 0) p.push(`"${r[0]}": le barre non mostrano valori negativi`);
    }
    if (d.nome === 'linea' && t.righe.length < 2) p.push('un andamento richiede almeno due periodi');
  }
  return p;
}

function andamento(serie: string, inglese: boolean): string {
  const v = serie.split(/\s+/).map((v) => leggiNumero(v, inglese)).filter((n): n is number => n !== undefined);
  if (v.length < 2) return '';
  const min = Math.min(...v);
  const ampiezza = Math.max(...v) - min || 1;
  const punti = v.map((y, i) => [4 + (i * 192) / (v.length - 1), 44 - ((y - min) / ampiezza) * 36]);
  const [ux, uy] = punti[punti.length - 1];
  return `<svg class="dl-andamento" viewBox="0 0 204 50" role="img" aria-label="${inglese ? 'Trend' : 'Andamento'}: ${escapeHtml(v.join(', '))}"><polyline class="dl-traccia" pathLength="1" points="${punti
    .map(([x, y]) => `${n2(x)},${n2(y)}`)
    .join(' ')}"/><circle cx="${n2(ux)}" cy="${n2(uy)}" r="5"/></svg>`;
}

/** Colonne simmetriche: 4 = 2×2, 6 = 3×2. */
function colonne(n: number): number {
  if (n <= 3) return n;
  return n === 4 ? 2 : n > 6 && n % 4 === 0 ? 4 : 3;
}

function sinottico(t: Tabella, d: DirettivaBlock): string {
  return `<div class="dl-sinottico dl-col-${colonne(t.righe.length)}">${t.righe
    .map(
      ([voce, valore, stato, serie = '']) =>
        `<div class="dl-voce dl-quadro dl-b-${STATI[stato.toLowerCase()]?.tono ?? 'spento'}"><div class="dl-etichetta">${inlineHtml(voce)}</div><div class="dl-riga-valore"><span class="dl-valore" data-conta>${inlineHtml(valore)}</span>${andamento(serie, inInglese(d))}</div><div class="dl-stato">${icona(stato)}<span>${inlineHtml(stato)}</span></div></div>`,
    )
    .join('')}</div>`;
}

function numeri(t: Tabella): string {
  return `<div class="dl-numeri dl-col-${Math.min(4, t.righe.length)}">${t.righe
    .map(
      ([voce, valore, nota = '']) =>
        `<div class="dl-voce dl-numero"><div class="dl-valore" data-conta>${inlineHtml(valore)}</div><div class="dl-etichetta">${inlineHtml(voce)}</div>${nota ? `<div class="dl-nota">${inlineHtml(nota)}</div>` : ''}</div>`,
    )
    .join('')}</div>`;
}

function barre(t: Tabella, d: DirettivaBlock): string {
  const max = Math.max(...t.righe.map((r) => leggiNumero(r[1], inInglese(d)) ?? 0), 0) || 1;
  const evidenza = typeof d.dati.evidenza === 'string' ? d.dati.evidenza.toLowerCase() : null;
  return `<div class="dl-barre">${t.righe
    .map(([voce, valore]) => {
      const quota = Math.max(0, ((leggiNumero(valore, inInglese(d)) ?? 0) / max) * 100);
      const spenta = evidenza !== null && voce.toLowerCase() !== evidenza;
      return `<div class="dl-voce dl-barra${spenta ? ' dl-spenta' : ''}"><span class="dl-etichetta">${inlineHtml(voce)}</span><svg viewBox="0 0 100 10" preserveAspectRatio="none" aria-hidden="true"><rect class="dl-solco" width="100" height="10"/><rect class="dl-pieno" width="${n2(quota)}" height="10"/></svg><span class="dl-valore" data-conta>${inlineHtml(valore)}</span></div>`;
    })
    .join('')}</div>`;
}

/** Tacche «tonde» che coprono i valori, sempre da zero se i valori sono positivi. */
function scala(min: number, max: number): number[] {
  const basso = Math.min(0, min);
  const grezzo = (max - basso) / 4 || 1;
  const base = 10 ** Math.floor(Math.log10(grezzo));
  const passo = [1, 2, 2.5, 5, 10].map((k) => k * base).find((p) => p >= grezzo) ?? grezzo;
  const tacche: number[] = [];
  for (let v = Math.floor(basso / passo) * passo; tacche.length < 12; v += passo) {
    tacche.push(Math.round(v * 1e6) / 1e6);
    if (v >= max) break;
  }
  return tacche;
}

function linea(t: Tabella, d: DirettivaBlock): string {
  const [W, H, sx, dx, su, giu] = [1000, 350, 60, 176, 18, 42];
  const serie = t.intestazioni.slice(1).map((nome, i) => ({ nome, valori: t.righe.map((r) => leggiNumero(r[i + 1], inInglese(d))) }));
  const tutti = serie.flatMap((s) => s.valori).filter((v): v is number => v !== undefined);
  const tacche = scala(Math.min(...tutti), Math.max(...tutti));
  const [v0, v1] = [tacche[0], tacche[tacche.length - 1]];
  const x = (i: number) => sx + (i * (W - sx - dx)) / Math.max(1, t.righe.length - 1);
  const y = (v: number) => H - giu - ((v - v0) / (v1 - v0)) * (H - su - giu);
  const f = new Intl.NumberFormat(inInglese(d) ? 'en-GB' : 'it-IT', { useGrouping: 'always' as never });
  const ogni = Math.ceil(t.righe.length / 8);
  // Etichette di fine serie: mai una sopra l'altra.
  const fine = serie
    .map((s, i) => ({ i, y: y(s.valori.findLast((v) => v !== undefined) ?? 0) }))
    .sort((a, b) => a.y - b.y);
  fine.forEach((e, k) => {
    if (k > 0) e.y = Math.max(e.y, fine[k - 1].y + 28);
  });
  return `<svg class="dl-linea" viewBox="0 0 ${W} ${H}" role="img" aria-label="${escapeHtml(`${inInglese(d) ? 'Trend' : 'Andamento'}: ${serie.map((s) => s.nome).join(', ')}`)}">${tacche
    .map((v) => `<line class="dl-griglia" x1="${sx}" x2="${W - dx}" y1="${n2(y(v))}" y2="${n2(y(v))}"/><text x="${sx - 12}" y="${n2(y(v) + 7)}" text-anchor="end">${escapeHtml(f.format(v))}</text>`)
    .join('')}${t.righe
    .map((r, i) => (i % ogni === 0 ? `<text x="${n2(x(i))}" y="${H - 8}" text-anchor="middle">${escapeHtml(r[0])}</text>` : ''))
    .join('')}${serie
    .map((s, i) => {
      const p = s.valori.map((v, k) => (v === undefined ? '' : `${n2(x(k))},${n2(y(v))}`)).filter(Boolean);
      const [ux, uy] = (p[p.length - 1] ?? '0,0').split(',');
      return `<g class="dl-serie dl-serie-${(i % 4) + 1}"><polyline class="dl-traccia" pathLength="1" points="${p.join(' ')}"/><circle cx="${ux}" cy="${uy}" r="7"/><text class="dl-nome-serie" x="${W - dx + 16}" y="${n2((fine.find((e) => e.i === i)?.y ?? 0) + 7)}">${escapeHtml(s.nome)}</text></g>`;
    })
    .join('')}</svg>`;
}

function tappe(t: Tabella): string {
  return `<ol class="dl-tappe">${t.righe
    .map(
      ([tappa, quando, stato]) =>
        `<li class="dl-voce dl-tappa dl-b-${STATI[stato.toLowerCase()]?.tono ?? 'spento'}"><span class="dl-segno">${icona(stato)}</span><strong>${inlineHtml(tappa)}</strong><span class="dl-quando">${inlineHtml(quando)}</span><span class="dl-stato">${inlineHtml(stato)}</span></li>`,
    )
    .join('')}</ol>`;
}

/** Widget in HTML, o undefined se i dati non bastano: chi chiama mostra la tabella. */
export function widgetHtml(d: DirettivaBlock, markdown: string): string | undefined {
  const t = leggiTabella(markdown);
  if (!t || !eWidget(d.nome)) return undefined;
  // Senza fonte o data si mostra comunque, con l'avviso al posto della data: nasconderlo sarebbe peggio.
  const gravi = problemiWidget(d, markdown).filter((p) => !p.startsWith('manca la fonte') && !p.startsWith('manca la data'));
  if (gravi.length > 0) return undefined;
  const corpo = { sinottico, numeri, barre, linea, tappe }[d.nome](t, d);
  const inglese = inInglese(d);
  const letto = dataLettura(d.dati.letto, inglese);
  const fonte = typeof d.dati.fonte === 'string' ? d.dati.fonte.trim() : '';
  const unita = typeof d.dati.unita === 'string' ? d.dati.unita.trim() : '';
  const piede = inglese ? [
    unita ? `Values in ${unita}` : '',
    fonte ? `Source: ${fonte}` : 'Source not stated',
    letto ? `read on ${letto}` : 'reading date not stated',
  ] : [
    unita ? `Valori in ${unita}` : '',
    fonte ? `Fonte: ${fonte}` : 'Fonte non dichiarata',
    letto ? `letto il ${letto}` : 'data di lettura non dichiarata',
  ];
  return `<figure class="dl-widget dl-w-${d.nome}"${inglese ? ' lang="en"' : ''}>${corpo}<figcaption>${escapeHtml(piede.filter(Boolean).join(' · '))}</figcaption></figure>`;
}
