// Piano: la scaletta "con contenuto" decisa dal Regista — titolo della
// presentazione + per ogni slide un titolo, uno scopo (cosa deve dire
// l'Autore) e i minuti previsti. Prodotto da un LLM vero (JSON validato,
// vedi llmJson.ts) oppure, con il provider finto usato nei test, da una
// regola deterministica equivalente (vedi roles/regista.ts).
//
// Vive in un file a parte (piano.json) accanto a presentation.json: non è
// un blocco Hype e non passa mai dal Verificatore/dall'export — è solo lo
// stato interno che Autore, Grafico, Dati e Cliente difficile leggono per
// scrivere contenuto coerente con la scaletta.

export interface PianoSlide {
  id: string;
  titolo: string;
  scopo: string;
  minuti: number;
}

export interface Piano {
  title: string;
  slides: PianoSlide[];
}

export function emptyPiano(): Piano {
  return { title: '', slides: [] };
}

/** Pulisce un titolo: toglie la punteggiatura pendente a fine stringa
 * (virgola, punto, due punti, punto e virgola, trattini) e lo taglia a
 * `maxLen` caratteri. Usato per il titolo della presentazione (richiesto
 * "pulito": niente virgola finale, massimo 70 caratteri) e, con lo stesso
 * criterio, disponibile per i titoli di slide. */
export function cleanTitle(raw: string | undefined | null, maxLen = 70): string {
  let t = (raw ?? '').trim();
  t = t.replace(/[\s,;:.\-–—]+$/u, '').trim();
  if (t.length > maxLen) t = t.slice(0, maxLen).trim();
  return t.length > 0 ? t : 'Presentazione';
}
