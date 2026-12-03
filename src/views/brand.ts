/**
 * Shared page furniture for server-rendered pages: the <head> tags and the logo.
 * Everything points at our own origin (see src/middleware/static.ts). Output is fixed markup with
 * no user input, so it is safe to place in any template. See docs/BRAND.md.
 */

/** Put inside <head>, after <title>. Page-specific stylesheets go after this. */
export const BRAND_HEAD = `<meta name="color-scheme" content="light dark">
<link rel="icon" href="/static/brand/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/static/css/base.css">
<link rel="stylesheet" href="/static/css/components.css">`;

/** The logo lockup. The browser picks the light-on-dark version from the system setting. */
export function logoImg(): string {
  return `<picture>
<source media="(prefers-color-scheme: dark)" srcset="/static/brand/logo-on-dark.svg">
<img src="/static/brand/logo.svg" alt="Triago" width="136" height="34">
</picture>`;
}

/** Logo that links home, for the page header. */
export function brandLink(): string {
  return `<a class="brand" href="/">${logoImg()}</a>`;
}
