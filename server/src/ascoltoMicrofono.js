// Gira nel thread audio del browser (AudioWorklet). Porta il microfono a 16 kHz
// mono e lo taglia a pezzi brevi, di preferenza nelle pause: il silenzio non
// parte mai. Alla pagina arrivano solo pezzi finiti e il livello da mostrare.

const FREQUENZA = 16000;
const BLOCCO = FREQUENZA / 20; // 50 ms
const PRIMA = 6; // blocchi di silenzio tenuti prima della voce
const PAUSA = 9; // 450 ms
const PAUSA_LUNGA = 18;
const MINIMO = 32; // 1,6 s
const MASSIMO = 140; // 7 s
const VOCE_MINIMA = 5; // blocchi con voce: meno è un colpo di tosse

class Microfono extends AudioWorkletProcessor {
  constructor() {
    super();
    this.passo = sampleRate / FREQUENZA;
    this.resto = 0;
    this.somma = 0;
    this.contati = 0;
    this.blocco = new Int16Array(BLOCCO);
    this.pieni = 0;
    this.energia = 0;
    this.fondo = 0.01;
    this.blocchi = [];
    this.voce = 0;
    this.silenzio = 0;
    this.giro = 0;
  }

  process(ingressi) {
    const canale = ingressi[0] && ingressi[0][0];
    if (!canale) return true;
    for (let i = 0; i < canale.length; i += 1) {
      // La media dei campioni che cadono nello stesso intervallo fa anche da filtro.
      this.somma += canale[i];
      this.contati += 1;
      this.resto += 1;
      if (this.resto >= this.passo) {
        this.resto -= this.passo;
        const v = Math.max(-1, Math.min(1, this.somma / this.contati));
        this.somma = 0;
        this.contati = 0;
        this.blocco[this.pieni] = Math.round(v * 32767);
        this.energia += v * v;
        this.pieni += 1;
        if (this.pieni === BLOCCO) this.chiudiBlocco();
      }
    }
    return true;
  }

  chiudiBlocco() {
    const livello = Math.sqrt(this.energia / BLOCCO);
    // Il rumore di sala scende in fretta e sale piano: la voce non lo alza.
    this.fondo = livello < this.fondo ? this.fondo * 0.7 + livello * 0.3 : this.fondo * 1.005;
    this.fondo = Math.min(0.03, Math.max(0.001, this.fondo));
    const parla = livello > Math.max(0.006, this.fondo * 2.5);
    this.blocchi.push(this.blocco);
    this.blocco = new Int16Array(BLOCCO);
    this.pieni = 0;
    this.energia = 0;

    if (parla) {
      this.voce += 1;
      this.silenzio = 0;
    } else this.silenzio += 1;

    const n = this.blocchi.length;
    if (this.voce === 0) {
      if (n > PRIMA) this.blocchi.shift();
    } else if ((this.silenzio >= PAUSA && n >= MINIMO) || this.silenzio >= PAUSA_LUNGA) this.manda(false);
    else if (n >= MASSIMO) this.manda(true);

    this.giro += 1;
    if (this.giro % 4 === 0) this.port.postMessage({ livello });
  }

  manda(netto) {
    if (this.voce >= VOCE_MINIMA) {
      const pcm = new Int16Array(this.blocchi.length * BLOCCO);
      this.blocchi.forEach((b, i) => pcm.set(b, i * BLOCCO));
      this.port.postMessage({ pcm: pcm.buffer, netto }, [pcm.buffer]);
    }
    this.blocchi = [];
    this.voce = 0;
    this.silenzio = 0;
  }
}

registerProcessor('dl-microfono', Microfono);
