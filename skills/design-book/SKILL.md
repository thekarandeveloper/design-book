---
name: design-book
description: Design on a Design Book board (a .designbook file plus the .designbook folder beside it). Change the page a frame points at when asked to design or fix it, or make three genuinely different versions when options are asked for. Works for web, iOS and Android projects, reusing the app's existing components and real measurements. Use when the user says "in design", "design mein", "design book mein", "in the book", "in canvas", "canvas mein", points at a frame or a page and asks to design or change it, gives a reference image, asks for options or versions of a screen, hero, section, component or layout, or wants to try a design before building it in the app.
---

# Design Book

The board shows the project's own pages and the pages designed on it. Designing here is
changing those files, and a frame redraws as its file is saved.

## Start here, every time

1. Read `.designbook/CLAUDE.md`. It is written by the board and is always current: the **design
   targets**, the project's colours, faces and corners by what they are for, every frame with
   the file behind it, the moodboard's decisions, the parts already made.
2. Say which frames you are working on, so the person sees it happening:
   `printf '%s\n' exp:03-story > .designbook/.working; echo pages > .designbook/.open`
3. Do the work below. Check it, look at it, then `rm -f .designbook/.working`.

```sh
B="localhost:$(cat .designbook/.port)/__api"      # while the board is open
```

No `.port`, or nothing answering: the board is not open. Open the `.designbook` file in the
editor, or run `node <extension>/app/tools/cli.mjs serve <board file> --detach`, where the
extension is `~/.vscode/extensions/*design-book*`. The files can be edited either way.

## Design to the targets

If `.designbook/CLAUDE.md` has "Design targets", they are the brief: what the page must make
happen, what wins when two things pull apart, how far to go with motion, density and new ideas.
They outrank your taste. A section can have its own. Before you say you are done, go down the
list and check each one, and say in one line what you did for the first two.

None set, and the ask does not say what the page is for: pick the nearest goal, say which you
picked, and carry on. Do not stop to ask. `GET $B/targets` lists every option. Set them only when
asked to: `PUT $B/targets {"goal":"marketing","priorities":["conversion","cost"],"motion":"subtle"}`,
with `"section":"<id>"` for one section.

## Make a page in one call, then design it

Never write a page from nothing. About eighty finished parts and a set of whole pages are
already in the project's own look, light and dark, at phone and desktop width.

```sh
curl -s "$B/kit?kind=web"            # or ios, android, social, base: every part with its props
curl -s "$B/kit?name=WebHero"        # one of them

curl -s $B/compose -d '{"recipe":"landing","title":"Home","set":{"WebHero":{"title":"..."}}}'
curl -s $B/compose -d '{"title":"Plans","blocks":[{"use":"web/WebNav","props":{"brand":"Plate"}}]}'
curl -s $B/compose -d '{"page":"exp:03-home","recipe":"pricing","title":"Plans"}'   # fill a frame
curl -s $B/compose -d '{"group":"hero","pages":[{...},{...},{...}]}'                # options
```

- Recipes: `landing`, `pricing`, `dashboard`, `sign-in`, `ios-home`, `ios-settings`,
  `ios-welcome`, `ios-paywall`, `android-list`, `post`.
- `set` changes a part of the recipe by name, `Name#2` is the second one, `null` drops it.
- `width` and `height` for another size: the web parts rearrange themselves at 390.
- A wrong name or prop is refused with the right ones listed, and nothing is written. All the
  mistakes come back at once, so fix them all and send it again.
- The answer says whether each page compiled. Do not read the file back to find out.

What comes out is an ordinary `.astro` file. **A recipe left as it came is a template, not a
design.** Open it and do the part only you can do: the real words, the project's own pictures
(`/@repo/path/in/repo.png`), real numbers, and one layout decision that belongs to this product
and would look wrong on another. Rearrange, cut and replace blocks freely. Leave out what there
is nothing true to put in: an invented quote or figure is worse than no section.

## The design system and the moodboard are binding

- **Every colour, face and corner is a name from "Draw with these"** (`var(--db-primary)`, or the
  project's own `var(--name)`), or a `color-mix()` of two of them. Never a hex. The check reports
  anything else.
- **Every size comes from something that exists**: open the component and take the number.
- **A moodboard note is an instruction.** "Row height 44, checkbox left" is not a mood. A name
  in a prompt that you do not know is a file in `.designbook/refs/`.
- **If it cannot be built from these, say so in one line first**, then do the rest.
- The project's own components come before the kit, where the board can run them: a web page
  imports them from `/src/...`. `.designbook/studio.json` lists them with their props.
- Colours read wrongly for the whole project (the wrong one is the action colour): the person
  sets it on the Design system page, or `PUT $B/system {"role":"primary","value":"--brand"}`.

For a post, a thumbnail or a poster the moodboard leads. Take the colours and the faces from the
design system, and not an app's layout rules.

## It must not look like a machine made it

Unless the ask says otherwise: no em dashes, no emojis, no outline illustration, no icons as
decoration, no gradient mesh, no glow, no blobs, no slanted word in a heading, no row of three
identical cards because three is easy. Solid shapes, real type, the project's own words and
pictures. Where there is nothing to show, show less.

## Change what was asked, and nothing else

One frame was named: one file changes. Change those lines, do not rewrite the file, and do not
read back what you just wrote. A frame of the project itself (`live:/route`) is the project's own
source: change it there, never as a copy under `.designbook/`.

**Three versions, only when versions are asked for** ("options", "ideas", "ways to"). Three
different answers to the question, not three shades of one: if you cannot say in one sentence how
each differs in approach, they are not versions yet. What they share is identical, so the thing
being chosen is the only thing that moves. Send them in one `compose` with a `group`.

## Writing the file

```astro
---
import Screen from '@kit/base/Screen.astro';
import Stat from '@board/parts/Stat.astro';
---
<Screen title="Home" device="iphone">...</Screen>
<style> .mine { color: var(--db-text); } </style>
```

- `Screen` is in the page file, never only inside a part: the board reads the size from it.
  `device` is `iphone`, `android`, `ipad`, `laptop`, `web` or `none`. Never pass `bezel`: the
  device drawn round a frame is the board's switch.
- `grow` for a page as long as its content. A post or a poster keeps its size and crops.
- An iOS navigation bar and an Android top bar draw the status bar themselves. Do not add one.
- Anything written twice becomes `.designbook/parts/Name.astro`, one line at the top saying what
  it is, imported as `@board/parts/Name.astro` and usable in compose as `"use":"parts/Name"`.
- Styles go in the page's own scoped `<style>`, never `is:global`.
- Sizes: iPhone 393 x 852, Android 360 x 800, iPad 834 x 1112, desktop 1440 x 900. 1pt = 1dp =
  1px here. Body text is 17 on iOS, 14 on Android, 16 on the web, and stays different.
- **A screen built from Swift or Kotlin: read `native.md` beside this file first.** Do not build
  the app or open a simulator for it.

## Motion

Only as far as the targets say. `@kit/base/Reveal.astro` for an entrance (`rise`, `fade`,
`scale`, `wipe`, `slide`, with `stagger`), `@kit/base/spring.ts` for a spring as CSS. Every moving
thing has a still state under `prefers-reduced-motion`; Reveal has one already.

## Check it, then look at it

```sh
curl -s $B/check  -d '{"page":"exp:03-home"}'                               # or "pages":[...]
curl -s $B/export -d '{"page":"exp:03-home","look":true}'      # then read `file` in the answer
```

The check finds words that cannot be read, anything cut off, small targets, missing pictures,
colours and faces from outside the system, and breaches of the targets. Fix what it finds and run
it again. It does not see a row that wrapped, a bar under the home indicator or a dull page, so
open the picture too, every time.

## The rest of what the board answers

| Call | For |
|---|---|
| `GET studio`, `board`, `project`, `palette` | frames and files, sections, components, colours in use |
| `POST frame/new {"title","width","height"}` | an empty frame |
| `POST frames/rename {"frames":[{"page","title"}]}` | many at once: a rename changes the id |
| `POST frame/move {"page","section","after" or "to"}` | a section by id or name; a new name makes it |
| `POST frame/delete {"page"}`, `ref/delete {"name"}` | to `.designbook/.trash/`, never destroyed |
| `POST scan {"page"}`, `element {"page","i"}`, `shot {"page","i"}` | what is on a frame, one element in full, a picture of it |
| `GET history`, `POST history/revert {"sha"}` | the board's own commits, and going back forwards |
| `POST export {"page","format","scale"}` | a file for the person, on their Desktop. Only when asked for |
| `POST setup {}` | scan the project again for new pages |

`page` is a frame id, a file name or a title. A page made here is `exp:<file name>`, a page of the
project is `live:<route>`.

## A prompt that comes from the board

It names the frame, the element, `code:` (the file and line), what it looks like, what the check
found (`wrong:`), the targets, and a picture. Open that file at that line and change it there. Do
not search for it and do not read the project. Read the picture only if the words are not enough.
The last line says who does it: `design-edit` for one value, `design-build` for one component, no
line means you.

## Git

Never run git for the board's own files. The board commits and pushes them, commits only, saves
without committing, or hides them from git altogether, whichever the person chose. Your own code
is yours to commit as usual.

## When a version wins

Build it in the project's own page, in the project's own patterns and components, not as a copy of
the experiment's markup. `POST $B/setup {}` brings the new page onto the board. Then ask whether to
delete the ones that lost.

## What has been sent back before

Each of these was handed over and rejected, so each is a default now.

- **Use the platform's own components.** On an iOS screen: the app's design-system controls
  and the kit's `@kit/ios/*`. Not a web idiom wearing iOS colours. An `x` in a grey disc, a
  chip, a pill, a badge: these read as web or as Material and they were rejected on sight.
  A sheet on iOS is dismissed by its grabber or by a chevron pointing down, so draw that.
- **One row stays one row.** A sheet whose detent is fixed has only the slack its layout
  already has, and its content does not scroll. A second row does not fit: it pushes the
  action bar onto the home indicator, or it forces the detent up and the screen behind
  loses the same points. Both were rejected. Design inside the row that exists.
- **Compact.** A new control is the width of its own words and no more. Adding height to a
  screen to fit an idea is the idea failing, not the screen.
- **Do not shout an affordance.** A tinted pill around a word says "press me" four times
  over. A colour on the word, or a small chevron after a title, is enough and is what the
  platform does. The loudest version was rejected in favour of the quietest one that still
  reads.
- **Balance the row.** If one end holds a 36 button and the other holds two, make both ends
  the same width so what is between them is on the middle of the screen. Centre things by
  laying the sides out at equal widths in flow, not by absolutely positioning an overlay.
- **A dismiss sits on the left.** Same place, same shape, in every option of a set.
- **A set of options differs in one thing.** Everything a set shares is kept identical so
  that the thing being chosen is the only thing that moves. Build that shared part once,
  as a part, and let each option carry only its own difference.
- **No white photo box on a coloured screen.** A product packshot shot on white, dropped
  into a white tile on a saturated page, reads as pasted in.
  Tint the tile with the page's own light role and multiply the photo onto it, or cut the
  product out and stand it on the app's own translucent tile or straight on the card.

## Finish

Say in one line what changed, which targets it serves and how, and what the check found that you
left. For versions, one line on what each is trying. For a native screen, the files it was built
from and what the code could not settle.

When the board itself misbehaves, record it and carry on:
`"$HOME/.designbook-note" "what happened, and what did not fix it"`. Only what the board did, never
a mistake of your own.
