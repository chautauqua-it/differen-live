# Transcription service on your GPU machine

Lets [the director that listens](../../README.md#listening) use a GPU on another machine **you** run. One Python file, `servizio.py`, plus [faster-whisper](https://github.com/SYSTRAN/faster-whisper). It takes up to 8 seconds of audio, returns the text, and keeps neither: nothing on disk, nothing in the logs.

```
browser ── https ──> Live server ── 127.0.0.1:8178 ══ SSH tunnel ══> 127.0.0.1:8178 on the GPU machine
```

## Install without root

On the GPU machine, as a normal user who can use the GPU (`nvidia-smi` works), from this folder:

```sh
mkdir -p ~/differen-trascrizione ~/.config/differen-trascrizione ~/.config/systemd/user
cp servizio.py ~/differen-trascrizione/
python3 -m venv ~/differen-trascrizione/venv
~/differen-trascrizione/venv/bin/pip install faster-whisper==1.2.1 ctranslate2==4.9.1
(umask 077; openssl rand -hex 32 > ~/.config/differen-trascrizione/token)
cp differen-trascrizione.user.service ~/.config/systemd/user/differen-trascrizione.service
systemctl --user daemon-reload
systemctl --user enable --now differen-trascrizione
```

- The model must already be on the machine: the service never downloads. `large-v3-turbo` is looked up in the user's Hugging Face cache; `TRASCRIZIONE_MODELLO` also takes the absolute path of a model folder.
- CTranslate2 needs cuBLAS and cuDNN 9 for CUDA 12. If they are not on the system: `venv/bin/pip install nvidia-cublas-cu12 'nvidia-cudnn-cu12==9.*'` and uncomment `LD_LIBRARY_PATH` in the unit.
- To keep it running after you log out: `loginctl enable-linger`. Some systems ask for an administrator.

Check it. The first call starts loading the model, `journalctl --user -u differen-trascrizione` says how long it took:

```bash
chiave() { sed 's/^/Authorization: Bearer /' ~/.config/differen-trascrizione/token; }
curl -sS -X POST -d '' -H @<(chiave) http://127.0.0.1:8178/prepara
head -c 160000 /dev/zero | curl -sS --data-binary @- -H @<(chiave) 'http://127.0.0.1:8178/trascrivi?lingua=it'
```

The second sends five seconds of silence and must answer `{"testo": ""}`.

## Install as a system service (needs sudo)

Better isolated: own user, read-only files, only the GPU devices, no network beyond the machine itself. The steps are at the top of `differen-trascrizione.service`. Copy the model with its links resolved, for example `cp -rL ~/.cache/huggingface/hub/models--mobiuslabsgmbh--faster-whisper-large-v3-turbo/snapshots/*/ /opt/differen-trascrizione/modello`.

## Tunnel

From the GPU machine to the Live server, with a key used only for this:

```sh
ssh -N -o ExitOnForwardFailure=yes -o ServerAliveInterval=15 -o ServerAliveCountMax=3 \
    -R 127.0.0.1:8178:127.0.0.1:8178 tunnel@live.example.org
```

On the Live server, limit that key in `~tunnel/.ssh/authorized_keys`:

```
restrict,port-forwarding,permitlisten="127.0.0.1:8178" ssh-ed25519 AAAA… transcription tunnel
```

Run it under systemd with `Restart=always`. If other people have accounts on the Live server, use `https://` instead of a tunnel: when the tunnel is down, any local user could take its port and receive the audio.

Then on the Live server set `DIFFEREN_LIVE_TRASCRIZIONE_URL=http://127.0.0.1:8178` and `DIFFEREN_LIVE_TRASCRIZIONE_TOKEN` to the same token, leave the two `DIFFEREN_LIVE_WHISPER_*` paths empty, and restart Live.

## Settings

| Variable | Default | Meaning |
|---|---|---|
| `TRASCRIZIONE_TOKEN_FILE` or `TRASCRIZIONE_TOKEN` | none, required | 32 to 256 ASCII characters. Prefer the file. |
| `TRASCRIZIONE_HOST`, `TRASCRIZIONE_PORTA` | `127.0.0.1`, `8178` | Where it listens. Plain HTTP: keep it on loopback. |
| `TRASCRIZIONE_MODELLO` | `large-v3-turbo` | Name in the cache, or folder. |
| `TRASCRIZIONE_GPU` | `0` | GPU number. |
| `TRASCRIZIONE_DISPOSITIVO` | `cuda` | Or `cpu`. |
| `TRASCRIZIONE_PRECISIONE` | `int8_float16` (`int8` on CPU) | CTranslate2 compute type. |
| `TRASCRIZIONE_CODA` | `3` | Requests waiting behind the current one; beyond that, 503. |
| `TRASCRIZIONE_SCARICA_MINUTI` | `10` | Unload the model after this many idle minutes; `0` keeps it. |

Turning listening on in Live warms the model up. After unloading, the process still holds the small CUDA context, a few hundred MB; stop the service to free that too.
