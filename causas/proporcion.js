// Tamaño del rectángulo que se obtiene al enderezar las cuatro esquinas.
(() => {
  'use strict';

  function aspect([a,b,c,d],focal) {
    // Las diagonales se bisecan en el papel. En la foto los pesos de su
    // intersección nos dan la profundidad relativa de cada esquina.
    const sub = (p,q) => [p[0]-q[0],p[1]-q[1]];
    const cross = (p,q) => p[0]*q[1]-p[1]*q[0];
    const ac = sub(c,a), bd = sub(d,b), ab = sub(b,a);
    const det = cross(ac,bd);
    if (det<=0) return null;
    const t = cross(ab,bd)/det, s = cross(ab,ac)/det;
    if (Math.min(t,1-t,s,1-s)<.15) return null;

    // Recuperar dos lados en 3D suponiendo el centro óptico en el centro
    // de la foto, píxeles cuadrados y una hoja plana.
    const side = (p,z) => [z*p[0]-(1-t)*a[0],z*p[1]-(1-t)*a[1],(z-(1-t))*focal];
    const u = side(b,1-s), v = side(d,s);
    const norm = Math.hypot(...u)*Math.hypot(...v);
    const dot = (u[0]*v[0]+u[1]*v[1]+u[2]*v[2])/norm;
    const k = u[2]*v[2]/norm;
    // Los lados son perpendiculares. Despejar la focal al cuadrado a
    // partir de su producto escalar, regularizando hacia la estimación
    // inicial si un lado está casi paralelo al plano de la cámara.
    const adjustment = Math.min(.9,Math.max(-.5,-dot*k/(k*k+.02**2)));
    if (Math.abs(dot+adjustment*k)>.15) return null;
    const length = ([x,y,z]) => Math.hypot(x,y,z*Math.sqrt(1+adjustment));
    return length(u)/length(v);
  }

  function pageDimensions(points,width,height) {
    const w=width-1, h=height-1;
    const corners = points.map(([x,y]) => [(x-.5)*w,(y-.5)*h]);
    const sides = corners.map(([x,y],i) => {
      const [a,b] = corners[(i+1)%4];
      return Math.hypot(x-a,y-b);
    });
    const x = Math.max(1,sides[0],sides[2]), y = Math.max(1,sides[1],sides[3]);
    // Aproximación para la cámara principal de un teléfono sin calibrar.
    // Ante esquinas manuales incompatibles, conservar los lados medidos.
    const ratio = aspect(corners,.6*Math.hypot(w,h));
    const usable = ratio>=.6*x/y && ratio<=x/y/.6;
    const outX = usable ? Math.max(x,y*ratio) : x;
    const outY = usable ? Math.max(y,x/ratio) : y;
    // Cada lado incluye ambos píxeles extremos. Limitar a escala uniforme.
    const scale = Math.min(1,2599/Math.max(outX,outY));
    return [outX,outY].map(n => Math.max(2,Math.round(n*scale)+1));
  }

  if (typeof module!=='undefined') module.exports = pageDimensions;
  else window.pageDimensions = pageDimensions;
})();
