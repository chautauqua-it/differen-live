// Server ICE per la «Demo» (specchio.ts): STUN e TURN scelti da chi gestisce
// il servizio, solo dall'ambiente. Le credenziali TURN durano poco e nascono
// qui con lo schema «TURN REST» (HMAC-SHA1 di «scadenza:nome» con il segreto
// condiviso: `use-auth-secret` in coturn). Il segreto non lascia il server.

import { createHmac } from 'node:crypto';

import { ConfigError } from './security.ts';

export const DEFAULT_DURATA_TURN_S = 60 * 60;
export const MIN_SEGRETO_TURN_BYTES = 16;
/**
 * Collegamenti con credenziali TURN insieme, in tutto il servizio. Ognuno apre
 * sul server TURN una porta per lato, per indirizzo in DIFFEREN_LIVE_TURN_URLS e
 * per tipo di rete (IPv4, IPv6): con due indirizzi da 4 a 8. Quattro
 * collegamenti sono di solito 16 porte, 32 nel caso peggiore (SPECCHIO.md).
 */
export const DEFAULT_MASSIMO_TURN = 4;
const MAX_INDIRIZZI = 6;

export interface ConfigIce {
  stun: string[];
  turn?: { indirizzi: string[]; segreto: string; durataS: number; massimo?: number };
}

/** Come `RTCIceServer` nel browser. */
export interface ServerIce {
  urls: string[];
  username?: string;
  credential?: string;
}

const HOST = String.raw`(?:[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?|\[[0-9a-f:.]+\])(?::\d{1,5})?`;
const STUN = new RegExp(`^stuns?:${HOST}$`, 'i');
const TURN = new RegExp(String.raw`^turns?:${HOST}(?:\?transport=(?:udp|tcp))?$`, 'i');

function elenco(nome: string, valore: string | undefined, forma: RegExp): string[] {
  const voci = (valore ?? '').split(/[\s,]+/).filter(Boolean);
  if (voci.length > MAX_INDIRIZZI) throw new ConfigError(`${nome}: al massimo ${MAX_INDIRIZZI} indirizzi.`);
  for (const v of voci) if (!forma.test(v)) throw new ConfigError(`${nome}: indirizzo non valido "${v}".`);
  return voci;
}

/** Undefined = nessun server ICE: la Demo funziona solo sulla stessa rete. Mai un ripiego silenzioso su valori sbagliati. */
export function iceDaAmbiente(env: NodeJS.ProcessEnv = process.env): ConfigIce | undefined {
  const stun = elenco('DIFFEREN_LIVE_STUN_URLS', env.DIFFEREN_LIVE_STUN_URLS, STUN);
  const indirizzi = elenco('DIFFEREN_LIVE_TURN_URLS', env.DIFFEREN_LIVE_TURN_URLS, TURN);
  if (indirizzi.length === 0) return stun.length > 0 ? { stun } : undefined;
  const segreto = env.DIFFEREN_LIVE_TURN_SECRET ?? '';
  if (Buffer.byteLength(segreto, 'utf8') < MIN_SEGRETO_TURN_BYTES) {
    throw new ConfigError(`DIFFEREN_LIVE_TURN_SECRET mancante o troppo corto: servono almeno ${MIN_SEGRETO_TURN_BYTES} byte.`);
  }
  const durataS = Number(env.DIFFEREN_LIVE_TURN_TTL?.trim() || DEFAULT_DURATA_TURN_S);
  if (!Number.isInteger(durataS) || durataS < 300 || durataS > 86_400) {
    throw new ConfigError('DIFFEREN_LIVE_TURN_TTL non valido: secondi, da 300 a 86400.');
  }
  const massimo = Number(env.DIFFEREN_LIVE_TURN_MAX?.trim() || DEFAULT_MASSIMO_TURN);
  if (!Number.isInteger(massimo) || massimo < 1 || massimo > 1000) {
    throw new ConfigError('DIFFEREN_LIVE_TURN_MAX non valido: collegamenti insieme, da 1 a 1000.');
  }
  return { stun, turn: { indirizzi, segreto, durataS, massimo } };
}

/** I posti sul server TURN, contati per collegamento. */
export class PostiTurn {
  private readonly presi = new Set<object>();
  private readonly massimo: number;

  constructor(massimo = DEFAULT_MASSIMO_TURN) {
    this.massimo = massimo;
  }

  /** Vero se `chi` ha un posto; chi lo aveva già lo tiene. */
  prendi(chi: object): boolean {
    if (!this.presi.has(chi) && this.presi.size >= this.massimo) return false;
    this.presi.add(chi);
    return true;
  }

  libera(chi: object): void {
    this.presi.delete(chi);
  }

  get occupati(): number {
    return this.presi.size;
  }
}

/** Solo la strada diretta: niente credenziali. */
export function senzaTurn(config: ConfigIce | undefined): ConfigIce | undefined {
  return config && { stun: config.stun };
}

/** `nome` finisce nei registri del server TURN: un'etichetta opaca, mai una persona o una sala. */
export function serverIce(config: ConfigIce | undefined, nome: string, ora = Date.now()): ServerIce[] {
  const server: ServerIce[] = [];
  if (config && config.stun.length > 0) server.push({ urls: [...config.stun] });
  if (config?.turn) {
    const username = `${Math.floor(ora / 1000) + config.turn.durataS}:${nome}`;
    server.push({ urls: [...config.turn.indirizzi], username, credential: createHmac('sha1', config.turn.segreto).update(username).digest('base64') });
  }
  return server;
}
