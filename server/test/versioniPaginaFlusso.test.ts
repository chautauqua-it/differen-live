// Difetto trovato con un browser vero il 27/12/2026: il pannello si
// apriva subito dopo l'accesso, ma senza rileggere lo stato non si aveva
// mai il codice anti-CSRF della sessione, quindi OGNI azione successiva
// (proponi, escludi, approva) falliva con «la pagina è scaduta: ricaricala
// e riprova», anche a sessione appena aperta. Controllo statico: dopo
// l'accesso, prima di mostrare il pannello, c'è sempre una richiesta allo
// stato (come fa modelli.js).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('versioniPagina.js: dopo l’accesso si rilegge lo stato prima di mostrare il pannello (altrimenti niente csrf)', () => {
  const js = readFileSync(new URL('../src/versioniPagina.js', import.meta.url), 'utf8');
  const blocco = js.match(/\$\('accesso'\)\.addEventListener\('submit',\s*function[\s\S]*?\n\s*\}\);/)?.[0];
  assert.ok(blocco, 'non trovo il gestore di submit di #accesso');
  const posAccesso = blocco!.indexOf("chiama('POST', 'accesso'");
  const posStato = blocco!.indexOf("/stato'");
  const posMostra = blocco!.indexOf('mostraPannello()');
  assert.ok(posAccesso >= 0 && posStato >= 0 && posMostra >= 0, 'manca accesso, stato o mostraPannello nel gestore');
  assert.ok(posAccesso < posStato && posStato < posMostra, 'lo stato (e quindi il csrf) va letto fra l’accesso e la comparsa del pannello');
});
