import { BRAND_HEAD, logoImg } from '../../../views/brand.js';

const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The sign-in page. No inline script or style: the CSP only allows files from our own origin. */
export function renderLogin(csrfToken: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign in - Triago</title>
${BRAND_HEAD}
<link rel="stylesheet" href="/assets/login.css">
</head>
<body>
<main class="centered">
<span class="brand-lockup">${logoImg()}</span>
<form id="login" class="card form-stack" method="post" action="/login" novalidate>
<h1>Sign in</h1>
<input type="hidden" name="_csrf" value="${esc(csrfToken)}">
<div class="field">
<label for="email">Email</label>
<input id="email" name="email" type="email" autocomplete="username" required autofocus>
</div>
<div class="field">
<label for="password">Password</label>
<input id="password" name="password" type="password" autocomplete="current-password" required>
</div>
<p id="error" class="alert alert-error" role="alert" hidden></p>
<button type="submit" class="button primary block">Sign in</button>
</form>
<p class="tagline text-muted">Log it once. Triage it fast.</p>
</main>
<script src="/assets/login.client.js" defer></script>
</body>
</html>
`;
}
