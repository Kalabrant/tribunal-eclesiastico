// Tesseract.js 6.0.1. Usamos directamente su worker local para poder
// detenerlo incluso mientras descarga el modelo o inicializa WebAssembly.
(() => {
  'use strict';

  // Las filas de nivel 5 de TSV representan palabras sobre la imagen final.
  // El orden de lectura proviene del motor, no del orden vertical de las cajas.
  function linesFromTSV(tsv,width,height) {
    if (typeof tsv!=='string') throw new Error('OCR');
    const lines = [];
    let last;
    for (const row of tsv.split('\n')) {
      const fields = row.split('\t');
      if (fields[0]!=='5' || fields.length<12) continue;
      const text = fields.slice(11).join(' ').trim().normalize('NFC');
      const [x0,y0,w,h,confidence] = fields.slice(6,11).map(Number);
      if (!text || ![x0,y0,w,h,confidence].every(Number.isFinite) || confidence<0 ||
          x0<0 || y0<0 || x0>=width || y0>=height || w<=0 || h<=0) continue;
      // Algunas rúbricas se leen como un solo dígito muy ancho. No filtrar
      // cifras de proporción normal ni códigos completos por su confianza.
      if (text.length===1 && confidence<45 && w>1.8*h) continue;
      const id = fields.slice(1,5).join(':');
      if (id!==last) {
        lines.push([]);
        last = id;
      }
      lines[lines.length-1].push({text,x0,y0,x1:Math.min(width,x0+w),y1:Math.min(height,y0+h)});
    }
    // Ignorar líneas compuestas únicamente por adornos o separadores.
    return lines.filter(line => line.some(word => /[\p{L}\p{N}]/u.test(word.text)));
  }

  async function recognizePages(pages,{signal,progress}) {
    const path = new URL('ocr/',document.baseURI).href;
    const worker = new Worker(path+'worker.min.js');
    let pending, sequence=0;
    const fail = () => pending?.reject(new Error('OCR'));
    const aborted = () => pending?.reject(signal.reason);
    signal.addEventListener('abort',aborted);
    worker.onerror = worker.onmessageerror = fail;
    worker.onmessage = ({data:message}) => {
      if (!pending || message.jobId!==pending.id) return;
      if (message.status==='resolve') pending.resolve(message.data);
      else if (message.status==='reject') fail();
      else if (message.status==='progress' && message.action==='recognize') {
        pending.update(Math.min(1,Math.max(0,message.data.progress || 0)));
      }
    };
    async function job(action,payload,update) {
      if (signal.aborted) throw signal.reason;
      const id = String(++sequence);
      const timer = setTimeout(fail,90000);
      try {
        return await new Promise((resolve,reject) => {
          pending = {id,resolve,reject,update};
          const transfer = payload.image ? [payload.image.buffer] : [];
          worker.postMessage({workerId:'scanner',jobId:id,action,payload},transfer);
        });
      } finally {
        clearTimeout(timer);
        pending = null;
      }
    }

    try {
      // Fijar todas las rutas para que el motor no use sus CDN predeterminadas.
      await job('load',{options:{lstmOnly:true,corePath:path}});
      await job('loadLanguage',{langs:'spa',options:{
        langPath:path,lstmOnly:true,gzip:true,cacheMethod:'none'
      }});
      await job('initialize',{langs:'spa',oem:1,config:{}});
      const result = [];
      for (const [i,page] of pages.entries()) {
        if (signal.aborted) throw signal.reason;
        progress(i,0);
        const image = new Uint8Array(await page.blob.arrayBuffer());
        // Analizar exactamente el JPEG del PDF. No rotar ni redimensionar
        // otra vez la imagen, pues las coordenadas dejarían de coincidir.
        const data = await job('recognize',{
          image,options:{tessedit_pageseg_mode:'3'},output:{text:false,tsv:true}
        },p => progress(i,p));
        const lines = linesFromTSV(data.tsv,page.width,page.height);
        result.push({...page,lines});
        progress(i,1);
      }
      return result;
    } finally {
      signal.removeEventListener('abort',aborted);
      worker.terminate();
    }
  }

  if (typeof module!=='undefined') module.exports = {linesFromTSV,recognizePages};
  else window.recognizePages = recognizePages;
})();
