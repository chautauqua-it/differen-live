// Test della logica Live (indipendente dal trasporto): cambio slide,
// note riservate alla regia, voto doppio rifiutato, risultati aggregati.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  LiveSession,
  LiveRegistry,
  TooManySessionsError,
  applyLiveCommand,
  generateRegiaToken,
  generateVoterId,
} from '../src/live.ts';
import type { ParsedSlide } from '../src/presentationContent.ts';

function slides(): ParsedSlide[] {
  return [
    { index: 0, title: 'Prima', text: 'Testo uno', notes: ['Nota riservata uno'] },
    { index: 1, title: 'Seconda', text: 'Testo due', notes: ['Nota riservata due'] },
    { index: 2, title: 'Terza', text: 'Testo tre', notes: [] },
  ];
}

function freshSession(): LiveSession {
  return new LiveSession({ presentationId: 'pres-live-1', slides: slides(), regiaToken: 'token-regia-test' });
}

test('regia cambia slide: la sessione aggiorna lo stato e notifica il cambiamento', () => {
  const session = freshSession();
  let changeCount = 0;
  session.on('change', () => {
    changeCount += 1;
  });

  assert.equal(session.viewerSnapshot().currentIndex, 0);

  applyLiveCommand(session, { azione: 'avanti' });
  assert.equal(session.viewerSnapshot().currentIndex, 1);
  assert.equal(session.viewerSnapshot().slide.title, 'Seconda');

  applyLiveCommand(session, { azione: 'vai-a-slide', numero: 3 });
  assert.equal(session.viewerSnapshot().currentIndex, 2);

  applyLiveCommand(session, { azione: 'indietro' });
  assert.equal(session.viewerSnapshot().currentIndex, 1);

  assert.equal(changeCount, 3, 'ogni comando deve emettere un evento di cambiamento (spettatori notificati)');
});

test('i comandi restano dentro i limiti (clamp), nessun errore oltre i bordi', () => {
  const session = freshSession();
  applyLiveCommand(session, { azione: 'indietro' }); // già a 0
  assert.equal(session.viewerSnapshot().currentIndex, 0);

  applyLiveCommand(session, { azione: 'vai-a-slide', numero: 99 });
  assert.equal(session.viewerSnapshot().currentIndex, 2, 'clamp all\'ultima slide');
});

test('la vista spettatore non contiene mai le note del relatore', () => {
  const session = freshSession();
  const viewer = session.viewerSnapshot();
  assert.ok(!('notes' in viewer), 'ViewerSnapshot non ha il campo notes');
});

test('la vista regia contiene note, slide successiva e tempo trascorso', () => {
  const now0 = new Date('2026-12-26T10:00:00.000Z');
  const session = new LiveSession({
    presentationId: 'pres-live-2',
    slides: slides(),
    regiaToken: 'tok',
    now: now0,
  });

  const laterBy5s = new Date(now0.getTime() + 5000);
  const presenter = session.presenterSnapshot(laterBy5s);

  assert.deepEqual(presenter.notes, ['Nota riservata uno']);
  assert.equal(presenter.next?.title, 'Seconda');
  assert.equal(presenter.elapsedSeconds, 5);

  applyLiveCommand(session, { azione: 'avanti' });
  const presenter2 = session.presenterSnapshot(laterBy5s);
  assert.deepEqual(presenter2.notes, ['Nota riservata due']);
  assert.equal(presenter2.next?.title, 'Terza');
});

test('la vista regia sull\'ultima slide ha next = null', () => {
  const session = freshSession();
  applyLiveCommand(session, { azione: 'vai-a-slide', numero: 3 });
  const presenter = session.presenterSnapshot();
  assert.equal(presenter.next, null);
});

test('sondaggio: voto doppio per la stessa persona è rifiutato', () => {
  const session = freshSession();
  session.openPoll('Vi piace?', ['Sì', 'No']);

  const voter = generateVoterId();
  assert.equal(session.vote(voter, 0), 'ok');
  assert.equal(session.vote(voter, 1), 'already-voted', 'la stessa persona non può votare due volte');

  const poll = session.viewerSnapshot().poll;
  assert.equal(poll?.votes[0], 1);
  assert.equal(poll?.votes[1], 0);
  assert.equal(poll?.totalVotes, 1);
});

test('sondaggio: risultati aggregati corretti con più votanti', () => {
  const session = freshSession();
  session.openPoll('Quale preferite?', ['A', 'B', 'C']);

  assert.equal(session.vote('v1', 0), 'ok');
  assert.equal(session.vote('v2', 0), 'ok');
  assert.equal(session.vote('v3', 1), 'ok');
  assert.equal(session.vote('v4', 2), 'ok');
  assert.equal(session.vote('v5', 2), 'ok');
  assert.equal(session.vote('v6', 2), 'ok');

  const poll = session.viewerSnapshot().poll;
  assert.deepEqual(poll?.votes, [2, 1, 3]);
  assert.equal(poll?.totalVotes, 6);
  assert.equal(poll?.open, true);

  session.closePoll();
  assert.equal(session.viewerSnapshot().poll?.open, false);
  // i risultati restano dopo la chiusura
  assert.deepEqual(session.viewerSnapshot().poll?.votes, [2, 1, 3]);
});

test('sondaggio: voto rifiutato se nessun sondaggio è aperto o l\'opzione non esiste', () => {
  const session = freshSession();
  assert.equal(session.vote('v1', 0), 'no-open-poll');

  session.openPoll('D?', ['X', 'Y']);
  assert.equal(session.vote('v1', 5), 'invalid-option');
  assert.equal(session.vote('v1', -1), 'invalid-option');

  session.closePoll();
  assert.equal(session.vote('v2', 0), 'no-open-poll', 'dopo la chiusura non si può più votare');
});

test('applyLiveCommand: comandi non validi restituiscono ok:false senza toccare lo stato', () => {
  const session = freshSession();
  const before = session.viewerSnapshot().currentIndex;

  const r1 = applyLiveCommand(session, { azione: 'vai-a-slide' });
  assert.equal(r1.ok, false);

  const r2 = applyLiveCommand(session, { azione: 'apri-sondaggio', domanda: 'Solo una opzione?', opzioni: ['unica'] });
  assert.equal(r2.ok, false);

  assert.equal(session.viewerSnapshot().currentIndex, before);
});

test('LiveRegistry: crea, trova e rimuove sessioni per presentationId', () => {
  const registry = new LiveRegistry();
  assert.equal(registry.get('p1'), undefined);

  const session = registry.create({ presentationId: 'p1', slides: slides(), regiaToken: generateRegiaToken() });
  assert.equal(registry.get('p1'), session);

  registry.delete('p1');
  assert.equal(registry.get('p1'), undefined);
});

test('isRegiaToken: distingue il token corretto da uno sbagliato o assente', () => {
  const session = freshSession();
  assert.equal(session.isRegiaToken('token-regia-test'), true);
  assert.equal(session.isRegiaToken('altro-token'), false);
  assert.equal(session.isRegiaToken(undefined), false);
  assert.equal(session.isRegiaToken(''), false);
});

// --- Esposizione pubblica: scadenza/revoca token, limiti di dimensione ---

test('isRegiaToken: il token scade dopo il TTL configurato (default 8 ore)', () => {
  const start = new Date('2026-12-26T10:00:00.000Z');
  const session = new LiveSession({
    presentationId: 'p-ttl',
    slides: slides(),
    regiaToken: 'tok',
    now: start,
    regiaTokenTtlMs: 1000,
  });
  assert.equal(session.isRegiaToken('tok', new Date(start.getTime() + 999)), true, 'ancora valido appena prima della scadenza');
  assert.equal(session.isRegiaToken('tok', new Date(start.getTime() + 1001)), false, 'scaduto dopo il TTL');
  assert.equal(session.regiaTokenExpiresAt.getTime(), start.getTime() + 1000);
});

test('isRegiaToken: il TTL di default è 8 ore', () => {
  const start = new Date('2026-12-26T10:00:00.000Z');
  const session = new LiveSession({ presentationId: 'p-ttl-default', slides: slides(), regiaToken: 'tok', now: start });
  const ottoOreDopo = new Date(start.getTime() + 8 * 60 * 60 * 1000);
  assert.equal(session.isRegiaToken('tok', new Date(ottoOreDopo.getTime() - 1)), true);
  assert.equal(session.isRegiaToken('tok', new Date(ottoOreDopo.getTime() + 1)), false);
});

test('revokeRegiaToken: invalida il token immediatamente, prima della scadenza naturale', () => {
  const session = freshSession();
  assert.equal(session.isRegiaToken('token-regia-test'), true);
  session.revokeRegiaToken();
  assert.equal(session.isRegiaToken('token-regia-test'), false, 'un token revocato non deve più funzionare, anche se non scaduto');
});

test('openPoll: rifiuta sondaggi fuori dai limiti di dimensione (anti-abuso)', () => {
  const session = freshSession();
  assert.equal(session.openPoll('D?', ['solo-una']).ok, false, 'meno di 2 opzioni');
  const troppeOpzioni = Array.from({ length: 11 }, (_, i) => `opzione-${i}`);
  assert.equal(session.openPoll('D?', troppeOpzioni).ok, false, 'più di 10 opzioni');
  assert.equal(session.openPoll('D'.repeat(301), ['a', 'b']).ok, false, 'domanda troppo lunga');
  assert.equal(session.openPoll('D?', ['a'.repeat(121), 'b']).ok, false, 'opzione troppo lunga');
  assert.equal(session.openPoll('D?', ['a', 'b']).ok, true, 'entro i limiti: accettato');
});

test('applyLiveCommand: un sondaggio fuori dai limiti risponde ok:false con un messaggio chiaro, senza eccezioni', () => {
  const session = freshSession();
  const troppeOpzioni = Array.from({ length: 11 }, (_, i) => `opzione-${i}`);
  const result = applyLiveCommand(session, { azione: 'apri-sondaggio', domanda: 'D?', opzioni: troppeOpzioni });
  assert.equal(result.ok, false);
  assert.match((result as { message: string }).message, /massimo/);
});

test('vote: rifiuta nuovi voti oltre il limite massimo di votanti per sondaggio (tetto anti-abuso)', () => {
  const session = new LiveSession({
    presentationId: 'p-cap-voti',
    slides: slides(),
    regiaToken: 'tok',
    maxVotersPerPoll: 2,
  });
  session.openPoll('D?', ['a', 'b']);
  assert.equal(session.vote('v1', 0), 'ok');
  assert.equal(session.vote('v2', 0), 'ok');
  assert.equal(session.vote('v3', 0), 'poll-full', 'terzo votante oltre il tetto di 2: rifiutato');
});

test('LiveRegistry: rifiuta nuove sessioni oltre il limite massimo, ma ricreare una sessione esistente resta permesso', () => {
  const registry = new LiveRegistry(2);
  registry.create({ presentationId: 'a', slides: slides(), regiaToken: 't1' });
  registry.create({ presentationId: 'b', slides: slides(), regiaToken: 't2' });
  assert.throws(
    () => registry.create({ presentationId: 'c', slides: slides(), regiaToken: 't3' }),
    TooManySessionsError,
  );
  // Ricreare una sessione ESISTENTE (stesso id) deve restare possibile anche al limite.
  assert.doesNotThrow(() => registry.create({ presentationId: 'a', slides: slides(), regiaToken: 't1-nuovo' }));
});
