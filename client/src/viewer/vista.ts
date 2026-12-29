// Dalla slide a blocchi alla «vista»: HTML già pulito, più le informazioni che
// servono al palco (layout, passi, posizione sulla tela). Si costruisce sul
// servizio; il browser riceve solo HTML sicuro. Le note del relatore non
// entrano mai qui: la vista è pubblica.

import { escapeHtml } from '../renderer/render.ts';
import type { Block, DirettivaBlock, MediaBlock, Presentation, Slide } from '../schema/types.ts';
import { codiceHtml, inlineHtml, leggiTabella, testoHtml } from './markdown.ts';
import { abbinaMossa, type ElementoMossa, leggiPassiRighe } from './mossa.ts';
import { pulisciSvg, titoloSvg } from './svg.ts';
import { eWidget, problemiWidget, widgetHtml } from './widget.ts';

export type Layout = 'copertina' | 'testo' | 'figura' | 'immagine' | 'dati' | 'codice' | 'citazione' | 'tela';

export interface LuogoTela {
  tela: string;
  x: number;
  y: number;
  l: number;
}

export interface DatiTela {
  id: string;
  sfondo: boolean;
  dissolvenza: boolean;
}

export interface VistaSlide {
  titolo?: string;
  layout: Layout;
  html: string;
  /** Voci che compaiono una alla volta, 0 se nessuna. */
  passi: number;
  /** File citati dalla slide: solo questi si possono chiedere al servizio. */
  media: string[];
  /** Titoli dei disegni, per il PDF. */
  figure: string[];
  tela?: DatiTela;
  luogo?: LuogoTela;
  /** Alternativa statica della tela, già pulita. */
  sfondo?: string;
  /** `differen-live:mossa`: il palco vola fra gli elementi uguali di questa e della slide precedente. */
  mossa?: boolean;
  /** Elementi riconoscibili per l'abbinamento di `mossa` (solo per controllaDirettive: il palco guarda il DOM vero). */
  elementiMossa: ElementoMossa[];
}

/** Hype cita i media per solo nome: niente cartelle, indirizzi o nomi nascosti. */
export const NOME_MEDIA_RE = /^[\p{L}\p{N}_][\p{L}\p{N}_ .()-]{0,150}\.[A-Za-z0-9]{2,5}$/u;

const POSIZIONI = new Set(['top-left', 'top', 'top-right', 'left', 'center', 'right', 'bottom-left', 'bottom', 'bottom-right']);

export function leggiTela(d: DirettivaBlock): DatiTela | undefined {
  const { id, sfondo, movimento } = d.dati;
  if (typeof id !== 'string' || !/^[\w-]{1,60}$/.test(id)) return undefined;
  return { id, sfondo: sfondo === true, dissolvenza: movimento === 'dissolvenza' };
}

export function leggiLuogo(d: DirettivaBlock): LuogoTela | undefined {
  const { tela, x, y, l } = d.dati;
  if (typeof tela !== 'string' || ![x, y, l].every((v) => typeof v === 'number' && Number.isFinite(v))) return undefined;
  const luogo = { tela, x: x as number, y: y as number, l: l as number };
  return luogo.l >= 2 && luogo.l <= 100 && luogo.x >= 0 && luogo.y >= 0 && luogo.x + luogo.l <= 100 && luogo.y + luogo.l <= 100
    ? luogo
    : undefined;
}

function opzione(m: MediaBlock, nome: string): string | undefined {
  return m.options.find((o) => o.startsWith(`${nome}=`))?.slice(nome.length + 1);
}

function mediaHtml(m: MediaBlock, conTesto: boolean, media: string[]): { html: string; dove: 'fondo' | 'angolo' | 'corpo' } {
  if (!NOME_MEDIA_RE.test(m.url)) {
    return { html: `<p class="dl-manca">Media non valido: serve solo il nome del file</p>`, dove: 'corpo' };
  }
  media.push(m.url);
  const attr = (k: string, v: string | undefined) => (v === undefined ? '' : ` ${k}="${escapeHtml(v)}"`);
  // `data-src`, non `src`: l'indirizzo lo compone il palco, che conosce la sessione.
  if (m.kind === 'video') {
    const loop = m.options.includes('loop');
    const muto = loop || m.options.includes('muted');
    const poster = opzione(m, 'poster');
    if (poster && NOME_MEDIA_RE.test(poster)) media.push(poster);
    const html = `<video data-src="${escapeHtml(m.url)}"${attr('data-poster', poster && NOME_MEDIA_RE.test(poster) ? poster : undefined)}${loop ? ' loop' : ''}${muto ? ' muted' : ''}${m.options.includes('autoplay=false') ? ' controls' : ' data-avvia'} playsinline preload="metadata"></video>`;
    return { html, dove: 'corpo' };
  }
  const img = `<img data-src="${escapeHtml(m.url)}" alt="">`;
  const posizione = opzione(m, 'position');
  const size = opzione(m, 'size');
  if (posizione !== undefined || size !== undefined) {
    const p = POSIZIONI.has(posizione ?? '') ? posizione : 'top-right';
    const quota = Math.min(100, Math.max(1, parseInt(size ?? '10', 10) || 10));
    return { html: `<div class="dl-angolo dl-p-${p}" data-quota="${quota}">${img}</div>`, dove: 'angolo' };
  }
  const fit = m.options.includes('fit');
  const overlay = opzione(m, 'overlay');
  // Come Hype: un'immagine con un titolo riempie la slide, se non è `fit`.
  if (fit || m.options.includes('span') || overlay !== undefined || conTesto) {
    const fondo = opzione(m, 'background');
    const velo = conTesto ? Math.min(1, Math.max(0, Number(overlay ?? 0.35) || 0)) : Math.min(1, Math.max(0, Number(overlay ?? 0) || 0));
    const colore = fondo && /^#[0-9a-f]{6}$/i.test(fondo) ? fondo : undefined;
    return {
      html: `<div class="dl-fondo${fit ? ' dl-fit' : ''}"${attr('data-colore', colore)}>${fondo === 'blur' || fondo === 'auto' ? `<img class="dl-sfocata" data-src="${escapeHtml(m.url)}" alt="">` : ''}${img}<div class="dl-velo" data-velo="${velo}"></div></div>`,
      dove: 'fondo',
    };
  }
  return { html: `<figure class="dl-figura">${img}</figure>`, dove: 'corpo' };
}

/** Il codice, una riga per `<span>`: servono a `mossa` e a `righe`. Si colora il blocco intero, poi si divide: un commento può stare su più righe. */
function codiceRigheHtml(code: string, lang: string, passiRighe?: number[][]): string {
  let aperto = '';
  const corpo = codiceHtml(code, lang).split('\n').map((r, i) => {
    const inizio = aperto;
    for (const [tag] of r.matchAll(/<\/?span[^>]*>/g)) aperto = tag === '</span>' ? '' : tag;
    return `<span class="dl-riga" data-riga="${i + 1}">${inizio}${r}${aperto ? '</span>' : ''}</span>`;
  }).join('\n');
  const passi = passiRighe ? ` data-righe-passi="${escapeHtml(JSON.stringify(passiRighe))}"` : '';
  return `<pre class="dl-codice${passiRighe ? ' dl-codice-passi' : ''}" data-lang="${escapeHtml(lang)}"${passi}><code>${corpo}</code></pre>`;
}

/** Numera le voci mostrate una alla volta. */
function conPassi(html: string): { html: string; passi: number } {
  let passi = 0;
  const re = html.includes('class="dl-voce') ? /<(\w+) class="dl-voce/g : /<li>/g;
  if (re.source === '<li>') {
    // Solo il primo livello: le sottovoci seguono la loro voce.
    let livello = 0;
    return {
      html: html.replace(/<(\/?)(ul|ol|li)\b([^>]*)>/g, (tutto, chiude: string, tag: string) => {
        if (tag !== 'li') {
          livello += chiude ? -1 : 1;
          return tutto;
        }
        if (chiude || livello !== 1) return tutto;
        passi += 1;
        return `<li data-passo="${passi}">`;
      }),
      passi,
    };
  }
  return {
    html: html.replace(re, (_t, tag: string) => {
      passi += 1;
      return `<${tag} data-passo="${passi}" class="dl-voce`;
    }),
    passi,
  };
}

/** Costruisce la vista pubblica di una slide. `prefisso` rende unici gli id dei disegni. */
export function vistaSlide(slide: Slide, indice: number, prefisso = `s${indice + 1}-`): VistaSlide {
  const visibili = slide.blocks.filter((b) => b.type !== 'speaker-notes');
  const titoloBlocco = visibili.find((b) => b.type === 'title');
  const titolo = titoloBlocco?.type === 'title' ? titoloBlocco.text : undefined;
  const testi = visibili.filter((b) => b.type === 'text').map((b) => (b.type === 'text' ? b.markdown : ''));
  const conTesto = titolo !== undefined || testi.length > 0;
  const media: string[] = [];
  const titoliFigure: string[] = [];
  const corpo: { tipo: 'testo' | 'figura'; html: string }[] = [];
  const angoli: string[] = [];
  let fondo = '';
  let layout: Layout | undefined;
  let passi = 0;
  let tela: DatiTela | undefined;
  let luogo: LuogoTela | undefined;
  let sfondo: string | undefined;
  let widget: DirettivaBlock | undefined;
  let aPassi = false;
  let attendeSfondo = false;
  let mossa = false;
  let righePendenti: unknown;
  const elementiMossa: ElementoMossa[] = [];
  const aggiungi = (parziale: Omit<ElementoMossa, 'indice'>) => elementiMossa.push({ indice: elementiMossa.length, ...parziale });

  const metti = (tipo: 'testo' | 'figura', html: string) => {
    let h = html;
    if (aPassi && passi === 0) {
      const r = conPassi(html);
      h = r.html;
      passi = r.passi;
      if (passi > 0) aPassi = false;
    }
    if (attendeSfondo) {
      sfondo = h;
      attendeSfondo = false;
    } else corpo.push({ tipo, html: h });
  };

  visibili.forEach((b: Block, k) => {
    switch (b.type) {
      case 'title':
        aggiungi({ testo: b.text });
        if (b !== titoloBlocco) corpo.push({ tipo: 'testo', html: `<h3>${inlineHtml(b.text)}</h3>` });
        break;
      case 'direttiva':
        if (eWidget(b.nome)) widget = b;
        else if (b.nome === 'passi') aPassi = true;
        else if (b.nome === 'mossa') mossa = true;
        else if (b.nome === 'righe') righePendenti = b.dati?.passi;
        else if (b.nome === 'tela') {
          tela = leggiTela(b);
          attendeSfondo = tela !== undefined;
        } else if (b.nome === 'luogo') luogo = leggiLuogo(b);
        break;
      case 'text': {
        const w = widget ? widgetHtml(widget, b.markdown) : undefined;
        widget = undefined;
        if (w) layout ??= 'dati';
        else if (leggiTabella(b.markdown)) layout ??= 'dati';
        else b.markdown.split('\n').forEach((riga) => { if (riga.trim() !== '') aggiungi({ testo: riga }); });
        metti(w ? 'figura' : 'testo', w ?? testoHtml(b.markdown));
        break;
      }
      case 'media': {
        const m = mediaHtml(b, conTesto, media);
        if (NOME_MEDIA_RE.test(b.url)) aggiungi({ src: b.url });
        if (m.dove === 'angolo') angoli.push(m.html);
        else if (m.dove === 'fondo' && !attendeSfondo) {
          fondo = m.html;
          layout ??= 'immagine';
        } else {
          layout ??= 'figura';
          metti('figura', m.html);
        }
        break;
      }
      case 'svg': {
        const svg = pulisciSvg(b.markup, prefisso);
        const t = titoloSvg(b.markup);
        if (t) titoliFigure.push(t);
        for (const m of b.markup.matchAll(/\bid\s*=\s*"([^"]+)"/g)) aggiungi({ id: m[1] });
        layout ??= 'figura';
        metti('figura', svg ? `<figure class="dl-figura dl-disegno">${svg}</figure>` : '<p class="dl-manca">Disegno non leggibile</p>');
        break;
      }
      case 'code': {
        layout ??= 'codice';
        b.code.split('\n').forEach((riga) => aggiungi({ codice: riga }));
        const righeCodice = b.code.split('\n');
        const passiRighe = righePendenti !== undefined ? leggiPassiRighe(righePendenti, righeCodice.length) : undefined;
        righePendenti = undefined;
        if (passiRighe) passi = Math.max(passi, passiRighe.length);
        metti('figura', codiceRigheHtml(b.code, b.lang, passiRighe));
        break;
      }
      case 'live-data': {
        layout ??= 'dati';
        // Il valore di riserva può già essere scritto sopra (vedi exportHype): non si ripete.
        const gia = visibili.slice(0, k).some((p) => p.type === 'text' && p.markdown === `**${b.fallbackValue}**`);
        const quando = b.lastFetchedAt ? `letto il ${escapeHtml(b.lastFetchedAt)}` : 'valore di riserva, non ancora letto';
        metti('figura', `<figure class="dl-widget dl-w-dato">${gia ? '' : `<div class="dl-valore">${escapeHtml(b.fallbackValue ?? '—')}</div>`}<figcaption>Fonte: ${escapeHtml(b.source)} · ${quando}</figcaption></figure>`);
        break;
      }
      case 'poll':
        if (!testi.some((t) => t.includes(b.question))) {
          metti('testo', `<div class="dl-domanda-slide"><p>${escapeHtml(b.question)}</p><ul>${b.options.map((o) => `<li>${escapeHtml(o)}</li>`).join('')}</ul></div>`);
        }
        break;
    }
  });

  const livello = titoloBlocco?.type === 'title' ? (titoloBlocco.level ?? 1) : 2;
  if (tela) layout = 'tela';
  else if (layout === undefined) {
    if (testi.length > 0 && testi.every((t) => /^\s*>/.test(t))) layout = 'citazione';
    else if (livello === 1 && testi.join(' ').length <= 220 && !testi.some((t) => /^\s*[-*+\d]/.test(t))) layout = 'copertina';
    else layout = 'testo';
  }
  const figure = corpo.filter((c) => c.tipo === 'figura').length;
  // Testo breve accanto a un disegno: due colonne. Accanto a un grafico largo: sotto.
  const fianco = layout === 'figura' && figure === 1 && corpo.length > 1;
  const interno = fianco
    ? `<div class="dl-colonna">${corpo.filter((c) => c.tipo === 'testo').map((c) => c.html).join('')}</div>${corpo.find((c) => c.tipo === 'figura')?.html ?? ''}`
    : corpo.map((c) => c.html).join('');
  const testa = titolo === undefined ? '' : livello === 1 ? `<h1>${inlineHtml(titolo)}</h1>` : `<h2>${inlineHtml(titolo)}</h2>`;
  const html = `<div class="dl-slide dl-l-${layout}${fianco ? ' dl-fianco' : ''}${fondo ? ' dl-su-immagine' : ''}">${fondo}<div class="dl-contenuto">${testa}${interno ? `<div class="dl-corpo">${interno}</div>` : ''}</div>${angoli.join('')}</div>`;

  return {
    ...(titolo === undefined ? {} : { titolo }),
    layout,
    html,
    passi,
    media: [...new Set(media)],
    figure: titoliFigure,
    elementiMossa,
    ...(tela ? { tela } : {}),
    ...(luogo ? { luogo } : {}),
    ...(sfondo ? { sfondo } : {}),
    ...(mossa ? { mossa } : {}),
  };
}

export interface RilievoFormato {
  /** Slide 1-based. */
  slide: number;
  problema: string;
  proposta: string;
}

const DIRETTIVE = new Set(['sinottico', 'numeri', 'barre', 'linea', 'tappe', 'passi', 'tela', 'luogo', 'marchio', 'versione', 'mossa', 'righe']);

/** Controlla le direttive: ciò che `hype check` non può vedere, perché per Hype sono commenti. */
export function controllaDirettive(p: Presentation): RilievoFormato[] {
  const out: RilievoFormato[] = [];
  const tele = new Map<string, { slide: number; luoghi: number }>();
  const luoghi: { slide: number; luogo: LuogoTela }[] = [];
  p.slides.forEach((s, i) => {
    const slide = i + 1;
    const nota = (problema: string, proposta: string) => out.push({ slide, problema, proposta });
    s.blocks.forEach((b, k) => {
      if (b.type !== 'direttiva') return;
      if (b.grezzo !== undefined) return nota(`direttiva "${b.nome}" illeggibile`, 'correggere il JSON fra le graffe');
      if (!DIRETTIVE.has(b.nome)) return nota(`direttiva sconosciuta: "${b.nome}"`, `usare una di: ${[...DIRETTIVE].join(', ')}`);
      const seguente = s.blocks.slice(k + 1).find((x) => x.type !== 'direttiva' && x.type !== 'speaker-notes');
      if (eWidget(b.nome)) {
        for (const x of problemiWidget(b, seguente?.type === 'text' ? seguente.markdown : undefined)) {
          nota(`${b.nome}: ${x}`, x.startsWith('manca la') && !x.includes('tabella') ? 'aggiungere "fonte" e "letto" alla direttiva' : 'sistemare la tabella sotto la direttiva');
        }
      } else if (b.nome === 'passi') {
        if (vistaSlide(s, i).passi === 0) nota('passi: non c\'è un elenco o un widget da mostrare una voce alla volta', 'mettere la direttiva subito prima dell\'elenco, o toglierla');
      } else if (b.nome === 'mossa') {
        if (i === 0) nota('mossa: non ha senso sulla prima slide, non c\'è una slide precedente', 'togliere la direttiva dalla prima slide');
        else {
          const precedente = vistaSlide(p.slides[i - 1], i - 1).elementiMossa;
          const attuale = vistaSlide(s, i).elementiMossa;
          if (precedente.length === 0 || attuale.length === 0 || abbinaMossa(precedente, attuale).length === 0) {
            nota('mossa: nessun elemento in comune con la slide precedente', 'mossa vola fra elementi uguali: senza nulla in comune si vede solo una dissolvenza, togliere la direttiva');
          }
        }
      } else if (b.nome === 'righe') {
        if (seguente?.type !== 'code') nota('righe: la direttiva deve stare subito prima di un blocco di codice', 'spostare la direttiva appena sopra il blocco ```');
        else if (leggiPassiRighe(b.dati?.passi, seguente.code.split('\n').length) === undefined) {
          nota('righe: "passi" non è valido (manca, non è un array di righe, più di 20 passi, o una riga fuori dal codice)', 'usare {"passi": ["1-3", "5"]} con numeri di riga dentro il blocco, al massimo 20 passi');
        }
      } else if (b.nome === 'tela') {
        const t = leggiTela(b);
        if (!t) return nota('tela: manca un "id" valido', 'aggiungere "id" con lettere, cifre o trattini');
        if (tele.has(t.id)) nota(`tela "${t.id}" dichiarata due volte`, 'dare un id diverso');
        tele.set(t.id, { slide, luoghi: 0 });
        if (t.sfondo && seguente?.type === 'svg') {
          const vb = seguente.markup.match(/viewBox\s*=\s*["']\s*[\d.-]+[\s,]+[\d.-]+[\s,]+([\d.]+)[\s,]+([\d.]+)/);
          if (!vb || Math.abs(Number(vb[1]) / Number(vb[2]) - 16 / 9) > 0.02) nota(`tela "${t.id}": lo sfondo non è 16:9`, 'usare viewBox="0 0 1600 900": altrimenti i luoghi non cadono sul disegno');
        }
        if (!seguente || seguente.type === 'title') nota(`tela "${t.id}": manca l'alternativa statica`, 'aggiungere sotto la direttiva un disegno, una tabella o un elenco dei luoghi: è ciò che si vede in Hype');
      } else if (b.nome === 'luogo') {
        const l = leggiLuogo(b);
        if (!l) return nota('luogo: posizione mancante o fuori dalla tela', 'servono "tela", "x", "y", "l" in percento, con x+l e y+l non oltre 100');
        const t = tele.get(l.tela);
        if (!t) return nota(`luogo: la tela "${l.tela}" non è dichiarata prima di questa slide`, 'dichiarare la tela in una slide precedente');
        t.luoghi += 1;
        for (const a of luoghi) {
          if (a.luogo.tela !== l.tela) continue;
          const sovrapposti = a.luogo.x < l.x + l.l && l.x < a.luogo.x + a.luogo.l && a.luogo.y < l.y + l.l && l.y < a.luogo.y + a.luogo.l;
          if (sovrapposti) nota(`luogo sovrapposto a quello della slide ${a.slide}`, 'spostare uno dei due o ridurre "l"');
        }
        luoghi.push({ slide, luogo: l });
      }
    });
    for (const b of s.blocks) {
      if (b.type === 'svg' && !pulisciSvg(b.markup)) nota('disegno non leggibile', 'controllare che il blocco contenga un solo <svg> ben formato');
      if (b.type === 'svg' && !titoloSvg(b.markup)) nota('disegno senza titolo', 'aggiungere <title> nello svg: serve al PDF e a chi non vede lo schermo');
    }
  });
  for (const [id, t] of tele) {
    if (t.luoghi === 0) out.push({ slide: t.slide, problema: `tela "${id}" senza luoghi`, proposta: 'aggiungere i luoghi alle slide seguenti, o togliere la tela: una sequenza semplice non ne ha bisogno' });
  }
  return out;
}
