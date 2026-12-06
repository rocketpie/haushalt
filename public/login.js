'use strict';

(() => {
  const form = document.getElementById('login-form');
  if (!form) return;

  const emailInput = document.getElementById('login-email');
  const submit = document.getElementById('login-submit');
  const result = document.getElementById('login-result');
  let pollTimer = null;

  function showNotice(kind, text, link) {
    result.hidden = false;
    result.className = `notice notice-${kind}`;
    result.replaceChildren();

    const copy = document.createElement('div');
    const strong = document.createElement('strong');
    strong.textContent = kind === 'error' ? 'Das hat nicht geklappt.' : 'Fast geschafft.';
    copy.append(strong, document.createElement('br'), document.createTextNode(text));
    result.append(copy);

    if (link) {
      const anchor = document.createElement('a');
      anchor.href = link;
      anchor.className = 'dev-link';
      anchor.textContent = 'Anmelde-Link jetzt öffnen (Entwicklungsmodus)';
      result.append(document.createElement('br'), anchor);
    }
  }

  function startPolling() {
    if (pollTimer) return;
    pollTimer = setInterval(async () => {
      try {
        const response = await fetch('/api/auth/status', {
          headers: { Accept: 'application/json' },
          cache: 'no-store',
        });
        if (!response.ok) return;
        const data = await response.json();
        if (data.status === 'authorized') {
          clearInterval(pollTimer);
          pollTimer = null;
          window.location.replace('/?welcome=1');
        }
      } catch {
        // A temporary network error should not stop the login flow.
      }
    }, 2500);
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const email = emailInput.value.trim();
    if (!email) {
      showNotice('error', 'Bitte gib deine E-Mail-Adresse ein.');
      emailInput.focus();
      return;
    }

    submit.disabled = true;
    submit.setAttribute('aria-busy', 'true');
    const previousLabel = submit.textContent;
    submit.textContent = 'Wird gesendet …';

    try {
      const response = await fetch('/api/auth/request', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ email }),
      });
      const data = await response.json().catch(() => ({}));

      if (!response.ok) {
        showNotice('error', data.error || 'Bitte versuche es später noch einmal.');
        return;
      }

      showNotice(
        'info',
        'Wenn die Adresse freigeschaltet ist, ist der Anmelde-Link unterwegs. Prüfe auch den Spam-Ordner. Diese Seite meldet dich automatisch an, sobald der Link geöffnet wurde.',
        data.devLink,
      );
      startPolling();
    } catch {
      showNotice(
        'error',
        'Die Verbindung zum Server ist fehlgeschlagen. Prüfe deine Internetverbindung und versuche es erneut.',
      );
    } finally {
      submit.disabled = false;
      submit.removeAttribute('aria-busy');
      submit.textContent = previousLabel;
    }
  });

  if (document.querySelector('.login-pending')) {
    startPolling();
  } else if (!emailInput.value) {
    emailInput.focus();
  }
})();
