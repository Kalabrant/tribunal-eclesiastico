(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  // Leer el fragmento una sola vez. No se envía en la URL de ninguna petición.
  let token = location.hash.slice(1);
  history.replaceState(null,'',location.pathname);
  const local = ['127.0.0.1','localhost'].includes(location.hostname) && window.CAUSAS_DEMO === true;
  const base = (window.AGENDA_API || '').replace(/\/agenda$/, '/causas');
  const gone = 'El código no está disponible. Abra el expediente en la computadora y genere un nuevo QR.';
  let scanner;
  function end(title,message) {
    token = '';
    scanner?.destroy();
    scanner = null;
    $('scan-heading').textContent = title;
    $('scan-message').textContent = message;
    $('scan-privacy').hidden = $('scan-retry').hidden = true;
    $('scan-heading').focus();
    window.scrollTo(0,0);
  }
  async function submit(action,body) {
    const headers = new Headers({Accept:'application/json'});
    if (window.AGENDA_PUBLIC_KEY) headers.set('apikey',window.AGENDA_PUBLIC_KEY);
    if (action==='check') headers.set('Content-Type','application/json');
    let response,result;
    try {
      response = await fetch(base+'/api/scans/'+action,{
        method:'POST',headers,body,credentials:'omit',cache:'no-store',redirect:'error',
        referrerPolicy:'no-referrer',signal:AbortSignal.timeout(action==='check'?20000:100000)
      });
      result = await response.json();
    } catch {
      throw new Error('No se pudo confirmar la conexión. Revise la computadora antes de volver a intentarlo.');
    }
    if (response.status===410) {
      end('Código no disponible',gone);
      return false;
    }
    if (!response.ok || !result.ok) throw new Error(result.error || 'No se pudo recibir el documento.');
    return true;
  }
  async function send(pdf,count,pages) {
    const form = new FormData();
    form.append('token',token);
    form.append('file',pdf,'escaneo.pdf');
    if (pages) form.append('pages',JSON.stringify(pages));
    if (await submit('upload',form)) {
      end('PDF enviado', 'Se '+(count===1?'guardó 1 página':'guardaron '+count+' páginas')+
        ' en el expediente. Compruebe la recepción en la computadora. Ya puede cerrar esta página.');
    }
  }
  async function start() {
    $('scan-retry').hidden = true;
    if (!/^[a-f0-9]{64}$/.test(token) || (!base && !local)) return end('Escanee el código QR',gone);
    $('scan-message').textContent = 'Comprobando el código…';
    try {
      if (!await submit('check',JSON.stringify({token})) || !token) return;
      $('scan-message').textContent = 'Código de un solo uso · 15 minutos desde su emisión';
      $('scan-privacy').hidden = false;
      scanner = window.createScanner($('scanner'),{send});
    } catch (error) {
      $('scan-message').textContent = error.message;
      $('scan-retry').hidden = false;
    }
  }
  $('scan-retry').onclick = start;
  // Algunos lectores abren el nuevo fragmento en la misma pestaña. Evitar que
  // las fotos preparadas para un expediente se envíen a un destino distinto.
  window.addEventListener('hashchange',() => {
    if (!location.hash) return;
    if (!token) return location.reload();
    history.replaceState(null,'',location.pathname);
    $('scan-message').textContent = 'Sigue activo el código anterior. Para otro expediente, cierre esta pestaña y escanee de nuevo.';
  });
  window.addEventListener('pagehide',() => {
    token = '';
    scanner?.destroy();
    scanner = null;
  });
  window.addEventListener('pageshow',event => {
    if (event.persisted) end('Escanee el código QR',gone);
  });
  start();
})();
