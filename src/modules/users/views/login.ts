const esc = (s: string): string => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The sign-in page. No inline script or style: the CSP only allows files from our own origin. */
export function renderLogin(csrfToken: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Sign in - Triago</title>
<link rel="stylesheet" href="/assets/login.css">
</head>
<body>
<main>
<h1>Triago</h1>
<form id="login" method="post" action="/login" novalidate>
<input type="hidden" name="_csrf" value="${esc(csrfToken)}">
<label for="email">Email</label>
<input id="email" name="email" type="email" autocomplete="username" required autofocus>
<label for="password">Password</label>
<input id="password" name="password" type="password" autocomplete="current-password" required>
<p id="error" role="alert" hidden></p>
<button type="submit">Sign in</button>
</form>
</main>
<script src="/assets/login.client.js" defer></script>
</body>
</html>
`;
}
