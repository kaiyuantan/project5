# Triago brand and design system

Direction: **a triage desk, not a SaaS landing page.** Triago exists so that a case reaches the right person with enough detail to act on. The look is calm, dense with meaning and quick to scan: ink-dark text on paper-grey, one deep teal for action, and one amber "flag" that appears only where something needs attention. No gradients, no glows, no emoji, no decorative blobs.

## Logo

The mark is a rounded square holding a **T made of a queue**: three incoming case chips on the crossbar, the third one flagged amber, and a single stem that carries them through. It says "many cases in, one clear path out", and it stays readable at 16px because it is only four flat shapes. The wordmark is monoline letters drawn as SVG strokes (no font needed), with the dot of the "i" in amber as a second flag.

| File (`src/public/brand/`)         | Use                                                                                                 |
| ---------------------------------- | --------------------------------------------------------------------------------------------------- |
| `mark.svg`, `favicon.svg`          | The tile alone: favicon, app icon, avatars. Works on any background because it carries its own teal tile |
| `logo.svg`                         | Mark + wordmark on light backgrounds                                                                |
| `logo-on-dark.svg`                 | Mark + wordmark on dark backgrounds                                                                 |
| `wordmark.svg`, `wordmark-on-dark.svg` | Wordmark alone, when the mark is already nearby                                                 |

Served at `/static/brand/<file>`. In HTML use `logoImg()` from `src/views/brand.ts`: it emits a `<picture>` that switches to the dark version with `prefers-color-scheme`.

Rules: minimum width 16px for the mark, 96px for the lockup. Keep clear space equal to the width of the "T" stem (a quarter of the mark) on all sides. Do not recolour, stretch, rotate, outline or add effects. Do not put the light lockup on a light background. The SVG files use fixed colours and no `<style>` or fonts, so they pass the CSP.

## Name

Always "Triago", capital T, one word. Tagline: "Log it once. Triage it fast."

## Colour

Tokens are CSS custom properties in `src/public/css/base.css`; light values first, dark follow `prefers-color-scheme`. Use tokens, never hex values, in page CSS.

| Token                                  | Light                       | Dark                        | Use                                                       |
| -------------------------------------- | --------------------------- | --------------------------- | --------------------------------------------------------- |
| `--bg` / `--card` / `--sunken`         | #f4f6f5 / #ffffff / #e8edeb | #0e1718 / #162223 / #1d2e2f | page / surfaces / wells, hover                            |
| `--fg` / `--muted`                     | #14201f / #475756           | #e8f0ee / #a7b9b6           | text (16.7:1 and 7.6:1 on card; 14.1 and 8.0 dark)        |
| `--line` / `--line-strong`             | #d3dad7 / #6f7f7d           | #2b3c3d / #7c8f8c           | decorative borders / borders of controls (3:1 or better)  |
| `--accent` (`-hover`, `--on-accent`)   | #0b6b6f, #08585b, #fff      | #4cc2c6, #76d3d6, #06282a   | buttons, links, focus (6.3:1 light, 7.3:1 dark)           |
| `--signal`                             | #d98e04                     | #f5b72e                     | decoration only: logo, markers. Never text                |
| `--ok`, `--warn`, `--info`, `--err` (+ `-bg`) | see file             | see file                    | meaning; each pair 6.3:1 or better                        |

Status colours: New = amber (`--warn`), In progress = blue (`--info`), Resolved = green (`--ok`). A badge always shows its label as text, so colour is never the only signal.

## Type

System font stack (no web fonts, nothing to load): `--font-sans`; `--font-mono` for case references and codes. Scale: 13, 14, 16, 18, 22, 28, 36px (`--text-xs` to `--text-3xl`). Body is 16px with 1.5 line height; headings are bold, line height 1.2, slight negative tracking. Form controls are never below 16px so phones do not zoom. No uppercase tracked labels.

## Spacing and shape

4px base: `--space-1` (4) to `--space-8` (64). Radius 4px for controls, 8px for cards, pill for badges. Touch targets are at least 44px (`--touch`). Page width 64rem, gutters 16px on phones and 32px from 48rem. Layouts work from 360px.

## Components (`src/public/css/components.css`)

- **Page header**: `.site-header > .container` with `.brand` (logo link) and `ul.site-nav`; the current page gets `aria-current="page"`.
- **Page**: `.page`, `.page-title` (h1 plus a muted line or action), `.container`, `.stack`, `.cluster`.
- **Card**: `.card`. One level of card only; do not nest cards.
- **Buttons**: `.button` (primary teal), `.button secondary`, `.button danger`, `.button ghost`, `.block` for full width. `<button class="primary">` also works. One primary button per view.
- **Form field**: `.field` with `<label>`, optional `.hint`, the control, optional `.error`; link hint and error with `aria-describedby` and set `aria-invalid="true"` on bad controls. Errors say what to do, in plain words.
- **Alerts**: `.alert` (info), `.alert alert-success`, `.alert-error`, `.alert-warning`, with `role="alert"` or `role="status"`. `.notice` and `.error-summary` are aliases kept for existing markup.
- **Status badge**: `<span class="status status-new|status-in_progress|status-resolved">Label</span>` (also `.badge`).
- **Filters**: `ul.filters > li > a[aria-current]`.
- **Table**: `table.table` with `data-label` on each `td`: a real table from 48rem, stacked cards below.
- **Details**: `dl.meta`. **Empty state**: `.empty` with a heading, one sentence, and the next action.
- **Centered page**: `.centered` (sign in, errors).
- **Focus**: a 3px teal ring on every `:focus-visible`; never remove it.

## Rules

1. No inline `style=` or `<script>`, no external hosts, fonts or images: the CSP allows our origin only.
2. Page CSS uses tokens and only adds what is page-specific. If two pages need it, it belongs in `components.css`.
3. Every page links, in this order: `BRAND_HEAD` (favicon, `base.css`, `components.css`), then its own stylesheet.
4. Text and meaning pass WCAG AA in light and dark. Check new colour pairs before adding them.
5. Copy is short, in plain words, no emoji.
