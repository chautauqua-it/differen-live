// Dati su disco per «la presentazione che continua da sola»: un file JSON
// per presentazione, 0600, scrittura atomica (file temporaneo + rename),
// scritture in coda per presentazione (mai due scritture insieme che si
// perdono a vicenda). Minimo necessario: destinatario (solo l'id opaco del
// link, mai un nome), domanda, risposta, date. Conservazione configurabile
// con cancellazione reale (file riscritto senza la riga, non un flag).
//
// «Contenuti approvati» qui è solo un'impronta (sha256, da
// `improntaOriginale` di versioni.ts) + quando: il TESTO delle slide non si
// copia mai qui (si leggerebbe una copia che invecchia). A ogni domanda si
// rilegge il file attuale e si ricalcola l'impronta: se non corrisponde più
// a quella approvata, le risposte automatiche si fermano (ma le domande
// restano, e si possono sempre girare a una persona). Le risposte
// approvate da una persona per il riuso invece NON dipendono dall'impronta:
// una persona le ha vagliate una per una, restano valide anche se il file
// cambia dopo.

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';

import type { EsitoRispostaContinua } from '../../copione/src/continua.ts';

export const CONSERVAZIONE_GIORNI_PREDEFINITA = 90;
/** Stesso pattern di sicurezza di `ID_PRESENTAZIONE_RE` (presentationContent.ts): un id è un nome, mai un percorso. */
const ID_PRESENTAZIONE_RE = /^[\p{L}\p{N}_][\p{L}\p{N}_ .-]{0,120}$/u;

export type StatoDomandaContinua = 'in-elaborazione' | 'risposta-automatica' | 'girata' | 'risposta-persona' | 'errore';

export interface ContinuaDomanda {
  id: string;
  /** Id opaco del destinatario (dal payload del link firmato): mai un nome. */
  recipientId: string;
  testo: string;
  creata: string; // ISO 8601
  stato: StatoDomandaContinua;
  rispostaAutomatica?: { esito: EsitoRispostaContinua; testo: string; slideCitata?: number; slideTitolo?: string; citazione?: string; approvataDaPersona?: true; quando: string };
  girata?: { quando: string };
  rispostaPersona?: { testo: string; quando: string };
  /** Presente se questa risposta è stata approvata per il riuso (vedi `riusabili` della sessione). */
  approvataPerRiuso?: boolean;
  erroreTesto?: string;
}

export interface RispostaRiusabileSalvata {
  id: string;
  /** Domanda riscritta da chi presenta, normalizzata per il confronto. */
  domandaNormalizzata: string;
  /** La stessa domanda, leggibile. È quella riscritta da chi presenta: mai quella del destinatario, che scadrebbe con la conservazione. */
  domandaEsempio: string;
  testo: string;
  slideCitata?: number;
  quando: string;
}

export interface ContinuaSessione {
  presentationId: string;
  abilitata: boolean;
  /** Fermata definitivamente da chi presenta: riaccenderla è un «accendi» esplicito, non implicito. */
  chiusa: boolean;
  approvazione?: { impronta: string; quando: string };
  riusabili: RispostaRiusabileSalvata[];
  domande: ContinuaDomanda[];
  conservazioneGiorni: number;
}

function nomeFile(presentationId: string): string {
  if (!ID_PRESENTAZIONE_RE.test(presentationId)) throw new Error('id di presentazione non valido');
  return `${presentationId}.json`;
}

function vuota(presentationId: string): ContinuaSessione {
  return {
    presentationId,
    abilitata: false,
    chiusa: false,
    riusabili: [],
    domande: [],
    conservazioneGiorni: CONSERVAZIONE_GIORNI_PREDEFINITA,
  };
}

/** Oltre questo tempo nessuno sta più rispondendo: il servizio si è fermato a metà. */
const ELABORAZIONE_MASSIMA_MS = 5 * 60 * 1000;

export class ContinuaStore {
  private readonly dir: string;
  private readonly coda = new Map<string, Promise<unknown>>();

  constructor(dataDir: string) {
    this.dir = join(dataDir, 'continua');
  }

  private percorso(presentationId: string): string {
    return join(this.dir, nomeFile(presentationId));
  }

  private caricaGrezza(presentationId: string): ContinuaSessione {
    const file = this.percorso(presentationId);
    if (!existsSync(file)) return vuota(presentationId);
    try {
      const letto = JSON.parse(readFileSync(file, 'utf8')) as Partial<ContinuaSessione>;
      if (!letto || typeof letto !== 'object' || letto.presentationId !== presentationId) return vuota(presentationId);
      // Configurazioni vecchie leggibili: i campi mancanti tornano al default, mai un crash su un file di una versione precedente.
      return {
        ...vuota(presentationId),
        ...letto,
        riusabili: Array.isArray(letto.riusabili) ? letto.riusabili : [],
        domande: Array.isArray(letto.domande) ? letto.domande : [],
        conservazioneGiorni:
          typeof letto.conservazioneGiorni === 'number' && letto.conservazioneGiorni > 0
            ? letto.conservazioneGiorni
            : CONSERVAZIONE_GIORNI_PREDEFINITA,
      };
    } catch {
      // Un file rovinato non blocca il servizio: si riparte da vuoto (spenta), mai un crash.
      return vuota(presentationId);
    }
  }

  private scrivi(sessione: ContinuaSessione): void {
    mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const file = this.percorso(sessione.presentationId);
    const tmp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(sessione, null, 2)}\n`, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    renameSync(tmp, file);
  }

  /** Cancellazione reale (non un flag): le righe scadute spariscono dal file. */
  private pulisci(sessione: ContinuaSessione, ora: number): { sessione: ContinuaSessione; cambiato: boolean } {
    const limite = ora - sessione.conservazioneGiorni * 24 * 60 * 60 * 1000;
    let cambiato = false;
    const domande = sessione.domande
      .filter((d) => Date.parse(d.creata) >= limite)
      .map((d) => {
        if (d.stato !== 'in-elaborazione' || Date.parse(d.creata) >= ora - ELABORAZIONE_MASSIMA_MS) return d;
        cambiato = true;
        return { ...d, stato: 'errore' as const, erroreTesto: 'risposta interrotta' };
      });
    if (!cambiato && domande.length === sessione.domande.length) return { sessione, cambiato: false };
    return { sessione: { ...sessione, domande }, cambiato: true };
  }

  /** Conservazione su tutte le presentazioni, anche quelle che nessuno apre più. */
  pulisciTutto(ora: number = Date.now()): void {
    if (!existsSync(this.dir)) return;
    for (const nome of readdirSync(this.dir)) {
      // Una scrittura interrotta lascia una copia con dati personali: nessuno la rinominerà più.
      if (nome.endsWith('.tmp') && (statSync(join(this.dir, nome), { throwIfNoEntry: false })?.mtimeMs ?? ora) < ora - ELABORAZIONE_MASSIMA_MS) unlinkSync(join(this.dir, nome));
      const id = nome.slice(0, -'.json'.length);
      // Un file estraneo non deve fermare la conservazione degli altri.
      if (nome.endsWith('.json') && ID_PRESENTAZIONE_RE.test(id)) this.leggi(id, ora);
    }
  }

  /** Lettura: applica la conservazione (scrivendo su disco se qualcosa è scaduto). */
  leggi(presentationId: string, ora: number = Date.now()): ContinuaSessione {
    const grezza = this.caricaGrezza(presentationId);
    const { sessione, cambiato } = this.pulisci(grezza, ora);
    if (cambiato) this.scrivi(sessione);
    return sessione;
  }

  /**
   * Lettura-modifica-scrittura in coda per presentazione: ogni chiamata
   * aspetta che la precedente sulla STESSA presentazione abbia finito di
   * scrivere, così due domande che arrivano insieme non si sovrascrivono a
   * vicenda (lezione: "testo in scrittura cancellato da un aggiornamento").
   * Presentazioni diverse procedono in parallelo, senza aspettarsi.
   */
  async aggiorna(
    presentationId: string,
    fn: (sessione: ContinuaSessione) => ContinuaSessione | Promise<ContinuaSessione>,
  ): Promise<ContinuaSessione> {
    const precedente = this.coda.get(presentationId) ?? Promise.resolve();
    const risultato = precedente.catch(() => undefined).then(async () => {
      const attuale = this.leggi(presentationId);
      const nuova = await fn(attuale);
      this.scrivi(nuova);
      return nuova;
    });
    this.coda.set(presentationId, risultato.catch(() => undefined));
    return risultato;
  }

  // --- Operazioni di amministrazione ---------------------------------------

  abilita(presentationId: string, attiva: boolean): Promise<ContinuaSessione> {
    return this.aggiorna(presentationId, (s) => ({ ...s, abilitata: attiva, chiusa: attiva ? false : s.chiusa }));
  }

  /** Fermata definitiva: chi presenta ha chiuso l'accesso. Si riapre solo con un `abilita(true)` esplicito. */
  chiudi(presentationId: string): Promise<ContinuaSessione> {
    return this.aggiorna(presentationId, (s) => ({ ...s, abilitata: false, chiusa: true }));
  }

  /** Impronta del file al momento dell'approvazione: le risposte automatiche valgono finché il file non cambia. */
  approva(presentationId: string, impronta: string): Promise<ContinuaSessione> {
    return this.aggiorna(presentationId, (s) => ({ ...s, approvazione: { impronta, quando: new Date().toISOString() } }));
  }

  // `async`: così anche la validazione che fallisce PRIMA di arrivare alla coda diventa una promise
  // rifiutata (mai un'eccezione sincrona), coerente con la firma dichiarata e con `assert.rejects`.
  async impostaConservazioneGiorni(presentationId: string, giorni: number): Promise<ContinuaSessione> {
    if (!Number.isInteger(giorni) || giorni < 1 || giorni > 3650) throw new Error('i giorni di conservazione devono essere un intero tra 1 e 3650');
    return this.aggiorna(presentationId, (s) => ({ ...s, conservazioneGiorni: giorni }));
  }

  /** Cancellazione reale di TUTTI i dati di questa presentazione (non solo disabilitazione). */
  elimina(presentationId: string): void {
    const file = this.percorso(presentationId);
    if (existsSync(file)) unlinkSync(file);
    this.coda.delete(presentationId);
  }

  // --- Domande --------------------------------------------------------------

  aggiungiDomanda(presentationId: string, recipientId: string, testo: string): Promise<{ sessione: ContinuaSessione; domanda: ContinuaDomanda }> {
    return this.aggiorna(presentationId, (s) => {
      const domanda: ContinuaDomanda = { id: randomUUID(), recipientId, testo, creata: new Date().toISOString(), stato: 'in-elaborazione' };
      return { ...s, domande: [...s.domande, domanda] };
    }).then((sessione) => ({ sessione, domanda: sessione.domande.at(-1)! }));
  }

  impostaRispostaAutomatica(
    presentationId: string,
    domandaId: string,
    rispostaAutomatica: ContinuaDomanda['rispostaAutomatica'],
    stato: 'risposta-automatica' = 'risposta-automatica',
  ): Promise<ContinuaSessione> {
    return this.aggiorna(presentationId, (s) => ({
      ...s,
      domande: s.domande.map((d) => (d.id === domandaId && d.stato === 'in-elaborazione' ? { ...d, stato, rispostaAutomatica } : d)),
    }));
  }

  impostaErrore(presentationId: string, domandaId: string, erroreTesto: string): Promise<ContinuaSessione> {
    return this.aggiorna(presentationId, (s) => ({
      ...s,
      domande: s.domande.map((d) => (d.id === domandaId && d.stato === 'in-elaborazione' ? { ...d, stato: 'errore', erroreTesto } : d)),
    }));
  }

  /** Il destinatario sceglie di girare la domanda: visibile a chi presenta, mai inviata altrove da sola (vedi hook di `onGirata`). */
  giraAPersona(presentationId: string, domandaId: string, recipientId: string): Promise<ContinuaSessione> {
    return this.aggiorna(presentationId, (s) => ({
      ...s,
      domande: s.domande.map((d) => (d.id === domandaId && d.recipientId === recipientId && !d.girata && !d.rispostaPersona ? { ...d, stato: 'girata', girata: { quando: new Date().toISOString() } } : d)),
    }));
  }

  /** Cancella una domanda ancora in elaborazione (il destinatario ci ha ripensato): sparisce, non resta "in corso" per sempre. */
  annullaDomanda(presentationId: string, domandaId: string, recipientId: string): Promise<ContinuaSessione> {
    return this.aggiorna(presentationId, (s) => ({
      ...s,
      domande: s.domande.filter((d) => !(d.id === domandaId && d.recipientId === recipientId && d.stato === 'in-elaborazione')),
    }));
  }

  rispondiPersona(presentationId: string, domandaId: string, testo: string): Promise<ContinuaSessione> {
    return this.aggiorna(presentationId, (s) => ({
      ...s,
      domande: s.domande.map((d) => (d.id === domandaId ? { ...d, stato: 'risposta-persona', rispostaPersona: { testo, quando: new Date().toISOString() } } : d)),
    }));
  }

  /**
   * Una persona approva il testo (scritto da lei o confermato) per il
   * riuso su domande future simili: MAI il nome di chi ha chiesto, solo il
   * testo. `domandaEsempio` serve solo a chi presenta per ricordare il
   * contesto nel pannello.
   */
  approvaPerRiuso(
    presentationId: string,
    domandaId: string,
    testo: string,
    domandaNormalizzata: string,
    domandaEsempio: string,
    slideCitata?: number,
  ): Promise<ContinuaSessione> {
    return this.aggiorna(presentationId, (s) => {
      const voce: RispostaRiusabileSalvata = {
        id: randomUUID(),
        domandaNormalizzata,
        domandaEsempio,
        testo,
        quando: new Date().toISOString(),
        ...(slideCitata !== undefined ? { slideCitata } : {}),
      };
      return {
        ...s,
        riusabili: [...s.riusabili.filter((r) => r.domandaNormalizzata !== domandaNormalizzata), voce],
        domande: s.domande.map((d) => (d.id === domandaId ? { ...d, approvataPerRiuso: true } : d)),
      };
    });
  }

  eliminaDomanda(presentationId: string, domandaId: string): Promise<ContinuaSessione> {
    return this.aggiorna(presentationId, (s) => ({ ...s, domande: s.domande.filter((d) => d.id !== domandaId) }));
  }

  eliminaRiusabile(presentationId: string, id: string): Promise<ContinuaSessione> {
    return this.aggiorna(presentationId, (s) => ({ ...s, riusabili: s.riusabili.filter((r) => r.id !== id) }));
  }

  /** Cancellazione reale di tutte le domande di un destinatario (non solo nascoste). */
  eliminaDestinatario(presentationId: string, recipientId: string): Promise<ContinuaSessione> {
    return this.aggiorna(presentationId, (s) => ({ ...s, domande: s.domande.filter((d) => d.recipientId !== recipientId) }));
  }

  /** Solo le domande di QUESTO destinatario: isolamento, mai quelle di un altro link. */
  domandeDiDestinatario(presentationId: string, recipientId: string): ContinuaDomanda[] {
    return this.leggi(presentationId).domande.filter((d) => d.recipientId === recipientId);
  }
}

/**
 * Punto di aggancio per un connettore futuro (email, webhook…): chiamato
 * quando una domanda viene girata a una persona. Qui non fa nulla di suo
 * (nessun invio esterno): un connettore si collegherebbe passando questa
 * funzione come `onDomandaGirata` a `creaContinuaApi`/`gestisciDomandaPubblica`
 * (vedi continuaApi.ts e httpServer.ts), senza bisogno di altri cambi.
 */
export type GestoreDomandaGirata = (evento: { presentationId: string; recipientId: string; domandaId: string; testo: string }) => void;
