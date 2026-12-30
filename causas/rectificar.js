// Geometría compartida por el escáner y el lector de expedientes.
(() => {
  'use strict';
  const release = canvas => { canvas.width = canvas.height = 0; };

  function surface(w,h) {
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    return canvas;
  }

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

  window.pageTools = {surface,release,smaller,valid,straighten,autoCrop};
  // El índice usa una copia rectificada, nunca modifica el archivo subido.
  window.rectifyForOCR = source => {
    const points=autoCrop(source);
    return points ? straighten(source,points,true) : null;
  };
})();
