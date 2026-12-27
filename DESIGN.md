---
name: The RAG Observatory
description: An old university's press, printing in one warm red on ivory paper.
colors:
  # Light theme. Source: frontend/src/app/globals.css (RGB triplets), named in frontend/tailwind.config.ts.
  bg: "#FFFCF7"
  surface: "#FFFFFF"
  surface-raised: "#FFF5EC"
  sunken: "#F7EEE4"
  border: "#ECE2D6"
  border-strong: "#8F8590"
  fg: "#1B1430"
  fg-muted: "#564C5F"
  ink: "#1B1430"
  ink-fg: "#FFFFFF"
  accent: "#D63C16"
  accent-strong: "#A82A0B"
  accent-fg: "#FFFFFF"
  accent-soft: "#FFF0E8"
  accent-text: "#A82A0B"
  marker: "#FFE9D6"
  marker-fg: "#1B1430"
  selection: "#FFD2BD"
  selection-fg: "#1B1430"
  success: "#176C4A"
  success-fg: "#FFFFFF"
  warning: "#965800"
  danger: "#9B1C31"
  danger-fg: "#FFFFFF"
  gold: "#D08C22"
  # Dark theme: the same token names in code, set on the .dark class.
  bg-dark: "#161020"
  surface-dark: "#1F182E"
  surface-raised-dark: "#281F3A"
  sunken-dark: "#100B18"
  border-dark: "#3A2F4E"
  border-strong-dark: "#847896"
  fg-dark: "#F6EFE6"
  fg-muted-dark: "#B8AEBE"
  ink-dark: "#F6EFE6"
  ink-fg-dark: "#161020"
  accent-dark: "#FF7A52"
  accent-strong-dark: "#FF9673"
  accent-fg-dark: "#161020"
  accent-soft-dark: "#461E14"
  accent-text-dark: "#FF9E7C"
  marker-dark: "#4A2816"
  marker-fg-dark: "#FFE2CC"
  selection-dark: "#FFD6BA"
  selection-fg-dark: "#1B1430"
  success-dark: "#6FD3A8"
  success-fg-dark: "#161020"
  warning-dark: "#F0C062"
  danger-dark: "#FF8096"
  danger-fg-dark: "#161020"
  gold-dark: "#E8B254"
typography:
  display:
    fontFamily: "Castoro, Georgia, serif"
    fontSize: "5.375rem"
    fontWeight: 400
    lineHeight: 1
    letterSpacing: "-0.022em"
  headline:
    fontFamily: "Castoro, Georgia, serif"
    fontSize: "3rem"
    fontWeight: 400
    lineHeight: 1.08
    letterSpacing: "-0.015em"
  section:
    fontFamily: "Castoro, Georgia, serif"
    fontSize: "2rem"
    fontWeight: 400
    lineHeight: 1.25
    letterSpacing: "-0.012em"
  title:
    fontFamily: "Castoro, Georgia, serif"
    fontSize: "1.5rem"
    fontWeight: 400
    lineHeight: 1.25
    letterSpacing: "-0.01em"
  reference:
    fontFamily: "Castoro, Georgia, serif"
    fontSize: "1.0625rem"
    fontWeight: 400
    lineHeight: 1.5
  numeral:
    fontFamily: "Castoro, Georgia, serif"
    fontSize: "1.25rem"
    fontWeight: 400
    lineHeight: 1.4
  body:
    fontFamily: "Hanken Grotesk, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.55
  reading:
    fontFamily: "Hanken Grotesk, system-ui, sans-serif"
    fontSize: "1.0625rem"
    fontWeight: 400
    lineHeight: 1.7
  label:
    fontFamily: "Hanken Grotesk, system-ui, sans-serif"
    fontSize: "0.9375rem"
    fontWeight: 600
    lineHeight: 1.55
  small:
    fontFamily: "Hanken Grotesk, system-ui, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.43
  mono:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.71
rounded:
  mark: "5px"
  DEFAULT: "6px"
  card: "12px"
  panel: "16px"
  full: "9999px"
spacing:
  gutter-phone: "16px"
  gutter: "24px"
  row: "12px"
  group: "20px"
  section-inner: "32px"
  section: "56px"
components:
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-fg}"
    rounded: "{rounded.DEFAULT}"
    padding: "0 20px"
    height: "44px"
  button-primary-hover:
    backgroundColor: "{colors.accent-strong}"
  button-primary-large:
    padding: "0 28px"
    height: "54px"
  button-small:
    typography: "{typography.small}"
    padding: "0 16px"
    height: "36px"
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.fg}"
    rounded: "{rounded.DEFAULT}"
    padding: "0 20px"
    height: "44px"
  button-secondary-hover:
    backgroundColor: "{colors.surface-raised}"
  button-danger:
    backgroundColor: "{colors.danger}"
    textColor: "{colors.danger-fg}"
    rounded: "{rounded.DEFAULT}"
  field:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.fg}"
    typography: "{typography.body}"
    rounded: "{rounded.DEFAULT}"
    padding: "10px 14px"
  chip:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.fg}"
    rounded: "{rounded.DEFAULT}"
    padding: "0 14px"
    height: "40px"
  chip-selected:
    backgroundColor: "{colors.accent-soft}"
    textColor: "{colors.accent-text}"
  tab-selected:
    textColor: "{colors.accent-text}"
    typography: "{typography.label}"
    height: "44px"
  badge:
    backgroundColor: "{colors.sunken}"
    textColor: "{colors.fg-muted}"
    padding: "2px 8px"
  source-number:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-fg}"
    rounded: "{rounded.mark}"
    size: "18px"
  cited-words:
    backgroundColor: "{colors.marker}"
    textColor: "{colors.marker-fg}"
  card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.fg}"
    rounded: "{rounded.card}"
---

# Design System: The RAG Observatory

## Overview

**Creative North Star: "The Press, in Colour"**

An old university's press, brought up to date and printing in one warm red. The page is ivory paper, the text is ink, and the only colour is coral. Titles are set in a book serif of a single weight; everything a person works with is set in a plain grotesque. Fine rules do the work of boxes, sources are set as numbered references, steps are numbered lists, and one engraved plate stands where a page opens.

The mood is scholarly, calm and exact, and the one colour keeps it fresh. Pages to read are generous: one column with a margin beside it. Pages to work in are compact and familiar: Ask is a chat, the library is a table, settings are lines. The dark theme is the same press on dark paper, with a lighter coral, not a second look.

**Key Characteristics:**
- One colour, coral, on ivory paper with ink text.
- Castoro in one weight for titles and names; Hanken Grotesk for everything else.
- Hairlines between things; a coral rule at the head of a list; the double rule under the header.
- Sources as numbered references with the title in Castoro italic.
- One plate, engraved in coral, where a public page or a room opens.
- Flat pages. Only the example, a dialog, a menu or a message stands off the paper.

## Colors

Warm paper, a violet-black ink and one red. Tokens are declared once per theme in `frontend/src/app/globals.css` and used by name through `frontend/tailwind.config.ts`; the dark values are in the frontmatter under `-dark`.

### Primary
- **Press Coral** (`accent`, #D63C16): the main action, the current room, the number of a source, the rules at the head of lists, the crest, the lines of a plate, and the one series a chart is about.
- **Deep Coral** (`accent-text` and `accent-strong`, #A82A0B): links, numerals and chosen words; the hover of the main button; the darks of a plate.
- **Pale Coral** (`accent-soft`, #FFF0E8): the ground of what is chosen (a filter, a conversation, a menu entry) and of a passage just brought into view.
- **Evidence** (`marker`, #FFE9D6): the ground of cited words, and of the number that carries a result. The star in the crest borrows it; nothing else does.

### Tertiary
- **Star Gold** (`gold`, #D08C22): a star in a plate, and the dotted light that joins it to a telescope.

### Neutral
- **Ivory Paper** (`bg`, #FFFCF7): every page, the header, and the ground of the map.
- **White Sheet** (`surface`, #FFFFFF): fields, outlined buttons, cards, dialogs, menus.
- **Warm Sheet** (`surface-raised`, #FFF5EC): hovered rows, a question as it was asked, the list of conversations, two sections of the home page.
- **Well** (`sunken`, #F7EEE4): tracks, neutral badges, a pressed or disabled button, loading lines.
- **Hairline** (`border`, #ECE2D6): between rows, sections and columns.
- **Control Edge** (`border-strong`, #8F8590): the edge of fields and outlined buttons, axes, the pale ink of a chart.
- **Ink** (`fg` and `ink`, #1B1430): text, and the fill of a switch, tick or slider that is on.
- **Soft Ink** (`fg-muted`, #564C5F): descriptions, facts, captions.

### Status
- **Done** (`success`, #176C4A), **Take care** (`warning`, #965800), **Wrong** (`danger`, #9B1C31, a wine red). Each is text or an icon on a 5 to 10% tint of itself, always with words. Only `danger` fills a button: the second press that destroys.

### Named Rules
**The One Red Rule.** Coral is the only hue in use for action, place and emphasis. In a chart or a map it marks the one thing it is about; everything else is a tone of ink, told apart by shape, fill or dash.

**The Star Rule.** Gold belongs to a star and its light, inside a plate. It is never text, a warning, a highlight or a control.

**The Wine Rule.** An error is wine red with an icon and words. It is never coral, so it is never mistaken for an action.

**The Small Text Rule.** Plain `accent` text reads 4.5:1 on ivory and less on every tint, so it is only for the current room and "Sign in" in the header. Everywhere else coral text is `accent-text`.

## Typography

**Display Font:** Castoro, one weight and its italic (with Georgia)
**Body Font:** Hanken Grotesk, 400 to 700 and its italic (with system-ui)
**Mono Font:** the device's own, for prompts, factory strings and request numbers only

Both faces are kept in `frontend/src/app/fonts/` and wired in `frontend/src/app/layout.tsx`.

**Character:** Castoro speaks for the institution: the name, titles, names of things, numerals. Hanken Grotesk is the reader's hand: labels, controls, running text, numbers to compare.

### Hierarchy
- **Display** (`display`): the home headline only. It runs from 40px on a phone to 86px.
- **Headline** (`headline`): the title of a page, 40px on a phone. A post's question is 46px, a sign-in sheet's title 34px, a section title on the home page 46px.
- **Section** (`section`): the parts of a page, 28px on a phone.
- **Title** (`title`): groups of settings and panels (24px), entries in a list of posts or units (26 to 30px), a dialog (28px).
- **Reference** (`reference`, italic): the title of a file, a caption, a small title that runs into its paragraph. A question as it was asked is the same voice at 19 to 24px.
- **Numeral** (`numeral`): roman for steps and parts, in deep coral.
- **Body** (`body`): the interface. Help text stops at 50 to 54 characters.
- **Reading** (`reading`): posts and lessons, in a column of 34rem (about 70 characters; `.reading` in `globals.css`).
- **Label** (`label`): tabs, chips, quiet actions. Buttons and field labels are the same weight at 16px.
- **Small** (`small`): facts, hints, table headings.

### Named Rules
**The One Weight Rule.** Castoro is never bold and never slanted by the browser (`font-synthesis: none`). Size and space make a title; bold is for Hanken Grotesk.

**The Italic Name Rule.** Castoro italic names a thing or quotes a question: a file, a caption, what someone asked. Page, section and post titles stand upright.

**The Bare Heading Rule.** A heading stands alone, in sentence case. Its usual term may follow it, small and dotted; no label goes above it.

**The Figures Rule.** Numbers that are compared are tabular and set to the end of their column.

## Layout

One column of 80.5rem, with 16px at the sides on a phone and 24px from 640px, shared by the header, the page and the footer so that their edges line up (`frontend/src/components/layout/wrap.ts`).

- **Top of a page:** title, one sentence, the main action, and at the right the plate. Without a plate the action stands at the right.
- **Sections:** 56px, a hairline, 32px, the title. Rows in a list keep about 12px above and below.
- **Home:** a title column of 20.6rem beside the content, from 901px. Two sections ("Where to start", "Now ask your own files") lie on Warm Sheet from edge to edge; in the dark they lie on `surface`.
- **Pages with parts:** a sticky list of the parts at the left, 12 to 15rem wide, from 1280px (Settings and Account from 1024px). Below that a post, Indexes, How it works and Privacy have a bar under the header with the current part and a menu.
- **Ask:** fills the window under the header. Conversations (16rem), the exchange (at most 43.5rem of text, the box at its foot), evidence (26.5rem). The right column becomes a drawer below 1180px, the left one below 860px.
- **Phone:** the rooms go into a menu below 860px, or below 1000px where Build and Evaluate make them seven; rows of tabs and filters scroll sideways on one line and fade at the edge; tables drop columns into a second line under the title; panels rise from the bottom edge.

Targets are 44px for a finger: smaller controls extend their reach beyond what is seen. Every layout also runs from right to left.

## Elevation & Depth

Flat by default. Depth is a hairline or a change of paper; a shadow means that something stands off the page. Shadows are warm in the light and plain darkness in the dark, where the edge of a card is its hairline.

### Shadow Vocabulary
- **Card** (`box-shadow: 0 1px 2px rgb(27 20 48 / 0.04), 0 10px 28px -14px rgb(168 42 11 / 0.18)`): the sheet of signing in, and the thumb of a slider.
- **Float** (`box-shadow: 0 2px 6px rgb(27 20 48 / 0.06), 0 24px 48px -20px rgb(168 42 11 / 0.28)`): the example on the home page, dialogs, menus, messages, the uploads dock, the card on the map.

Behind a dialog the page is dimmed with ink at 40%, without blur.

### Named Rules
**The Paper Rule.** If it neither floats over the page nor is one whole thing to look at, it has no shadow and no card: set it between hairlines.

## Shapes

Barely rounded: controls, notes and frames 6px, cards and dialogs 12px, the sheet that rises on a phone 16px at its top. Badges and tick boxes are 4px, the square of a source number 5px. Full circles are for switches, slider thumbs, the avatar and marks on the map.

- **Hairline:** 1px. It divides; it does not enclose. Frames are kept for the map, code, fields and warnings.
- **Head rule:** 1px of coral above a table, a list of parts, a thread of steps or a set of references.
- **Double rule:** 3px over 1px of coral, 6px in all: under the header, and once more above the main list of Home and of Indexes.
- **Dashes:** only where something is missing or not there yet: the drop area, a step not started, a passage an index missed.
- **Icons:** drawn on a 24px grid with a 1.75px stroke and round ends (`frontend/src/components/ui/icons.tsx`).

## Components

The kit is in `frontend/src/components/ui/`.

### Buttons
- **Primary:** coral with white text (dark text in the dark theme), 600 weight, 44px high; 54px for the one that opens a page. Hover and press go to deep coral.
- **Secondary:** white with the control edge; on hover the edge turns to ink and the ground to Warm Sheet.
- **Ghost:** ink words with a 6% ink ground on hover. **Text link:** deep coral with a fine coral underline that thickens on hover.
- **Destroying:** the first press is a secondary button; it turns into wine red with a bin and says what goes.
- **At work:** keeps its width and focus, sinks to the Well and shows a turning ring. **Disabled:** the Well with soft ink.
- **Focus:** a 2px coral ring, 2px off, on everything the keyboard reaches.

### Choices
- **Tabs and segments:** words on a hairline, a 2px coral line under the chosen one.
- **Chips:** outlined, 40px. Chosen: pale coral with a 2px coral edge.
- **Switch, tick, slider:** ink when on. Coral is left to the action beside them.

### Cards and notes
- **Card:** White Sheet, 12px, shadow, and a hairline (the example has it in the dark only). Padding 20 to 40px.
- **Note:** between two hairlines. Success, warning and error have a frame of 6px on a 5% tint of their colour, with an icon.

### Fields
White with the control edge and 6px corners. Hover turns the edge to ink, focus gives it a coral ring, an error turns it wine red with the reason below. The label stands above in 600.

### Navigation
Crest and name at the left, five rooms in words (seven where the server has pipelines), then the reader. Where the site has a Support page, its name stands before the reader, set like a room but apart from them, and last in the menu of a phone. The current room is coral with a 2px line, in the same weight as the others; a 1px line draws itself under the one pointed at. The header is one and the same on every page, the sheets to sign in on included, and nothing in it moves from one page to the next. It sticks, 79px over the double rule and 56px below 860px, and is as wide as the column of 80.5rem, also on Ask, whose room under it goes from edge to edge. The crest is a coral shield with an open dome and a star (`frontend/src/components/brand/Logo.tsx`).

### References (signature)
A number, the file's title in Castoro italic, the place at the end of the line, and the cited words on the Evidence tint, which draws itself across once. The number is a small coral square in a list and a superscript in an answer. One that was found but not cited is only outlined. See `frontend/src/components/ui/Reference.tsx`.

### Thread of steps (signature)
A numbered list under a coral rule: a roman numeral, the step's name in 600, its term, what it produced at the right, a chevron. A press opens it in place. How it stands is told by a mark and words. See `frontend/src/components/ui/Thread.tsx`.

### Terms (signature)
The plain name first, then the usual term, small and dotted underneath; a press explains it beside the word, or in a sheet on a phone. See `frontend/src/components/ui/Term.tsx`.

### Tables and figures
Tables are a book's: a coral head rule, hairlines between rows, no uprights, the row's name in Castoro italic. A figure has its caption below: "Figure 1." upright, the sentence in Castoro italic. A table in a post has its number and name above.

### Charts and the map
Ink lines or square-ended bars on one axis, numbers written where they lie, coral for what the chart is about. Each kind of index has one shape everywhere (`frontend/src/components/charts/indexKinds.ts`). On the map, files differ by shape, fill and three tones of ink; the question and the rings of what it found are coral (`frontend/src/components/lab/`). Both always have words or a table with the same numbers.

### Engraved plates (signature)
Drawings made in code (`frontend/src/components/plates/`): coral outlines about 1 unit wide, finer parallel hatching for shade, deep coral for openings, pale coral washes. The observatory opens the home page across the whole column. Files (books on a shelf), Indexes (a card catalogue), How it works (a telescope) and Findings (an open notebook) each have a small one, 200 to 220px high, at the right of the title; on a phone it shrinks to an 80px stamp. Ask, Settings, Account, Dashboard, About, Privacy and signing in have none. In the dark the lines are lighter than the ground and the hatching deeper. Plates are hidden from screen readers.

### Motion
One authored moment: on the home page the dotted line of sight reaches the star (1.7s after 0.5s) and the star comes to its full size, as it also does on the telescope's plate. Everything else is an answer to a press: 150 to 300ms, up to 900ms where a mark or a drawing arrives, easing out on `cubic-bezier(0.22, 1, 0.36, 1)` or `cubic-bezier(0.16, 1, 0.3, 1)`. With reduced motion everything is simply in place.

## Do's and Don'ts

### Do:
- **Do** give a page one coral button in sight, and outline the rest.
- **Do** use the token names. Both themes follow from them, and a new surface is looked at in both.
- **Do** set lists, settings and sections between hairlines, with a coral rule at the head of a list.
- **Do** set a source as a reference: number, title in italic, place, cited words.
- **Do** number with roman numerals only where the order means something: steps, parts of a course, parts of a page.
- **Do** say in words what a colour, a mark or a chart shows.
- **Do** draw a new plate with the pens in `frontend/src/components/plates/`, one to a page, beside its title.

### Don't:
- **Don't** add a second hue for decoration, a colour for each room, or a large coloured field.
- **Don't** build a page from grey boxes or a grid of icon cards.
- **Don't** put a small label above a heading, or set words in capitals.
- **Don't** set Castoro in bold, or use it for controls and running interface text.
- **Don't** use blur, glow, glass, gradient text, or a gradient outside the shading of a plate.
- **Don't** open a page with a dark panel or poster-size type; the home headline is the largest there is.
- **Don't** draw a process as a diagram with many strands. Steps are a list.
- **Don't** put a plate on a working screen, or two on one page.
