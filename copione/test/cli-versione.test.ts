// CLI `copione versione <proponi|scrivi|stato>`: prova vera del comando,
// come già fatto per `nuova`/`rigira` in modelli.test.ts. Senza
// DIFFEREN_LIVE_DATA_DIR il modello è il finto deterministico: qui
// conta solo che il comando legga/scriva i file giusti e rispetti la
// conferma esplicita per non sovrascrivere.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const run = promisify(execFile);
const cli = new URL('../src/cli.ts', import.meta.url).pathname;

const DECK = `---
title: "Parco di prova"
---

# Apertura

Benvenuti.

---

# Numeri

Il parco ha 12 varchi e 3 ingressi.

---

# Conclusione

Grazie, scriveteci a info@esempio.test.`;

function cartella() {
  const dir = mkdtempSync(join(tmpdir(), 'cli-versioni-'));
  const file = join(dir, 'parco.hype.md');
  writeFileSync(file, DECK, 'utf8');
  return { dir, file };
}

test('versione proponi --json: proposta coerente, senza modello pubblico/lingua spenti', async (t) => {
  const { dir, file } = cartella();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { stdout } = await run(process.execPath, [cli, 'versione', 'proponi', file, '1', 'cittadini', 'it', '--json']);
  const proposta = JSON.parse(stdout);
  assert.equal(proposta.slide.length, 3);
  assert.ok(proposta.avvisiGenerali.some((a: string) => /[Nn]essun modello/.test(a)));
  assert.equal(proposta.slide[0].esito, 'tenuta');
  assert.equal(proposta.slide.at(-1).esito, 'tenuta');
});

test('versione scrivi: file confinato accanto all\'originale; non sovrascrive senza --conferma; verifica superata', async (t) => {
  const { dir, file } = cartella();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { stdout } = await run(process.execPath, [cli, 'versione', 'scrivi', file, '5', 'cittadini', 'it', '--json']);
  const esito = JSON.parse(stdout);
  assert.ok(esito.ok);
  const percorso = esito.file as string;
  assert.ok(percorso.startsWith(dir));
  const contenuto = readFileSync(percorso, 'utf8');
  assert.match(contenuto, /differen-live:versione/);

  await assert.rejects(run(process.execPath, [cli, 'versione', 'scrivi', file, '5', 'cittadini', 'it']), (e: { code: number; stderr: string }) => e.code === 1 && /conferma/.test(e.stderr));

  const { stdout: stdout2 } = await run(process.execPath, [cli, 'versione', 'scrivi', file, '5', 'cittadini', 'it', '--conferma', '--json']);
  assert.ok(JSON.parse(stdout2).ok);

  await run(process.execPath, [cli, 'verifica', percorso]);
});

test('versione stato: segnala quando l\'originale è cambiato dopo', async (t) => {
  const { dir, file } = cartella();
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  await run(process.execPath, [cli, 'versione', 'scrivi', file, '5', 'cittadini', 'it']);
  // Il nome lo costruisce il codice: lo ricaviamo elencando la cartella.
  const { readdirSync } = await import('node:fs');
  const nomeVersione = readdirSync(dir).find((f) => f !== 'parco.hype.md')!;
  const percorso = join(dir, nomeVersione);

  const { stdout: ok } = await run(process.execPath, [cli, 'versione', 'stato', percorso, file, '--json']);
  assert.equal(JSON.parse(ok).aggiornata, true);

  writeFileSync(file, `${DECK}\n\n---\n\n# Slide nuova\n\nAggiunta dopo.`, 'utf8');
  const { stdout: vecchio } = await run(process.execPath, [cli, 'versione', 'stato', percorso, file, '--json']);
  const stato = JSON.parse(vecchio);
  assert.equal(stato.aggiornata, false);
  assert.match(stato.motivo, /cambiato/);
});
