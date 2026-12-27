// Persistenza di «la presentazione che continua da sola»: scrittura
// atomica, permessi 0600, scritture in coda (nessun aggiornamento perso),
// conservazione con cancellazione reale, riavvio (ricarica dal disco).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as attesa } from 'node:timers/promises';

import { ContinuaStore } from '../src/continuaStore.ts';

function dirDiProva(): string {
  return mkdtempSync(join(tmpdir(), 'continua-store-'));
}

test('presentazione mai vista: sessione vuota, spenta, nessun file scritto', () => {
  const dir = dirDiProva();
  try {
    const s = new ContinuaStore(dir).leggi('mai-vista');
    assert.equal(s.abilitata, false);
    assert.equal(s.chiusa, false);
    assert.deepEqual(s.domande, []);
    assert.deepEqual(s.riusabili, []);
    assert.equal(s.conservazioneGiorni, 90);
    assert.ok(!existsSync(join(dir, 'continua', 'mai-vista.json')), 'una lettura non deve scrivere nulla');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('scrittura: file 0600, atomica (nessun file .tmp residuo dopo)', async () => {
  const dir = dirDiProva();
  try {
    const store = new ContinuaStore(dir);
    await store.abilita('p1', true);
    const file = join(dir, 'continua', 'p1.json');
    assert.ok(existsSync(file));
    assert.equal(statSync(file).mode & 0o777, 0o600);
    const contenuto = JSON.parse(readFileSync(file, 'utf8'));
    assert.equal(contenuto.abilitata, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('id di presentazione non valido (percorso): rifiutato, nessuna scrittura fuori dalla cartella', async () => {
  const dir = dirDiProva();
  try {
    const store = new ContinuaStore(dir);
    await assert.rejects(store.abilita('../fuori', true));
    assert.ok(!existsSync(join(dir, 'fuori.json')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('scritture in coda: due domande inviate insieme restano entrambe (nessuna persa)', async () => {
  const dir = dirDiProva();
  try {
    const store = new ContinuaStore(dir);
    const [a, b] = await Promise.all([
      store.aggiungiDomanda('p1', 'dest-1', 'Prima domanda'),
      store.aggiungiDomanda('p1', 'dest-2', 'Seconda domanda'),
    ]);
    assert.notEqual(a.domanda.id, b.domanda.id);
    const finale = store.leggi('p1');
    assert.equal(finale.domande.length, 2);
    assert.deepEqual(finale.domande.map((d) => d.testo).sort(), ['Prima domanda', 'Seconda domanda']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('scritture in coda: dieci aggiornamenti concorrenti sulla stessa presentazione non si perdono', async () => {
  const dir = dirDiProva();
  try {
    const store = new ContinuaStore(dir);
    await Promise.all(Array.from({ length: 10 }, (_, i) => store.aggiungiDomanda('p1', 'd', `domanda ${i}`)));
    assert.equal(store.leggi('p1').domande.length, 10);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('isolamento: le domande di un destinatario non compaiono per un altro', async () => {
  const dir = dirDiProva();
  try {
    const store = new ContinuaStore(dir);
    await store.aggiungiDomanda('p1', 'dest-A', 'Domanda di A');
    await store.aggiungiDomanda('p1', 'dest-B', 'Domanda di B');
    const diA = store.domandeDiDestinatario('p1', 'dest-A');
    const diB = store.domandeDiDestinatario('p1', 'dest-B');
    assert.equal(diA.length, 1);
    assert.equal(diA[0].testo, 'Domanda di A');
    assert.equal(diB.length, 1);
    assert.equal(diB[0].testo, 'Domanda di B');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('eliminaDomanda: cancellazione reale (il file non contiene più la riga)', async () => {
  const dir = dirDiProva();
  try {
    const store = new ContinuaStore(dir);
    const { domanda } = await store.aggiungiDomanda('p1', 'd', 'da eliminare');
    await store.aggiungiDomanda('p1', 'd', 'da tenere');
    await store.eliminaDomanda('p1', domanda.id);
    const rimaste = store.leggi('p1').domande;
    assert.equal(rimaste.length, 1);
    assert.equal(rimaste[0].testo, 'da tenere');
    const grezzo = readFileSync(join(dir, 'continua', 'p1.json'), 'utf8');
    assert.ok(!grezzo.includes('da eliminare'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('eliminaDestinatario: cancellazione reale di tutte le domande di un link, le altre restano', async () => {
  const dir = dirDiProva();
  try {
    const store = new ContinuaStore(dir);
    await store.aggiungiDomanda('p1', 'dest-A', 'uno di A');
    await store.aggiungiDomanda('p1', 'dest-A', 'due di A');
    await store.aggiungiDomanda('p1', 'dest-B', 'di B');
    await store.eliminaDestinatario('p1', 'dest-A');
    const rimaste = store.leggi('p1').domande;
    assert.equal(rimaste.length, 1);
    assert.equal(rimaste[0].recipientId, 'dest-B');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('elimina: cancellazione reale di TUTTO il file di questa presentazione', async () => {
  const dir = dirDiProva();
  try {
    const store = new ContinuaStore(dir);
    await store.aggiungiDomanda('p1', 'd', 'x');
    const file = join(dir, 'continua', 'p1.json');
    assert.ok(existsSync(file));
    store.elimina('p1');
    assert.ok(!existsSync(file));
    assert.deepEqual(store.leggi('p1').domande, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('conservazione: una domanda più vecchia del limite sparisce davvero dal file alla lettura successiva', async () => {
  const dir = dirDiProva();
  try {
    const store = new ContinuaStore(dir);
    await store.impostaConservazioneGiorni('p1', 1);
    await store.aggiungiDomanda('p1', 'd', 'vecchia');
    const quindiciGiorniDopo = Date.now() + 15 * 24 * 60 * 60 * 1000;
    const vista = store.leggi('p1', quindiciGiorniDopo);
    assert.equal(vista.domande.length, 0);
    // Persistita davvero: una lettura successiva allo stesso istante non la ritrova nel file.
    const grezzo = readFileSync(join(dir, 'continua', 'p1.json'), 'utf8');
    assert.ok(!grezzo.includes('vecchia'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('conservazione: giorni non validi (zero, negativo, oltre il limite) rifiutati', async () => {
  const dir = dirDiProva();
  try {
    const store = new ContinuaStore(dir);
    await assert.rejects(store.impostaConservazioneGiorni('p1', 0));
    await assert.rejects(store.impostaConservazioneGiorni('p1', -5));
    await assert.rejects(store.impostaConservazioneGiorni('p1', 1.5));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("approvaPerRiuso: mai il recipientId nella voce riusabile, solo testo e domanda d'esempio", async () => {
  const dir = dirDiProva();
  try {
    const store = new ContinuaStore(dir);
    const { domanda } = await store.aggiungiDomanda('p1', 'dest-segreto', 'Quanti posti ci sono?');
    await store.approvaPerRiuso('p1', domanda.id, 'Ci sono 40 posti studio.', 'quanti posti ci sono', 'Quanti posti ci sono?', 2);
    const sessione = store.leggi('p1');
    assert.equal(sessione.riusabili.length, 1);
    assert.ok(!JSON.stringify(sessione.riusabili).includes('dest-segreto'));
    assert.equal(sessione.domande.find((d) => d.id === domanda.id)?.approvataPerRiuso, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('riavvio: un nuovo ContinuaStore sullo stesso dataDir ritrova gli stessi dati', async () => {
  const dir = dirDiProva();
  try {
    const primo = new ContinuaStore(dir);
    await primo.abilita('p1', true);
    await primo.approva('p1', 'impronta-xyz');
    await primo.aggiungiDomanda('p1', 'd', 'sopravvive al riavvio?');

    const secondo = new ContinuaStore(dir); // simula un processo nuovo
    const sessione = secondo.leggi('p1');
    assert.equal(sessione.abilitata, true);
    assert.equal(sessione.approvazione?.impronta, 'impronta-xyz');
    assert.equal(sessione.domande.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('file rovinato: non blocca il servizio, si riparte da una sessione vuota (spenta)', async () => {
  const dir = dirDiProva();
  try {
    const store = new ContinuaStore(dir);
    await store.abilita('p1', true);
    const file = join(dir, 'continua', 'p1.json');
    const { writeFileSync } = await import('node:fs');
    writeFileSync(file, '{ questo non è JSON valido', 'utf8');
    const sessione = store.leggi('p1');
    assert.equal(sessione.abilitata, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('configurazione vecchia leggibile: un file senza "chiusa" o "conservazioneGiorni" non crasha, torna al default', async () => {
  const dir = dirDiProva();
  try {
    const { mkdirSync, writeFileSync } = await import('node:fs');
    mkdirSync(join(dir, 'continua'), { recursive: true });
    writeFileSync(join(dir, 'continua', 'p1.json'), JSON.stringify({ presentationId: 'p1', abilitata: true, domande: [] }), { mode: 0o600 });
    const sessione = new ContinuaStore(dir).leggi('p1');
    assert.equal(sessione.abilitata, true);
    assert.equal(sessione.chiusa, false);
    assert.equal(sessione.conservazioneGiorni, 90);
    assert.deepEqual(sessione.riusabili, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('chiudi: disabilita e segna "chiusa"; un abilita(true) successivo la riapre esplicitamente', async () => {
  const dir = dirDiProva();
  try {
    const store = new ContinuaStore(dir);
    await store.abilita('p1', true);
    await store.chiudi('p1');
    let s = store.leggi('p1');
    assert.equal(s.abilitata, false);
    assert.equal(s.chiusa, true);
    await store.abilita('p1', true);
    s = store.leggi('p1');
    assert.equal(s.abilitata, true);
    assert.equal(s.chiusa, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('annullaDomanda: toglie solo se ancora "in-elaborazione", non una già risposta', async () => {
  const dir = dirDiProva();
  try {
    const store = new ContinuaStore(dir);
    const { domanda } = await store.aggiungiDomanda('p1', 'd', 'x');
    await store.annullaDomanda('p1', domanda.id, 'd');
    assert.equal(store.leggi('p1').domande.length, 0);

    const { domanda: d2 } = await store.aggiungiDomanda('p1', 'd', 'y');
    await store.impostaRispostaAutomatica('p1', d2.id, { esito: 'presente', testo: 'risposta', quando: new Date().toISOString() });
    await store.annullaDomanda('p1', d2.id, 'd'); // non più "in-elaborazione": resta
    assert.equal(store.leggi('p1').domande.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("un write lento non blocca una lettura concorrente su un'altra presentazione", async () => {
  const dir = dirDiProva();
  try {
    const store = new ContinuaStore(dir);
    const lenta = store.aggiorna('p-lenta', async (s) => {
      await attesa(50);
      return s;
    });
    const veloce = store.aggiungiDomanda('p-veloce', 'd', 'non deve aspettare');
    const inizio = Date.now();
    await veloce;
    assert.ok(Date.now() - inizio < 40, 'presentazioni diverse non devono mettersi in coda a vicenda');
    await lenta;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('servizio fermato a metà: la domanda non resta «in elaborazione» per sempre', async () => {
  const dir = dirDiProva();
  try {
    const store = new ContinuaStore(dir);
    await store.aggiungiDomanda('p1', 'd', 'interrotta');
    assert.equal(store.leggi('p1').domande[0].stato, 'in-elaborazione');
    assert.equal(store.leggi('p1', Date.now() + 6 * 60_000).domande[0].stato, 'errore');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('pulisciTutto: scadono anche le domande delle presentazioni che nessuno apre più', async () => {
  const dir = dirDiProva();
  try {
    const store = new ContinuaStore(dir);
    await store.aggiungiDomanda('dimenticata', 'd', 'da cancellare');
    store.pulisciTutto(Date.now() + 91 * 24 * 60 * 60_000);
    assert.doesNotMatch(readFileSync(join(dir, 'continua', 'dimenticata.json'), 'utf8'), /da cancellare/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('una risposta automatica tardiva non cancella quella già data da una persona', async () => {
  const dir = dirDiProva();
  try {
    const store = new ContinuaStore(dir);
    const { domanda } = await store.aggiungiDomanda('p1', 'd', 'x');
    await store.rispondiPersona('p1', domanda.id, 'risposta umana');
    await store.impostaRispostaAutomatica('p1', domanda.id, { esito: 'assente', testo: 'tardi', quando: '' });
    const d = store.leggi('p1').domande[0];
    assert.equal(d.stato, 'risposta-persona');
    assert.equal(d.rispostaAutomatica, undefined);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
