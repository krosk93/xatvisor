(() => {
  'use strict';

  // Keep the login screen in sync with the theme chosen in the viewer.
  try {
    const stored = localStorage.getItem('xatvisor-theme');
    if (stored === 'light' || stored === 'dark') document.documentElement.dataset.theme = stored;
  } catch {
    /* localStorage may be unavailable */
  }

  const form = document.getElementById('loginForm');
  const input = document.getElementById('password');
  const toggle = document.getElementById('togglePassword');
  const submit = document.getElementById('loginBtn');
  const errorBox = document.getElementById('loginError');

  function showError(message) {
    errorBox.textContent = message;
    errorBox.hidden = false;
  }

  function clearError() {
    errorBox.hidden = true;
    errorBox.textContent = '';
  }

  toggle.addEventListener('click', () => {
    const showing = input.type === 'text';
    input.type = showing ? 'password' : 'text';
    toggle.setAttribute('aria-label', showing ? 'Mostra la contrasenya' : 'Amaga la contrasenya');
    toggle.title = showing ? 'Mostra la contrasenya' : 'Amaga la contrasenya';
    input.focus();
  });

  input.addEventListener('input', clearError);

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearError();
    const password = input.value;
    if (!password) {
      showError('Escriu la contrasenya.');
      input.focus();
      return;
    }
    submit.disabled = true;
    const original = submit.textContent;
    submit.textContent = 'Comprovant…';
    try {
      const response = await fetch('/api/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ password }),
      });
      let data = null;
      try {
        data = await response.json();
      } catch {
        /* ignore */
      }
      if (response.ok) {
        submit.textContent = 'Accedint…';
        window.location.replace('/');
        return;
      }
      if (response.status === 429) {
        const retry = Number(response.headers.get('Retry-After') || '0');
        const mins = retry > 60 ? Math.ceil(retry / 60) : 1;
        showError(`Massa intents fallits. Torna-ho a provar d'aquí a ${mins} ${mins === 1 ? 'minut' : 'minuts'}.`);
      } else if (response.status === 401) {
        showError(data?.error || 'Contrasenya incorrecta.');
        input.select();
      } else {
        showError(data?.error || 'No s\'ha pogut iniciar la sessió. Torna-ho a provar.');
      }
    } catch {
      showError('No s\'ha pogut contactar amb el servidor. Comprova la connexió.');
    } finally {
      submit.disabled = false;
      if (submit.textContent === 'Comprovant…') submit.textContent = original;
    }
  });
})();
