// Numeri detti a voce o scritti in una slide, in italiano e in inglese:
// «quarantottomiladuecento», «48 mila 200», «48.200», «forty-eight thousand»
// diventano lo stesso valore. Quando la lettura non è certa il numero è
// marcato `incerto`: chi lo usa per avvisare il relatore deve tacere.

export type Lingua = 'it' | 'en';

export type Unita = '%' | '€' | '$' | '£';

export interface Parola {
  /** Minuscola, senza accenti. */
  testo: string;
}

export interface Numero {
  valore: number;
  unita?: Unita;
  incerto?: true;
}

export type Pezzo = Parola | Numero;

export const eNumero = (p: Pezzo | undefined): p is Numero => p !== undefined && 'valore' in p;

type Atomo = { v: number; tipo: 'unita' | 'dieci' | 'decina' | 'cento' | 'mille' | 'scala' };

const atomi = (tipo: Atomo['tipo'], voci: Record<string, number>): [string, Atomo][] => Object.entries(voci).map(([k, v]) => [k, { v, tipo }]);

const ATOMI: Record<Lingua, Map<string, Atomo>> = {
  it: new Map([
    ...atomi('unita', { un: 1, uno: 1, una: 1, due: 2, tre: 3, quattro: 4, cinque: 5, sei: 6, sette: 7, otto: 8, nove: 9 }),
    ...atomi('dieci', { dieci: 10, undici: 11, dodici: 12, tredici: 13, quattordici: 14, quindici: 15, sedici: 16, diciassette: 17, diciotto: 18, diciannove: 19 }),
    ...atomi('decina', {
      venti: 20, vent: 20, trenta: 30, trent: 30, quaranta: 40, quarant: 40, cinquanta: 50, cinquant: 50,
      sessanta: 60, sessant: 60, settanta: 70, settant: 70, ottanta: 80, ottant: 80, novanta: 90, novant: 90,
    }),
    ...atomi('cento', { cento: 100, cent: 100 }),
    ...atomi('mille', { mille: 1000, mila: 1000 }),
    ...atomi('scala', { milione: 1e6, milioni: 1e6, miliardo: 1e9, miliardi: 1e9 }),
  ]),
  en: new Map([
    ...atomi('unita', { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9 }),
    ...atomi('dieci', { ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19 }),
    ...atomi('decina', { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 }),
    ...atomi('cento', { hundred: 100 }),
    ...atomi('mille', { thousand: 1000 }),
    ...atomi('scala', { million: 1e6, billion: 1e9 }),
  ]),
};

/** Elisioni valide solo dentro una parola composta o davanti a un apostrofo: «vent» da solo non è venti. */
const ELISI = /^(vent|trent|quarant|cinquant|sessant|settant|ottant|novant|cent)$/;

/** «quarantottomiladuecento» → [40, 8, 1000, 2, 100]; undefined se la parola non è tutta un numero. */
function scomponi(parola: string, lingua: Lingua): Atomo[] | undefined {
  const tavola = ATOMI[lingua];
  const intero = tavola.get(parola);
  if (intero) return [intero];
  if (lingua === 'en' || parola.length > 60) return undefined;
  const fallite = new Set<number>();
  const da = (i: number): Atomo[] | undefined => {
    if (i === parola.length) return [];
    if (fallite.has(i)) return undefined;
    for (let l = Math.min(11, parola.length - i); l >= 2; l -= 1) {
      const a = tavola.get(parola.slice(i, i + l));
      const resto = a && da(i + l);
      if (resto) return [a, ...resto];
    }
    fallite.add(i);
    return undefined;
  };
  return da(0);
}

/** Somma progressiva di un numero a parole; `aggiungi` dice di no quando l'atomo comincia un numero nuovo. */
class Conto {
  private fatto = 0;
  private corrente = 0;
  private ultimaScala = Infinity;
  private ultimo: Atomo['tipo'] | 'cifre' | undefined;
  vuoto = true;
  private grandezza = 1;

  aggiungi(a: Atomo): boolean {
    if (a.tipo === 'unita' && !(this.corrente === 0 || (this.ultimo !== 'cifre' && (this.ultimo === 'decina' || this.ultimo === 'cento')))) return false;
    if ((a.tipo === 'dieci' || a.tipo === 'decina') && !(this.corrente === 0 || this.ultimo === 'cento')) return false;
    if (a.tipo === 'cento') {
      if (this.corrente > 9) return false;
      this.corrente = (this.corrente || 1) * 100;
    } else if (a.tipo === 'mille' || a.tipo === 'scala') {
      if (a.v >= this.ultimaScala || (a.tipo === 'scala' && this.corrente === 0)) return false;
      this.fatto += (this.corrente || 1) * a.v;
      this.corrente = 0;
      this.ultimaScala = a.v;
      this.grandezza = a.v;
    } else this.corrente += a.v;
    this.ultimo = a.tipo;
    this.vuoto = false;
    return true;
  }

  /** Cifre in mezzo alle parole: «48 mila 200». */
  cifre(v: number): boolean {
    if (this.corrente !== 0 || v >= this.ultimaScala) return false;
    this.corrente = v;
    this.ultimo = 'cifre';
    this.vuoto = false;
    return true;
  }

  /** «un milione e mezzo», «due e mezzo». */
  mezzo(): void {
    if (this.corrente > 0) this.corrente += 0.5;
    else this.fatto += this.grandezza / 2;
  }

  get dopoCentoOMille(): boolean {
    return this.ultimo === 'cento' || this.ultimo === 'mille' || this.ultimo === 'scala';
  }

  get valore(): number {
    return this.fatto + this.corrente;
  }
}

export function senzaAccenti(testo: string): string {
  return testo.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
}

/** «48.200», «1,8», «48,200»: con il separatore dell'altra lingua la lettura è incerta. */
function daCifre(s: string, lingua: Lingua): Numero | undefined {
  const [migliaia, decimale] = lingua === 'it' ? ['.', ','] : [',', '.'];
  const gruppi = new RegExp(`^\\d{1,3}(?:\\${migliaia}\\d{3})+(?:\\${decimale}\\d+)?$`);
  if (/^\d+$/.test(s)) return { valore: Number(s) };
  if (gruppi.test(s)) return { valore: Number(s.replaceAll(migliaia, '').replace(decimale, '.')) };
  const conDecimale = new RegExp(`^\\d+\\${decimale}\\d+$`);
  if (conDecimale.test(s)) {
    const n = { valore: Number(s.replace(decimale, '.')) };
    return /^[1-9]\d{0,2}\D\d{3}$/.test(s) ? { ...n, incerto: true } : n;
  }
  const altro = new RegExp(`^\\d+\\${migliaia}\\d+$`);
  if (altro.test(s)) return { valore: Number(s.replace(migliaia, '.')), incerto: true };
  return undefined;
}

const VALUTE: Record<string, Unita> = { '€': '€', $: '$', '£': '£', euro: '€', euros: '€', dollari: '$', dollaro: '$', dollars: '$', dollar: '$', sterline: '£', pounds: '£' };

// Orari, date e versioni restano parole: non sono quantità.
const GETTONI = /\d+(?:[:/]\d+)+|\d+(?:[.,]\d+){0,6}|%|€|\$|£|[\p{L}\p{M}]+/gu;

/** Testo in parole e numeri, nell'ordine in cui compaiono. */
export function leggi(testo: string, lingua: Lingua = 'it'): Pezzo[] {
  const gettoni = senzaAccenti(testo).replace(/(\p{L})-(?=\p{L})/gu, '$1 ').match(GETTONI) ?? [];
  const apostrofi = new Set([...senzaAccenti(testo).matchAll(/(\p{L}+)['’]/gu)].map((m) => m[1]));
  const atomiDi = (g: string | undefined): Atomo[] | undefined => {
    if (g === undefined || (ELISI.test(g) && !apostrofi.has(g))) return undefined;
    return scomponi(g, lingua);
  };
  const fuori: Pezzo[] = [];
  let prefisso: Unita | undefined;
  let i = 0;

  while (i < gettoni.length) {
    const g = gettoni[i];
    if (g in VALUTE && !/\p{L}/u.test(g)) {
      prefisso = VALUTE[g];
      i += 1;
      continue;
    }
    if (g === '%') {
      i += 1;
      continue;
    }
    const inizio = i;
    const conto = new Conto();
    let incerto = false;
    const cifre = /^\d/.test(g) ? daCifre(g, lingua) : undefined;
    if (cifre) {
      conto.cifre(cifre.valore);
      incerto = cifre.incerto === true;
      i += 1;
    }
    if (cifre || atomiDi(g)) {
      while (i < gettoni.length) {
        const t = gettoni[i];
        const dopo = gettoni[i + 1];
        if (/^\d/.test(t)) {
          const n = daCifre(t, lingua);
          if (!n || !conto.dopoCentoOMille || !conto.cifre(n.valore)) break;
          i += 1;
          continue;
        }
        if (lingua === 'en' && t === 'and' && conto.dopoCentoOMille && atomiDi(dopo)) {
          i += 1;
          continue;
        }
        if ((t === 'e' && (dopo === 'mezzo' || dopo === 'mezza')) || (t === 'and' && dopo === 'a' && gettoni[i + 2] === 'half')) {
          conto.mezzo();
          i += t === 'e' ? 2 : 3;
          break;
        }
        const pezzi = atomiDi(t);
        // «mille» comincia sempre un numero; dopo un altro si dice «mila».
        if (!pezzi || (t.startsWith('mille') && !conto.vuoto)) break;
        // Una parola composta si aggiunge intera o per niente.
        const prova: Conto = Object.assign(new Conto(), conto);
        if (!pezzi.every((a) => prova.aggiungi(a))) break;
        Object.assign(conto, prova);
        i += 1;
      }
    }
    if (conto.vuoto) {
      // Una parola fatta di numeri che non si compongono («milioni» da sola) resta una parola.
      if (/^\p{L}/u.test(g)) fuori.push({ testo: g });
      prefisso = undefined;
      i = inizio + 1;
      continue;
    }

    let valore = conto.valore;
    const virgola = lingua === 'it' ? 'virgola' : 'point';
    if (gettoni[i] === virgola && Number.isInteger(valore)) {
      let decimali = '';
      let j = i + 1;
      if (/^\d+$/.test(gettoni[j] ?? '')) {
        decimali = gettoni[j];
        j += 1;
      } else {
        for (;;) {
          const a = gettoni[j] === 'zero' ? [{ v: 0, tipo: 'unita' as const }] : atomiDi(gettoni[j]);
          if (!a) break;
          const c = new Conto();
          if (!a.every((x) => c.aggiungi(x))) break;
          decimali += String(c.valore);
          j += 1;
          if (lingua === 'it' && c.valore > 0) break;
        }
      }
      if (decimali) {
        valore = Number(`${valore}.${decimali}`);
        i = j;
      } else incerto = true;
    }
    // Due numeri uniti da «e» o attaccati possono essere uno solo detto con una pausa, o due.
    const primo = fuori.at(-1);
    const unione = lingua === 'it' ? 'e' : 'and';
    if (eNumero(primo) && !primo.unita) {
      primo.incerto = true;
      incerto = true;
    } else if (primo && !eNumero(primo) && primo.testo === unione && eNumero(fuori.at(-2))) {
      (fuori.at(-2) as Numero).incerto = true;
      incerto = true;
    }
    // «sei» è anche il verbo, «uno/una/un/one» è quasi sempre un articolo.
    const sola = i === inizio + 1 && !cifre;
    if (sola && (g === 'sei' || valore === 1)) incerto = true;

    let unita = prefisso;
    prefisso = undefined;
    if (gettoni[i] === '%' || gettoni[i] === 'percent') {
      unita = '%';
      i += 1;
    } else if ((gettoni[i] === 'per' && gettoni[i + 1] === 'cento') || (gettoni[i] === 'per' && gettoni[i + 1] === 'cent')) {
      unita = '%';
      i += 2;
    } else if (gettoni[i] === 'di' && gettoni[i + 1] === 'euro') {
      unita = '€';
      i += 2;
    } else if (gettoni[i] !== undefined && gettoni[i] in VALUTE) {
      unita = VALUTE[gettoni[i]];
      i += 1;
    }
    fuori.push({ valore, ...(unita ? { unita } : {}), ...(incerto ? { incerto: true as const } : {}) });
  }
  return fuori;
}

export function scriviNumero(n: { valore: number; unita?: Unita }, lingua: Lingua = 'it'): string {
  const v = n.valore.toLocaleString(lingua === 'it' ? 'it-IT' : 'en-US', { maximumFractionDigits: 6, useGrouping: true });
  if (n.unita === '%') return `${v}%`;
  return n.unita ? `${n.unita} ${v}` : v;
}
