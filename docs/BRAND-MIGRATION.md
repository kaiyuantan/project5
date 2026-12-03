# Applying the brand to the case, suggestion and report pages

For the owners of `src/modules/cases/**`, `src/modules/rag/**`, `src/modules/reports/**`, `src/views/page-header.ts` and their CSS. Read `docs/BRAND.md` first. The foundation ships in the brand PR; nothing in those lanes was edited, so their current pages are unchanged (they do not load the new stylesheets yet). Do this once your current PRs have merged. Done means every page below links the base styles and looks like the sign-in page.

## 1. In every page template

Add the shared head, then keep only the page's own stylesheet after it.

```ts
import { BRAND_HEAD, brandLink } from '../../../views/brand.js'; // adjust the relative path
// in <head>, after <title>:
${BRAND_HEAD}
<link rel="stylesheet" href="/cases/assets/case-list.css">   // page-specific, now much smaller
```

`BRAND_HEAD` adds the favicon, `/static/css/base.css` and `/static/css/components.css`. They are public files served by `src/middleware/static.ts`, so no route or permission is needed. If you build `src/views/layout.*` or `page-header.ts` as the shell, put the head tags there once.

## 2. Page header (`src/views/page-header.ts` or the layout)

```html
<a class="skip-link" href="#main">Skip to content</a>
<header class="site-header"><div class="container">
  ${brandLink()}
  <nav aria-label="Main"><ul class="site-nav">
    <li><a href="/cases/new">New case</a></li>
    <li><a href="/cases" aria-current="page">Cases</a></li>   <!-- aria-current only on the current page -->
    <li><form method="post" action="/logout"><input type="hidden" name="_csrf" value="..."><button type="submit">Sign out</button></form></li>
  </ul></nav>
</div></header>
<main id="main" class="page container">...</main>
```

Show only the links the person has a permission for. This replaces `.case-nav` and `<main class="case-page">`.

## 3. Stylesheets: delete what the foundation now provides

In `cases.css` and `case-list.css` delete: the `:root` colour block, `* {box-sizing}`, `body`, `a`, focus rules, `.visually-hidden`, `.case-page`, `button.primary`, `.button`, `textarea` and `input` borders, `.error`, `.notice`, `.error-summary`, `.status*`, `.filters`, `.empty`, `.meta`, and the `.case-table` stacked-card rules. Keep only layout unique to a page (`.case-layout`, `.checklist`, `.prose`, `.screenshot`, `.detail-block`, the suggestion panel).

The old token names `--fg --muted --bg --card --line --accent --ok --err` still exist, so existing rules keep working. `--line` is now the light decorative border; use `--line-strong` for control borders. Never hard-code colours (dark mode breaks).

## 4. Markup, file by file

**`cases/views/case-form.ts`**: the field markup already matches `.field`, `.hint`, `.error`. Change the submit button to `class="button primary block"` (was `class="primary"`). Make the form `class="card case-form form-stack"` and the checklist `class="card checklist"`. The notice stays `.notice`, the summary `.error-summary` (or `alert alert-error`). Checklist `.mark` colours use `var(--ok)` and `var(--line-strong)`. `case-form.client.js` keeps creating errors as `<p class="error">`.

**`cases/views/case-list.ts`**: `renderShell` takes the shared head and header (steps 1 and 2). `<table class="case-table">` becomes `<table class="table">` (keep the `data-label` attributes). Status stays `<span class="status status-new|status-in_progress|status-resolved">`. Filters stay `ul.filters` with `aria-current`. Empty list: `<div class="empty"><h2>No cases yet</h2><p>One sentence on what to do.</p><a class="button" href="/cases/new">Log a case</a></div>`. The "New case" link becomes `class="button"`. Title row: `<div class="page-title"><h1>My cases</h1><p>3 cases</p></div>`.

**`cases/views/case-detail.ts`**: metadata `<dl class="meta">` inside `<section class="card">`; each text block `<section class="card"><h2>...</h2><p class="prose">`; status via `.status`. Keep `.screenshot` (max-width 100%).

**`rag/views/*` and `suggestions.css`**: each suggestion is a `.card` with an `h3`; citations are a plain list of links; source or confidence is a `.badge`. Rating buttons are `.button secondary` (44px minimum, still a `<form>` with CSRF). "No similar cases" uses `.alert alert-warning`, nothing at all uses `.empty`. Only panel layout stays in `suggestions.css`.

**`reports/**` (admin dashboard)**: `.page-title`, then a grid of `.card`s for figures (number in `--text-3xl` bold, label in `.text-muted`). Tables use `.table` with `data-label`. Status counts use the status badges. Chart colours must come from the tokens (`--accent`, `--info`, `--warn`, `--ok`) so dark mode works, and every chart needs a table or text alternative. Aggregates only, as before.

## 5. Check before opening the PR

- No `style=`, `<style>` or external URLs (`tests/brand/brand-assets.test.ts` shows how to test this).
- Browser check at 360px and desktop, light and dark, then tab through every page: the focus ring must be visible.
- Remove duplicate rules from your CSS rather than overriding them.
