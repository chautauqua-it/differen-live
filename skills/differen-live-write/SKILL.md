---
name: differen-live-write
description: |
  Write or extend a differen live! deck: a Hype presentation with a company
  brand, live widgets, step-by-step lists or a zoomable canvas. Use together with
  the `hype` skill, which covers the slide format itself.
---

# Write a deck

The file is a Hype presentation. Follow the `hype` skill for format, media and
export; `FORMATO.md` in the differen live! repository is the reference for what
follows.

## Order of work

1. Ask for, or infer, the audience, the minutes and the one thing they must
   remember. Write that sentence down: every slide has to serve it.
2. Read the brand's `marchio.json` if there is one: `tono`, `limiti`, `layout`.
3. Write the titles first, as conclusions ("The mill is the busiest gate", not
   "Visits by gate"). Read alone, the titles must tell the story.
4. Fill in the slides. Put what you would say aloud in the speaker notes, with
   `Fonte: …` for every number that is not in a widget.
5. Hand over to `differen-live-review`.

## Choose the form from the content

| You have | Use |
|---|---|
| one to four figures that carry the message | `numeri` |
| amounts to compare | `barre`, with `evidenza` on the one you talk about |
| a change over time | `linea` |
| the state of several things | `sinottico` |
| phases with dates | `tappe` |
| exact values people will look up | a plain table |
| an argument built one point at a time | a list with `passi` |
| a place, process or architecture where position matters | `tela` |

A widget is a directive on one line, a blank line, then the table that holds the
data. Always give `fonte` and `letto`, the day the data was read. If you do not
know them, ask; never make them up.

## Canvas

Most decks do not need one. Use it when "where are we?" is a real question.

- One `tela` slide with a 16:9 drawing (`viewBox="0 0 1600 900"`) that explains
  itself in Hype. Then one ordinary slide per place, each with a `luogo`.
- Three to seven places, all the same size, `l` between 18 and 26, not
  overlapping. Leave the top left free for the title.
- Slide order is the guided path: keep consecutive places close to each other.

## Do not

- Put content only inside a comment: Hype and the PDF would not show it.
- Use literal colours in an `svg`: use `var(--accent)` and the other theme names.
- Animate for decoration. `passi` is for pacing an argument, nothing else.
