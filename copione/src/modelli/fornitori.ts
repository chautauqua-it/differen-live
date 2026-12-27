// Le tre API parlate direttamente: compatibile OpenAI (anche Ollama,
// llama.cpp, vLLM), Anthropic e Google. Nella richiesta ci sono solo modello,
// istruzioni e testo: niente utente, account, macchina o cartelle.

import type { GenerateOptions } from '../provider.ts';
import { inviaJson, leggiIndirizzo, ModelloError, type CodiceErrore, type OpzioniRete } from './rete.ts';

export type TipoApi = 'openai' | 'anthropic' | 'google';

export const TIPI_API: Record<TipoApi, { nome: string; indirizzo: string }> = {
  openai: { nome: 'Compatibile OpenAI', indirizzo: 'https://api.openai.com/v1' },
  anthropic: { nome: 'Anthropic', indirizzo: 'https://api.anthropic.com' },
  google: { nome: 'Google', indirizzo: 'https://generativelanguage.googleapis.com/v1beta' },
};

/** Token dichiarati dal fornitore. */
export interface Consumo {
  ingresso: number;
  uscita: number;
}

export interface Risposta {
  testo: string;
  consumo?: Consumo;
}

export interface ChiamataApi {
  tipo: TipoApi;
  indirizzo: string;
  modello: string;
  chiave?: string;
  dove?: 'casa' | 'fuori';
  timeoutMs: number;
  maxByte?: number;
}

/** Anthropic pretende un tetto alla risposta; gli altri usano quello del modello. */
const MAX_TOKEN_RISPOSTA = 8192;

type Oggetto = Record<string, unknown>;
const oggetto = (v: unknown): Oggetto => (v && typeof v === 'object' && !Array.isArray(v) ? (v as Oggetto) : {});
const elenco = (v: unknown): Oggetto[] => (Array.isArray(v) ? v.map(oggetto) : []);
const testi = (v: Oggetto[]): string => v.map((p) => (typeof p.text === 'string' ? p.text : '')).join('');

function sommaConsumo(ingresso: unknown[], uscita: unknown[]): Consumo | undefined {
  const valido = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
  if (!valido(ingresso[0]) || !valido(uscita[0])) return undefined;
  const somma = (v: unknown[]) => v.filter(valido).reduce((a, b) => a + b, 0);
  return { ingresso: somma(ingresso), uscita: somma(uscita) };
}

interface Api {
  percorso(modello: string): string;
  intestazioni(chiave: string | undefined): Record<string, string>;
  corpo(modello: string, o: GenerateOptions): unknown;
  leggi(r: Oggetto): { testo: string; troncata: boolean; consumo?: Consumo };
}

const API: Record<TipoApi, Api> = {
  openai: {
    percorso: () => '/chat/completions',
    intestazioni: (chiave) => (chiave ? { authorization: `Bearer ${chiave}` } : {}),
    corpo: (model, o) => ({
      model,
      messages: [{ role: 'system', content: o.system }, { role: 'user', content: o.prompt }],
      stream: false,
    }),
    leggi: (r) => {
      const scelta = elenco(r.choices)[0] ?? {};
      const contenuto = oggetto(scelta.message).content;
      const uso = oggetto(r.usage);
      return {
        testo: typeof contenuto === 'string' ? contenuto : testi(elenco(contenuto)),
        troncata: scelta.finish_reason === 'length',
        consumo: sommaConsumo([uso.prompt_tokens], [uso.completion_tokens]),
      };
    },
  },
  anthropic: {
    percorso: () => '/v1/messages',
    intestazioni: (chiave) => ({ 'anthropic-version': '2023-06-01', ...(chiave ? { 'x-api-key': chiave } : {}) }),
    corpo: (model, o) => ({
      model,
      max_tokens: MAX_TOKEN_RISPOSTA,
      system: o.system,
      messages: [{ role: 'user', content: o.prompt }],
    }),
    leggi: (r) => {
      const uso = oggetto(r.usage);
      return {
        testo: testi(elenco(r.content).filter((p) => p.type === 'text')),
        troncata: r.stop_reason === 'max_tokens',
        consumo: sommaConsumo([uso.input_tokens, uso.cache_creation_input_tokens, uso.cache_read_input_tokens], [uso.output_tokens]),
      };
    },
  },
  google: {
    percorso: (modello) => `/models/${encodeURIComponent(modello.replace(/^models\//, ''))}:generateContent`,
    intestazioni: (chiave) => (chiave ? { 'x-goog-api-key': chiave } : {}),
    corpo: (_modello, o) => ({
      systemInstruction: { parts: [{ text: o.system }] },
      contents: [{ role: 'user', parts: [{ text: o.prompt }] }],
    }),
    leggi: (r) => {
      const candidato = elenco(r.candidates)[0] ?? {};
      const uso = oggetto(r.usageMetadata);
      return {
        testo: testi(elenco(oggetto(candidato.content).parts).filter((p) => p.thought !== true)),
        troncata: candidato.finishReason === 'MAX_TOKENS',
        // Google omette il conteggio in uscita quando è zero.
        consumo: sommaConsumo([uso.promptTokenCount], [uso.candidatesTokenCount ?? 0, uso.thoughtsTokenCount]),
      };
    },
  },
};

/** Il testo del fornitore non si riporta mai (può ripetere la chiave): si riconoscono solo codici noti. */
function erroreDaStato(stato: number, testo: string): ModelloError {
  const noto = (codice: string) => testo.slice(0, 20_000).includes(codice);
  if (stato === 401 || stato === 403 || noto('invalid_api_key') || noto('API_KEY_INVALID')) {
    return new ModelloError('chiave', `Il fornitore ha rifiutato la chiave (${stato}): controllala o sostituiscila.`);
  }
  if (stato === 402 || noto('insufficient_quota') || noto('credit balance')) {
    return new ModelloError('limite', `Credito esaurito presso il fornitore (${stato}).`);
  }
  if (stato === 404 || noto('model_not_found')) {
    return new ModelloError('non-trovato', `Modello o indirizzo non trovato (${stato}): controlla il nome del modello.`);
  }
  if (stato === 429) return new ModelloError('limite', 'Il fornitore chiede di rallentare (429): riprova tra poco.');
  if (stato === 413 || noto('context_length_exceeded')) {
    return new ModelloError('rifiutata', `Il testo è troppo lungo per questo modello (${stato}).`);
  }
  if (stato >= 500) return new ModelloError('servizio', `Il servizio del modello ha un problema (${stato}): riprova tra poco.`);
  return new ModelloError('rifiutata', `Il fornitore ha rifiutato la richiesta (${stato}): controlla tipo, indirizzo e modello.`);
}

export async function chiamaApi(c: ChiamataApi, o: GenerateOptions, rete: OpzioniRete): Promise<Risposta> {
  const api = API[c.tipo];
  const base = leggiIndirizzo(c.indirizzo);
  const url = new URL(base.origin + base.pathname.replace(/\/+$/, '') + api.percorso(c.modello));
  const r = await inviaJson(
    {
      url,
      intestazioni: api.intestazioni(c.chiave),
      corpo: api.corpo(c.modello, o),
      timeoutMs: c.timeoutMs,
      maxByte: c.maxByte,
      signal: o.signal,
      atteso: c.dove,
    },
    rete,
  );
  if (r.stato !== 200) throw erroreDaStato(r.stato, r.testo);
  let letto: ReturnType<Api['leggi']>;
  try {
    letto = api.leggi(oggetto(JSON.parse(r.testo)));
  } catch {
    throw new ModelloError('risposta', 'La risposta non è nel formato atteso: il tipo di collegamento è quello giusto?');
  }
  const scarta = (codice: CodiceErrore, messaggio: string): never => {
    const err = new ModelloError(codice, messaggio);
    err.consumo = letto.consumo;
    throw err;
  };
  if (c.chiave && letto.testo.includes(c.chiave)) scarta('risposta', 'La risposta ripeteva la chiave ed è stata scartata.');
  if (letto.troncata) scarta('troncata', 'Il modello si è fermato a metà: la risposta superava la lunghezza ammessa.');
  const testo = letto.testo.trim();
  if (!testo) scarta('risposta', 'Il modello non ha restituito testo: tipo di collegamento e modello sono quelli giusti?');
  return { testo, consumo: letto.consumo };
}
