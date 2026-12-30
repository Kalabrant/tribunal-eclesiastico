// Los resultados y los totales siempre proceden de una consulta autorizada.
// No se conserva en el navegador un listado de los textos de los expedientes.
window.createDocumentSearch = function (helpers) {
  'use strict';
  const {api,node,openFolder}=helpers;
  const el = name => document.getElementById('document-'+name);
  const input=el('query'), count=el('count'), list=el('results'), error=el('error');
  const fold = value => value.toLowerCase().normalize('NFC')
    .replace(/[áàâä]/g,'a').replace(/[éèêë]/g,'e').replace(/[íìîï]/g,'i')
    .replace(/[óòôö]/g,'o').replace(/[úùûü]/g,'u');
  const size=20;
  let current;

  function clear() {
    if (current) {
      current.serial++;
      current.loading=false;
      current.refreshNeeded=false;
      current.snapshot=null;
      current.visible=new Set();
    }
    count.textContent=error.textContent=el('coverage').textContent='';
    list.replaceChildren();
    el('pages').hidden=true;
  }

  function close() {
    current?.controller?.abort();
    current=null;
    clear();
    input.value=el('scope').textContent=el('progress').textContent='';
    el('work').hidden=el('clear').hidden=true;
  }

  function open(manager) {
    close();
    const s=current={manager,serial:0,query:'',offset:0};
    el('scope').textContent=manager
      ? 'Busca en todos los expedientes, incluidos los documentos reservados.'
      : 'Busca solo en los documentos no reservados de las causas que tiene asignadas.';
    input.focus();
    if (manager) prepare(s);
  }

  function highlight(container,text,terms) {
    // Solo nodos de texto. Ningún título ni fragmento se interpreta como HTML.
    for (const word of text.split(/([\p{L}\p{N}]+)/u)) {
      if (terms.has(fold(word))) container.append(node('mark',word));
      else container.append(word);
    }
  }

  function button(label,title,handler) {
    const control=node('button',label);
    control.type='button';
    control.setAttribute('aria-label',label+' · '+title);
    control.onclick=handler;
    return control;
  }

  async function download(s,item,control) {
    control.disabled=true;
    error.textContent='';
    try {
      // La descarga vuelve a comprobar la asignación y la reserva en el servidor.
      const file=await api('documents/'+item.id+'/download');
      if (current!==s || !s.visible.has(item.id)) return;
      const link=node('a');
      const url=URL.createObjectURL(file);
      link.href=url;
      link.download=item.title.replace(/[^\p{L}\p{M}\p{N} ()_-]/gu,'_')+'.'+item.extension;
      link.click();
      setTimeout(()=>URL.revokeObjectURL(url),30000);
    } catch (reason) {
      if (current!==s || !s.visible.has(item.id)) return;
      if (reason.status===404) await search(s,s.offset);
      if (current===s) error.textContent='No se pudo descargar el documento. Se requiere acceso vigente.';
    } finally { control.disabled=false; }
  }

  function render(s,data) {
    const terms=new Set(fold(s.query).match(/[\p{L}\p{N}]+/gu));
    s.visible=new Set(data.results.map(item=>item.id));
    list.replaceChildren();
    const total=data.total, end=s.offset+data.results.length;
    count.textContent=total>size ? (s.offset+1)+'–'+end+' de '+total+' documentos' :
      total===1 ? '1 documento encontrado' : total+' documentos encontrados';
    const warnings=[];
    if (data.pending) warnings.push(data.pending===1 ? '1 documento pendiente de lectura.' :
      data.pending+' documentos pendientes de lectura.');
    if (data.unreadable) warnings.push(data.unreadable===1 ? '1 documento sin texto legible.' :
      data.unreadable+' documentos sin texto legible.');
    el('coverage').textContent=warnings.length ? warnings.join(' ')+' Se pueden buscar por título.' : '';
    if (!total) {
      const blank=node('div','','empty');
      blank.append(node('h2','Sin coincidencias'),node('p','Pruebe con menos palabras o revise la ortografía.'));
      list.append(blank);
    }
    for (const item of data.results) {
      const row=node('article','','document-hit');
      const body=node('div'), title=node('h2');
      highlight(title,item.title,terms);
      const ref=node('p',item.protocol+' · '+item.caseTitle,'document-ref');
      const meta=node('p','','document-meta');
      const unit=item.extension==='xlsx' ? 'Hoja' : item.extension==='docx' ? 'Sección' : 'Página';
      meta.append(item.extension.toUpperCase()+' · '+(item.page ? unit+' '+item.page : 'Coincidencia en el título'));
      if (item.reserved) meta.append(node('strong','Reservado','folder-secret'));
      body.append(ref,title,meta);
      if (item.snippet) {
        const excerpt=node('p','','document-excerpt');
        highlight(excerpt,item.snippet,terms);
        body.append(excerpt);
      }
      const actions=node('div','','document-actions');
      const open=button('Ver expediente',item.title,()=>openFolder(item));
      open.setAttribute('aria-haspopup','dialog');
      const save=button('Descargar',item.title,()=>download(s,item,save));
      save.className='link';
      actions.append(open,save);
      row.append(body,actions);
      list.append(row);
    }
    el('pages').hidden=total<=size;
    el('next').hidden=end>=total;
    el('previous').hidden=!s.offset;
  }

  async function search(s,offset,background=false) {
    if (s!==current || !s.query) return;
    if (!background) {
      clear();
      count.textContent='Buscando en los documentos…';
    }
    const serial=++s.serial;
    s.offset=offset;
    s.loading=true;
    try {
      const data=await api('documents/search',{query:s.query,offset});
      if (current!==s || serial!==s.serial || document.hidden) return;
      if (offset && !data.results.length) return search(s,0);
      const snapshot=JSON.stringify(data);
      if (snapshot!==s.snapshot) {
        s.snapshot=snapshot;
        render(s,data);
      }
      if (!background) count.focus();
    } catch (reason) {
      if (current!==s || serial!==s.serial) return;
      clear();
      error.textContent=reason.message || 'No se pudo comprobar el acceso a los documentos.';
      if (!background) error.focus();
    } finally {
      if (serial===s.serial) {
        s.loading=false;
        if (s.refreshNeeded) {
          s.refreshNeeded=false;
          refresh();
        }
      }
    }
  }

  function refresh() {
    const s=current;
    if (s && !document.hidden && s.query) {
      if (s.loading) s.refreshNeeded=true;
      else return search(s,s.offset,true);
    }
  }

  // Solo Coordinación y Notaría pueden completar el índice de archivos
  // anteriores. Descargar y leer uno a la vez, con permiso vigente en cada paso.
  async function prepare(s) {
    if (s!==current || !s.manager || s.controller) return;
    const controller=s.controller=new AbortController();
    const {signal}=controller;
    const active=()=>current===s && !signal.aborted;
    const label=el('progress');
    el('resume').hidden=true;
    let done=0, failed=0;
    const attempted=new Set();
    try {
      while (active()) {
        const batch=await api('documents/pending',{offset:failed});
        if (!active()) return;
        if (!batch.documents.length) break;
        el('work').hidden=el('pause').hidden=false;
        for (const doc of batch.documents) {
          if (!active()) return;
          if (attempted.has(doc.id)) { failed++; continue; }
          attempted.add(doc.id);
          const prefix='Preparando documentos anteriores para la búsqueda · '+(done+failed+1)+' de '+(done+batch.total);
          label.textContent=prefix;
          try {
            const file=await api('documents/'+doc.id+'/download');
            if (!active()) return;
            const pages=await window.extractDocument(file,doc.extension,{signal,
              progress:(i,total) => { if (active()) label.textContent=prefix+' · Parte '+i+' de '+total; }
            });
            if (!active()) return;
            await api('documents/'+doc.id+'/index',{pages});
            done++;
          } catch (reason) {
            if (!active()) return;
            if ([401,403,503].includes(reason.status)) throw reason;
            if (![404,409].includes(reason.status)) failed++;
          }
        }
        if (active() && done) await refresh();
        if (done+failed>=100) break;
      }
      if (!active()) return;
      if (failed || done>=100) {
        label.textContent=failed ? 'Quedan archivos sin leer. Revise si están protegidos o dañados.' :
          'Se prepararon 100 documentos. Puede continuar con el siguiente lote.';
        el('resume').hidden=false;
      } else if (done) {
        label.textContent=done===1 ? 'Se preparó 1 documento anterior para la búsqueda.' :
          'Se prepararon '+done+' documentos anteriores para la búsqueda.';
      } else el('work').hidden=true;
    } catch {
      if (!active()) return;
      el('work').hidden=el('resume').hidden=false;
      label.textContent='No se pudo completar la lectura. Compruebe la conexión e intente de nuevo.';
    } finally {
      if (current===s && s.controller===controller) {
        el('pause').hidden=true;
        s.controller=null;
      }
    }
  }

  el('pause').onclick=()=>{
    current?.controller?.abort();
    if (current) current.controller=null;
    el('progress').textContent='Lectura detenida. Puede reanudarla cuando desee.';
    el('pause').hidden=true;
    el('resume').hidden=false;
  };
  el('resume').onclick=()=>{ if (current) prepare(current); };
  el('search').onsubmit=event=>{
    event.preventDefault();
    if (!current) return;
    const query=input.value.trim();
    if (query.length<2 || !/[\p{L}\p{N}]/u.test(query)) {
      clear();
      error.textContent='Escriba una palabra o un número de al menos dos caracteres.';
      input.focus();
      return;
    }
    current.query=query;
    search(current,0);
  };
  input.oninput=()=>{
    if (current) current.query='';
    clear();
    el('clear').hidden=!input.value;
  };
  el('clear').onclick=()=>{
    input.value='';
    input.oninput();
    input.focus();
  };
  el('previous').onclick=()=>{if (current) search(current,Math.max(0,current.offset-size));};
  el('next').onclick=()=>{if (current) search(current,current.offset+size);};
  document.addEventListener('visibilitychange',()=>{
    if (current && document.hidden) clear();
  });
  return {open,close,clear,refresh};
};
