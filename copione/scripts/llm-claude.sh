#!/bin/bash
# llm-claude.sh — adattatore ExternalCommandProvider -> CLI locale `claude -p`
# (Claude Code), modello Sonnet.
#
# Protocollo (vedi copione/src/provider.ts, ExternalCommandProvider):
#   stdin  = JSON {"system": "...", "prompt": "..."}
#   stdout = SOLO il testo di risposta (nessun'altra riga)
#   exit 0 = successo, exit != 0 = errore (messaggio chiaro su stderr)
#
# Uso:
#   chmod +x copione/scripts/llm-claude.sh
#   export COPIONE_LLM_CMD=/percorso/differen-live/copione/scripts/llm-claude.sh
#
# Scelte e vincoli:
# - Nessuna chiave API nel codice: usa la sessione locale già autenticata di
#   `claude` (login OAuth), non legge né scrive segreti.
# - Niente OpenRouter: chiama solo la CLI Anthropic locale.
# - Nessuno strumento abilitato lato Claude (`--tools ""`, `--strict-mcp-config`,
#   `--disable-slash-commands`): la CLI genera SOLO testo, non può leggere o
#   scrivere file, eseguire comandi o chiamare altri strumenti.
# - Timeout per chiamata: il chiamante Node (ExternalCommandProvider) applica
#   già un timeout con `execFile({ timeout })` (default 120s, vedi provider.ts
#   e COPIONE_LLM_TIMEOUT_MS); qui c'è un timeout di riserva con `timeout`/
#   `gtimeout` se disponibile, utile anche per un test manuale da riga di
#   comando senza il chiamante Node.
# - Il prompt passa da stdin, non dagli argomenti: può contenere testo del
#   pubblico, che così non compare nell'elenco dei processi.
# - `--safe-mode` + cartella vuota + `--no-session-persistence`: nessuna
#   istruzione locale caricata e nessuna domanda salvata su disco.
#   ATTENZIONE (verificato 27/12/2026): la CLI passa comunque al modello
#   l'email dell'account e la cartella di lavoro, e non c'è un'opzione per
#   toglierle. Va bene per prove in locale, NON per un evento pubblico.
# - `timeout --foreground`: resta nel gruppo di processi del chiamante, così
#   un annullamento ferma davvero anche `claude`.

set -u

CLAUDE_BIN="${COPIONE_CLAUDE_BIN:-claude}"
MODEL="${COPIONE_CLAUDE_MODEL:-sonnet}"
TIMEOUT_SECS="${COPIONE_LLM_TIMEOUT_SECS:-120}"

fail() {
  echo "llm-claude.sh: $1" >&2
  exit 1
}

if ! command -v "${CLAUDE_BIN}" >/dev/null 2>&1; then
  fail "CLI 'claude' non trovata o non eseguibile in ${CLAUDE_BIN} (imposta COPIONE_CLAUDE_BIN per un altro percorso)"
fi

if ! command -v jq >/dev/null 2>&1; then
  fail "'jq' non trovato nel PATH, necessario per leggere il JSON da stdin"
fi

INPUT="$(cat)"
if [ -z "${INPUT}" ]; then
  fail "nessun input JSON ricevuto su stdin"
fi

SYSTEM="$(printf '%s' "${INPUT}" | jq -r '.system // empty' 2>/dev/null)"
if [ $? -ne 0 ]; then
  fail "input JSON su stdin non valido (campo 'system')"
fi
PROMPT="$(printf '%s' "${INPUT}" | jq -r '.prompt // empty' 2>/dev/null)"
if [ $? -ne 0 ]; then
  fail "input JSON su stdin non valido (campo 'prompt')"
fi
if [ -z "${PROMPT}" ]; then
  fail "campo 'prompt' mancante o vuoto nel JSON ricevuto"
fi

TIMEOUT_BIN=""
if command -v timeout >/dev/null 2>&1; then
  TIMEOUT_BIN="timeout"
elif command -v gtimeout >/dev/null 2>&1; then
  TIMEOUT_BIN="gtimeout"
fi

OUT_FILE="$(mktemp)"
# Cartella vuota: la CLI non trova CLAUDE.md, repository o file del progetto.
WORK_DIR="$(mktemp -d)"
trap 'rm -f "${OUT_FILE}"; rm -rf "${WORK_DIR}"' EXIT
cd "${WORK_DIR}" || fail "cartella di lavoro temporanea non accessibile"

if [ -n "${TIMEOUT_BIN}" ]; then
  "${TIMEOUT_BIN}" --foreground "${TIMEOUT_SECS}s" \
    "${CLAUDE_BIN}" -p \
      --model "${MODEL}" \
      --system-prompt "${SYSTEM}" \
      --tools "" \
      --strict-mcp-config \
      --disable-slash-commands \
      --safe-mode \
      --no-session-persistence \
      --output-format text \
      <<< "${PROMPT}" > "${OUT_FILE}" 2>/dev/null
  RC=$?
else
  "${CLAUDE_BIN}" -p \
      --model "${MODEL}" \
      --system-prompt "${SYSTEM}" \
      --tools "" \
      --strict-mcp-config \
      --disable-slash-commands \
      --safe-mode \
      --no-session-persistence \
      --output-format text \
      <<< "${PROMPT}" > "${OUT_FILE}" 2>/dev/null
  RC=$?
fi

OUTPUT="$(cat "${OUT_FILE}")"

if [ "${RC}" -ne 0 ]; then
  if [ "${RC}" -eq 124 ]; then
    fail "'claude -p' andato in timeout dopo ${TIMEOUT_SECS}s (modello ${MODEL})"
  fi
  fail "'claude -p' fallito (exit ${RC}, modello ${MODEL}): ${OUTPUT}"
fi

if [ -z "${OUTPUT}" ]; then
  fail "'claude -p' ha risposto con output vuoto (modello ${MODEL})"
fi

printf '%s' "${OUTPUT}"
