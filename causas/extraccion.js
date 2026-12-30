// Solo se leen copias locales. Ni el archivo ni su texto se envían desde aquí.
(() => {
  'use strict';
  const base = new URL('lectores/',document.currentScript.src).href;
  const maxSide = 2400;
  const error = 'No se pudo leer el documento completo para la búsqueda.';

  function surface(width,height) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(width);
    canvas.height = Math.ceil(height);
    if (!canvas.width || !canvas.height) throw new Error(error);
    return canvas;
  }

  async function readImage(canvas,signal) {
    signal.throwIfAborted();
    // Reutilizar la corrección del escáner en una copia de lectura. El
    // documento adjunto permanece intacto incluso si se detecta una hoja.
    const source = window.rectifyForOCR?.(canvas) || canvas;
    const {width,height} = source;
    let blob;
    try { blob = await new Promise(resolve => source.toBlob(resolve,'image/png')); }
    finally { if (source!==canvas) source.width = source.height = 0; }
    signal.throwIfAborted();
    if (!blob) throw new Error(error);
    const [page] = await window.recognizePages(
      [{blob,width,height}],{signal,progress(){}}
    );
    return page.lines.map(line=>line.map(word=>word.text).join(' ')).join('\n');
  }

  async function imageText(file,signal) {
    const bitmap = await createImageBitmap(file);
    try {
      signal.throwIfAborted();
      const scale = Math.min(1,maxSide/Math.max(bitmap.width,bitmap.height));
      const canvas = surface(bitmap.width*scale,bitmap.height*scale);
      try {
        const ctx = canvas.getContext('2d',{alpha:false});
        ctx.fillStyle = 'white';
        ctx.fillRect(0,0,canvas.width,canvas.height);
        ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
        return await readImage(canvas,signal);
      } finally { canvas.width = canvas.height = 0; }
    } finally { bitmap.close(); }
  }

  async function containsScan(page,annotationMode,ops) {
    // No ejecutar OCR solo por un encabezado o un logotipo. El área de la
    // imagen dibujada se obtiene del determinante de su transformación.
    const {fnArray,argsArray} = await page.getOperatorList({annotationMode});
    const [x0,y0,x1,y1] = page.view;
    const minimum = Math.abs((x1-x0)*(y1-y0))*.2;
    const stack = [];
    let area = 1;
    for (let i=0;i<fnArray.length;i++) {
      const op = fnArray[i];
      if (op===ops.save || op===ops.paintFormXObjectBegin) stack.push(area);
      if (op===ops.restore || op===ops.paintFormXObjectEnd) area = stack.pop() ?? 1;
      const matrix = op===ops.paintFormXObjectBegin ? argsArray[i]?.[0] :
        op===ops.transform ? argsArray[i] : null;
      if (matrix) area*=Math.abs(matrix[0]*matrix[3]-matrix[1]*matrix[2]);
      if (area>=minimum && (op===ops.paintImageXObject || op===ops.paintInlineImageXObject ||
          op===ops.paintImageMaskXObject)) return true;
    }
    return false;
  }

  async function pageText(page,signal,pdfjs) {
    // Conservar los espacios de PDF.js, que también separan los fragmentos
    // de un mismo renglón. Evitar romper una palabra por un cambio de fuente.
    const content = await page.getTextContent();
    signal.throwIfAborted();
    const text = content.items.map(item => (item.str || '')+(item.hasEOL ? '\n' : '')).join('').trim();
    const annotationMode = pdfjs.AnnotationMode.DISABLE;
    const hasText = /[\p{L}\p{N}]/u.test(text);
    if (hasText && (text.length>=100 || !await containsScan(page,annotationMode,pdfjs.OPS))) return text;
    signal.throwIfAborted();

    // Una hoja sin texto puede ser una foto anterior a la llegada del OCR.
    const size = page.getViewport({scale:1});
    const scale = Math.min(4,maxSide/Math.max(size.width,size.height));
    const viewport = page.getViewport({scale});
    const canvas = surface(viewport.width,viewport.height);
    try {
      const render = page.render({canvas,viewport,annotationMode});
      const cancel = () => render.cancel();
      signal.addEventListener('abort',cancel,{once:true});
      try { await render.promise; }
      finally { signal.removeEventListener('abort',cancel); }
      const scanned = await readImage(canvas,signal);
      // Puede haber un número de folio nativo sobre una página escaneada.
      // Conservarlo si el OCR no lo leyó o no detectó ninguna palabra.
      const clean = s => s.replace(/\s+/gu,' ').toLowerCase();
      if (hasText && !clean(scanned).includes(clean(text))) return text+'\n'+scanned;
      return scanned;
    } finally { canvas.width = canvas.height = 0; }
  }

  async function readPdf(file,{signal,progress,add}) {
    const pdfjs = await import(base+'pdf.min.js');
    pdfjs.GlobalWorkerOptions.workerSrc = base+'pdf.worker.min.js';
    const data = await file.arrayBuffer();
    signal.throwIfAborted();
    // Entregar bytes, nunca una URL. No se monta el visor, no se ejecutan
    // acciones del PDF ni se activan formularios, adjuntos o hipervínculos.
    const task = pdfjs.getDocument({
      data, stopAtErrors:true, verbosity:0, isEvalSupported:false, enableXfa:false,
      disableFontFace:true, useSystemFonts:true, useWasm:false, wasmUrl:base,
      maxImageSize:40000000, canvasMaxAreaInBytes:48000000
    });
    // Interrumpir también las esperas del worker cuando se cierra la sesión.
    // Un mensaje pendiente puede quedarse sin respuesta al destruir el PDF.
    let cancel;
    const interrupted = new Promise((_,reject) => { cancel=()=>reject(signal.reason); });
    const wait = promise => Promise.race([promise,interrupted]);
    signal.addEventListener('abort',cancel,{once:true});
    try {
      const pdf = await wait(task.promise);
      if (!pdf.numPages || pdf.numPages>500 || (await wait(pdf.getMetadata())).info.EncryptFilterName) throw new Error(error);
      for (let n=1;n<=pdf.numPages;n++) {
        signal.throwIfAborted();
        progress(n,pdf.numPages);
        signal.throwIfAborted();
        const page = await wait(pdf.getPage(n));
        try { add(await wait(pageText(page,signal,pdfjs))); }
        finally { page.cleanup(); }
      }
    } finally {
      signal.removeEventListener('abort',cancel);
      await task.destroy().catch(()=>{});
    }
  }

  window.extractDocument = async function extractDocument(blob,extension,{
    signal = new AbortController().signal, progress = () => {}
  }={}) {
    const pages = [];
    let total = 0;
    function add(value) {
      signal.throwIfAborted();
      const text = value.normalize('NFC').replace(/[\u0000-\u001f\u007f-\u009f\s]+/gu,' ').trim();
      total+=text.length;
      if (text.length>60000 || total>1000000 || pages.length>=500) throw new Error(error);
      pages.push(text);
    }
    try {
      signal.throwIfAborted();
      if (!blob.size || blob.size>10*1024*1024) throw new Error(error);
      const ext = extension.toLowerCase().replace(/^\./,'');
      if (ext==='pdf') await readPdf(blob,{signal,progress,add});
      else if (['jpg','jpeg','png','webp'].includes(ext)) {
        progress(1,1);
        add(await imageText(blob,signal));
      } else if (ext==='docx' || ext==='xlsx') {
        const {readOffice} = await import(base+'oficina.js');
        await readOffice(blob,ext,{signal,progress,add});
      }
      signal.throwIfAborted();
      if (!pages.length) throw new Error(error);
      return pages;
    } catch {
      signal.throwIfAborted();
      throw new Error(error);
    }
  };
})();
