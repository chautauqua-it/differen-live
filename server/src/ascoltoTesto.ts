// Confronto fra ciò che il relatore dice e la presentazione: parole, punti
// delle note, numeri. Funzioni pure e deterministiche, nessun modello
// linguistico: stesso testo, stesso esito.

import { PAROLE_COMUNI } from '../../copione/src/versioni.ts';
import { eNumero, leggi, senzaAccenti, type Lingua, type Numero, type Pezzo } from './ascoltoNumeri.ts';

/** Ciò che serve di una slide: testo pubblico e note del relatore. */
export interface SlideAscoltata {
  title?: string;
  text: string;
  notes: string[];
  /** Voci che si aprono una alla volta. */
  passi: number;
}

const VUOTE = new Set((
  'il lo la gli le un una uno di del dello della dei degli delle da dal dallo dalla dai dagli dalle in nel nello nella nei negli nelle con col sul sullo sulla sui sugli sulle ' +
  'su per tra fra al allo alla ai agli alle che chi cui non piu meno molto poco tutto tutta tutti tutte anche ancora gia poi ora adesso qui qua li ci vi ne si se ma pero o oppure ed ' +
  'io tu lui lei noi voi loro mi ti me te mio mia tuo tua suo sua suoi sue nostro nostra nostri nostre vostro vostra questo questa questi queste quello quella quelli quelle quel quell quest ' +
  'sono sei siamo siete era erano essere stato stata stati state ho hai ha abbiamo avete hanno avere fa fare fatto come quando dove perche quindi allora cosi ecco bene proprio solo ' +
  'cosa cose quanto quanta quanti quante ogni altro altra altri altre dopo prima mentre sempre mai davvero circa quasi oltre dire detto vedere vediamo parliamo passiamo andiamo grazie ' +
  'dell nell sull all dall un c d l s po the a an of and is are was were to for with not on at by that this these those we our us it its be been have has had from as more most less very all also then now ' +
  'here there you your they their he she his her i my me but or so if when where what which who how will would can could do does did just only about into over after before let look see say said thank'
).split(' '));

/** Radice corta: basta a far coincidere singolare e plurale, verbo e nome della stessa famiglia. */
export function radice(parola: string): string {
  const senzaFine = parola.length > 3 ? parola.replace(/[aeiou]{1,2}$/, '').replace(/s$/, '') : parola;
  return senzaFine.slice(0, 6);
}

/** Le parole che contano; un numero diventa «#48200», così vale scritto in cifre o a parole. */
export function radici(pezzi: Pezzo[]): string[] {
  const fuori: string[] = [];
  for (const p of pezzi) {
    if (eNumero(p)) {
      if (!p.incerto) fuori.push(`#${p.valore}`);
    } else if (p.testo.length > 2 && !VUOTE.has(p.testo)) fuori.push(radice(p.testo));
  }
  return fuori;
}

const insieme = (testo: string, lingua: Lingua): Set<string> => new Set(radici(leggi(testo, lingua)));

// --- Punti delle note ------------------------------------------------------

export interface Punto {
  testo: string;
  radici: Set<string>;
}

const FONTE_RE = /^(fonte|fonti|source|sources)\s*:/i;
/** «Dire a voce che…»: il punto è ciò che segue. */
const DA_DIRE_RE = /^(?:dire|ricordare|spiegare|sottolineare|citare|raccontare|say|mention|explain|remember)\b(?:\s+(?:a voce|out loud|aloud))?(?:\s+(?:che|that))?\s*:?\s*/i;
/** Un infinito o una condizione in apertura è un'istruzione di scena, non qualcosa da dire. */
const ISTRUZIONE_RE = /^(?:\p{L}{3,}(?:are|ere|ire|arsi|ersi|irsi)|se|if|una voce alla volta|open|pause|wait|show)\b/iu;
/** Ciò che il relatore ha segnato come riservato non si propone mai come cosa da dire. */
const RISERVATO_RE = /^(?:riservat|confidenzial|privat|intern[oa]\b|nota per|note to|confidential|private|internal\b)|\bnon (?:dir|citar|nominar|menzionar)|\b(?:do not|don['’]t) (?:say|mention)/i;
const MAX_PUNTI = 12;

/** I punti da non dimenticare. Se nelle note c'è un elenco puntato valgono solo quelle voci, altrimenti ogni frase. */
export function puntiDelleNote(note: string[], lingua: Lingua): Punto[] {
  const righe = note.flatMap((n) => n.split('\n')).map((r) => r.trim()).filter(Boolean);
  const voci = righe.flatMap((r) => /^(?:[-*•]|\d+[.)])\s+(.+)$/.exec(r)?.[1] ?? []);
  const punti: Punto[] = [];
  for (const riga of voci.length > 0 ? voci : righe) {
    if (RISERVATO_RE.test(riga) || (FONTE_RE.test(riga) && voci.length > 0)) continue;
    const frasi = voci.length > 0 ? [riga] : riga.split(/(?<=[.!?;])\s+/);
    for (const frase of frasi) {
      if (RISERVATO_RE.test(frase)) break;
      if (FONTE_RE.test(frase)) continue;
      let testo = frase.replace(DA_DIRE_RE, '');
      if (testo === frase && voci.length === 0 && ISTRUZIONE_RE.test(frase)) {
        const dopo = /^[^:]{1,60}:\s+(.+)$/.exec(frase);
        if (!dopo) continue;
        testo = dopo[1];
      }
      const r = insieme(testo, lingua);
      if (r.size < 2) continue;
      punti.push({ testo: testo[0].toUpperCase() + testo.slice(1), radici: r });
    }
  }
  return punti.slice(0, MAX_PUNTI);
}

/** Un punto è toccato quando si è sentita almeno metà delle sue parole, e mai meno di due. */
export function puntoToccato(punto: Punto, sentite: ReadonlySet<string>): boolean {
  let n = 0;
  for (const r of punto.radici) if (sentite.has(r)) n += 1;
  return n >= Math.max(2, Math.ceil(punto.radici.size / 2));
}

// --- Di quale slide si sta parlando ----------------------------------------

interface Voce {
  pesi: Map<string, number>;
  voci: Set<string>[];
  punti: Punto[];
}

export interface Meta {
  /** Indice 0-based della slide. */
  indice: number;
  /** Voce da aprire sulla slide corrente, se la meta è quella. */
  voce?: number;
  /** Abbastanza netta da muoversi senza conferma. */
  forte: boolean;
}

export interface PostoAttuale {
  indice: number;
  passo: number;
  /** Indice della prossima slide percorribile. */
  prossima: number | null;
}

/** Forza minima per proporre: circa due parole rare, o tre comuni. */
const SOGLIA = 3.2;
const SOGLIA_FORTE = 5.5;
const DISTACCO = 1.5;
const DISTACCO_FORTE = 2;

export class Indice {
  private readonly voci: Voce[];
  private readonly rarita = new Map<string, number>();
  readonly lingua: Lingua;

  constructor(slides: SlideAscoltata[], lingua: Lingua) {
    this.lingua = lingua;
    this.voci = slides.map((s) => {
      const pesi = new Map<string, number>();
      const metti = (testo: string, peso: number) => {
        for (const r of insieme(testo, lingua)) pesi.set(r, Math.max(peso, pesi.get(r) ?? 0));
      };
      for (const n of s.notes) metti(n.replace(/^\s*(fonte|source).*$/gim, ''), 0.8);
      metti(s.text, 1);
      metti(s.title ?? '', 1.3);
      const righe = s.text.split('\n').filter((r) => /^\s*(?:[-*+]|\d+[.)])\s/.test(r));
      return {
        pesi,
        voci: s.passi > 0 && righe.length === s.passi ? righe.map((r) => insieme(r, lingua)) : [],
        punti: puntiDelleNote(s.notes, lingua),
      };
    });
    const quante = new Map<string, number>();
    for (const v of this.voci) for (const r of v.pesi.keys()) quante.set(r, (quante.get(r) ?? 0) + 1);
    for (const [r, n] of quante) this.rarita.set(r, Math.log(1 + this.voci.length / n));
  }

  punti(indice: number): Punto[] {
    return this.voci[indice]?.punti ?? [];
  }

  private forza(indice: number, sentite: ReadonlySet<string>): { forza: number; parole: number } {
    let forza = 0;
    let parole = 0;
    const { pesi } = this.voci[indice];
    for (const r of sentite) {
      const p = pesi.get(r);
      if (p === undefined) continue;
      parole += 1;
      forza += p * this.rarita.get(r)!;
    }
    return { forza, parole };
  }

  /** La slide (o la voce) di cui si parla, se non è già quella mostrata e se è abbastanza chiaro. */
  meta(sentite: ReadonlySet<string>, qui: PostoAttuale, percorribile: (indice: number) => boolean): Meta | null {
    const attuale = this.forza(qui.indice, sentite);
    let migliore: { indice: number; forza: number; parole: number } | undefined;
    let secondo = attuale.forza;
    for (let i = 0; i < this.voci.length; i += 1) {
      if (i === qui.indice || !percorribile(i)) continue;
      const f = this.forza(i, sentite);
      // La prossima è di gran lunga la più probabile: a parità di parole vince lei.
      const forza = f.forza * (i === qui.prossima ? 1.25 : 1);
      if (!migliore || forza > migliore.forza) {
        secondo = Math.max(secondo, migliore?.forza ?? 0);
        migliore = { indice: i, forza, parole: f.parole };
      } else secondo = Math.max(secondo, forza);
    }
    if (migliore && migliore.parole >= 2 && migliore.forza >= SOGLIA && migliore.forza >= secondo * DISTACCO) {
      return {
        indice: migliore.indice,
        // Da sola si va solo avanti, e solo alla slide che verrebbe comunque.
        forte: migliore.indice === qui.prossima && migliore.parole >= 3 && migliore.forza >= SOGLIA_FORTE && migliore.forza >= secondo * DISTACCO_FORTE,
      };
    }
    if (attuale.forza >= secondo) return this.voceDaAprire(sentite, qui);
    return null;
  }

  private voceDaAprire(sentite: ReadonlySet<string>, qui: PostoAttuale): Meta | null {
    const { voci } = this.voci[qui.indice];
    const presi = voci.map((v) => [...v].filter((r) => sentite.has(r)).length);
    for (let k = voci.length - 1; k >= qui.passo; k -= 1) {
      if (presi[k] >= 2 && presi[k] >= voci[k].size / 2) return { indice: qui.indice, voce: k + 1, forte: k === qui.passo && presi[k] >= 3 };
    }
    return null;
  }
}

// --- Numeri diversi --------------------------------------------------------

export interface NumeroDiverso {
  detto: Numero;
  scritto: Numero;
  /** Di che cosa si parla, com'è scritto nella slide. */
  che: string;
}

interface Dato {
  numero: Numero;
  che: string;
  /** Parole che devono esserci perché si parli proprio di questo dato. */
  chiavi: Set<string>;
  /** Tutte le parole che possono stare accanto al numero senza cambiare argomento. */
  contesto: Set<string>;
  /** I numeri della stessa riga o frase: dirne uno non è un errore. */
  vicini: number[];
  /** La parola subito dopo il numero: «14 alberi». */
  nome?: string;
}

const SEPARA_FRASI = /(?<=[.!?;:])\s+|\n+/;
const SEPARA_CLAUSOLE = /(?<=[.!?;:])\s+|\n+|(?<!\d),|,(?!\d)|\s+(?:mentre|invece|while|whereas)\s+/i;
/** Passato, obiettivi, ipotesi, negazioni, domande: il numero può essere giusto e diverso da quello scritto. */
const ALTRO_TEMPO = /\b(era|erano|eravamo|prima|scors[oaie]|ieri|fa|avevamo|c'erano|sara|saranno|obiettivo|puntiamo|vorremmo|vogliamo|potrebbe(?:ro)?|se|non|rispetto|contro|entro|previst[oaie]|invece|solo|altr[ioae]|differenza|aumentat[oaie]|diminuit[oaie]|cresciut[oaie]|cal(?:o|ato|ata|ati|ate)|was|were|last|ago|used|target|goal|will|would|could|if|not|versus|against|expected|instead|only|another|increased|decreased|grew|fell|by)\b|\?/i;
const CIRCA = /\b(circa|quasi|oltre|piu di|meno di|almeno|intorno|attorno|una? (?:decina|ventina|trentina|quarantina|cinquantina|centinaio|migliaio)|about|almost|nearly|over|more than|less than|around|roughly|at least)\b/i;
const anno = (n: Numero): boolean => !n.unita && Number.isInteger(n.valore) && n.valore >= 1900 && n.valore <= 2100;

/** «Cinquantamila» per 48.200 è un arrotondamento, non un errore. */
function arrotondato(detto: number, scritto: number): boolean {
  if (detto === scritto) return true;
  if (scritto <= 0) return false;
  if (Math.abs(detto - scritto) <= scritto * 0.02) return true;
  const passo = (cifre: number) => 10 ** (Math.floor(Math.log10(scritto)) + 1 - cifre);
  return [1, 2].some((c) => Math.round(scritto / passo(c)) * passo(c) === detto) || Math.floor(scritto / passo(2)) * passo(2) === detto;
}

const pulito = (cella: string): string => cella.replace(/[*_`~]/g, '').trim();

/** Tutti i numeri scritti in una slide, ognuno con le parole che lo identificano. */
function datiScritti(slide: SlideAscoltata, lingua: Lingua): Dato[] {
  const dati: Dato[] = [];
  const righe = slide.text.split('\n');
  let intestazione: string[] | undefined;
  for (const riga of righe) {
    if (/^\s*\|/.test(riga)) {
      if (/^[\s|:-]+$/.test(riga)) continue;
      const celle = riga.trim().replace(/^\||\|$/g, '').split('|').map(pulito);
      if (!intestazione) {
        intestazione = celle;
        continue;
      }
      const colonne = celle.slice(1).map((c) => leggi(c, lingua).filter(eNumero));
      const conNumero = colonne.filter((c) => c.length === 1).length;
      colonne.forEach((numeri, k) => {
        // Più numeri in una cella (una serie, «82 su 100») non sono un valore solo: vale il primo solo se è «N su M».
        const suTotale = numeri.length === 2 && /^\D*[\d.,]+\s+(?:su|of|out of)\s+[\d.,]+\D*$/i.test(celle[k + 1]);
        if (numeri.length !== 1 && !suTotale) return;
        // Se la riga ha più valori, la colonna deve essere detta.
        const chiavi = new Set([...insieme(celle[0], lingua), ...(conNumero > 1 ? insieme(intestazione?.[k + 1] ?? '', lingua) : [])]);
        const che = conNumero > 1 && intestazione?.[k + 1] ? `${celle[0]}, ${intestazione[k + 1]}` : celle[0];
        dati.push({ numero: numeri[0], che, chiavi, vicini: colonne.flat().map((n) => n.valore), contesto: new Set([...insieme(celle[0], lingua), ...insieme(celle.length > 2 && conNumero > 1 ? (intestazione?.[k + 1] ?? '') : (intestazione ?? []).join(' '), lingua)]) });
      });
      continue;
    }
    intestazione = undefined;
    for (const frase of pulito(riga).split(SEPARA_FRASI)) {
      const pezzi = leggi(frase, lingua);
      const numeri = pezzi.filter(eNumero);
      if (numeri.length !== 1) continue;
      const dopo = pezzi[pezzi.indexOf(numeri[0]) + 1];
      const chiavi = new Set(radici(pezzi.filter((p) => !eNumero(p))));
      dati.push({
        numero: numeri[0],
        che: frase.replace(/^\s*[-*+]\s+/, ''),
        chiavi,
        contesto: chiavi,
        vicini: [],
        ...(dopo && !eNumero(dopo) && !VUOTE.has(dopo.testo) ? { nome: radice(dopo.testo) } : {}),
      });
    }
  }
  if (slide.title) {
    const pezzi = leggi(slide.title, lingua);
    const numeri = pezzi.filter(eNumero);
    const chiavi = new Set(radici(pezzi.filter((p) => !eNumero(p))));
    if (numeri.length === 1) dati.push({ numero: numeri[0], che: slide.title, chiavi, contesto: chiavi, vicini: [] });
  }
  return dati;
}

/** Numeri detti che contraddicono un dato della slide. Prudente: nel dubbio, niente. */
export function numeriDiversi(detto: string, slide: SlideAscoltata, lingua: Lingua): NumeroDiverso[] {
  const dati = datiScritti(slide, lingua).filter((d) => !d.numero.incerto && !anno(d.numero));
  if (dati.length === 0) return [];
  const presenti = [...slide.notes.flatMap((t) => leggi(t, lingua)).filter(eNumero), ...dati.map((d) => d.numero)].map((n) => n.valore);
  const fuori: NumeroDiverso[] = [];
  for (const frase of detto.split(SEPARA_FRASI)) {
    if (ALTRO_TEMPO.test(senzaAccenti(frase))) continue;
    const approssimato = CIRCA.test(senzaAccenti(frase));
    for (const clausola of frase.split(SEPARA_CLAUSOLE)) {
      const pezzi = leggi(clausola, lingua);
      const numeri = pezzi.filter(eNumero).filter((n) => !anno(n));
      if (numeri.length !== 1) continue;
      const [n] = numeri;
      if (n.incerto || n.valore < 2 || presenti.some((v) => arrotondato(n.valore, v))) continue;
      const dette = new Set(radici(pezzi));
      const dopo = pezzi[pezzi.indexOf(n) + 1];
      const quota = (d: Dato): number => {
        const chiavi = [...d.chiavi];
        const prese = chiavi.filter((r) => dette.has(r)).length;
        // Una sola parola in comune basta solo se il dato ha un nome di una parola. In una frase, il nome contato vale di più.
        if (prese === 0 || prese < Math.min(2, chiavi.length) || prese < chiavi.length * (d.nome === undefined ? 0.6 : 0.5)) return 0;
        if (d.nome !== undefined && !dette.has(d.nome)) return 0;
        // «12 volontari al mulino» non parla delle visite al mulino.
        if (dopo && !eNumero(dopo) && !VUOTE.has(dopo.testo) && !d.contesto.has(radice(dopo.testo))) return 0;
        const altre = [...dette].filter((r) => !r.startsWith('#') && !d.chiavi.has(r));
        if (chiavi.length === 1 && altre.length > 0 && !altre.some((r) => d.contesto.has(r))) return 0;
        const stessaUnita = n.unita === d.numero.unita || (n.unita === undefined && d.numero.unita !== '%' && n.valore >= 100);
        return stessaUnita ? prese / chiavi.length : 0;
      };
      const quote = dati.map(quota);
      const massima = Math.max(...quote);
      const corrispondenti = dati.filter((_, i) => quote[i] === massima);
      if (massima === 0 || corrispondenti.length !== 1) continue;
      const [dato] = corrispondenti;
      if (dato.vicini.some((v) => arrotondato(n.valore, v))) continue;
      if (approssimato && Math.abs(n.valore - dato.numero.valore) <= dato.numero.valore * 0.15) continue;
      fuori.push({ detto: { ...n, ...(dato.numero.unita ? { unita: dato.numero.unita } : {}) }, scritto: dato.numero, che: dato.che });
    }
  }
  return fuori;
}

/** Vero se la frase conferma il dato: serve a togliere un avviso già corretto a voce. */
export function diceNumero(detto: string, valore: number, lingua: Lingua): boolean {
  return leggi(detto, lingua).some((p) => eNumero(p) && p.valore === valore);
}

/** Lingua della presentazione dalle parole comuni di testo e note; nel dubbio italiano. */
export function linguaDelleSlide(slides: Pick<SlideAscoltata, 'title' | 'text' | 'notes'>[]): Lingua {
  const conto = { it: 0, en: 0 };
  for (const s of slides) {
    for (const p of [s.title ?? '', s.text, ...s.notes].join(' ').toLowerCase().match(/\p{L}+/gu) ?? []) {
      if (PAROLE_COMUNI.it.has(p)) conto.it += 1;
      if (PAROLE_COMUNI.en.has(p)) conto.en += 1;
    }
  }
  return conto.en > conto.it ? 'en' : 'it';
}
