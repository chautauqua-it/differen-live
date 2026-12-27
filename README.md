# differen live!

**Presentations that stay alive.** A team of AI agents drafts your deck with you, you present it live with your audience taking part, and whoever receives it can open it until you revoke it.

> Early prototype. It runs locally, there are no packages to install yet, and formats may change.

Made to be a companion to [Hype](https://github.com/omacom/hype), the presentation app of [Omarchy](https://omarchy.org): decks are plain Hype Markdown, so you can write and edit them in Hype and present or share them from here.

## What works today

- **Script (`copione/`)**: Director, Author, Verifier and Difficult customer roles work on a deck in rounds. The Verifier sends back numbers that have no source.
- **Hype Markdown**: import and export, checks, front matter, media options and speaker notes.
- **Live session**: room screen, presenter view on a phone with notes, and an audience page, all in sync.
- **Polls**: open them live, vote through a QR code, watch the results on screen.
- **Personal links**: signed, expiring and revocable.
- **From a question to a slide**: the audience asks and votes, the presenter approves, and one slide is drafted only from the deck and its sources. Only the presenter sees the preview, then shows, redoes or discards it. If the answer is not there, it says so.
- **Marked PDF**: every download carries a visible and an invisible code for its recipient.

## What is next

- The deck that keeps answering after the meeting, only from approved content.
- A rehearsal room with an audience of agents.
- One story in many versions: by duration, audience and language.
- From the room to the project: questions and decisions become tasks.
- Shared brand identity, skills for agents, live widgets, and a zoomable canvas where it helps.

Honest limit: nobody can prevent a photo of a screen. Marks make copies traceable, not impossible.

## Try it

Requires Node.js 22.18 or later. No dependencies to install.

```sh
npm test
npm run demo
```

The demo prints three local addresses: room screen, presenter view and voting page. The interface and most code comments are in Italian for now.

## Layout

| Folder | Content | Licence |
|---|---|---|
| `client/` | Block schema, Hype import/export, HTML renderer | MIT |
| `server/` | Links, revocation, marked PDF, live channel, QR | AGPL-3.0-or-later |
| `copione/` | Agent roles, rounds, verification, model providers | AGPL-3.0-or-later |
| `deploy/` | Example systemd unit and nginx configuration | AGPL-3.0-or-later |
| `examples/` | A neutral example deck | MIT |

Model access is up to you: set `COPIONE_LLM_CMD` to a command that reads a JSON prompt and prints text. `copione/scripts/llm-claude.sh` is an example for local trials only: do not use it at a public event, see section 6 of the threat model. Try the question flow with `node scripts/demo.ts 4173 biblioteca-quartiere`.

Read [THREAT-MODEL.md](THREAT-MODEL.md) before exposing the server to the internet.

differen live! is an independent project, not affiliated with Omarchy or Hype.
