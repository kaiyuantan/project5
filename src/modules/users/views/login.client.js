/* global document, window */
const form = document.getElementById('login');
const error = document.getElementById('error');

/**
 * Where to go after signing in: the `next` page they were sent from, but only a path on this
 * site (no open redirect). Checked the way the browser will read it: the URL parser drops tabs
 * and newlines, so a plain string check would let "/\t/evil.example" through as "//evil.example".
 */
function landingPage() {
  const next = new URLSearchParams(window.location.search).get('next') || '';
  // eslint-disable-next-line no-control-regex
  if (!next.startsWith('/') || /[\\\u0000-\u001f\u007f]/.test(next)) return '/';
  let url;
  try {
    url = new URL(next, window.location.origin);
  } catch {
    return '/';
  }
  if (url.origin !== window.location.origin || url.pathname.startsWith('/login')) return '/';
  return url.pathname + url.search + url.hash;
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  error.hidden = true;
  const data = new FormData(form);
  try {
    const res = await fetch('/login', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-csrf-token': String(data.get('_csrf')),
      },
      body: JSON.stringify({ email: data.get('email'), password: data.get('password') }),
    });
    if (res.ok) {
      window.location.assign(landingPage()); // '/' lets the server pick the landing page
      return;
    }
    const body = await res.json().catch(() => ({}));
    error.textContent =
      res.status === 429 ? 'Too many attempts. Try again later.' : body.error || 'Sign in failed.';
  } catch {
    error.textContent = 'Could not reach the server.';
  }
  error.hidden = false;
});
