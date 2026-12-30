(() => {
  'use strict';
  // La sesión solo permanece en esta pestaña hasta salir o recargar.
  let token;
  let expiresAt;
  let expiryTimer;
  let generation = 0;
  function clearToken() {
    generation++;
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
  const fumusRoute = /^\/api\/fumus\/(?:access|list|detail|save|open|advisors|print)$/;
  document.addEventListener('visibilitychange', checkExpiry);
  window.addEventListener('pagehide', clearToken);

  window.agendaFetch = async (path, options) => {
    checkExpiry();
    const login = path === '/api/admin/login';
    const logout = path === '/api/admin/logout';
    const fumus = options.method === 'POST' && fumusRoute.test(path);
    if (!fumus && !path.startsWith('/api/admin/')) return error(404, 'Ruta no encontrada.');
    if (!token && !login) return error(401, 'Inicie sesión.');
    const root = window.AGENDA_API || '';
    if (!root && !['127.0.0.1', 'localhost'].includes(location.hostname)) {
      return error(503, 'El acceso a la agenda todavía no está configurado.');
    }
    // Notaría usa la misma sesión en memoria. Cada operación de la ficha
    // vuelve a validar los permisos de Causas, independientes de Agenda.
    const base = fumus ? root.replace(/\/agenda$/, '/causas') : root;
    const headers = new Headers(options.headers);
    if (window.AGENDA_PUBLIC_KEY) headers.set('apikey', window.AGENDA_PUBLIC_KEY);
    if (token && !login) headers.set('Authorization', 'Bearer ' + token);
    if (logout || login) clearToken();
    const current = generation;
    const response = await fetch(base + path, {
      ...options, headers, credentials: 'omit', cache: 'no-store',
      redirect: 'error', referrerPolicy: 'no-referrer', signal: AbortSignal.timeout(20000)
    });
    checkExpiry();
    if (current !== generation) return error(401, 'Su sesión venció.');
    if (token && [401,403].includes(response.status)) {
      clearToken();
      window.dispatchEvent(new Event('agenda-expired'));
      return error(401,'Su sesión venció o cambió su acceso. Inicie sesión de nuevo.');
    }
    if (login && response.ok) {
      const session = await response.json();
      if (current !== generation || !(session.expiresAt > Date.now())) return error(401, 'Inicie sesión de nuevo.');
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
