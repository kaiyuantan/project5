/* global document, window */
const form = document.getElementById('login');
const error = document.getElementById('error');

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
      // Return to the page they were sent from, but only a same-site path (no open redirect).
      const next = new URLSearchParams(window.location.search).get('next') || '';
      const safe =
        next.startsWith('/') &&
        !next.startsWith('//') &&
        !next.includes('\\') &&
        !next.startsWith('/login');
      window.location.assign(safe ? next : '/'); // '/' lets the server pick the landing page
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
