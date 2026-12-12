'use strict';

(() => {
  const modal = document.getElementById('feedback-modal');
  const openButton = document.getElementById('feedback-open');
  if (!modal || !openButton) return;

  const form = document.getElementById('feedback-form');
  const textInput = document.getElementById('feedback-text');
  const requestInput = document.getElementById('feedback-request-id');
  const screenshotInput = document.getElementById('feedback-screenshot');
  const pathLabel = document.getElementById('feedback-path');
  const statusEl = document.getElementById('feedback-status');
  const submitButton = document.getElementById('feedback-submit');
  const cancelButton = document.getElementById('feedback-cancel');
  const toastEl = document.getElementById('toast');
  const LAST_REQUEST_KEY = 'haushalt:lastRequestId';
  let toastTimer = null;

  function toast(message, tone = 'info') {
    if (!toastEl) return;
    toastEl.textContent = message;
    toastEl.className = `toast toast--${tone}`;
    toastEl.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl.hidden = true;
    }, 4200);
  }

  function setStatus(message, tone = 'info') {
    statusEl.textContent = message;
    statusEl.className = `notice notice-${tone}`;
    statusEl.hidden = !message;
  }

  function setOpen(open) {
    modal.hidden = !open;
    document.body.classList.toggle('modal-open', open);
    if (open) {
      pathLabel.textContent = window.location.pathname;
      const lastRequestId = sessionStorage.getItem(LAST_REQUEST_KEY);
      if (lastRequestId && !requestInput.value) requestInput.value = lastRequestId;
      setStatus('');
      textInput.focus({ preventScroll: true });
    }
  }

  function close() {
    if (submitButton.disabled) return;
    setOpen(false);
  }

  async function readJson(response) {
    return response.json().catch(() => ({}));
  }

  openButton.addEventListener('click', () => setOpen(true));
  cancelButton.addEventListener('click', close);
  modal.addEventListener('click', (event) => {
    if (event.target === modal) close();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !modal.hidden) close();
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    const text = textInput.value.trim();
    if (!text) {
      setStatus('Bitte beschreibe das Problem.', 'error');
      textInput.focus();
      return;
    }

    submitButton.disabled = true;
    submitButton.textContent = 'Sende …';
    setStatus('');

    try {
      const response = await fetch('/api/feedback', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          text,
          path: window.location.pathname,
          request_id: requestInput.value.trim() || null,
        }),
        cache: 'no-store',
      });
      const data = await readJson(response);
      if (!response.ok) throw new Error(data.error || 'Die Meldung konnte nicht gesendet werden.');

      const screenshot = screenshotInput.files?.[0];
      let screenshotError = '';
      if (screenshot) {
        const upload = await fetch(`/api/feedback/${encodeURIComponent(data.id)}/screenshot`, {
          method: 'PUT',
          headers: { 'Content-Type': screenshot.type },
          body: screenshot,
          cache: 'no-store',
        });
        if (!upload.ok) {
          const uploadData = await readJson(upload);
          screenshotError = uploadData.error || 'Screenshot konnte nicht gespeichert werden.';
        }
      }

      form.reset();
      setOpen(false);
      toast(screenshotError ? `Meldung gespeichert. ${screenshotError}` : 'Danke, die Meldung ist gespeichert.', screenshotError ? 'error' : 'success');
    } catch (error) {
      setStatus(error.message, 'error');
    } finally {
      submitButton.disabled = false;
      submitButton.textContent = 'Senden';
    }
  });
})();
