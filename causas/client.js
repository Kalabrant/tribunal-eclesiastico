(() => {
  'use strict';
  const base = (window.AGENDA_API || '').replace(/\/agenda$/, '/causas');
  const local = ['127.0.0.1','localhost'].includes(location.hostname) && window.CAUSAS_DEMO === true;
  let token, expiresAt, expiryTimer;
  let generation = 0;

  function clear(announce = false) {
    generation++;
    token = expiresAt = undefined;
    clearTimeout(expiryTimer);
    if (announce) window.dispatchEvent(new Event('causas-expired'));
  }
  function checkTime() {
    if (token && Date.now() >= expiresAt) clear(true);
  }
  function failure(status,message) {
    return Object.assign(new Error(message), {status});
  }
  // La sesión y los resultados privados no se guardan en localStorage ni en cookies.
  window.causasAPI = async (path, body) => {
    const login = path === 'login';
    const logout = path === 'logout';
    if (!base && !local) throw failure(503,'No se ha configurado el sistema de causas.');
    if (login) clear();
    checkTime();
    if (!login && path !== 'activate' && !token) throw failure(401,'Inicie sesión de nuevo.');
    const upload = body instanceof FormData;
    const download = path.endsWith('/download');
    const headers = new Headers({Accept:download ? '*/*' : 'application/json'});
    if (window.AGENDA_PUBLIC_KEY) headers.set('apikey',window.AGENDA_PUBLIC_KEY);
    if (!upload && body !== undefined) headers.set('Content-Type','application/json');
    if (token) headers.set('Authorization','Bearer '+token);
    if (logout) clear();
    const current = generation;
    let response, data;
    try {
      response = await fetch(base+'/api/'+path, {
        method: body === undefined ? 'GET' : 'POST',
        headers, body:upload ? body : JSON.stringify(body),
        credentials:'omit',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',
        signal:AbortSignal.timeout(upload || download ? 100000 : 25000)
      });
      data = download && response.ok ? await response.blob() : await response.json();
    } catch {
      throw failure(503,'No se pudo consultar el sistema. Revise la conexión e intente de nuevo.');
    }
    if (current !== generation) throw failure(401,'La sesión ya se cerró.');
    if (!response.ok) {
      if (token && [401,403].includes(response.status)) clear(true);
      throw failure(response.status,data.error || 'No se pudo completar la operación.');
    }
    if (login) {
      if (!data.profile || !data.token || !(data.expiresAt>Date.now())) throw failure(401,'Vuelva a iniciar sesión.');
      token = data.token;
      expiresAt = data.expiresAt;
      expiryTimer = setTimeout(checkTime, expiresAt-Date.now()+1);
      return {profile:data.profile};
    }
    return data;
  };
  document.addEventListener('visibilitychange',checkTime);
  window.addEventListener('pagehide',()=>clear(true));
  window.addEventListener('pageshow', event=>{ if (event.persisted) location.reload(); });
})();
