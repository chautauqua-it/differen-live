#!/usr/bin/env python3
"""Servizio di trascrizione per «la regia che ascolta» di differen live!

Gira su una macchina con GPU di chi gestisce Live. Serve solo faster-whisper.
Riceve pochi secondi di PCM (16 kHz, mono, 16 bit), risponde con il testo.
Audio e testo stanno solo in memoria: mai su disco, mai nei registri.

  POST /prepara                 carica il modello, risponde subito
  POST /trascrivi?lingua=it|en  corpo: PCM; risposta: {"testo": "..."}

Tutte le richieste vogliono «Authorization: Bearer <token>». Impostazioni
dall'ambiente, vedi README.md in questa cartella.
"""

import gc
import hmac
import json
import logging
import os
import re
import select
import socket
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, urlsplit

BYTE_AL_SECONDO = 32_000
MAX_AUDIO = BYTE_AL_SECONDO * 8
MIN_AUDIO = BYTE_AL_SECONDO // 4
TEMPO_CORPO = 10.0      # secondi per ricevere un pezzo intero
MAX_ATTESA = 8.0        # oltre, Live ha già rinunciato
RIPROVA_MODELLO = 20.0  # dopo un caricamento fallito
MAX_CONNESSIONI = 16

# Titoli di coda che whisper ha imparato dai sottotitoli e inventa sul rumore.
INVENTATE = re.compile(
    r"amara\.org|qtss|sottotitoli (creati|e revisione|a cura)|subtitles by|"
    r"thanks? (you )?for watching|grazie (a tutti )?per (la visione|aver guardato)",
    re.IGNORECASE,
)


def registra(testo):
    print(testo, file=sys.stderr, flush=True)


class Impostazioni:
    def __init__(self, env):
        def intero(nome, default, minimo, massimo):
            grezzo = env.get(nome, "").strip() or str(default)
            if not grezzo.isascii() or not grezzo.isdigit() or not minimo <= int(grezzo) <= massimo:
                raise SystemExit(f"{nome}: atteso un intero da {minimo} a {massimo}.")
            return int(grezzo)

        self.token = self._token(env)
        self.host = env.get("TRASCRIZIONE_HOST", "").strip() or "127.0.0.1"
        self.porta = intero("TRASCRIZIONE_PORTA", 8178, 0, 65535)
        self.modello = env.get("TRASCRIZIONE_MODELLO", "").strip() or "large-v3-turbo"
        self.dispositivo = env.get("TRASCRIZIONE_DISPOSITIVO", "").strip() or "cuda"
        if self.dispositivo not in ("cuda", "cpu"):
            raise SystemExit("TRASCRIZIONE_DISPOSITIVO: atteso cuda o cpu.")
        self.gpu = intero("TRASCRIZIONE_GPU", 0, 0, 63)
        predefinita = "int8_float16" if self.dispositivo == "cuda" else "int8"
        self.precisione = env.get("TRASCRIZIONE_PRECISIONE", "").strip() or predefinita
        self.coda = intero("TRASCRIZIONE_CODA", 3, 0, 16)
        self.minuti = intero("TRASCRIZIONE_SCARICA_MINUTI", 10, 0, 1440)

    @staticmethod
    def _token(env):
        percorso = env.get("TRASCRIZIONE_TOKEN_FILE", "").strip()
        token = env.get("TRASCRIZIONE_TOKEN", "").strip()
        if percorso and token:
            raise SystemExit("Impostare TRASCRIZIONE_TOKEN oppure TRASCRIZIONE_TOKEN_FILE, non entrambi.")
        if percorso:
            try:
                with open(percorso, encoding="ascii") as f:
                    token = f.read(1024).strip()
            except (OSError, UnicodeDecodeError):
                raise SystemExit("TRASCRIZIONE_TOKEN_FILE: file non leggibile.") from None
        if not re.fullmatch(r"[\x21-\x7e]{32,256}", token):
            raise SystemExit("Token obbligatorio: da 32 a 256 caratteri ASCII senza spazi.")
        return token.encode("ascii")


def carica_modello(imp):
    from faster_whisper import WhisperModel

    # Il modello deve già essere sulla macchina: da qui non si scarica nulla.
    return WhisperModel(
        imp.modello,
        device=imp.dispositivo,
        device_index=imp.gpu,
        compute_type=imp.precisione,
        local_files_only=True,
    )


def campioni(pcm):
    import numpy

    return numpy.frombuffer(pcm, dtype="<i2").astype(numpy.float32) / 32768.0


class Occupato(Exception):
    pass


class SenzaModello(Exception):
    pass


class Motore:
    """Un modello, una trascrizione alla volta, una coda corta."""

    def __init__(self, imp):
        self.imp = imp
        self.modello = None
        self.ultimo_uso = time.monotonic()
        self.fallito = None
        self.gpu = threading.Lock()
        self.posti = threading.BoundedSemaphore(1 + imp.coda)
        self.in_carico = threading.Lock()

    def _pronto(self):
        """Da chiamare con self.gpu preso."""
        self.ultimo_uso = time.monotonic()
        if self.modello is not None:
            return
        if self._fallito_da_poco():
            raise SenzaModello
        inizio = time.monotonic()
        try:
            self.modello = carica_modello(self.imp)
        except Exception as err:  # qualunque motivo: memoria, file, driver
            self.fallito = time.monotonic()
            # Qui non c'è ancora audio: il motivo serve a chi gestisce la macchina.
            registra(f"Modello non caricato: {type(err).__name__}: {err}")
            raise SenzaModello from None
        self.fallito = None
        self.ultimo_uso = time.monotonic()
        registra(f"Modello caricato in {self.ultimo_uso - inizio:.1f} s")

    def _fallito_da_poco(self):
        return self.fallito is not None and time.monotonic() - self.fallito < RIPROVA_MODELLO

    def prepara(self):
        if not self.posti.acquire(blocking=False):
            raise Occupato
        self.posti.release()
        if self.modello is not None:
            self.ultimo_uso = time.monotonic()
            return "pronto"
        if self._fallito_da_poco():
            raise SenzaModello
        if self.in_carico.acquire(blocking=False):
            threading.Thread(target=self._scalda, daemon=True).start()
        return "in caricamento"

    def _scalda(self):
        try:
            with self.gpu:
                self._pronto()
        except SenzaModello:
            pass
        finally:
            self.in_carico.release()

    def trascrivi(self, pcm, lingua, ancora_li):
        if not self.posti.acquire(blocking=False):
            raise Occupato
        try:
            if not self.gpu.acquire(timeout=MAX_ATTESA):
                raise Occupato
            try:
                # Chi ha fermato l'ascolto mentre era in coda non va trascritto.
                if not ancora_li():
                    return ""
                self._pronto()
                return self._esegui(pcm, lingua)
            finally:
                self.ultimo_uso = time.monotonic()
                self.gpu.release()
        finally:
            self.posti.release()

    def _esegui(self, pcm, lingua):
        segmenti, _ = self.modello.transcribe(
            campioni(pcm),
            language=lingua,
            task="transcribe",
            beam_size=5,
            # Una temperatura sola: niente ritentativi che inventano e allungano i tempi.
            temperature=0.0,
            # Sul silenzio whisper inventa frasi: prima si toglie il silenzio, poi
            # si scartano i segmenti che il modello stesso ritiene non parlato.
            vad_filter=True,
            no_speech_threshold=0.6,
            condition_on_previous_text=False,
            max_new_tokens=200,
        )
        buoni = []
        for s in segmenti:
            incerto = s.no_speech_prob > 0.6 and s.avg_logprob < -0.5
            ripetuto = s.compression_ratio > 2.4
            if not (incerto or ripetuto or INVENTATE.search(s.text)):
                buoni.append(s.text.strip())
        return " ".join(buoni).strip()

    def scarica_se_fermo(self, secondi):
        """Libera la memoria della GPU se nessuno usa il modello da un po'."""
        if self.modello is None or not self.gpu.acquire(blocking=False):
            return
        try:
            if self.modello is None or time.monotonic() - self.ultimo_uso < secondi:
                return
            self.modello = None
            gc.collect()
            registra("Modello scaricato per inattività")
        finally:
            self.gpu.release()

    def sorveglia(self):
        if self.imp.minuti == 0:
            return

        def giro():
            while True:
                time.sleep(15)
                self.scarica_se_fermo(self.imp.minuti * 60)

        threading.Thread(target=giro, daemon=True).start()


class Gestore(BaseHTTPRequestHandler):
    # HTTP/1.0: una richiesta per connessione, niente corpi lasciati a metà.
    timeout = TEMPO_CORPO
    server_version = "trascrizione"
    sys_version = ""

    def log_message(self, *args):
        pass

    def _rispondi(self, stato, corpo):
        dati = json.dumps(corpo, ensure_ascii=False).encode("utf-8")
        try:
            self.send_response(stato)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(dati)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(dati)
        except OSError:
            pass  # chi aspettava se n'è andato: il testo si perde qui

    def _corpo(self, lunghezza):
        """Il corpo intero, o None se arriva troppo piano o si interrompe."""
        fine = time.monotonic() + TEMPO_CORPO
        dati = bytearray()
        try:
            while len(dati) < lunghezza:
                resta = fine - time.monotonic()
                if resta <= 0:
                    return None
                self.connection.settimeout(resta)
                pezzo = self.rfile.read1(min(65_536, lunghezza - len(dati)))
                if not pezzo:
                    return None
                dati += pezzo
        except OSError:
            return None
        return bytes(dati)

    def _ancora_li(self):
        try:
            if not select.select([self.connection], [], [], 0)[0]:
                return True
            return self.connection.recv(1, socket.MSG_PEEK) != b""
        except (OSError, ValueError):
            return False

    def do_POST(self):
        grezza = self.headers.get("Content-Length", "")
        if not re.fullmatch(r"[0-9]{1,9}", grezza) or self.headers.get("Transfer-Encoding"):
            return self._rispondi(411, {"errore": "lunghezza"})
        lunghezza = int(grezza)
        if lunghezza > MAX_AUDIO:
            return self._rispondi(413, {"errore": "troppo lungo"})
        dato = self.headers.get("Authorization", "").encode("utf-8", "replace")
        permesso = hmac.compare_digest(dato, b"Bearer " + self.server.imp.token)
        # Si legge comunque, entro il limite: altrimenti la risposta può andare persa.
        pcm = self._corpo(lunghezza)
        if not permesso:
            return self._rispondi(401, {"errore": "token"})
        if pcm is None:
            return self._rispondi(408, {"errore": "tempo"})
        dove = urlsplit(self.path)
        try:
            if dove.path == "/prepara":
                return self._rispondi(200, {"stato": self.server.motore.prepara()})
            if dove.path != "/trascrivi":
                return self._rispondi(404, {"errore": "indirizzo"})
            lingua = parse_qs(dove.query).get("lingua", [""])[0]
            if lingua not in ("it", "en"):
                return self._rispondi(400, {"errore": "lingua"})
            if len(pcm) < MIN_AUDIO or len(pcm) % 2:
                return self._rispondi(400, {"errore": "audio"})
            testo = self.server.motore.trascrivi(pcm, lingua, self._ancora_li)
            return self._rispondi(200, {"testo": testo})
        except Occupato:
            return self._rispondi(503, {"errore": "occupato"})
        except SenzaModello:
            return self._rispondi(503, {"errore": "modello"})
        except Exception as err:
            # Solo il tipo: il messaggio potrebbe contenere ciò che si è detto.
            registra(f"Trascrizione non riuscita: {type(err).__name__}")
            return self._rispondi(500, {"errore": "trascrizione"})


class Servizio(ThreadingHTTPServer):
    daemon_threads = True

    def __init__(self, imp):
        self.imp = imp
        self.motore = Motore(imp)
        self.connessioni = threading.BoundedSemaphore(MAX_CONNESSIONI)
        super().__init__((imp.host, imp.porta), Gestore)

    def server_bind(self):
        # Quella di HTTPServer chiede al DNS il nome della macchina: qui non serve.
        self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.socket.bind(self.server_address)
        self.server_address = self.socket.getsockname()
        self.server_name, self.server_port = self.server_address[:2]

    def process_request(self, request, client_address):
        if not self.connessioni.acquire(blocking=False):
            self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except BaseException:
            self.connessioni.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            super().process_request_thread(request, client_address)
        finally:
            self.connessioni.release()

    def handle_error(self, request, client_address):
        registra(f"Richiesta interrotta: {type(sys.exc_info()[1]).__name__}")


def main():
    logging.getLogger("faster_whisper").disabled = True
    imp = Impostazioni(os.environ)
    servizio = Servizio(imp)
    servizio.motore.sorveglia()
    registra(f"Trascrizione in ascolto su {imp.host}:{servizio.server_port}")
    try:
        servizio.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
