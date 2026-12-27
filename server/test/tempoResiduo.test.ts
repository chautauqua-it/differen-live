// «Mi restano N minuti»: percorso più corto calcolato dal codice, senza
// modello, con conferma/annullamento esplicito. Il pubblico non lo vede
// mai (non esiste nel tipo ViewerSnapshot); una proposta non confermata
// non deve sopravvivere a un cambio di slide (altrimenti si applicherebbe
// in ritardo sulla slide sbagliata — difetto noto di una funzione simile).

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { LiveSession, applyLiveCommand } from '../src/live.ts';
import type { LlmProvider } from '../../copione/src/provider.ts';
import type { ParsedSlide } from '../src/presentationContent.ts';

function slideCon(testo: string, titolo: string): string {
  return testo.length > 0 ? `${titolo}: ${testo}` : titolo;
}

/** Sei slide: apertura, quattro di corpo (testo lungo = secondi alti), chiusura. */
function slides(): ParsedSlide[] {
  const lungo = 'Parola '.repeat(80).trim(); // ~80 parole, qualche decina di secondi
  return [
    { index: 0, title: 'Apertura', text: 'Benvenuti.', notes: [] },
    { index: 1, title: 'Corpo uno', text: lungo, notes: [] },
    { index: 2, title: 'Corpo due', text: lungo, notes: [] },
    { index: 3, title: 'Corpo tre', text: lungo, notes: [] },
    { index: 4, title: 'Corpo quattro', text: lungo, notes: [] },
    { index: 5, title: 'Chiusura', text: 'Grazie.', notes: [] },
  ].map((s, i) => ({ ...s, text: slideCon(s.text, '') || s.text, index: i }));
}

function sessione(): LiveSession {
  return new LiveSession({ presentationId: 'tempo-residuo-1', slides: slides(), regiaToken: 'tok' });
}

test('proponi: slide intermedie saltate, la chiusura resta sempre; il pubblico non lo vede mai', () => {
  const s = sessione();
  applyLiveCommand(s, { azione: 'vai-a-slide', numero: 2 }); // sulla prima slide di corpo
  const esito = applyLiveCommand(s, { azione: 'tempo-proponi', minuti: 0.2 }); // pochissimo tempo
  assert.equal(esito.ok, true);
  const snap = s.presenterSnapshot();
  assert.ok(snap.percorsoResiduo);
  assert.equal(snap.percorsoResiduo!.confermato, false);
  assert.ok(snap.percorsoResiduo!.daSaltare.length > 0, 'con pochissimo tempo qualcosa si salta');
  assert.ok(snap.percorsoResiduo!.daSaltare.every((d) => d.numero !== 6), 'la chiusura (slide 6) non è mai fra quelle saltate');
  // Il pubblico non ha proprio il campo: nessun avviso può trapelare.
  assert.ok(!('percorsoResiduo' in s.viewerSnapshot()));
});

test('conferma: le slide saltate diventano irraggiungibili con Avanti, poi si torna indietro con Annulla', () => {
  const s = sessione();
  applyLiveCommand(s, { azione: 'vai-a-slide', numero: 2 });
  applyLiveCommand(s, { azione: 'tempo-proponi', minuti: 0.2 });
  const saltate = s.presenterSnapshot().percorsoResiduo!.daSaltare.map((d) => d.numero);
  assert.ok(saltate.length > 0);
  applyLiveCommand(s, { azione: 'tempo-conferma' });
  assert.equal(s.presenterSnapshot().percorsoResiduo!.confermato, true);

  // Avanti più volte: non ci si ferma mai su una slide saltata.
  for (let i = 0; i < 5; i += 1) {
    applyLiveCommand(s, { azione: 'avanti' });
    assert.ok(!saltate.includes(s.viewerSnapshot().currentIndex + 1), `non ci si ferma sulla slide ${s.viewerSnapshot().currentIndex + 1}`);
  }
  assert.equal(s.viewerSnapshot().currentIndex + 1, 6, 'si arriva comunque alla chiusura');

  applyLiveCommand(s, { azione: 'tempo-annulla' });
  assert.equal(s.presenterSnapshot().percorsoResiduo, null);
  applyLiveCommand(s, { azione: 'vai-a-slide', numero: 2 });
  for (const n of saltate) {
    applyLiveCommand(s, { azione: 'avanti' });
  }
  // Dopo l'annullamento il percorso completo torna raggiungibile slide per slide.
  applyLiveCommand(s, { azione: 'vai-a-slide', numero: saltate[0] });
  assert.equal(s.viewerSnapshot().currentIndex + 1, saltate[0], 'una slide prima saltata si raggiunge di nuovo direttamente');
});

test('difetto evitato: una proposta non confermata non si applica in ritardo dopo un cambio di slide', () => {
  const s = sessione();
  applyLiveCommand(s, { azione: 'vai-a-slide', numero: 2 });
  applyLiveCommand(s, { azione: 'tempo-proponi', minuti: 0.2 });
  assert.ok(s.presenterSnapshot().percorsoResiduo);
  // Il relatore cambia slide SENZA confermare: la proposta decade, non resta "in sospeso".
  applyLiveCommand(s, { azione: 'avanti' });
  assert.equal(s.presenterSnapshot().percorsoResiduo, null, 'la proposta non confermata sparisce, non si applica da sola dopo');
  const conferma = applyLiveCommand(s, { azione: 'tempo-conferma' });
  assert.equal(conferma.ok, false, 'non c\'è più nulla da confermare: niente applicazione tardiva');
});

test('tempo impossibile: anche la sola chiusura non ci sta, segnalato ma non si rompe nulla', () => {
  const s = sessione();
  applyLiveCommand(s, { azione: 'vai-a-slide', numero: 2 });
  const esito = applyLiveCommand(s, { azione: 'tempo-proponi', minuti: 0.001 });
  assert.equal(esito.ok, true);
  assert.equal(s.presenterSnapshot().percorsoResiduo!.raggiungibile, false);
});

test('sull\'ultima slide non c\'è nulla da saltare: proposta vuota e raggiungibile', () => {
  const s = sessione();
  applyLiveCommand(s, { azione: 'vai-a-slide', numero: 6 });
  applyLiveCommand(s, { azione: 'tempo-proponi', minuti: 1 });
  const p = s.presenterSnapshot().percorsoResiduo!;
  assert.deepEqual(p.daSaltare, []);
  assert.equal(p.raggiungibile, true);
});

test('minuti non validi: errore chiaro, nessuna proposta creata', () => {
  const s = sessione();
  const esito = applyLiveCommand(s, { azione: 'tempo-proponi', minuti: -1 });
  assert.equal(esito.ok, false);
  assert.equal(s.presenterSnapshot().percorsoResiduo, null);
});

test('ricalcolo con un percorso già attivo: annullare l\'anteprima lo lascia, annullare ancora riapre tutto', () => {
  const s = sessione();
  const tempo = () => s.presenterSnapshot().percorsoResiduo;
  applyLiveCommand(s, { azione: 'vai-a-slide', numero: 2 });
  applyLiveCommand(s, { azione: 'tempo-proponi', minuti: 0.2 });
  applyLiveCommand(s, { azione: 'tempo-conferma' });
  const prima = tempo()!.daSaltare;
  applyLiveCommand(s, { azione: 'tempo-proponi', minuti: 60 });
  assert.deepEqual(tempo()!.daSaltare, [], 'le slide già saltate rientrano nel calcolo');
  applyLiveCommand(s, { azione: 'avanti' });
  assert.equal(tempo()!.confermato, true, 'cambiare slide scarta l\'anteprima, non il percorso attivo');
  assert.deepEqual(tempo()!.daSaltare, prima);
  applyLiveCommand(s, { azione: 'vai-a-slide', numero: 2 });
  assert.ok(applyLiveCommand(s, { azione: 'tempo-annulla' }).ok);
  assert.equal(tempo(), null);
  applyLiveCommand(s, { azione: 'avanti' });
  assert.equal(s.viewerSnapshot().currentIndex, 2, 'il percorso completo è tornato');
});

test('slide nata da una domanda dopo la conferma: si saltano e si riaprono le slide giuste', async () => {
  const provider: LlmProvider = {
    name: 'finto',
    generate: async (o) => JSON.stringify(o.system.startsWith("Sei l'Autore") ? { esito: 'assente', titolo: '', testo: '', fonti: [], note: 'Nel materiale non c\'è.' } : { ok: true, problemi: [] }),
  };
  const s = new LiveSession({ presentationId: 'tempo-2', slides: slides(), regiaToken: 'tok', domandaProvider: provider });
  const tempo = () => s.presenterSnapshot().percorsoResiduo;
  applyLiveCommand(s, { azione: 'vai-a-slide', numero: 2 });
  applyLiveCommand(s, { azione: 'tempo-proponi', minuti: 0.2 });
  applyLiveCommand(s, { azione: 'tempo-conferma' });
  const titoli = tempo()!.daSaltare.map((d) => d.titolo);
  applyLiveCommand(s, { azione: 'domanda-aggiungi', domanda: 'Quanto costa?' });
  applyLiveCommand(s, { azione: 'slide-prepara', id: s.presenterSnapshot().domande.elenco[0].id });
  for (let i = 0; i < 200 && s.presenterSnapshot().domande.proposta?.stato !== 'pronta'; i += 1) await new Promise((r) => setTimeout(r, 5));
  assert.ok(applyLiveCommand(s, { azione: 'slide-mostra', id: s.presenterSnapshot().domande.proposta!.id }).ok);
  assert.deepEqual(tempo()!.daSaltare.map((d) => [d.numero, d.titolo]), titoli.map((t, i) => [i + 4, t]), 'numeri aggiornati');
  applyLiveCommand(s, { azione: 'tempo-annulla' });
  applyLiveCommand(s, { azione: 'torna-al-filo' });
  applyLiveCommand(s, { azione: 'avanti' });
  assert.equal(s.presenterSnapshot().slide.title, 'Corpo due');
});
