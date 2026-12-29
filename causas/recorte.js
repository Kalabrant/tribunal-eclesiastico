// Detector local de hojas para miniaturas de hasta 480 px. Las rectas se
// representan por su normal (nx,ny) y su distancia al centro de la foto.
(() => {
  'use strict';
  const radians = Math.PI / 180;
  const cos = Float64Array.from({length:180},(_,i) => Math.cos(i*radians));
  const sin = Float64Array.from({length:180},(_,i) => Math.sin(i*radians));

  function edges({width:w,height:h,data}) {
    const length = w*h;
    const light = new Uint8Array(length);
    const smooth = new Uint8Array(length);
    for (let i=0;i<length;i++) {
      const r=data[4*i], g=data[4*i+1], b=data[4*i+2];
      // El mínimo de los canales distingue una mesa de color del papel
      // incluso cuando tienen una luminosidad parecida.
      light[i] = (r+2*g+b+4*Math.min(r,g,b))/8;
    }
    for (let i=w+1;i<length-w-1;i++) {
      smooth[i] = (4*light[i]+2*(light[i-1]+light[i+1]+light[i-w]+light[i+w])+
        light[i-w-1]+light[i-w+1]+light[i+w-1]+light[i+w+1])/16;
    }

    // Acumulador de Hough. Cada transición vota solo por direcciones
    // cercanas a su gradiente. Limitar el peso evita privilegiar tinta negra.
    const cx=(w-1)/2, cy=(h-1)/2;
    const radius = Math.ceil(Math.hypot(cx,cy))+2;
    const size = 2*radius+1;
    const votes = new Float32Array(180*size);
    const strength = new Float32Array(length);
    const indices = new Uint32Array(length);
    let count = 0;
    for (let y=2;y<h-2;y++) {
      for (let x=2;x<w-2;x++) {
        const i = y*w+x;
        const gx=smooth[i+1]-smooth[i-1], gy=smooth[i+w]-smooth[i-w];
        const power = gx*gx+gy*gy;
        if (power<64) continue;
        const angle = Math.round(Math.atan2(gy,gx)/radians)+180;
        strength[i] = Math.sqrt(power);
        const weight = Math.min(1,strength[i]/20);
        indices[count++] = i;
        for (let a=angle-12;a<=angle+12;a++) {
          const t = (a+180)%180;
          const d = Math.round((x-cx)*cos[t]+(y-cy)*sin[t]);
          votes[size*t+radius+d] += weight;
        }
      }
    }

    // Afinar cada recta sobre los píxeles cercanos al máximo de votos.
    function refine(line) {
      for (const band of [3.6,2]) {
        const {nx,ny,d} = line;
        let sum=0, su=0, sv=0, suu=0, suv=0;
        for (let j=0;j<count;j++) {
          const i=indices[j], x=i%w-cx, y=Math.floor(i/w)-cy;
          const v=x*nx+y*ny-d;
          if (Math.abs(v)>band) continue;
          const u=y*nx-x*ny, weight=strength[i];
          sum+=weight;
          su+=u*weight;
          sv+=v*weight;
          suu+=u*u*weight;
          suv+=u*v*weight;
        }
        const det = sum*suu-su*su;
        if (det<=0) break;
        const slope = (sum*suv-su*sv)/det;
        const norm = Math.sqrt(1+slope*slope);
        line = {nx:(nx+slope*ny)/norm, ny:(ny-slope*nx)/norm, d:(d+(sv-slope*su)/sum)/norm};
      }
      return line;
    }

    const peaks = [];
    const minVotes = Math.min(w,h)*.07;
    for (let t=0;t<180;t++) {
      const offset=t*size+radius;
      for (let r=-radius+1;r<radius;r++) {
        const i=offset+r;
        if (votes[i]<minVotes || votes[i]<votes[i-1] || votes[i]<=votes[i+1]) continue;
        const sign = Math.sign(r);
        peaks.push({nx:sign*cos[t],ny:sign*sin[t],d:Math.abs(r),
          weight:votes[i]+.65*(votes[i-1]+votes[i+1])});
      }
    }
    peaks.sort((a,b) => b.weight-a.weight);
    // Orden de los lados: superior, derecho, inferior e izquierdo.
    const sides = [[0,-1],[1,0],[0,1],[-1,0]].map(([x,y]) => {
      const candidates = [];
      for (const peak of peaks) {
        if (x*peak.nx+y*peak.ny<.56 || peak.d<(x?w:h)*.07) continue;
        if (candidates.some(l => Math.abs(peak.d-l.d)<6 && peak.nx*l.nx+peak.ny*l.ny>.994)) continue;
        candidates.push(refine(peak));
        if (candidates.length===6) break;
      }
      return candidates;
    });
    return {sides,light,cx,cy};
  }

  function corner(a,b,inset=0) {
    const det = a.nx*b.ny-a.ny*b.nx;
    if (det<.58) return null;
    return [((a.d-inset)*b.ny-(b.d-inset)*a.ny)/det,
      ((b.d-inset)*a.nx-(a.d-inset)*b.nx)/det];
  }

  function detectPage(image) {
    const {width:w,height:h} = image;
    if (Math.min(w,h)<72) return null;
    const {sides,light,cx,cy} = edges(image);
    if (sides.some(group => !group.length)) return null;
    const sample = (x,y) => light[Math.round(y+cy)*w+Math.round(x+cx)];
    // Verificar la continuidad de cada borde entre las dos esquinas. Exigir
    // contraste a dos distancias para descartar líneas impresas y marcos.
    function support(line,start,end) {
      let positive=0, negative=0;
      const {nx,ny} = line;
      for (let i=0;i<32;i++) {
        const f=(i+.5)/32;
        const x=start[0]*(1-f)+end[0]*f, y=start[1]*(1-f)+end[1]*f;
        const outside = Math.min(6,cx-Math.abs(x),cy-Math.abs(y));
        if (outside<2) continue;
        const paper = sample(x-5*nx,y-5*ny);
        if (paper<86) continue;
        const near = sample(x-2*nx,y-2*ny)-sample(x+2*nx,y+2*ny);
        const far = paper-sample(x+outside*nx,y+outside*ny);
        if (near*far<=0 || Math.min(Math.abs(near),Math.abs(far))<10) continue;
        // Si hay varias rectas cercanas, preferir la que coincide con la
        // transición de color también al comparar a un solo píxel del borde.
        const center = sample(x-nx,y-ny)-sample(x+nx,y+ny);
        const weight = center/near>.35 ? 1 : .8;
        if (near>0) positive+=weight;
        else negative+=weight;
      }
      return Math.max(positive,negative)/32;
    }

    let best=null, bestScore=0;
    for (const top of sides[0]) for (const right of sides[1])
    for (const bottom of sides[2]) for (const left of sides[3]) {
      if (top.nx*bottom.nx+top.ny*bottom.ny>-.74 ||
          left.nx*right.nx+left.ny*right.ny>-.74) continue;
      const lines = [top,right,bottom,left];
      const points = lines.map((line,i) => corner(lines[(i+3)%4],line));
      if (points.some(p => !p || Math.abs(p[0])>cx || Math.abs(p[1])>cy)) continue;
      const lengths = points.map(([x,y],i) =>
        Math.hypot(x-points[(i+1)%4][0],y-points[(i+1)%4][1]));
      if (Math.max(...lengths)>2.7*Math.min(...lengths)) continue;
      const area = lines.reduce((s,l,i) => s+l.d*lengths[i],0)/(2*w*h);
      if (area<.18) continue;
      let total=0;
      for (let i=0;i<4;i++) {
        const ratio = support(lines[i],points[i],points[(i+1)%4]);
        if (ratio<.58) break;
        total+=ratio;
      }
      if (total<3.12) continue;
      // Preferir el contorno exterior a un cuadro del interior del papel.
      const score = total/4 + area*.65;
      if (score>bestScore) { best=lines; bestScore=score; }
    }
    if (!best) return null;
    // Entrar menos de un píxel en la hoja para no llevar al PDF la
    // transición de color entre el papel y el fondo de la miniatura.
    return best.map((line,i) => {
      const [x,y] = corner(best[(i+3)%4],line,.375);
      return [x/w+.5,y/h+.5];
    });
  }

  if (typeof module!=='undefined') module.exports = detectPage;
  else window.detectPage = detectPage;
})();
