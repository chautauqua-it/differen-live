// Difetto evitato: un compito nuovo in COMPITI (archivio.ts) senza la
// riga corrispondente in modelli.html farebbe crashare TUTTO il pannello
// Impostazioni › Modelli al primo caricamento (modelli.js fa
// `riempi($('s-' + chiave), ...)`, e `select.textContent = ''` su `null`
// lancia). Qui si controlla staticamente che ogni compito abbia il suo
// <select>, senza bisogno di un DOM vero.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { COMPITI } from '../../copione/src/modelli/archivio.ts';

test('modelli.html ha un <select id="s-<compito>"> per ogni voce di COMPITI', () => {
  const html = readFileSync(new URL('../src/pannello/modelli.html', import.meta.url), 'utf8');
  for (const compito of COMPITI) {
    assert.match(html, new RegExp(`id="s-${compito}"`), `manca <select id="s-${compito}"> in modelli.html: il pannello crasherebbe`);
  }
});

test('modelli.js ha un\'etichetta in COMPITI per ogni voce dell\'archivio', () => {
  const js = readFileSync(new URL('../src/pannello/modelli.js', import.meta.url), 'utf8');
  for (const compito of COMPITI) {
    assert.match(js, new RegExp(`'${compito}':|${compito}:`), `manca l'etichetta di "${compito}" in modelli.js`);
  }
});
