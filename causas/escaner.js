// Las fotos se corrigen en el dispositivo. Solo sale de él el PDF que se confirma.
(() => {
  'use strict';
  const limit = 20;
  const full = () => [[0,0],[1,0],[1,1],[0,1]];
  const turn = points => [points[3],...points.slice(0,3)].map(([x,y]) => [1-y,x]);
  const release = canvas => { canvas.width = canvas.height = 0; };

  function surface(w,h) {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    return canvas;
  }

  // Una imagen a la vez. El navegador aplica la orientación de la cámara al
  // decodificar. Redibujarla descarta el nombre y los metadatos de la foto.
  async function decode(file,angle=0) {
    const url = URL.createObjectURL(file);
    const img = new Image();
    try {
      img.src = url;
      await img.decode();
      const scale = Math.min(1,2600/Math.max(img.naturalWidth,img.naturalHeight));
      const w = Math.max(1,Math.round(img.naturalWidth*scale));
      const h = Math.max(1,Math.round(img.naturalHeight*scale));
      const result = angle%2 ? surface(h,w) : surface(w,h);
      const ctx = result.getContext('2d',{alpha:false});
      ctx.fillStyle = '#fff';
      ctx.fillRect(0,0,result.width,result.height);
      ctx.translate(result.width/2,result.height/2);
      ctx.rotate(angle*Math.PI/2);
      ctx.drawImage(img,-w/2,-h/2,w,h);
      return result;
    } finally {
      img.removeAttribute('src');
      URL.revokeObjectURL(url);
    }
  }

  const jpeg = (canvas,quality) => new Promise((resolve,reject) =>
    canvas.toBlob(blob => blob?.type==='image/jpeg' ? resolve(blob) : reject(new Error('No se pudo preparar la foto.')),
      'image/jpeg',quality));

  // Coordenadas normalizadas, en sentido horario desde la esquina superior izquierda.
  function valid(points) {
    return points.every(([x,y],i) => {
      const [a,b] = points[(i+1)%4], [c,d] = points[(i+2)%4];
      return (a-x)*(d-b)-(b-y)*(c-a) > .015 && Math.hypot(a-x,b-y) > .08;
    });
  }

  // Proyecta el rectángulo de salida en el cuadrilátero de la hoja. La
  // interpolación bilineal reduce el escalonado de letras y firmas.
  function straighten(source,points,enhance) {
    const w = source.width, h = source.height;
    const corners = points.map(([x,y]) => [x*(w-1),y*(h-1)]);
    const [width,height] = window.pageDimensions(points,w,h);
    const [[x0,y0],[x1,y1],[x2,y2],[x3,y3]] = corners;
    const a = x1-x2, b = x3-x2, c = x0-x1+x2-x3;
    const d = y1-y2, e = y3-y2, f = y0-y1+y2-y3;
    const g = (c*e-b*f)/(a*e-b*d), k = (a*f-c*d)/(a*e-b*d);
    const sourcePixels = source.getContext('2d').getImageData(0,0,w,h).data;
    const result = surface(width,height), ctx = result.getContext('2d');
    const output = ctx.createImageData(width,height);
    let at = 0;
    for (let y=0;y<height;y++) {
      const v = y/(height-1);
      const bx = (x3*(1+k)-x0)*v+x0, by = (y3*(1+k)-y0)*v+y0;
      for (let x=0;x<width;x++) {
        const u = x/(width-1), q = 1+g*u+k*v;
        const sx = Math.max(0,Math.min(w-1,((x1*(1+g)-x0)*u+bx)/q));
        const sy = Math.max(0,Math.min(h-1,((y1*(1+g)-y0)*u+by)/q));
        const left = Math.min(w-2,Math.floor(sx)), top = Math.min(h-2,Math.floor(sy));
        const dx = sx-left, dy = sy-top;
        const p = 4*(top*w+left), r = p+w*4;
        for (let j=0;j<3;j++) {
          output.data[at++] = ((1-dx)*sourcePixels[p+j]+dx*sourcePixels[p+4+j])*(1-dy)
            + ((1-dx)*sourcePixels[r+j]+dx*sourcePixels[r+4+j])*dy;
        }
        output.data[at++] = 255;
      }
    }
    if (enhance) window.enhanceDocument(output);
    ctx.putImageData(output,0,0);
    return result;
  }

  function smaller(source,ratio) {
    const result = surface(Math.max(1,Math.round(source.width*ratio)),Math.max(1,Math.round(source.height*ratio)));
    result.getContext('2d').drawImage(source,0,0,result.width,result.height);
    return result;
  }

  // Detectar una vez en la miniatura y corregir luego a resolución de lectura.
  // Si faltan bordes o falla el detector, la página sigue siendo editable.
  function autoCrop(source) {
    const sample = smaller(source,Math.min(1,480/Math.max(source.width,source.height)));
    try {
      const pixels = sample.getContext('2d').getImageData(0,0,sample.width,sample.height);
      const points = window.detectPage(pixels);
      return points && valid(points) ? points : null;
    } catch {
      return null;
    } finally { release(sample); }
  }

  function cropLabel(page) {
    const matches = bounds => bounds && page.points.every(([x,y],i) =>
      Math.abs(x-bounds[i][0])<.0001 && Math.abs(y-bounds[i][1])<.0001);
    if (matches(full())) return 'Foto completa';
    return matches(page.detected) ? 'Recorte automático' : 'Recorte manual';
  }

  async function prepare(page,source) {
    let image = source || await decode(page.original,page.angle);
    try {
      const bounds = full();
      if (!page.points.every(([x,y],i) => x===bounds[i][0] && y===bounds[i][1])) {
        const cropped = straighten(image,page.points,page.enhance);
        release(image);
        image = cropped;
      } else if (page.enhance) {
        const ctx = image.getContext('2d');
        const pixels = ctx.getImageData(0,0,image.width,image.height);
        window.enhanceDocument(pixels);
        ctx.putImageData(pixels,0,0);
      }
      const blob = await jpeg(image,.93);
      const thumb = smaller(image,Math.min(1,360/Math.max(image.width,image.height)));
      try {
        return {...page,blob,width:image.width,height:image.height,thumb:await jpeg(thumb,.8)};
      } finally { release(thumb); }
    } finally { release(image); }
  }

  // Conservar la definición de los originales cuando caben en el PDF.
  // En lotes grandes comprimir solo las páginas que exceden su cuota.
  async function fitPDF(pages) {
    let budget = 10000*1024;
    if (pages.reduce((n,page) => n+page.blob.size,0)<=budget) return pages;
    // Repartir el espacio sobrante de las hojas pequeñas entre las más
    // pesadas. Mantener el índice original de cada página en el resultado.
    const output = pages.slice();
    const order = pages.map((_,i) => i).sort((a,b) => pages[a].blob.size-pages[b].blob.size);
    for (const [position,index] of order.entries()) {
      const page = pages[index];
      const share = budget/(order.length-position);
      if (page.blob.size<=share) { budget-=page.blob.size; continue; }
      let image = await decode(page.blob);
      try {
        let blob = await jpeg(image,.82);
        while (blob.size>share) {
          const copy = smaller(image,.88);
          release(image);
          image = copy;
          blob = await jpeg(image,.82);
        }
        output[index] = {blob,width:image.width,height:image.height};
        budget-=blob.size;
      } finally { release(image); }
    }
    return output;
  }

  window.createScanner = function createScanner(root,{send}) {
    const pages = [];
    let busy = false, disposed = false, editing = null, reading = null;
    root.innerHTML = `
      <p class="scan-tip">Encuadre las cuatro esquinas sobre un fondo que contraste. Mantenga el celular quieto y la hoja se capturará sola.</p>
      <div class="scan-sources">
        <input hidden type="file" id="scan-camera" accept="image/*" capture="environment">
        <input hidden type="file" id="scan-gallery" accept="image/*" multiple>
        <button type="button" class="primary" id="scan-take">
          <svg aria-hidden="true" viewBox="0 0 24 24"><path d="M4 6.5h3L9 4h6l2 2.5h3a2 2 0 0 1 2 2V18a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V8.5a2 2 0 0 1 2-2Z"/><circle cx="12" cy="13" r="4"/></svg>
          Escanear hoja
        </button>
        <button type="button" id="scan-choose">
          <svg aria-hidden="true" viewBox="0 0 24 24"><rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="8.5" cy="8" r="1.5"/><path d="m3 17 5-5 4 4 4-6 5 7"/></svg>
          Elegir fotos
        </button>
      </div>
      <button type="button" id="scan-native">Usar la cámara del teléfono</button>
      <p class="scan-note">Hasta 20 páginas en un solo PDF. Revise las fotos antes de enviarlas.</p>
      <p role="status" id="scan-status"></p>
      <p role="alert" id="scan-error" class="error" tabindex="-1"></p>
      <section id="scan-review" aria-label="Páginas del documento" hidden>
        <ol id="scan-pages"></ol>
        <p id="scan-total"></p>
        <button type="button" id="scan-more">Escanear otra hoja</button>
        <div class="scan-ocr-option">
          <label class="scan-check"><input id="scan-ocr" type="checkbox" checked aria-describedby="scan-ocr-info">Buscar y seleccionar texto en el PDF</label>
          <p id="scan-ocr-info">El celular reconoce el texto impreso en español sin cambiar la imagen. Revise los nombres y números al copiarlos.</p>
        </div>
        <button type="button" class="primary" id="scan-send">Enviar PDF</button>
      </section>
      <dialog id="scan-reading" aria-labelledby="scan-ocr-title" aria-describedby="scan-ocr-status">
        <h2 id="scan-ocr-title" tabindex="-1" autofocus>Reconociendo el texto</h2>
        <p id="scan-ocr-status" role="status"></p>
        <progress id="scan-ocr-progress" aria-label="Reconocimiento de las páginas"></progress>
        <div class="scan-dialog-actions">
          <button type="button" id="scan-ocr-cancel">Cancelar</button>
          <button type="button" id="scan-ocr-continue" class="primary" hidden>Enviar de todos modos</button>
        </div>
      </dialog>
      <dialog id="scan-editor" aria-labelledby="scan-editor-title">
        <h2 id="scan-editor-title" tabindex="-1" autofocus></h2>
        <p id="scan-drag-hint">Arrastre cada punto hasta una esquina de la hoja. También puede usar las flechas del teclado.</p>
        <div class="scan-mat">
          <div id="scan-frame">
            <canvas id="scan-photo" role="img" aria-label="Foto de la hoja"></canvas>
            <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
              <path id="scan-mask" fill-rule="evenodd"/>
              <polygon id="scan-edge" vector-effect="non-scaling-stroke"/>
            </svg>
          </div>
        </div>
        <label class="scan-check"><input id="scan-enhance" type="checkbox">Corregir sombras al aplicar el ajuste</label>
        <div class="scan-crop-actions">
          <button type="button" id="scan-auto">Usar recorte automático</button>
          <button type="button" id="scan-reset">Restablecer foto</button>
        </div>
        <p role="alert" id="scan-edit-error" class="error"></p>
        <div class="scan-dialog-actions">
          <button type="button" id="scan-close">Cancelar</button>
          <button type="button" id="scan-edit-save" class="primary">Aplicar ajuste</button>
        </div>
      </dialog>
      <dialog id="scan-confirm" aria-labelledby="scan-question">
        <h2 id="scan-question"></h2>
        <div class="scan-dialog-actions">
          <button type="button" id="scan-keep" autofocus>Conservar</button>
          <button type="button" id="scan-delete" class="danger">Quitar página</button>
        </div>
      </dialog>
      <dialog id="scan-preview" aria-labelledby="scan-preview-title">
        <h2 id="scan-preview-title" tabindex="-1" autofocus></h2>
        <div id="scan-inspect" tabindex="0" role="region" aria-label="Detalle del documento">
          <img id="scan-preview-image" alt="Vista previa de la página ajustada">
        </div>
        <div class="scan-dialog-actions">
          <button type="button" id="scan-zoom" aria-pressed="false">Ver detalle</button>
          <button type="button" id="scan-preview-back" class="primary">Volver a las páginas</button>
        </div>
      </dialog>`;
    const el = id => root.querySelector('#scan-'+id);
    const editor = el('editor'), confirmation = el('confirm');
    const previewDialog = el('preview'), previewImage = el('preview-image');
    const frame = el('frame'), photo = el('photo');
    const status = el('status'), error = el('error'), list = el('pages');
    const reader = el('reading'), cancel = el('ocr-cancel'), proceed = el('ocr-continue');
    const message = el('ocr-status'), bar = el('ocr-progress');

    cancel.onclick = () => reading?.abort();
    reader.oncancel = event => {
      event.preventDefault();
      reading?.abort();
    };

    async function addText(images) {
      const controller = reading = new AbortController();
      const {signal} = controller;
      el('ocr-title').textContent = 'Reconociendo el texto';
      message.textContent = 'Preparando el lector en español. Mantenga esta pantalla abierta.';
      bar.hidden = false;
      bar.max = images.length;
      bar.removeAttribute('value');
      cancel.disabled = false;
      cancel.textContent = 'Cancelar';
      proceed.hidden = true;
      reader.showModal();
      let current = -1;
      try {
        const result = await window.recognizePages(images,{signal,progress(i,fraction) {
          if (current!==i) {
            current = i;
            message.textContent = 'Leyendo la página '+(i+1)+' de '+images.length+' en este dispositivo…';
          }
          bar.value = i+fraction;
        }});
        if (signal.aborted) return null;
        const empty = result.flatMap((page,i) => page.lines.length ? [] : [i+1]);
        if (empty.length) {
          el('ocr-title').textContent = 'Texto sin reconocer';
          message.textContent = 'No se encontró texto en '+(empty.length===1 ? 'la página ' : 'las páginas ')+
            empty.join(', ')+'. Revise la orientación y la nitidez o envíe el PDF con lo que se pudo leer.';
          bar.hidden = true;
          cancel.textContent = 'Revisar';
          proceed.hidden = proceed.disabled = false;
          cancel.focus();
          const confirmed = await new Promise(resolve => {
            proceed.onclick = () => resolve(true);
            signal.addEventListener('abort',() => resolve(false),{once:true});
          });
          if (!confirmed) return null;
        }
        return result;
      } catch {
        if (signal.aborted) return null;
        throw new Error('No se pudo reconocer el texto. Las fotos siguen aquí. Vuelva a intentarlo o desmarque «Buscar y seleccionar texto» para enviar solo las imágenes.');
      } finally {
        proceed.onclick = null;
        reader.close();
        reading = null;
      }
    }

    function lock(value,message='') {
      busy = value;
      status.textContent = message;
      if (value) error.textContent = el('edit-error').textContent = '';
      for (const button of root.querySelectorAll('button,input')) {
        button.disabled = value || button.dataset.unavailable==='yes';
      }
      el('native').disabled = el('take').disabled = el('choose').disabled = value || pages.length===limit;
      el('more').hidden = pages.length===limit;
    }

    async function run(message,action) {
      if (disposed || busy) return;
      lock(true,message);
      let result = '';
      try {
        result = await action();
      } catch (reason) {
        if (disposed) return;
        const target = editor.open ? el('edit-error') : error;
        target.textContent = reason instanceof Error && !(reason instanceof DOMException)
          ? reason.message : 'No se pudo procesar la foto. Pruebe otra imagen más pequeña.';
        target.focus();
      } finally {
        if (!disposed) lock(false,result);
      }
    }

    function action(label,name,i,handler,unavailable=false) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.dataset.action = name;
      button.setAttribute('aria-label',label+' página '+(i+1));
      if (unavailable) {
        button.dataset.unavailable = 'yes';
        button.disabled = true;
      }
      button.onclick = handler;
      return button;
    }

    function replace(i,page) {
      if (pages[i]) URL.revokeObjectURL(pages[i].url);
      pages[i] = {...page,url:URL.createObjectURL(page.thumb)};
    }

    function zoom(value) {
      el('zoom').setAttribute('aria-pressed',String(value));
      el('zoom').textContent = value ? 'Ver hoja entera' : 'Ver detalle';
      el('inspect').classList.toggle('zoomed',value);
      el('inspect').scrollTo(0,0);
    }
    el('zoom').onclick = () => zoom(!el('inspect').classList.contains('zoomed'));
    function clearPreview() {
      zoom(false);
      if (previewImage.src) URL.revokeObjectURL(previewImage.src);
      previewImage.removeAttribute('src');
    }
    el('preview-back').onclick = () => previewDialog.close();
    previewDialog.onclose = () => { if (!disposed && !previewDialog.open) clearPreview(); };

    function render(focusIndex) {
      list.replaceChildren();
      el('review').hidden = !pages.length;
      el('total').textContent = pages.length===1 ? '1 página lista para enviar' : pages.length+' páginas listas para enviar';
      pages.forEach((page,i) => {
        const li = document.createElement('li');
        const preview = document.createElement('button');
        preview.type = 'button';
        preview.className = 'scan-thumb';
        preview.setAttribute('aria-label','Ampliar página '+(i+1));
        preview.onclick = () => {
          clearPreview();
          el('preview-title').textContent = 'Página '+(i+1)+' de '+pages.length;
          previewImage.src = URL.createObjectURL(page.blob);
          previewDialog.showModal();
          previewDialog.scrollTop = 0;
        };
        const img = document.createElement('img');
        img.alt = '';
        img.src = page.url;
        preview.append(img,'Ampliar');
        const title = document.createElement('h3');
        title.textContent = 'Página '+(i+1);
        title.tabIndex = -1;
        const label = document.createElement('span');
        label.className = 'scan-crop-label';
        label.textContent = cropLabel(page);
        const tools = document.createElement('div');
        tools.className = 'scan-tools';
        tools.append(title,label,
          action('Ajustar','edit',i,() => edit(i)),
          action('Girar','rotate',i,() => run('Girando la página…',async () => {
            const updated = await prepare({...page,angle:(page.angle+1)%4,points:turn(page.points),
              detected:page.detected && turn(page.detected)});
            if (disposed) return;
            replace(i,updated);
            render(i);
            return 'Página '+(i+1)+' girada.';
          })));
        if (pages.length>1) tools.append(
          action('Subir','up',i,() => move(i,i-1),i===0),
          action('Bajar','down',i,() => move(i,i+1),i===pages.length-1)
        );
        tools.append(action('Quitar','remove',i,() => remove(i)));
        li.append(preview,tools);
        list.append(li);
      });
      if (focusIndex!==undefined) list.children[focusIndex]?.querySelector('h3').focus();
    }

    function move(i,to) {
      [pages[to],pages[i]] = [pages[i],pages[to]];
      render(to);
      status.textContent = 'La página '+(i+1)+' pasó a la posición '+(to+1)+'.';
    }

    function remove(i) {
      el('question').textContent = '¿Quitar la página '+(i+1)+' del PDF?';
      el('delete').onclick = () => {
        confirmation.close();
        URL.revokeObjectURL(pages.splice(i,1)[0].url);
        render(Math.min(i,pages.length-1));
        lock(false,'Página retirada.');
        error.textContent = '';
        if (!pages.length) el('take').focus();
      };
      confirmation.showModal();
    }
    el('keep').onclick = () => confirmation.close();

    function add(files,outline=null) {
      if (!files.length) return;
      run('Preparando fotos…',async () => {
        const room = limit-pages.length;
        const initial = pages.length;
        let failures = 0;
        for (const file of files.slice(0,room)) {
          if (disposed) return;
          status.textContent = 'Buscando los bordes de la página '+(pages.length+1)+'…';
          try {
            const live = file instanceof HTMLCanvasElement;
            if (!live && (file.size>25*1024*1024 || !/^image\/(jpeg|png|heic|heif|webp|avif)$/i.test(file.type))) {
              failures++;
              continue;
            }
            const source = live ? file : await decode(file);
            let page;
            try {
              if (source.width<2 || source.height<2) { failures++; continue; }
              const detected = autoCrop(source) || (outline && valid(outline) ? outline : null);
              const original = await jpeg(source,.96);
              if (disposed) return;
              page = await prepare({original,angle:0,points:detected || full(),detected,enhance:!!detected},source);
            } finally { release(source); }
            if (disposed) return;
            replace(pages.length,page);
          } catch { failures++; }
        }
        if (disposed) return;
        render(initial);
        const notices = [];
        if (files.length>room) notices.push('Se omitieron fotos porque el máximo es de 20 páginas por PDF.');
        if (failures) notices.push((failures===1 ? 'No se pudo leer una foto.' : 'No se pudieron leer '+failures+' fotos.')+
          ' Use imágenes JPG o PNG de hasta 25 MB cada una.');
        error.textContent = notices.join(' ');
        if (notices.length) error.focus();
        if (pages.length===initial) return '';
        const uncut = pages.slice(initial).flatMap((page,i) => page.detected ? [] : [initial+i+1]);
        if (!uncut.length) return 'Escaneo listo. Pulse «Ampliar» para revisar el documento antes de enviarlo.';
        return (uncut.length===1 ? 'Se conservó la foto completa en la página ' :
          'Se conservaron las fotos completas en las páginas ')+uncut.join(', ')+
          '. Pulse «Ajustar» para marcar las esquinas.';
      });
    }
    const camera = navigator.mediaDevices?.getUserMedia && window.createPageCamera?.(root,{
      capture: (frame,points) => add([frame],points),
      fail(message) {
        error.textContent = message;
        error.focus();
      }
    });
    if (!camera) {
      el('native').hidden = true;
      el('take').lastChild.textContent = 'Tomar foto';
      el('more').textContent = 'Tomar otra foto';
      root.querySelector('.scan-tip').textContent = 'Deje visibles las cuatro esquinas. La hoja se recortará después de tomar la foto.';
    }
    el('take').onclick = el('more').onclick = () => {
      error.textContent = status.textContent = '';
      if (camera) camera.open(pages.length+1);
      else el('camera').click();
    };
    el('native').onclick = () => el('camera').click();
    el('choose').onclick = () => el('gallery').click();
    el('camera').onchange = el('gallery').onchange = e => {
      const files = Array.from(e.currentTarget.files);
      e.currentTarget.value = '';
      add(files);
    };
    el('send').onclick = () => run('Preparando el PDF…',async () => {
      if (!pages.length) return;
      const images = await fitPDF(pages);
      if (disposed) return;
      const ready = el('ocr').checked ? await addText(images) : images;
      if (disposed) return;
      if (!ready) return 'Se conservan las páginas. No se ha enviado el PDF.';
      const pdf = window.documentPDF(ready);
      if (pdf.size>10*1024*1024) throw new Error('El PDF supera los 10 MB. Divida el documento en dos partes o desmarque «Buscar y seleccionar texto».');
      status.textContent = 'Enviando el PDF. Mantenga esta pantalla abierta…';
      await send(pdf,pages.length);
      return 'PDF enviado.';
    });

    const handles = ['superior izquierda','superior derecha','inferior derecha','inferior izquierda'].map((name,i) => {
      const handle = document.createElement('button');
      handle.type = 'button';
      handle.className = 'scan-handle';
      handle.setAttribute('aria-label','Esquina '+name);
      handle.setAttribute('aria-describedby','scan-drag-hint');
      frame.append(handle);
      function set(x,y) {
        if (!editing || busy) return;
        const next = editing.points.slice();
        next[i] = [Math.min(1,Math.max(0,x)),Math.min(1,Math.max(0,y))];
        if (!valid(next)) return;
        editing.points = next;
        draw();
      }
      handle.onpointerdown = e => {
        if (!busy && e.isPrimary) handle.setPointerCapture(e.pointerId);
      };
      handle.onpointermove = e => {
        if (!handle.hasPointerCapture(e.pointerId)) return;
        const bounds = frame.getBoundingClientRect();
        set((e.clientX-bounds.left)/bounds.width,(e.clientY-bounds.top)/bounds.height);
      };
      handle.onkeydown = e => {
        const offset = {ArrowUp:[0,-1],ArrowDown:[0,1],ArrowLeft:[-1,0],ArrowRight:[1,0]}[e.key];
        if (!offset) return;
        e.preventDefault();
        const [x,y] = editing.points[i], step = e.shiftKey ? .05 : .01;
        set(x+offset[0]*step,y+offset[1]*step);
      };
      return handle;
    });

    function draw() {
      const coords = editing.points.map(([x,y],i) => {
        handles[i].style.left = x*100+'%';
        handles[i].style.top = y*100+'%';
        return x*100+','+y*100;
      });
      el('mask').setAttribute('d','M0,0 H100 V100 H0 Z M'+coords.join(' L')+' Z');
      el('edge').setAttribute('points',coords.join(' '));
    }

    function edit(i) {
      run('Abriendo la foto…',async () => {
        const page = pages[i];
        const src = await decode(page.original,page.angle);
        try {
          if (disposed) return;
          photo.width = src.width;
          photo.height = src.height;
          photo.getContext('2d').drawImage(src,0,0);
          frame.style.width = 'min(100%,'+(48*src.width/src.height)+'vh)';
        } finally { release(src); }
        editing = {i,points:page.points};
        el('auto').hidden = !page.detected;
        el('editor-title').textContent = 'Ajustar página '+(i+1);
        el('enhance').checked = page.enhance;
        draw();
        editor.showModal();
        editor.scrollTop = 0;
      });
    }
    el('auto').onclick = () => {
      editing.points = pages[editing.i].detected;
      draw();
    };
    el('reset').onclick = () => {
      editing.points = full();
      el('enhance').checked = false;
      draw();
    };
    el('edit-save').onclick = () => run('Ajustando la página…',async () => {
      const {i,points} = editing;
      const updated = await prepare({...pages[i],points,enhance:el('enhance').checked});
      if (disposed) return;
      replace(i,updated);
      editor.close();
      render(i);
      return 'Página '+(i+1)+' ajustada.';
    });
    el('close').onclick = () => editor.close();
    editor.oncancel = e => { if (busy) e.preventDefault(); };
    editor.onclose = () => {
      if (!editor.open) {
        editing = null;
        release(photo);
      }
    };
    return {
      destroy() {
        if (disposed) return;
        disposed = true;
        reading?.abort();
        reader.close();
        camera?.destroy();
        editor.close();
        confirmation.close();
        previewDialog.close();
        clearPreview();
        release(photo);
        pages.forEach(page => URL.revokeObjectURL(page.url));
        pages.length = 0;
        root.replaceChildren();
      }
    };
  };
})();
