---
name: The RAG Observatory
description: A bright, friendly search box over your files, with the answer and the line it came from side by side.
colors:
  bg: "#FFFFFF"
  surface: "#FFFFFF"
  surface-raised: "#F7F7F7"
  sunken: "#F2F2F2"
  border: "#EBEBEB"
  border-strong: "#8C8C8C"
  fg: "#222222"
  fg-muted: "#6A6A6A"
  ink: "#222222"
  ink-fg: "#FFFFFF"
  accent: "#EE5A1F"
  accent-strong: "#D64A12"
  accent-fg: "#FFFFFF"
  accent-soft: "#FFF0E8"
  accent-text: "#B03A0B"
  marker: "#FFE3D1"
  marker-fg: "#222222"
  warning: "#965800"
  danger: "#C1272D"
  bg-dark: "#161616"
  surface-dark: "#1E1E1E"
  surface-raised-dark: "#262626"
  sunken-dark: "#2C2C2C"
  border-dark: "#363636"
  border-strong-dark: "#808080"
  fg-dark: "#EDEDED"
  fg-muted-dark: "#A8A8A8"
  ink-dark: "#EDEDED"
  ink-fg-dark: "#161616"
  accent-dark: "#FF7A3D"
  accent-strong-dark: "#FF9260"
  accent-fg-dark: "#161616"
  accent-soft-dark: "#40261A"
  accent-text-dark: "#FFA880"
  marker-dark: "#FFD6BA"
  warning-dark: "#F0C062"
  danger-dark: "#FF8C8C"
typography:
  display:
    fontFamily: "Figtree, system-ui, sans-serif"
    fontSize: "4.25rem"
    fontWeight: 800
    lineHeight: 1.02
    letterSpacing: "-0.04em"
  page-title:
    fontFamily: "Figtree, system-ui, sans-serif"
    fontSize: "2.5rem"
    fontWeight: 800
    lineHeight: 1.25
    letterSpacing: "-0.035em"
  answer:
    fontFamily: "Figtree, system-ui, sans-serif"
    fontSize: "1.75rem"
    fontWeight: 700
    lineHeight: 1.35
    letterSpacing: "-0.02em"
  answer-long:
    fontFamily: "Figtree, system-ui, sans-serif"
    fontSize: "1.3125rem"
    fontWeight: 500
    lineHeight: 1.6
  panel-title:
    fontFamily: "Figtree, system-ui, sans-serif"
    fontSize: "1.125rem"
    fontWeight: 800
    lineHeight: 1.4
    letterSpacing: "-0.01em"
  stat:
    fontFamily: "Figtree, system-ui, sans-serif"
    fontSize: "1.75rem"
    fontWeight: 800
    lineHeight: 1.25
  body:
    fontFamily: "Figtree, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: "Figtree, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 600
    lineHeight: 1.43
rounded:
  DEFAULT: "0.75rem"
  card: "1.25rem"
  panel: "1.5rem"
  full: "9999px"
components:
  button-primary:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.ink-fg}"
    rounded: "{rounded.full}"
    padding: "0 1.25rem"
    height: "2.75rem"
  button-ask:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-fg}"
    rounded: "{rounded.full}"
    padding: "0 1.5rem"
    height: "3.25rem"
  button-ask-hover:
    backgroundColor: "{colors.accent-strong}"
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.fg}"
    rounded: "{rounded.full}"
    padding: "0 1.25rem"
    height: "2.75rem"
  button-danger:
    backgroundColor: "{colors.danger}"
    textColor: "#FFFFFF"
    rounded: "{rounded.full}"
  chip:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.fg}"
    rounded: "{rounded.full}"
    height: "2.5rem"
  chip-selected:
    backgroundColor: "{colors.ink}"
    textColor: "{colors.ink-fg}"
    rounded: "{rounded.full}"
  field:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.fg}"
    rounded: "{rounded.DEFAULT}"
    padding: "0.75rem 1rem"
  panel:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.fg}"
    rounded: "{rounded.panel}"
    padding: "1.75rem"
  stat:
    backgroundColor: "{colors.surface-raised}"
    textColor: "{colors.fg}"
    rounded: "{rounded.card}"
  nav-item-active:
    backgroundColor: "{colors.sunken}"
    textColor: "{colors.fg}"
    rounded: "{rounded.full}"
    height: "2.5rem"
  marked-sentence:
    backgroundColor: "{colors.marker}"
    textColor: "{colors.marker-fg}"
---

# Design System: The RAG Observatory

## Overview

The RAG Observatory should feel like a product thousands of people open every day: white, soft, rounded and obvious, in the family of Notion and Airbnb rather than developer tools. The page is mostly white space. The one search bar is the centre of gravity, the files are shown as friendly covers instead of rows of names, and the answer sits next to the passage it came from with the supporting sentence marked in peach.

Two jobs share the app and are kept apart. **Asking and adding** (the home page, Ask, Files) is for everyone and stays nearly wordless. **Operating** (Indexes, Dashboard, Settings) is for the admin; there the same components carry more numbers, but every page still follows one structure: a title, one sentence, the actions, then content in panels.

## Colors

### Primary

- **Ink** `#222222` (dark: `#EDEDED`): every button except asking, selected chips, the active tab. Black buttons keep orange rare.
- **Orange** `#EE5A1F` (dark: `#FF7A3D` with dark text): the Ask button and nothing else that is clickable. White text on it reaches only 3.4:1, so it is used at the large button size (18.66px bold and up) only.

### Secondary

- **Peach marker** `#FFE3D1`: the sentence in a source that supports the answer, and text selection. Nothing decorative is peach.
- **Accent soft / text** `#FFF0E8` / `#B03A0B`: small tags tied to the answer ("Found in 2 files", "Used"), and the numbers that tie an answer to its passages: the citation in the answer and the badge on the passage card are the same small round chip.

### Neutral

White page and surface, `#F7F7F7` for raised areas (stats, the open trace), `#F2F2F2` for sunken controls (segmented toggles, the active nav item), `#EBEBEB` hairlines, `#8C8C8C` field and secondary-button borders, `#6A6A6A` muted text, `#222222` text.

### Status

Green for "running" and "best" (`#167A52` on a 15% tint), `#965800` warning, `#C1272D` danger. Danger appears only on the confirmation step of a destructive action.

### Named Rules

- **One orange thing per screen.** If two things are orange, one of them is wrong.
- **Peach means evidence.** It is never a highlight colour for design's sake.

## Typography

Figtree, self-hosted (`src/app/fonts/figtree-latin.woff2`, Latin subset, variable weight). One family for everything, so hierarchy comes from size and weight: extra-bold for titles and numbers, bold for answers, regular for reading. Monospace only for IDs, fingerprints and raw trace data.

### Hierarchy

- Display, home page only: 2.75rem on phones to 4.25rem, extra-bold, tight tracking.
- Page title: 2.25rem to 2.5rem, extra-bold.
- Answer: 1.75rem bold; answers over 140 characters drop to 1.3125rem medium so a paragraph stays readable.
- Panel title: 1.125rem extra-bold, with one muted sentence under it.
- Stat value: 1.75rem extra-bold, tabular figures.
- Body 1rem; labels and meta 0.875rem.

### Named Rules

- **No labels above headings.** A heading says what the section is; a small uppercase kicker above it is noise.
- **Numbers line up.** Right-aligned table cells and stats use tabular figures.

## Layout

The signed-in app uses one sticky header: logo, the search bar (question plus "Look in"), the nav (Files, Indexes, Dashboard, Settings; Indexes and Settings only for the admin) and the account menu. Content is at most 90rem wide.

- **Home:** headline, the big search bar, example chips, a gallery of four example files each with a marked answer, three steps, one call to action.
- **Ask, start:** a centred question, your conversations, and your files as covers.
- **Ask, answer:** the answer card and "Where it says so" on the left; a compact list of the files it looked in, with the ones it used tagged, on the right. Earlier turns of the conversation sit above the card as quiet grey rows; the follow-up field sits inside the card, under the answer. Below the files on the right, your other conversations.
- **Files:** covers in a grid, or a details table; adding files opens a side sheet, and so does pressing a file: what it is, who can search it, "Ask about this file" and delete. The sheet closes as soon as the files are handed over: a dock at the foot of the page, on every signed-in page, shows them being sent and read and how it ended, with "Try again" for what a failure left out.
- **Indexes:** the index answering questions now, then your indexes as cards, then the recipe comparison. "New index" opens a side sheet with three numbered steps: recipe, settings, cost.
- **Dashboard:** your activity as four stats, then the server in tabs (Overview, Speed, Requests, Traces).
- **Settings:** a side menu (Chat model, Search, Server) beside a column of panels; on phones the menu becomes a row of tabs.
- **Account:** reached from the account menu, for everyone: your details, change password, and "Sign out everywhere" behind a confirm step.
- **Preview builds** say so: a note under the sign-in card, a small pill in the corner everywhere else.

### What stays closed

Scores, ranks and chunk IDs sit behind "Details" on each source; passages the answer neither cites nor is echoed by, behind "Show N other passages"; an earlier answer beyond its first two lines, behind its row; the raw trace behind "Raw data"; extra recipes behind "Show all 11 recipes".

## Elevation & Depth

Mostly flat: panels are white with a hairline border. Shadows are kept for things that float above the page.

### Shadow Vocabulary

- `card`: the answer card and the selected segment of a toggle.
- `float`: the search bar, menus, toasts and the side sheet.

## Shapes

Everything clickable is a pill. Fields use 0.75rem corners, cards 1.25rem, panels 1.5rem. File covers are generated SVGs: a tilted white page on a pastel tint picked from the file name, with a coloured tag for the type (PDF red, Word blue, Notes amber and so on).

## Components

### Buttons

Black primary, outlined secondary, plain ghost, orange Ask. A destructive action starts as an outlined red-text button ("Delete all files") and only its confirmation is solid red. Buttons show a spinner and stay the same width while busy.

### Inputs

`.field`: 1px `#8C8C8C` border, 0.75rem corners, border turns to text colour on hover and focus. Selects carry their own chevron. Toggles are pill switches; numeric settings save when the field loses focus.

### Focus

A 2px outline in the text colour, offset 2px, on every focusable element.

### Navigation

Header links are pills; the current page gets the sunken grey. Tabs inside a page are chips, and the selected one is black. Arrow keys move between tabs.

### Panels, stats, tables and feedback

- `Panel`: white, hairline border, 1.5rem corners, title plus one sentence, actions top right.
- `Stat`: raised grey tile with a muted label, a large number and an optional hint.
- `DataTable`: hairline rows, grey header row, right-aligned numbers, scrolls sideways on phones.
- `EmptyState`: dashed panel with an icon, one line of explanation and the action that fixes it.
- `Toast`: a black pill at the bottom centre ("Saved", "Now answering with hnsw-9031"), gone after a few seconds.
- `Sheet`: a white panel that slides in from the right over a dimmed page; Escape closes it.
- Loading placeholders take the shape of what is coming (cover tiles, rows), never a lone spinner on a blank page.

### Citations and follow-ups

- A citation is a 1.5rem round chip in accent soft with the passage number, placed after the full stop of the sentence it supports. Pressing it shows that passage (revealing it if it was tucked away) and rings its card in orange for two seconds. On hover the chip inverts; it never turns solid orange.
- Each passage card carries the same chip beside its title, so the numbers match by sight.
- The follow-up field is a sunken pill with a round black send button: black, because the orange Ask button in the header is still on screen.
- "Searched for …" appears in small muted type under the question only when a follow-up was restated before searching.

### Who can search a file

Every file says it in the same two ways everywhere: a lock and "Only you", or the people icon and "Everyone". The add-files form says which it will be before anything is sent.

### Marked sentence

The supporting sentence in a source is wrapped in `mark.marked`: a peach background that draws in from the left once. It is chosen in the browser by shared words (`src/lib/utils/evidence.ts`) and left unmarked when the match is weak.

### Other motion

Results rise in by a few pixels and fade in. Everything respects reduced motion.

## Do's and Don'ts

### Do:

- Say it in one sentence. Detail is one press away.
- Name things by what people want ("Files", "Where it says so", "Second reading"), and keep technical names (RRF, HNSW, NDCG) in tables and details.
- Explain a limit where it bites: who can search a file at upload, the index lab on the hosted server, a file over the size limit when it is chosen.
- Give every action visible feedback: a toast, a progress bar, or a changed state.

### Don't:

- Bring back gradients, glow, glass, gradient text, constellation lines or grids of icon cards.
- Use orange for anything but asking, or peach for anything but evidence.
- Show a file without saying who can search it, or delete anything in one press.
- Put white text on orange below the large button size.
- Show a page without its title and one-sentence explanation.
