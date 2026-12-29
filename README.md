# differen live!

**Presentations that stay alive.** A team of AI agents drafts your deck with you, you present it live with your audience taking part, and whoever receives it can open it until you revoke it.

> Early prototype. It runs locally, there are no packages to install yet, and formats may change.

Made to be a companion to [Hype](https://github.com/omacom/hype), the presentation app of [Omarchy](https://omarchy.org): decks are plain Hype Markdown, so you can write and edit them in Hype and present or share them from here.

## What works today

- **Script (`copione/`)**: Director, Author, Verifier and Difficult customer roles work on a deck in rounds. The Verifier sends back numbers that have no source.
- **Hype Markdown**: import and export, checks, front matter, media options and speaker notes.
- **Live session**: room screen, presenter view on a phone with notes, and an audience page, all in sync.
- **Any screen, with a code**: on the room's PC or TV open `/schermo`, no login. It shows a short code and a QR; type the code under “Schermi” in the presenter view, or scan the QR with the phone that has it open. Then decide what each screen shows, one by one or all together: follow the deck, black, freeze, one slide, an image from the deck, the voting QR or a timer. The screen reconnects by itself and never receives notes or upcoming slides. It needs a browser with cookies and `EventSource`; keeping the display awake needs HTTPS. Tested on current Chrome only, not on real TVs.
- **Tools in your hand**: laser, pen, highlighter, spotlight and lens on the current slide, from a computer or with a finger on the phone. Hold a stroke still and it becomes the line, ellipse or rectangle you meant. Ink stays on its slide until you clear it. `B` blacks out the room and the next key brings the slide back; `G` opens every slide as a grid; a number and Enter jumps there.
- **Magic move, in plain text**: add `<!-- differen-live:mossa {} -->` to a slide and whatever it shares with the previous one flies to its new place: titles, list items, images, parts of a drawing with the same `id`, lines of code. `righe` lights up lines of code one step at a time. Try `node scripts/demo.ts 4173 mossa`.
- **One bar for everything**: `Ctrl`/`⌘` `K`, or `?`. Type a word that is inside a slide and go there, type a command, type `5 min` and see which slides to skip. It lists every shortcut.
- **Demo**: from the presenter view on a PC, show a browser tab, a window or your whole screen, live, on up to four paired screens. You pick what to share in the browser's own dialog; the presenter view itself is refused, windows and the whole screen need a second look before they go out. A red bar with Pause and Stop stays in sight, a pause sends nothing (last image or black), and when you stop each screen goes back to what it was showing. Video travels straight from your device to the screens over WebRTC: this server only introduces them, and the audience page never gets it. See [Demo](#demo).
- **Polls**: open them live, vote through a QR code, watch the results on screen.
- **Personal links**: signed, expiring and revocable. The recipient reads the deck in the browser, without speaker notes.
- **From a question to a slide**: the audience asks and votes, the presenter approves, and one slide is drafted only from the deck and its sources. Only the presenter sees the preview, then shows, redoes or discards it. If the answer is not there, it says so.
- **Rich slides**: media, tables, code and drawings, scaled the same on every screen, plus a readable layout on phones.
- **Live widgets**: status board, big numbers, bars, trends and milestones. The data is a plain table in the file, with its source and reading date.
- **Canvas**: when a deck declares it, a map you zoom into and out of, with a guided path, an overview and a way back. Room, presenter and audience move together; reduced motion becomes a dissolve.
- **Brand package**: colours with checked contrast, fonts, logos, tone and limits in one folder. The Verifier points to the slide and proposes the fix; safe fixes are applied for you.
- **Your own models**: a settings page to connect OpenAI-compatible servers (Ollama, llama.cpp and vLLM included), Anthropic and Google, with a choice per task, a try-out, and a label that says whether data stays home.
- **Marked PDF**: every download carries a visible and an invisible code for its recipient.
- **Rehearsal room**: before the real thing, an audience of three agents (Sceptic, Engineer, Decision-maker) follows your slides. You can type what you would say out loud; at most one of the three interrupts per slide, with a short question that quotes the slide, and reacts once you answer (in writing, or marked as answered out loud). At the end, a report lists, slide by slide, where each one got stuck, why, and what they would change — downloadable as Markdown. The audience only ever sees the public slide content and what you typed for the voice: never your speaker notes. Presenter-only, with its own token, independent from a Live session; needs a model assigned to the "rehearsal room" task in Models, or it stays off with a clear explanation.
- **One story, many versions**: from an original deck that never changes, get a version for a given duration, audience and language. It starts as a proposal — slide by slide (kept, shortened, translated, dropped, and why) — you can put a slide back in or take it out, and only then does the file get written, next to the original, never overwriting without an explicit confirmation. Numbers, dates, units and links are checked by code, never invented, with at most two drafts and a fallback to the original text, flagged, if a rewrite does not pass; tables, widgets, drawings, images and code keep their structure and values. In another language their labels are translated one by one, put back by code and listed for you to check; numbers move to that language's format. Speaker notes are copied as-is, never translated. Live, saying "I have N minutes left" works out a shorter path on the spot, no model, with a preview to confirm or cancel. Needs a model assigned to the "versions" task in Models, or it still works for duration alone, with audience and language explained as off. Review page at `/versioni/<id>` (admin key); also `node copione/src/cli.ts versione proponi|scrivi|stato`.
- **The director that listens**: while you speak, the presenter view follows you. It proposes the slide you are talking about (or moves on by itself, if you choose so, one step at a time and undoable), ticks off the points in your notes, tells you quietly when a number you said differs from the slide, and uses "I have N minutes left" to say whether you are late. Off until you tap it on, with a red bar and a Stop button always in sight. Speech is transcribed by a local [whisper.cpp](https://github.com/ggml-org/whisper.cpp) on your server, or by a [small service on a GPU machine you run](deploy/trascrizione/README.md), never by an external provider; audio and text stay in memory and are gone when you stop. Matching is plain code, no language model. See [Listening](#listening).
- **Home page for the presenter**: at `/gestione` (admin key) you open and close the room, prepare a rehearsal, and create, copy or revoke personal links, each with its own expiry.
- **The presentation that keeps answering**: after the meeting, whoever has a personal link can ask questions there. Off by default: the presenter reads exactly what can be used (the visible text of the slides, plus answers a person approved for reuse) and approves it. An answer covered by that content arrives in seconds, with the slide it comes from; if only part is covered, it says so; otherwise the recipient can send the question to the presenter and read the reply on the same link. Citations, numbers and links are checked by code, and the "I don't know" is never written by the model. Automatic and human answers are labelled. If the file changes, automatic answers stop until it is approved again. Questions are private to each link and deleted after 90 days (configurable). Presenter page at `/continua/<id>` (admin key). There is no email or webhook yet: waiting questions show on that page. Without a model, only the way to a person stays on.
- **From the room to the project**: while speaking, one tap on the phone marks a promise or a decision, with the slide on screen; text, owner and due date can wait. A question can become "I'll answer later". When the room closes, `/seguito/<id>` (admin key) gathers them with unanswered questions and poll results. You edit, merge, discard or approve each one, and only approved items leave: a summary email to copy or download (the app never sends it), CSV, Markdown and a [versioned JSON](SEGUITO.md), or your own connector. A model is optional and can only smooth the wording: code rejects any sentence that adds, drops or changes a word that matters. Nothing here is ever shown to the audience. Deleted after 90 days (configurable).

- **Meetings without slides**: under `/gestione`, "Nuovo incontro senza slide", write a title, your own notes and, if you like, some polls. In the room your phone shows the current note large, with the next one below, and five commands: poll (a prepared one starts with one tap, or write it there), questions, short message, title and QR, black. It always shows what is on the screen. The room screen, and every screen linked with a code, shows only what you send: never the notes, nor how many there are.
- **Lens view**: the presenter's notes on display glasses, or on any browser. Open `/lenti`, a short code appears, type it under "Lenti" in the presenter view (or create a link instead). White text on pure black: the current point, a running clock, how the next point begins. Long notes are split into numbered pages, never cut silently. The presenter lists, revokes and decides who may move forward and back. Works for presentations and for meetings without slides. A native app can use the small JSON and event contract in [LENTI.md](LENTI.md). Tested at 576x288 and 600x600 in a browser and with a Node client; not yet on real glasses.

## What is next

- Widgets that refresh their data during the session.

Honest limit: nobody can prevent a photo of a screen. Marks make copies traceable, not impossible.

## Try it

Requires Node.js 22.18 or later. No dependencies to install.

```sh
npm test
npm run demo
```

The demo opens `examples/parco-fiumelento.hype.md`, an invented park, and prints local addresses: room screen, presenter view, audience page, a personal link, the rehearsal room and the models page. The interface and most code comments are in Italian for now.

## Layout

| Folder | Content | Licence |
|---|---|---|
| `client/` | Block schema, Hype import/export, HTML renderer | MIT |
| `server/` | Links, revocation, marked PDF, live channel, QR | AGPL-3.0-or-later |
| `copione/` | Agent roles, rounds, verification, model providers | AGPL-3.0-or-later |
| `deploy/` | Example systemd unit and nginx configuration | AGPL-3.0-or-later |
| `skills/` | Skills for agents: write, review, present | MIT |
| `examples/` | Example decks and an example brand | MIT |

## Models

You bring your own. Start the demo, open the models page it prints, enter the key shown next to it and add a model:

| Type | Works with | Address |
|---|---|---|
| OpenAI-compatible | OpenAI, Ollama, llama.cpp, vLLM and similar | `https://api.openai.com/v1`, `http://localhost:11434/v1` |
| Anthropic | Anthropic | `https://api.anthropic.com` |
| Google | Google | `https://generativelanguage.googleapis.com/v1beta` |

So far the three APIs have been tested against local stand-ins, not against the real services.

- **One default, optional choices** for writing, checking, live slides, the rehearsal room and versions, plus an optional fallback. A model that stays home never falls back to an external one: you get an error instead.
- **Try it** writes and checks a slide about an invented park, then says how long it took and whether it suits live slides.
- **Stays home or goes to a provider** is worked out from the address, and checked again on every request.
- **Keys** stay on the server, encrypted. You can replace or delete them, not read them back.
- **Limits**: allowed providers, and a token cap per presentation for providers that report usage.

| Variable | Meaning |
|---|---|
| `DIFFEREN_LIVE_MODELLI_SECRET` | Encrypts the keys, at least 32 bytes. Without it the server refuses to store a key. |
| `DIFFEREN_LIVE_MODELLI_RETE` | `pubblica`: public HTTPS hosts only. `locale`: your own network too. Default: `pubblica` for the server, `locale` for the demo and the command line. |
| `DIFFEREN_LIVE_DATA_DIR` | Where the settings live. Without it the demo uses a temporary folder. |
| `DIFFEREN_LIVE_SEGUITO_DIR` | Optional folder where "Consegna" writes approved follow-up items as JSON. |
| `COPIONE_LLM_CMD` | Optional command that reads a JSON prompt and prints text. Used until you choose a default model, and only settable here. |

The command line uses the same settings when `DIFFEREN_LIVE_DATA_DIR` and the secret are set. `copione/scripts/llm-claude.sh` is an example command for local trials only: do not use it at a public event, see section 6 of the threat model. Try the question flow with `node scripts/demo.ts 4173 biblioteca-quartiere`.

## Listening

Off unless you choose where speech is transcribed. Either a local whisper.cpp (1.9.5 or later) and a model:

| Variable | Meaning |
|---|---|
| `DIFFEREN_LIVE_WHISPER_CMD` | Absolute path of `whisper-cli`. |
| `DIFFEREN_LIVE_WHISPER_MODEL` | Absolute path of a multilingual ggml model. `small` is a good start. |
| `DIFFEREN_LIVE_WHISPER_THREADS` | Threads per transcription, default 4. |

```sh
DIFFEREN_LIVE_WHISPER_CMD=/usr/bin/whisper-cli DIFFEREN_LIVE_WHISPER_MODEL=/srv/models/ggml-small.bin npm run demo
```

Or a service on another machine of yours, usually with a GPU, reached through a tunnel. Setup in [deploy/trascrizione](deploy/trascrizione/README.md):

| Variable | Meaning |
|---|---|
| `DIFFEREN_LIVE_TRASCRIZIONE_URL` | `https://…`, or `http://` only towards `127.0.0.1`, `[::1]` or `localhost`. |
| `DIFFEREN_LIVE_TRASCRIZIONE_TOKEN` | The service's token, 32 to 256 characters. |

Setting both is a startup error, and neither replaces the other when it fails. With the second one the audio leaves the Live server: the presenter reads so before turning the microphone on. If the service goes down mid-talk the presenter view says so, the slides keep working, and listening resumes with fresh audio when it is back.

- Browsers give the microphone only to `https://` pages or to `localhost`. The presenter view says so when that is the problem.
- If your notes have a bullet list, those are the points to cover; otherwise every sentence is, except sources, stage directions and lines starting with "Riservato:" or "Confidential:".
- Italian and English. The transcription has to keep up with speech: try it on your own server before the event.

## Demo

Pair at least one screen, press "Demo" in the presenter view, choose what to show. Works out of the box when PC and screens are on the same network and that network lets devices talk to each other; many guest Wi-Fi networks do not. For those, or for screens elsewhere, point the server to STUN and to your own TURN server:

| Variable | Meaning |
|---|---|
| `DIFFEREN_LIVE_STUN_URLS` | Comma separated, `stun:host:3478`. |
| `DIFFEREN_LIVE_TURN_URLS` | Comma separated, `turn:host:3478?transport=udp`, `turns:host:5349?transport=tcp`. |
| `DIFFEREN_LIVE_TURN_SECRET` | Shared secret, at least 16 bytes (coturn: `use-auth-secret` and `static-auth-secret`). Never sent to a browser, which only gets short-lived credentials. |
| `DIFFEREN_LIVE_TURN_TTL` | Lifetime of those credentials in seconds, 300 to 86400, default 3600. |
| `DIFFEREN_LIVE_TURN_MAX` | How many connections (one per screen in a demo) hold TURN credentials at the same time, in the whole service. 1 to 1000, default 4. |

A connection takes two relay ports on the TURN server for each address in `DIFFEREN_LIVE_TURN_URLS`, twice that if the server also answers on IPv6. So the default of 4 means 16 ports with two addresses, 32 at worst: raise it only if the server has room. Beyond the cap the demo still starts, tries only the direct path and says so in the presenter view. The cap does not take back credentials already given, which work until they expire: set quotas on the TURN server too ([SPECCHIO.md](SPECCHIO.md#turn-server-quanto-ne-usa-la-demo)).

- Browsers allow screen capture only on `https://` pages or on `localhost`, and only on a computer. On iPhone and Android the presenter view says so. A future app can be the sender: the protocol is in [SPECCHIO.md](SPECCHIO.md).
- Your device sends one copy per screen: about 6 Mbit/s upload in total, up to 1920×1080, up to 24 frames per second (15 with three or four screens). Tuned for sharp text, not for films.
- Tab audio is optional and off at first. A screen that nobody has clicked may stay silent: the presenter view tells you.
- Tested with real video between separate current Chrome instances on one computer. The relayed path was tried with a minimal test TURN server, not with coturn. Not yet tried on real TVs, on Firefox or Safari, or across networks.

## Updating a running service

Rooms live in memory: stopping the service ends them. Maintenance mode makes sure there are none, and that none opens until you are done. On the server itself, with the admin key:

```bash
# Closes the door only if no room or rehearsal is open; otherwise 409 with their names.
curl -s -X POST -H "x-admin-key: $KEY" -H 'content-type: application/json' \
  -d '{"azione":"entra"}' http://127.0.0.1:4173/gestione/api/manutenzione
```

- While it is on, opening rooms and pairing screens or glasses answers 503, and `/gestione` says "Aggiornamento in corso, riprova tra poco". `GET` on the same address returns `sale` (open rooms) and `inCorso` (requests still being answered): stop the service only when `attiva` is still true and `inCorso` is 0. If `attiva` is false the 15 minutes ran out and a real room may be open: `entra` again first.
- To start the new version with the door closed, `touch /run/differen-live-manutenzione` before starting it (`DIFFEREN_LIVE_MANUTENZIONE_FILE` in the systemd unit). Then `entra` again: the answer contains `prova`, a pass. Requests carrying it in `x-prova-manutenzione` can open a room to try the new version; nobody else can.
- When the checks are done, remove the file and send `{"azione":"esci"}`. Trial rooms close there. If the checks fail, go back to the old version: no real room was ever opened on the new one.
- It ends by itself after 15 minutes, counted from the file for a service that restarts: an interrupted update cannot leave the service closed for good. Repeat `entra` to renew it.

## Format

Everything we add to a Hype file lives in comments that Hype ignores, next to a static alternative it shows: see [FORMATO.md](FORMATO.md). Check a deck with:

```sh
node copione/src/cli.ts verifica examples/parco-fiumelento.hype.md --marchio examples/marchi/fiumelento
```

Read [THREAT-MODEL.md](THREAT-MODEL.md) before exposing the server to the internet.

differen live! is an independent project, not affiliated with Omarchy or Hype.
