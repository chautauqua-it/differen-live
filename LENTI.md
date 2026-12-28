# Lens contract, version 1

How a small native app (glasses, watch, anything that is not a browser) shows the presenter's notes. Plain HTTP, JSON and Server-Sent Events: no cookies, no page, no SDK. Browsers use the page at `/lenti` instead.

The app only receives the current notes, the first line of the next point and the clock. Never slides, questions, votes or the presenter's token.

## Flow

1. The app asks for a code and shows it.
2. The presenter opens **Lenti** in the presenter view and types the code. This is the approval.
3. The app shows a control word for about 8 seconds. The presenter view shows the same word: if they differ, the presenter disconnects.
4. Notes arrive, and again at every change.

The token stops working when the presenter revokes it, when the room closes or when the presenter's access expires. Then ask for a new code.

## Requests

All paths start with `/lenti/api/v1/`. Except for `codice`, send `Authorization: Bearer <token>`. The token is accepted only in that header, never in the address. Do not send an `Origin` header: a foreign one is refused.

| Request | Body | Answer |
| --- | --- | --- |
| `POST codice` | `{}` | `{"v": 1, "ok": true, "token": "…", "codice": "KTRWXM"}` |
| `GET eventi?colonne=32` | | event stream, one state per event |
| `GET stato?colonne=32` | | the current state, once (if streaming is not possible: at most every 2 seconds) |
| `POST comando` | `{"azione": "avanti"}` or `"indietro"` | `{"ok": true}` |

`POST` needs `Content-Type: application/json`. `colonne` is the maximum number of characters in a line, 12 to 120, default 32. Keep the token in the device's protected storage: it opens the notes.

## States

Each event is one `data:` line with a JSON object. Read `fase`:

```json
{"v": 1, "fase": "attesa", "codice": "KTRWXM", "adesso": 1767000000000}
{"v": 1, "fase": "parola", "parola": "Faro", "adesso": 1767000000000}
{"v": 1, "fase": "sala", "punto": 2, "righe": ["Welcome everyone.", "Say why we are here"], "poi": "Ask who lives here", "inizio": 1766999400000, "frecce": true, "adesso": 1767000000000}
{"v": 1, "fase": "fine", "adesso": 1767000000000}
```

- `attesa`: show `codice`. It changes every five minutes: always show the last one received.
- `parola`: show the word.
- `sala`: show `righe`, already wrapped. Empty means no notes here. If they do not fit, page them and say so (`1/3`): never cut silently.
  - `punto` changes when the point changes: go back to the first page. Same `punto`: keep the page.
  - `poi` is the start of the next point, one line, or `null` at the end.
  - `frecce`: whether `comando` is allowed. The presenter can change it at any time.
- `fine`: the token is dead and the stream closes. Clear the notes and go back to `POST codice`.

**Clock.** `inizio` is when the room opened and `adesso` is the service's time when it sent the event, both in milliseconds since 1970. On arrival compute `adesso - inizio`, then count locally with a monotonic timer. The device's own clock does not matter.

**Network.** The same state is repeated about every 10 seconds as a heartbeat. After 25 seconds of silence show a small "offline" sign, keep the last notes, and reconnect with the same token, waiting 1, 2, 4 and then at most 10 seconds.

**Notes do not outlive the access.** A device without network cannot know that the presenter has revoked it. So after **45 seconds** without an event (or without a successful `GET stato`), erase the notes from the screen and from memory, say that the network is missing, and keep reconnecting: the next `sala` state brings them back. Count the time the device spent asleep too. Erase them at once on `fine` and on any 401, before asking for a new code. Never write notes to storage. The page at `/lenti` follows the same rule.

While waiting for approval, a token without a stream lasts about a minute.

## Errors

`{"ok": false, "message": "…"}`; the message is in Italian and may be shown as is.

| Status | Meaning |
| --- | --- |
| 400 | wrong command or `colonne` |
| 401 | token unknown, revoked or expired: ask for a new code |
| 403 | arrows not allowed, or request from another site |
| 404 | `comando` before the approval |
| 429 | too many requests: wait 10 seconds |
| 503 | too many devices waiting or connected, or the service is being updated: try again later |

## Versions

`v` and the path change only when an app already written would stop working. New fields can appear in version 1: ignore those you do not know.

`server/test/lentiApp.test.ts` is a complete client in Node. No real glasses have been tested yet.
