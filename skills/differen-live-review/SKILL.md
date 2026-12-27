---
name: differen-live-review
description: |
  Review a differen live! or Hype deck before it is shown or sent: format,
  directives, brand, sources and readability. Use after writing or changing a
  deck, or when someone asks whether a deck is ready.
---

# Review a deck

Run the two checks. They see different things and neither replaces the other:

```sh
hype check deck.md --json
node copione/src/cli.ts verifica deck.md --marchio <brand folder> --json
```

`verifica` exits 0 when there is nothing to fix. Each finding has `slide`
(0 means the whole deck), `regola`, `problema`, `proposta` and `automatica`.

1. Run `verifica` again with `--correggi`. It applies only the certain fixes
   (front matter colours and font, colours in drawings, exclamation marks, brand
   declaration) and leaves the rest of the file untouched. It writes the file, so
   do this on a file you may change.
2. Fix the remaining findings yourself, following `proposta`. When a slide is over
   its limits, split it or move detail to the notes; do not shorten words.
3. Look at it: `hype render deck.md -o slides/`, and the live view with
   `node scripts/demo.ts 4173 <deck>` for decks in `examples/`.
4. Read the titles alone. If they do not tell the story, that is a finding.

## What the code cannot see

- A number whose source exists but does not say that. Open the source.
- A reading date that is formally present but too old for the claim.
- Speaker notes that would embarrass someone if the file were forwarded: notes
  never reach the audience, but they are in the Markdown file.
- A canvas that would work just as well as a list. Suggest removing it.

Report what you changed, what you left and why, slide by slide. Do not call a
deck ready if you skipped a check; say which one and why.
