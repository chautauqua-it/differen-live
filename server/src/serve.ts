// Entrypoint di produzione per l'esposizione pubblica (live.example.org).
// Vedi deploy/ e THREAT-MODEL.md.
//
// Ascolto SOLO su 127.0.0.1: valore hard-coded (PRODUCTION_HOST), non letto
// da env e non sovrascrivibile — l'esposizione a Internet passa sempre da
// nginx via reverse proxy (deploy/nginx-live.example.org.conf), mai
// direttamente da questo processo Node. Rifiuta di partire (niente default
// silenzioso) se il segreto HMAC o la chiave di amministrazione mancano o
// sono troppo corti.

import { RevocationStore } from './store.ts';
import { AccessLog } from './accessLog.ts';
import { FilePresentationSource } from './presentationContent.ts';
import { ContinuaStore } from './continuaStore.ts';
import { ArchivioLink } from './gestioneApi.ts';
import { ConnettoreFile } from './seguitoEsporta.ts';
import { SeguitoStore } from './seguitoStore.ts';
import { LiveRegistry } from './live.ts';
import { SalaProvaRegistry } from './salaProva.ts';
import { createHttpServer, type HttpServerDeps } from './httpServer.ts';
import { Manutenzione, manutenzioneAllAvvio } from './manutenzione.ts';
import { requireHmacSecret, requireAdminKey, ConfigError } from './security.ts';
import { createProviderFromEnv } from '../../copione/src/provider.ts';
import { gestoreDaAmbiente } from '../../copione/src/modelli/gestore.ts';
import { ModelloError } from '../../copione/src/modelli/rete.ts';
import { iceDaAmbiente } from './ice.ts';
import { scegliTrascrittore } from './trascrittoreRemoto.ts';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/** Hard-coded: mai configurabile da env. L'esposizione pubblica passa da nginx, non da questo processo. */
export const PRODUCTION_HOST = '127.0.0.1';
export const DEFAULT_PORT = 4173;

export interface ServeConfig {
  port: number;
  dataDir: string;
  presentationsDir: string;
}

/** Legge porta e percorsi dati da env, con validazione (nessun default silenzioso su valori palesemente sbagliati). */
export function loadServeConfig(env: NodeJS.ProcessEnv = process.env): ServeConfig {
  const portRaw = env.DIFFEREN_LIVE_PORT ?? String(DEFAULT_PORT);
  const port = Number(portRaw);
  // 0 è un valore valido (porta effimera assegnata dal sistema operativo, utile nei test).
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new ConfigError(`DIFFEREN_LIVE_PORT non valido: "${portRaw}" (atteso un intero 0-65535)`);
  }
  const dataDir = env.DIFFEREN_LIVE_DATA_DIR ?? '/var/lib/differen-live';
  const presentationsDir = env.DIFFEREN_LIVE_PRESENTATIONS_DIR ?? `${dataDir}/presentazioni`;
  return { port, dataDir, presentationsDir };
}

/** Costruisce le dipendenze del server validando segreto HMAC e chiave admin: lancia ConfigError se mancano/deboli. */
export function buildDeps(env: NodeJS.ProcessEnv = process.env): HttpServerDeps {
  const secret = requireHmacSecret(env);
  const adminKey = requireAdminKey(env);
  const config = loadServeConfig(env);
  const store = new RevocationStore(`${config.dataDir}/revoche.json`);
  const log = new AccessLog(`${config.dataDir}/aperture.jsonl`);
  const presentations = new FilePresentationSource(config.presentationsDir);
  const liveRegistry = new LiveRegistry();
  // Indipendente dal canale Live: la sala di prova esiste anche senza una sessione dal vivo attiva.
  const salaProvaRegistry = new SalaProvaRegistry();
  const manutenzione = new Manutenzione(liveRegistry, salaProvaRegistry);
  manutenzioneAllAvvio(manutenzione, env.DIFFEREN_LIVE_MANUTENZIONE_FILE);
  // Senza un comando dichiarato la preparazione delle slide resta spenta (il provider finto serve solo ai test).
  const domandaProvider = env.COPIONE_LLM_CMD?.trim() ? createProviderFromEnv(env) : undefined;
  // Questo è il servizio esposto: per i modelli vale la rete più stretta, salvo scelta esplicita.
  let modelli;
  try {
    modelli = gestoreDaAmbiente(env, 'pubblica', config.dataDir);
  } catch (err) {
    throw err instanceof ModelloError ? new ConfigError(err.message) : err;
  }
  return { secret, adminKey, store, log, presentations, liveRegistry, salaProvaRegistry, manutenzione, domandaProvider, modelli, cartellaPresentazioni: config.presentationsDir, archivioLink: new ArchivioLink(`${config.dataDir}/link.json`), continuaStore: new ContinuaStore(config.dataDir), continuaProvider: domandaProvider,
    seguitoStore: new SeguitoStore(config.dataDir),
    seguitoProvider: domandaProvider,
    ice: iceDaAmbiente(env),
    trascrittore: scegliTrascrittore(env),
    // Senza una cartella dichiarata, nella pagina resta solo lo scaricamento.
    connettoreSeguito: env.DIFFEREN_LIVE_SEGUITO_DIR ? new ConnettoreFile(env.DIFFEREN_LIVE_SEGUITO_DIR) : undefined,
  };
}

export interface StartedServer {
  server: Server;
  config: ServeConfig;
  /** Chiude le sale aperte: domande senza risposta e sondaggi passano al seguito. */
  chiudiSale: () => void;
}

/** Avvia il server di produzione: ascolto hard-coded su 127.0.0.1, mai altrove. */
export function startProductionServer(env: NodeJS.ProcessEnv = process.env): StartedServer {
  const config = loadServeConfig(env);
  const deps = buildDeps(env);
  const server = createHttpServer(deps);
  server.listen(config.port, PRODUCTION_HOST);
  return { server, config, chiudiSale: () => deps.liveRegistry.chiudiTutte() };
}

// Eseguito solo se il file è lanciato direttamente (systemd), non quando è
// importato dai test: import.meta.url coincide con l'argomento della CLI.
if (import.meta.url === `file://${process.argv[1]}`) {
  try {
    const { server, chiudiSale } = startProductionServer();
    server.on('listening', () => {
      // eslint-disable-next-line no-console
      console.log(`differen live! in ascolto su ${PRODUCTION_HOST}:${(server.address() as AddressInfo).port} (solo loopback, dietro nginx)`);
    });
    server.on('error', (err: unknown) => {
      console.error('Errore del server HTTP:', err instanceof Error ? err.message : 'errore sconosciuto');
      process.exit(1);
    });
    // Un riavvio del servizio non deve far perdere ciò che la sala ha chiesto e votato. Le scritture sono sincrone.
    for (const segnale of ['SIGTERM', 'SIGINT'] as const) {
      process.once(segnale, () => {
        chiudiSale();
        process.exit(0);
      });
    }
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(`Configurazione non valida: ${err.message}`);
    } else {
      console.error('Impossibile avviare il server (errore interno).');
    }
    process.exit(1);
  }
}
