// La configurazione d'esempio di nginx deve stare al passo con le rotte: un
// flusso dimenticato arriverebbe a singhiozzo, un link nel registro resterebbe leggibile.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const leggi = (nome: string) => readFileSync(new URL(`../../deploy/${nome}`, import.meta.url), 'utf8');

test('nginx: ogni flusso di eventi passa senza accumulo', () => {
  const blocco = /location ~ (\^\S*eventi\S*) \{([^}]*)\}/.exec(leggi('nginx-live.example.org.conf'));
  assert.ok(blocco);
  assert.match(blocco[2], /proxy_buffering off;/);
  const rotta = new RegExp(blocco[1]);
  const flussi = ['/live/x/eventi', '/live/x/regia', '/live/x/specchio/eventi', '/prova/x/eventi', '/schermo/eventi', '/lenti/eventi', '/lenti/api/v1/eventi', `/lenti/${'a'.repeat(43)}/eventi`];
  for (const flusso of flussi) assert.ok(rotta.test(flusso), flusso);
  for (const altro of ['/lenti', '/lenti/comando', '/lenti/api/v1/codice', '/live/x/comando']) assert.ok(!rotta.test(altro), altro);
});

test('nginx: gli appunti più lunghi che il servizio accetta passano, senza file temporanei', () => {
  const blocco = /location ~ \^\/\(gestione\S* \{([^}]*)\}/.exec(leggi('nginx-live.example.org.conf'));
  const massimo = Number(/MAX_CORPO_APPUNTI = ([\d_]+)/.exec(readFileSync(new URL('../src/gestioneApi.ts', import.meta.url), 'utf8'))![1].replaceAll('_', ''));
  for (const nome of ['client_max_body_size', 'client_body_buffer_size']) {
    assert.ok(Number(new RegExp(`^\\s*${nome} (\\d+)k;`, 'm').exec(blocco![1])?.[1]) * 1024 >= massimo, nome);
  }
});

test('nginx: i link che aprono qualcosa non finiscono nel registro', () => {
  const regole = [...leggi('nginx-limit-req-zone.conf').matchAll(/^\s*"?~(\^\/\S+?)"? (\/\S+?-)\$\w+;$/gm)].map((m) => ({ da: new RegExp(m[1]), a: m[2] }));
  const segreto = 'aB3_-'.repeat(8) + 'xyz';
  for (const via of [`/p/${segreto}`, `/p/${segreto}/pdf`, `/lenti/${segreto}`, `/lenti/${segreto}/eventi`, `/lenti/${segreto}/comando`]) {
    const regola = regole.find((r) => r.da.test(via));
    assert.ok(regola, via);
    assert.ok(!(regola.a + (regola.da.exec(via)?.[1] ?? '')).includes(segreto), via);
  }
  assert.ok(!regole.some((r) => r.da.test('/lenti/api/v1/eventi')));
});
