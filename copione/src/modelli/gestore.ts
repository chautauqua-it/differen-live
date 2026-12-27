// Quale modello fa quale compito, e che cosa non può succedere: niente
// passaggio automatico da un modello di casa a uno esterno, niente fornitori
// fuori dai limiti, niente chiamate oltre il tetto.

import { randomUUID } from 'node:crypto';

import {
  FakeDeterministicProvider,
  createProviderFromEnv,
  type GenerateOptions,
  type LlmProvider,
} from '../provider.ts';
import { preparaSlideDaDomanda, type Materiale } from '../domandaSlide.ts';
import { ArchivioModelli, COMPITI, MIN_SEGRETO_BYTE, type Collegamento, type Compito, type Configurazione, type TotaleConsumi } from './archivio.ts';
import { TIPI_API, chiamaApi, type Consumo, type TipoApi } from './fornitori.ts';
import { ModelloError, controllaDestinazione, leggiIndirizzo, type OpzioniRete } from './rete.ts';

/** Il comando esterno si imposta solo dall'ambiente: dal pannello sarebbe esecuzione di codice a distanza. */
export const COMANDO = 'comando';
const MAX_COLLEGAMENTI = 30;
const TIMEOUT_MS = 120_000;
const TIMEOUT_DAL_VIVO_MS = 40_000;
/** Con una riserva utilizzabile, dal vivo il primo modello lascia il tempo al secondo. */
const TIMEOUT_DAL_VIVO_CON_RISERVA_MS = 18_000;
export const SOGLIA_DAL_VIVO_MS = 20_000;
/** La sala di prova non è dal vivo in sala, ma resta un'attesa a schermo: più margine del "dal vivo", meno del generico. */
const TIMEOUT_SALA_PROVA_MS = 30_000;
const TIMEOUT_PROVA_MS = 45_000;

/**
 * Tempo massimo per compito: «dal-vivo» e «sala-prova» hanno un tetto corto
 * perché c'è qualcuno in attesa a schermo; gli altri compiti (scrittura,
 * verifica, «versioni») restano al tempo generico, abbastanza lungo per
 * due stesure con un modello vero (lezione del 15/12: un tetto troppo corto
 * per un compito non dal vivo tronca una generazione reale). Pura e
 * testabile senza attendere il tempo vero.
 */
export function timeoutPerCompito(compito: Compito, baseMs: number): number {
  if (compito === 'dal-vivo') return Math.min(baseMs, TIMEOUT_DAL_VIVO_MS);
  if (compito === 'sala-prova') return Math.min(baseMs, TIMEOUT_SALA_PROVA_MS);
  return baseMs;
}

const FORNITORI_NOTI: Record<string, string> = {
  'api.openai.com': 'OpenAI',
  'api.anthropic.com': 'Anthropic',
  'generativelanguage.googleapis.com': 'Google',
  'openrouter.ai': 'OpenRouter',
  'api.mistral.ai': 'Mistral',
  'api.groq.com': 'Groq',
  'api.deepseek.com': 'DeepSeek',
};

export interface Destinazione {
  /** 'ignota' vale solo per il comando esterno: decide lui dove mandare i dati. */
  dove: 'casa' | 'fuori' | 'ignota';
  etichetta: string;
}

/** Un server di casa può inoltrare ai modelli «cloud» del suo produttore: il nome del modello lo dice. */
const inoltraFuori = (c: Pick<Collegamento, 'modello'>) => /[:-]cloud$/i.test(c.modello);

export function destinazioneDi(c: Pick<Collegamento, 'indirizzo' | 'modello' | 'dove'>): Destinazione {
  const host = new URL(c.indirizzo).hostname;
  if (c.dove === 'fuori') return { dove: 'fuori', etichetta: `va a ${FORNITORI_NOTI[host] ?? host}` };
  if (inoltraFuori(c)) return { dove: 'fuori', etichetta: `va a un servizio cloud, attraverso ${host}` };
  return { dove: 'casa', etichetta: 'resta in casa' };
}

const DESTINAZIONE_COMANDO: Destinazione = { dove: 'ignota', etichetta: 'dipende dal comando' };

export interface CollegamentoVisibile {
  id: string;
  nome: string;
  tipo: TipoApi | 'comando';
  indirizzo?: string;
  modello?: string;
  haChiave: boolean;
  destinazione: Destinazione;
  /** Perché ora non si può usare, se è così. */
  blocco?: string;
}

export interface StatoModelli {
  modo: 'locale' | 'pubblica';
  puoSalvareChiavi: boolean;
  tipi: { tipo: TipoApi; nome: string; indirizzo: string }[];
  collegamenti: CollegamentoVisibile[];
  predefinito: string | null;
  compiti: Record<Compito, string | null>;
  riserva: string | null;
  /** Compiti per cui la riserva non entrerà mai in funzione. */
  riservaEsclusa: Compito[];
  limiti: Configurazione['limiti'];
  consumi: ({ presentazione: string } & TotaleConsumi)[];
}

export interface DatiCollegamento {
  nome?: unknown;
  tipo?: unknown;
  indirizzo?: unknown;
  modello?: unknown;
  /** Assente = lascia quella salvata. */
  chiave?: unknown;
}

export interface EsitoProva {
  ok: boolean;
  messaggio: string;
  secondi: number;
  dalVivo: 'adatto' | 'lento' | 'non-adatto';
  consumo?: Consumo;
}

export interface GestoreParams {
  archivio: ArchivioModelli;
  rete: OpzioniRete;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

function campo(v: unknown, nome: string, max: number): string {
  const s = typeof v === 'string' ? v.trim() : '';
  if (!s) throw new ModelloError('configurazione', `Manca ${nome}.`);
  if (s.length > max || /[\p{Cc}\p{Cf}]/u.test(s)) throw new ModelloError('configurazione', `Controlla ${nome}: è troppo lungo o contiene caratteri non validi.`);
  return s;
}

export class GestoreModelli {
  private readonly archivio: ArchivioModelli;
  private readonly rete: OpzioniRete;
  private readonly env: NodeJS.ProcessEnv;
  private readonly timeoutMs: number;
  private readonly comando: LlmProvider | undefined;

  constructor(p: GestoreParams) {
    this.archivio = p.archivio;
    this.rete = p.rete;
    this.env = p.env ?? {};
    const daEnv = Number(this.env.COPIONE_LLM_TIMEOUT_MS);
    this.timeoutMs = p.timeoutMs ?? (Number.isFinite(daEnv) && daEnv > 0 ? daEnv : TIMEOUT_MS);
    this.comando = this.env.COPIONE_LLM_CMD?.trim() ? createProviderFromEnv(this.env) : undefined;
    this.archivio.stringiPermessi();
  }

  // --- Lettura ----------------------------------------------------------------

  private visibile(c: Collegamento, conf: Configurazione): CollegamentoVisibile {
    const blocco = this.bloccoDi(c.id, conf);
    return {
      id: c.id,
      nome: c.nome,
      tipo: c.tipo,
      indirizzo: c.indirizzo,
      modello: c.modello,
      haChiave: c.chiave !== undefined,
      destinazione: destinazioneDi(c),
      ...(blocco ? { blocco } : {}),
    };
  }

  /** Tutto ciò che il pannello può sapere: campo per campo, mai la configurazione grezza. */
  stato(): StatoModelli {
    const conf = this.archivio.leggi();
    const collegamenti = conf.collegamenti.map((c) => this.visibile(c, conf));
    if (this.comando) {
      const blocco = this.bloccoDi(COMANDO, conf);
      collegamenti.push({
        id: COMANDO, nome: 'Comando del server', tipo: 'comando', haChiave: false,
        destinazione: DESTINAZIONE_COMANDO, ...(blocco ? { blocco } : {}),
      });
    }
    return {
      modo: this.rete.modo,
      puoSalvareChiavi: this.archivio.puoCifrare,
      tipi: (Object.keys(TIPI_API) as TipoApi[]).map((tipo) => ({ tipo, ...TIPI_API[tipo] })),
      collegamenti,
      predefinito: this.predefinito(conf),
      compiti: Object.fromEntries(COMPITI.map((k) => [k, conf.compiti[k] ?? null])) as Record<Compito, string | null>,
      riserva: conf.riserva,
      riservaEsclusa: conf.riserva
        ? COMPITI.filter((k) => {
            const scelto = conf.compiti[k] ?? this.predefinito(conf);
            return scelto !== null && scelto !== conf.riserva && !this.riservaAmmessa(scelto, conf);
          })
        : [],
      limiti: conf.limiti,
      consumi: [...this.archivio.consumi()].map(([presentazione, t]) => ({ presentazione, ...t })),
    };
  }

  /** Senza una scelta vale il comando dell'ambiente, se c'è. */
  private predefinito(conf: Configurazione): string | null {
    return conf.predefinito ?? (this.comando ? COMANDO : null);
  }

  private trova(id: string, conf: Configurazione): Collegamento {
    const c = conf.collegamenti.find((x) => x.id === id);
    if (!c) throw new ModelloError('configurazione', 'Questo modello non è più tra i collegamenti.');
    return c;
  }

  private destinazione(id: string, conf: Configurazione): Destinazione {
    return id === COMANDO ? DESTINAZIONE_COMANDO : destinazioneDi(this.trova(id, conf));
  }

  /** Limiti dell'organizzazione e della modalità di rete. */
  private bloccoDi(id: string, conf: Configurazione): string | undefined {
    const ammessi = conf.limiti.ammessi;
    if (id === COMANDO) {
      if (!this.comando) return 'Il comando esterno non è più impostato sul server (COPIONE_LLM_CMD).';
      return ammessi && !ammessi.includes(COMANDO) ? 'Il comando esterno non è tra i fornitori ammessi.' : undefined;
    }
    const c = this.trova(id, conf);
    if (c.dove === 'casa' && this.rete.modo === 'pubblica') return 'Su un servizio condiviso gli indirizzi della rete interna non sono ammessi.';
    if (!ammessi) return undefined;
    const voce = destinazioneDi(c).dove === 'casa' ? 'casa' : new URL(c.indirizzo).hostname;
    return ammessi.includes(voce) ? undefined : 'Questo fornitore non è tra quelli ammessi.';
  }

  /** Da casa, o da dove non si sa, si passa solo a un altro modello di casa. */
  private riservaAmmessa(scelto: string, conf: Configurazione): boolean {
    if (!conf.riserva) return false;
    return this.destinazione(scelto, conf).dove === 'fuori' || this.destinazione(conf.riserva, conf).dove === 'casa';
  }

  // --- Modifiche ----------------------------------------------------------------

  async salva(id: string | undefined, dati: DatiCollegamento): Promise<string> {
    const nome = campo(dati.nome, 'il nome', 60);
    const modello = campo(dati.modello, 'il modello', 200);
    if (!/^[\w.:/@+-]+$/.test(modello)) throw new ModelloError('configurazione', 'Il nome del modello contiene caratteri non validi.');
    const tipo = dati.tipo as TipoApi;
    if (typeof tipo !== 'string' || !Object.hasOwn(TIPI_API, tipo)) throw new ModelloError('configurazione', 'Scegli il tipo di collegamento.');
    const url = leggiIndirizzo(campo(dati.indirizzo, 'l’indirizzo', 500));
    const indirizzo = url.origin + url.pathname.replace(/\/+$/, '');
    const chiave = typeof dati.chiave === 'string' && dati.chiave.trim() ? dati.chiave.trim() : undefined;
    if (chiave && !/^[\x21-\x7e]{8,4096}$/.test(chiave)) {
      throw new ModelloError('configurazione', 'La chiave non sembra valida: controlla di averla copiata per intero, senza spazi.');
    }
    if (chiave && [nome, modello, indirizzo].some((s) => s.includes(chiave))) {
      throw new ModelloError('configurazione', 'La chiave è finita anche in un altro campo: toglila, lì resterebbe leggibile.');
    }
    const { dove } = await controllaDestinazione(url, this.rete);

    // Da qui in poi tutto sincrono: nessun altro salvataggio può infilarsi in mezzo.
    const conf = this.archivio.leggi();
    const prima = id === undefined ? undefined : this.trova(id, conf);
    if (!prima && conf.collegamenti.length >= MAX_COLLEGAMENTI) throw new ModelloError('configurazione', `Si possono salvare al massimo ${MAX_COLLEGAMENTI} modelli.`);
    const nuovo: Collegamento = { id: prima?.id ?? randomUUID(), nome, tipo, indirizzo, modello, dove };
    if (chiave) nuovo.chiave = this.archivio.cifra(chiave, nuovo);
    else if (prima?.chiave) {
      // Altrimenti basterebbe cambiare indirizzo per farsi spedire la chiave salvata.
      if (prima.indirizzo !== indirizzo || prima.tipo !== tipo || prima.dove !== dove) {
        throw new ModelloError('chiave', 'Tipo o destinazione sono cambiati: per sicurezza riscrivi la chiave, oppure eliminala prima.');
      }
      nuovo.chiave = prima.chiave;
    }
    if (prima) conf.collegamenti[conf.collegamenti.indexOf(prima)] = nuovo;
    else conf.collegamenti.push(nuovo);
    const blocco = this.bloccoDi(nuovo.id, conf);
    if (blocco) throw new ModelloError('non-ammesso', blocco);
    this.archivio.scrivi(conf);
    return nuovo.id;
  }

  eliminaChiave(id: string): void {
    const conf = this.archivio.leggi();
    delete this.trova(id, conf).chiave;
    this.archivio.scrivi(conf);
  }

  elimina(id: string): void {
    const conf = this.archivio.leggi();
    const c = this.trova(id, conf);
    // Toglierlo da solo cambierebbe in silenzio dove vanno i dati.
    if ([conf.predefinito, conf.riserva, ...Object.values(conf.compiti)].includes(id)) {
      throw new ModelloError('configurazione', `«${c.nome}» è in uso: prima scegli un altro modello in «Chi fa che cosa».`);
    }
    conf.collegamenti = conf.collegamenti.filter((x) => x !== c);
    this.archivio.scrivi(conf);
  }

  scegli(dati: { predefinito?: unknown; compiti?: unknown; riserva?: unknown }): void {
    const conf = this.archivio.leggi();
    const leggi = (v: unknown): string | null => {
      if (v === null || v === undefined || v === '') return null;
      const id = String(v);
      const blocco = this.bloccoDi(id, conf);
      if (blocco) throw new ModelloError('non-ammesso', blocco);
      return id;
    };
    const compiti = (dati.compiti && typeof dati.compiti === 'object' ? dati.compiti : {}) as Record<string, unknown>;
    conf.predefinito = leggi(dati.predefinito);
    conf.riserva = leggi(dati.riserva);
    conf.compiti = {};
    for (const k of COMPITI) {
      const id = leggi(compiti[k]);
      if (id) conf.compiti[k] = id;
    }
    this.archivio.scrivi(conf);
  }

  impostaLimiti(dati: { ammessi?: unknown; tetto?: unknown }): void {
    const conf = this.archivio.leggi();
    let ammessi: string[] | null = null;
    if (dati.ammessi !== null && dati.ammessi !== undefined) {
      if (!Array.isArray(dati.ammessi) || dati.ammessi.length > 50) throw new ModelloError('configurazione', 'L’elenco dei fornitori ammessi non è valido.');
      ammessi = [...new Set(dati.ammessi.map((v) => campo(v, 'un fornitore ammesso', 253).toLowerCase()))];
      const storto = ammessi.find((v) => !/^(\[[0-9a-f:.]+\]|[a-z0-9]([a-z0-9.-]*[a-z0-9])?)$/.test(v));
      if (storto) throw new ModelloError('configurazione', `«${storto}» non è il nome di un host: scrivi per esempio api.openai.com.`);
    }
    let tetto: number | null = null;
    if (dati.tetto !== null && dati.tetto !== undefined && dati.tetto !== '') {
      tetto = Number(dati.tetto);
      if (!Number.isSafeInteger(tetto) || tetto < 1) throw new ModelloError('configurazione', 'Il tetto deve essere un numero intero di token, maggiore di zero.');
    }
    conf.limiti = { ammessi, tetto };
    this.archivio.scrivi(conf);
  }

  // --- Uso ----------------------------------------------------------------------

  private async chiama(id: string, conf: Configurazione, o: GenerateOptions, timeoutMs: number): Promise<{ testo: string; consumo?: Consumo }> {
    const blocco = this.bloccoDi(id, conf);
    if (blocco) throw new ModelloError('non-ammesso', blocco);
    if (id === COMANDO) {
      try {
        // Il tempo massimo del comando resta quello dichiarato nell'ambiente.
        return { testo: await this.comando!.generate(o) };
      } catch (err) {
        if (o.signal?.aborted) throw new ModelloError('annullata', 'Richiesta annullata.');
        // Il dettaglio può contenere percorsi della macchina: solo nel registro del server.
        console.error('[differen-live] comando esterno fallito:', err instanceof Error ? err.message : 'errore sconosciuto');
        throw new ModelloError('servizio', 'Il comando esterno non ha risposto: il dettaglio è nel registro del server.');
      }
    }
    const c = this.trova(id, conf);
    return chiamaApi({ ...c, chiave: this.archivio.decifra(c), timeoutMs }, o, this.rete);
  }

  private async genera(compito: Compito, presentazione: string, o: GenerateOptions): Promise<string> {
    // Riletta a ogni chiamata: una modifica dal pannello vale anche per le sessioni già aperte.
    const conf = this.archivio.leggi();
    const scelto = conf.compiti[compito] ?? this.predefinito(conf);
    if (!scelto) throw new ModelloError('configurazione', 'Nessun modello scelto: collegane uno in Impostazioni › Modelli.');

    const tenta = async (id: string, timeoutMs: number): Promise<string> => {
      const { tetto } = conf.limiti;
      const speso = this.archivio.consumi().get(presentazione);
      if (tetto !== null && speso && speso.ingresso + speso.uscita >= tetto) {
        throw new ModelloError('tetto', `Raggiunto il tetto di ${tetto.toLocaleString('it-IT')} token per questa presentazione: si alza in Impostazioni › Modelli.`);
      }
      try {
        const r = await this.chiama(id, conf, o, timeoutMs);
        this.archivio.registraConsumo(presentazione, compito, r.consumo);
        return r.testo;
      } catch (err) {
        if (err instanceof ModelloError && err.consumo) this.archivio.registraConsumo(presentazione, compito, err.consumo);
        throw err;
      }
    };

    const conRiserva = conf.riserva !== null && conf.riserva !== scelto && this.riservaAmmessa(scelto, conf);
    const massimo = timeoutPerCompito(compito, this.timeoutMs);
    try {
      return await tenta(scelto, compito === 'dal-vivo' && conRiserva ? Math.min(massimo, TIMEOUT_DAL_VIVO_CON_RISERVA_MS) : massimo);
    } catch (err) {
      if (!(err instanceof ModelloError) || err.codice === 'annullata' || err.codice === 'tetto') throw err;
      if (!conRiserva) {
        if (conf.riserva === null || conf.riserva === scelto) throw err;
        throw new ModelloError(err.codice, `${err.message} La riserva non è stata usata: manderebbe fuori dati che dovevano restare in casa.`);
      }
      console.warn(`[differen-live] modello non disponibile per «${compito}» (${err.codice}): uso la riserva`);
      return tenta(conf.riserva!, massimo);
    }
  }

  /** C'è un modello scelto per il compito? Non dice se risponde. */
  disponibile(compito: Compito): boolean {
    try {
      const conf = this.archivio.leggi();
      return (conf.compiti[compito] ?? this.predefinito(conf)) !== null;
    } catch {
      return false;
    }
  }

  /** Dove possono andare i testi di un compito, riserva compresa: per dirlo a chi li scrive. */
  destinazioni(compito: Compito): Destinazione[] {
    const conf = this.archivio.leggi();
    const scelto = conf.compiti[compito] ?? this.predefinito(conf);
    if (!scelto) return [];
    const riserva = conf.riserva !== null && conf.riserva !== scelto && this.riservaAmmessa(scelto, conf) ? [conf.riserva] : [];
    return [scelto, ...riserva].map((id) => this.destinazione(id, conf));
  }

  fornitore(compito: Compito, presentazione: string): LlmProvider {
    return {
      name: `modelli:${compito}`,
      disponibile: () => this.disponibile(compito),
      generate: (o) => this.genera(compito, presentazione, o),
    };
  }

  /**
   * Prova vera su materiale inventato: scrive e verifica una slide come dal
   * vivo, così tempo e formato sono quelli che contano in sala.
   */
  async prova(id: string, signal?: AbortSignal): Promise<EsitoProva> {
    const conf = this.archivio.leggi();
    if (id !== COMANDO) this.trova(id, conf);
    const inizio = Date.now();
    const scadenza = AbortSignal.timeout(TIMEOUT_PROVA_MS);
    const insieme = signal ? AbortSignal.any([signal, scadenza]) : scadenza;
    let risposte = 0;
    let errore: ModelloError | undefined;
    let consumo: Consumo | undefined;
    const provider: LlmProvider = {
      name: 'prova',
      generate: async (o) => {
        try {
          const r = await this.chiama(id, conf, { ...o, signal: insieme }, TIMEOUT_PROVA_MS);
          risposte += 1;
          if (r.consumo) consumo = { ingresso: (consumo?.ingresso ?? 0) + r.consumo.ingresso, uscita: (consumo?.uscita ?? 0) + r.consumo.uscita };
          return r.testo;
        } catch (err) {
          errore = err instanceof ModelloError ? err : new ModelloError('servizio', 'La prova non è riuscita.');
          throw errore;
        }
      },
    };
    let riuscita = false;
    try {
      riuscita = (await preparaSlideDaDomanda({ domanda: 'Quanti alberi ci sono nel parco?', materiale: MATERIALE_PROVA, provider })).esito === 'presente';
    } catch {
      // Conta `errore` (collegamento) oppure, se manca, il formato delle risposte.
    }
    const ms = Date.now() - inizio;
    const base = { secondi: Math.round(ms / 100) / 10, ...(consumo ? { consumo } : {}) };
    if (scadenza.aborted) {
      return { ...base, ok: risposte > 0, dalVivo: 'non-adatto', messaggio: `Troppo lento: in ${TIMEOUT_PROVA_MS / 1000} secondi la slide di prova non era pronta.` };
    }
    if (errore) return { ...base, ok: false, dalVivo: 'non-adatto', messaggio: errore.message };
    if (!riuscita) return { ...base, ok: true, dalVivo: 'non-adatto', messaggio: 'Risponde, ma non ha prodotto una slide che superi i controlli.' };
    return ms <= SOGLIA_DAL_VIVO_MS
      ? { ...base, ok: true, dalVivo: 'adatto', messaggio: 'Funziona: ha scritto e verificato una slide di prova.' }
      : { ...base, ok: true, dalVivo: 'lento', messaggio: 'Funziona, ma in sala l’attesa sarebbe lunga. Se è un modello locale, riprova: la prima volta comprende il caricamento.' };
  }
}

const MATERIALE_PROVA: Materiale = {
  titolo: 'Un parco inventato',
  slide: [
    { numero: 1, titolo: 'Il parco', testo: 'Il parco ha 420 alberi e 3 sentieri.', fonti: ['censimento di prova'] },
    { numero: 2, titolo: 'Gli orari', testo: 'Il parco apre alle 8 e chiude alle 20.', fonti: [] },
  ],
};

/**
 * Gestore dall'ambiente. Senza DIFFEREN_LIVE_DATA_DIR non c'è un posto per la
 * configurazione: resta la strada di sempre, `createProviderFromEnv`.
 */
export function gestoreDaAmbiente(env: NodeJS.ProcessEnv, modoPredefinito: OpzioniRete['modo'], cartella = env.DIFFEREN_LIVE_DATA_DIR): GestoreModelli | undefined {
  if (!cartella) return undefined;
  const modo = env.DIFFEREN_LIVE_MODELLI_RETE || modoPredefinito;
  if (modo !== 'locale' && modo !== 'pubblica') throw new ModelloError('configurazione', 'DIFFEREN_LIVE_MODELLI_RETE deve essere «locale» o «pubblica».');
  const segreto = env.DIFFEREN_LIVE_MODELLI_SECRET || undefined;
  if (segreto && Buffer.byteLength(segreto, 'utf8') < MIN_SEGRETO_BYTE) {
    throw new ModelloError('configurazione', `DIFFEREN_LIVE_MODELLI_SECRET troppo corto: servono almeno ${MIN_SEGRETO_BYTE} byte.`);
  }
  return new GestoreModelli({ archivio: new ArchivioModelli(cartella, segreto), rete: { modo }, env });
}

/** Per il copione: il modello scelto, oppure il comando, oppure il provider finto. */
export function fornitoreCopione(gestore: GestoreModelli | undefined, compito: Compito, presentazione: string, env: NodeJS.ProcessEnv): LlmProvider {
  if (!gestore) return createProviderFromEnv(env);
  gestore.stato(); // una configurazione illeggibile ferma qui, non si passa ad altro
  return gestore.disponibile(compito) ? gestore.fornitore(compito, presentazione) : new FakeDeterministicProvider();
}
