(() => {
  'use strict';
  // La sesión solo permanece en esta pestaña hasta salir o recargar.
  let token;
  let expiresAt;
  let expiryTimer;
  function clearToken() {
    token = expiresAt = undefined;
    clearTimeout(expiryTimer);
  }
  function checkExpiry() {
    if (token && expiresAt <= Date.now()) {
      clearToken();
      window.dispatchEvent(new Event('agenda-expired'));
    }
  }
  const error = (status, message) => Response.json({ error: message }, { status });
  document.addEventListener('visibilitychange', checkExpiry);

  window.agendaAdminFetch = async (path, options) => {
    const login = path === '/api/admin/login';
    const logout = path === '/api/admin/logout';
    if (!token && !login) return error(401, 'Inicie sesión.');
    const root = window.AGENDA_API || '';
    if (!root && !['127.0.0.1', 'localhost'].includes(location.hostname)) {
      return error(503, 'El acceso a la agenda todavía no está configurado.');
    }
    const headers = new Headers(options.headers);
    if (window.AGENDA_PUBLIC_KEY) headers.set('apikey', window.AGENDA_PUBLIC_KEY);
    if (token && !login) headers.set('Authorization', 'Bearer ' + token);
    if (logout || login) clearToken();
    const response = await fetch(root + path, {
      ...options, headers, credentials: 'omit', cache: 'no-store',
      redirect: 'error', signal: AbortSignal.timeout(20000)
    });
    if (response.status === 401) clearToken();
    if (login && response.ok) {
      const session = await response.json();
      if (!(session.expiresAt > Date.now())) return error(401, 'Inicie sesión de nuevo.');
      token = session.token;
      expiresAt = session.expiresAt;
      expiryTimer = setTimeout(checkExpiry, expiresAt - Date.now() + 1);
      return token ? Response.json({ ok: true }) : error(401, 'Inicie sesión de nuevo.');
    }
    if (!token && !logout && !login) return error(401, 'Su sesión venció.');
    return response;
  };
  window.addEventListener('pageshow', event => { if (event.persisted) location.reload(); });
})();
