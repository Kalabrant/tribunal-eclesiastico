// Cada apertura tiene una sesión de interfaz propia. Una respuesta tardía
// nunca puede mostrar archivos en el expediente que se abra a continuación.
window.createFolder = function (dialog, helpers) {
  'use strict';
  const {api,qr} = helpers;
  const categories = [
    ['inicio','Solicitud y documentos iniciales'],
    ['partes','Documentos de las partes'],
    ['pruebas','Pruebas y peritajes'],
    ['actuaciones','Actuaciones y decretos'],
    ['sentencia','Sentencia y notificaciones'],
    ['comunicaciones','Comunicaciones y exhortos'],
    ['otros','Otros documentos']
  ];
  const formats = ['pdf','jpg','jpeg','png','webp','docx','xlsx'];
  const date = new Intl.DateTimeFormat('es-VE',{timeZone:'America/Caracas',dateStyle:'medium',timeStyle:'short'});
  const norm = text => text.toLowerCase().normalize('NFD').replace(/\p{M}/gu,'');
  const size = n => n >= 1048576 ? (n/1048576).toLocaleString('es-VE',{maximumFractionDigits:2})+' MB' : Math.ceil(n/1024)+' KB';
  const isGone = e => [401,403,404].includes(e.status);
  let current;

  function node(tag,text='',className='') {
    const el = document.createElement(tag);
    el.textContent = text;
    el.className = className;
    return el;
  }
  function button(id,text,action,style='') {
    const el = node('button',text,style);
    if (id) el.id = id;
    el.type = 'button';
    el.onclick = action;
    return el;
  }
  function field(id,label,control) {
    const box = node('div');
    const caption = node('label',label);
    control.id = caption.htmlFor = id;
    box.append(caption,control);
    return box;
  }
  function categorySelect(value,all=false) {
    const select = node('select');
    if (all) select.add(new Option('Todas las secciones',''));
    for (const [id,label] of categories) select.add(new Option(label,id));
    select.required = !all;
    select.value = value;
    return select;
  }
  function titleInput(value) {
    const input = node('input');
    input.type = 'text';
    input.maxLength = 120;
    input.autocomplete = 'off';
    input.spellcheck = false;
    input.required = true;
    input.value = value.slice(0,120);
    return input;
  }
  function say(s,text,error=false) {
    s.message.textContent = error ? '' : text;
    s.error.textContent = error ? text : '';
    if (error) s.error.focus();
  }

  function stopScan(s) {
    const id = s.scanId;
    clearInterval(s.timer);
    clearInterval(s.poll);
    s.scanId = null;
    const canvas = s.body.querySelector('canvas');
    if (canvas) canvas.width = 0;
    return id;
  }
  function close() {
    if (!current) return;
    const s = current;
    current = null;
    s.work.abort();
    s.request++;
    const id = stopScan(s);
    if (id) api('scans/'+id+'/cancel',{}).catch(() => {});
    dialog.close();
    dialog.replaceChildren();
  }
  dialog.addEventListener('cancel',event => {
    event.preventDefault();
    if (!current?.busy) close();
  });
  dialog.addEventListener('close',() => {
    if (!dialog.open) close();
  });

  function open(item,role,focusId) {
    close();
    if (!['coordinador','notaria','asesor'].includes(role)) return;
    const s = current = {
      base:'cases/'+encodeURIComponent(item.id),
      manager:role!=='asesor', writable:item.stage!=='archivada',
      documents:[], section:'', query:'', request:0, work:new AbortController(),focusId,
      message:node('p','','folder-status'), error:node('p','','error'),
      body:node('div','','folder-body')
    };
    const header = node('header','','folder-header');
    const heading = node('h2','Expediente digital');
    heading.id = 'folder-heading';
    heading.tabIndex = s.error.tabIndex = s.message.tabIndex = -1;
    s.message.setAttribute('role','status');
    s.error.setAttribute('role','alert');
    s.exit = button('folder-close','Cerrar',close);
    header.append(heading,s.exit,node('p',item.protocol+' · '+item.title));
    dialog.append(header,s.message,s.error,s.body);
    dialog.showModal();
    dialog.scrollTop = 0;
    heading.focus();
    say(s,'Consultando documentos…');
    return refresh();
  }

  async function refresh() {
    const s = current;
    if (!s || s.busy || s.loading) return;
    const request = ++s.request;
    s.loading = true;
    try {
      const {documents} = await api(s.base+'/documents');
      if (current!==s || s.request!==request) return;
      const changed = JSON.stringify(documents)!==JSON.stringify(s.documents);
      s.documents = documents;
      if (s.scanId && documents.some(d => d.scanId===s.scanId)) {
        stopScan(s);
        library(s,'Escaneo recibido. El PDF se guardó en este expediente.');
      } else if (!s.view) library(s);
      else if (s.view==='list' && changed) render(s);
      if (s.offline) {
        s.offline = false;
        s.error.textContent = '';
      }
    } catch (e) {
      if (current!==s || s.request!==request) return;
      if (isGone(e)) return close();
      s.offline = true;
      if (!s.view || s.view==='list') {
        s.view = null;
        s.documents = [];
        s.body.replaceChildren(button('folder-retry','Volver a consultar',refresh));
      }
      say(s,'No se pudo actualizar el expediente. Revise la conexión.',true);
    } finally {
      if (s.request===request) s.loading = false;
    }
  }

  async function run(s,task) {
    if (s!==current || s.busy) return;
    s.busy = true;
    s.offline = s.loading = false;
    s.request++;
    const controls = [...dialog.querySelectorAll('button:enabled,input:enabled,select:enabled')];
    controls.forEach(control => { control.disabled = true; });
    say(s,'');
    try {
      await task();
    } catch (e) {
      if (s!==current) return;
      if (isGone(e)) return close();
      const message = e.message || 'No se pudo completar la operación. Inténtelo de nuevo.';
      if (e.status===409 && s.view==='edit') library(s);
      say(s,message,true);
    } finally {
      s.busy = false;
      controls.forEach(control => { control.disabled = false; });
      if (current===s) await refresh();
    }
  }

  function library(s,notice='') {
    if (s!==current) return;
    s.view = 'list';
    if (notice) s.section = s.query = '';
    say(s,notice);
    const tools = node('div','','folder-tools');
    if (s.writable) {
      tools.append(button('folder-upload','Subir archivos',() => editor(s,'upload'),'primary'),
        button('folder-scan','Escanear con el celular',() => editor(s,'scan')));
    } else tools.append(node('p','Causa archivada · Solo lectura','hint'));
    const filters = node('div','','folder-fields');
    const search = node('input');
    search.type = 'search';
    search.value = s.query;
    search.autocomplete = 'off';
    search.spellcheck = false;
    search.placeholder = 'Nombre del documento';
    search.oninput = () => { s.query = search.value; render(s); };
    const filter = categorySelect(s.section,true);
    filter.onchange = () => { s.section = filter.value; render(s); };
    filters.append(field('folder-search','Buscar documento',search),field('folder-filter','Sección',filter));
    s.count = node('p','','folder-count');
    s.count.setAttribute('role','status');
    s.list = node('div');
    s.list.id = 'folder-list';
    s.body.replaceChildren(tools,filters,s.count,s.list);
    render(s);
    dialog.scrollTop = 0;
    if (s.focusId) {
      const target = s.list.querySelector('[data-found]');
      s.focusId = null;
      if (target) {
        target.focus();
        return;
      }
      say(s,'Ese documento ya no está disponible. Consulte el listado actualizado.');
    }
    if (notice) s.message.focus();
    else if (!dialog.contains(document.activeElement)) dialog.querySelector('#folder-heading').focus();
  }

  function render(s) {
    const term = norm(s.query.trim());
    const matches = s.documents.filter(d => (!s.section || d.category===s.section) && norm(d.title).includes(term));
    s.count.textContent = matches.length+(matches.length===1 ? ' documento' : ' documentos');
    s.list.replaceChildren();
    if (!matches.length) {
      const empty = node('div','','folder-empty');
      empty.append(node('h3',s.documents.length ? 'Sin coincidencias' : 'Aún no hay documentos'));
      if (s.documents.length) empty.append(button('folder-reset','Quitar filtros',() => {
        s.section = s.query = '';
        library(s);
        dialog.querySelector('#folder-search').focus();
      },'link'));
      else if (s.writable) empty.append(node('p','Suba un archivo o escanee las páginas con el celular para empezar.'));
      s.list.append(empty);
    }
    for (const [key,label] of categories) {
      const docs = matches.filter(d => d.category===key);
      if (!docs.length) continue;
      const section = node('section','','folder-group');
      section.append(node('h3',label+' ('+docs.length+')'));
      for (const d of docs) {
        const row = node('article','','folder-doc');
        if (d.id===s.focusId) {
          row.dataset.found = '';
          row.tabIndex = -1;
        }
        const text = node('div');
        const type = [d.extension.toUpperCase(),size(d.size),d.source==='scan' ? 'Escaneo' : 'Archivo'].join(' · ');
        text.append(node('h4',d.title),node('p',type),node('p',date.format(new Date(d.createdAt))+' · '+d.authorName));
        if (d.reserved) text.append(node('strong','Reservado','folder-secret'));
        const actions = node('div','','folder-tools');
        if (s.manager && s.writable) {
          const edit = button(null,'Organizar',() => editor(s,'edit',d),'link');
          edit.dataset.action = 'edit';
          edit.setAttribute('aria-label','Organizar '+d.title);
          actions.append(edit);
        }
        const save = button(null,'Descargar',() => download(s,d));
        save.dataset.action = 'download';
        save.setAttribute('aria-label','Descargar '+d.title);
        actions.append(save);
        row.append(text,actions);
        section.append(row);
      }
      s.list.append(section);
    }
  }

  function download(s,d) {
    run(s,async () => {
      say(s,'Preparando descarga…');
      const blob = await api('documents/'+d.id+'/download');
      if (s!==current) return;
      const link = node('a');
      const url = URL.createObjectURL(blob);
      link.href = url;
      link.download = d.title.replace(/[^\p{L}\p{M}\p{N} ()_-]/gu,'_')+'.'+d.extension;
      link.click();
      setTimeout(() => URL.revokeObjectURL(url),30000);
      say(s,'Descarga iniciada. Guarde la copia en un lugar seguro.');
    });
  }

  function editor(s,mode,doc) {
    s.view = mode;
    say(s,'');
    const form = node('form');
    form.id = 'folder-form';
    form.autocomplete = 'off';
    const upload = mode==='upload';
    const heading = node('h3',upload ? 'Subir archivos' : doc ? 'Organizar documento' : 'Escanear con el celular');
    const category = categorySelect(doc?.category || s.section || '');
    if (!category.value) {
      category.prepend(new Option('Elija una sección','',true,true));
      category.value = '';
    }
    const reserved = node('input');
    reserved.type = 'checkbox';
    reserved.id = 'folder-reserved';
    reserved.checked = !!doc?.reserved;
    const title = titleInput(doc?.title || '');
    const files = node('input');
    const queue = node('div','','folder-queue');
    const entries = [];
    files.type = 'file';
    files.multiple = true;
    files.accept = formats.map(ext => '.'+ext).join(',');
    files.onchange = () => {
      entries.length = 0;
      queue.replaceChildren();
      say(s,'');
      for (const file of files.files) {
        const ext = file.name.split('.').pop().toLowerCase();
        const invalid = !formats.includes(ext) || !file.size || file.size>10485760;
        const name = titleInput(file.name.replace(/\.[^.]*$/,''));
        name.className = 'folder-file-title';
        const row = node('div','','folder-file');
        const entry = {file,name,row,invalid};
        const meta = node('div');
        meta.append(node('p',file.name+' · '+size(file.size)));
        if (invalid) meta.append(node('p','Retire este archivo. Compruebe el formato y el tamaño.','error'));
        else meta.append(field('folder-file-'+entries.length,'Título del documento',name));
        row.append(meta,button(null,'Quitar',() => {
          entries.splice(entries.indexOf(entry),1);
          row.remove();
          say(s,'');
          if (!entries.length) files.value = '';
        },'link'));
        entries.push(entry);
        queue.append(row);
      }
    };
    form.append(heading);
    if (upload) {
      form.append(field('folder-files','Seleccione uno o varios archivos',files),
        node('p','PDF, JPG, PNG, WebP, DOCX o XLSX. Máximo 10 MB por archivo.','hint'),queue);
    } else {
      title.placeholder = 'Ej. Decreto de aceptación';
      form.append(field('folder-title','Título del documento',title));
    }
    form.append(field('folder-section',upload ? 'Sección para estos archivos' : 'Sección',category));
    if (s.manager) {
      const box = node('label','','folder-private');
      box.append(reserved,node('span','Reservado para Coordinación y Notaría'));
      form.append(box);
      if (doc?.reserved) form.append(node('p','Al quitar la reserva, el asesor asignado podrá consultar el documento.','hint'));
    }
    if (upload) form.append(node('p','Se leerá el texto en este dispositivo para buscarlo con los mismos permisos del documento. Los originales se conservan.','hint'));
    if (mode==='scan') form.append(node('p','El código QR permitirá enviar un solo PDF a esta causa. No permite consultar el expediente.','hint'));
    const tools = node('div','','folder-tools');
    const submit = node('button',upload ? 'Subir al expediente' : doc ? 'Guardar cambios' : 'Generar código QR','primary');
    submit.type = 'submit';
    tools.append(button('folder-cancel','Cancelar',() => library(s)),submit);
    form.append(tools);
    form.onsubmit = event => {
      event.preventDefault();
      if (upload && (!entries.length || entries.some(e => e.invalid))) {
        say(s,entries.length ? 'Quite los archivos marcados antes de continuar.' : 'Seleccione al menos un archivo.',true);
        files.focus();
        return;
      }
      const blank = (upload ? entries.map(e => e.name) : [title]).find(input => !input.value.trim());
      if (blank) {
        say(s,'Escriba el título de cada documento.',true);
        blank.focus();
        return;
      }
      const data = {title:title.value.trim(),category:category.value,reserved:s.manager && reserved.checked};
      run(s,async () => {
        dialog.scrollTop = 0;
        if (upload) {
          const count = entries.length;
          let pending = 0;
          while (entries.length && current===s) {
            const {file,name,row} = entries[0];
            const body = new FormData();
            body.append('file',file);
            body.append('title',name.value.trim());
            body.append('category',data.category);
            body.append('reserved',String(data.reserved));
            const position = (count-entries.length+1)+' de '+count;
            say(s,'Leyendo archivo '+position+'…');
            try {
              const pages = await window.extractDocument(file,file.name.split('.').pop().toLowerCase(),{
                signal:s.work.signal,
                progress:(n,total) => say(s,'Leyendo archivo '+position+' · Parte '+n+' de '+total+'…')
              });
              body.append('pages',JSON.stringify(pages));
            } catch {
              pending++;
            }
            if (current!==s) return;
            say(s,'Subiendo archivo '+position+'…');
            try {
              await api(s.base+'/documents',body);
            } catch (e) {
              if (!isGone(e)) {
                files.value = '';
                say(s,'Se guardaron '+(count-entries.length)+' de '+count+'. '+(e.message || 'Compruebe el expediente antes de reintentar.'),true);
                return;
              }
              throw e;
            }
            row.remove();
            entries.shift();
          }
          let done = count===1 ? 'Documento incorporado al expediente.' : count+' documentos incorporados al expediente.';
          if (pending) done+=pending===1 ? ' Queda un documento pendiente de lectura.' :
            ' Quedan '+pending+' documentos pendientes de lectura.';
          library(s,done);
        } else if (doc) {
          await api('documents/'+doc.id+'/edit',{...data,revision:doc.revision});
          library(s,'Documento actualizado.');
        } else {
          const code = await api(s.base+'/scans',data);
          if (current!==s) {
            api('scans/'+code.id+'/cancel',{}).catch(() => {});
            return;
          }
          scan(s,code,data.title);
        }
      });
    };
    s.body.replaceChildren(form);
    dialog.scrollTop = 0;
    (upload ? files : title).focus();
  }

  function scan(s,code,title) {
    const canvas = node('canvas');
    canvas.id = 'folder-qr';
    canvas.setAttribute('role','img');
    canvas.setAttribute('aria-label','Código QR para enviar un escaneo desde el celular');
    const url = new URL('escanear.html',location.href);
    url.hash = code.token;
    try {
      qr(canvas,url.href);
    } catch {
      api('scans/'+code.id+'/cancel',{}).catch(() => {});
      throw new Error('No se pudo mostrar el código QR. Inténtelo de nuevo.');
    }
    s.view = 'scan';
    s.scanId = code.id;
    const panel = node('section','','folder-scan');
    const text = node('div');
    const heading = node('h3','Escanee el código QR');
    heading.tabIndex = -1;
    const steps = node('ol');
    steps.append(
      node('li','Abra la cámara del celular, apunte al código y abra el enlace.'),
      node('li','Fotografíe y ordene las páginas. Revise el resultado antes de enviarlo.'),
      node('li','Envíe el PDF desde el celular y espere la confirmación en esta pantalla.')
    );
    const clock = node('p','','folder-clock');
    const cancel = button('folder-cancel','Cancelar escaneo',() => run(s,async () => {
      await api('scans/'+code.id+'/cancel',{});
      if (s!==current) return;
      stopScan(s);
      library(s,'Escaneo cancelado. El código ya no está disponible.');
    }));
    text.append(heading,node('p',title,'folder-scan-title'),steps,clock,
      node('p','Un solo PDF de hasta 20 páginas y 10 MB. Mantenga esta ventana abierta y no comparta el código.','hint'),cancel);
    panel.append(canvas,text);
    s.body.replaceChildren(panel);
    dialog.scrollTop = 0;
    heading.focus();
    const until = new Date(code.expiresAt).getTime();
    const tick = () => {
      if (current!==s || !s.scanId) return;
      const seconds = Math.ceil((until-Date.now())/1000);
      if (!(seconds>0)) {
        stopScan(s);
        library(s,'El tiempo para enviar el PDF terminó. Revise la lista antes de generar otro código.');
        refresh();
        return;
      }
      clock.textContent = 'Esperando el PDF · '+Math.floor(seconds/60)+':'+String(seconds%60).padStart(2,'0');
    };
    s.timer = setInterval(tick,1000);
    s.poll = setInterval(() => { if (!document.hidden) refresh(); },4000);
    tick();
  }

  return {open,close,refresh};
};
