// Corrección de luz para una hoja ya enderezada. Solo cambia la intensidad
// de los píxeles existentes, sin borrar ni reconstruir trazos.
(() => {
  'use strict';

  // Interpolar entre zonas de papel a ambos lados de una foto o sello.
  // Si toda una fila está cubierta, se resolverá en la pasada vertical.
  function fillGaps(values,offset,size,stride) {
    let prev=-1;
    for (let i=0;i<size;i++) {
      const end=values[offset+i*stride];
      if (!end) continue;
      const start=prev<0 ? end : values[offset+prev*stride];
      for (let j=prev+1;j<i;j++) values[offset+j*stride]=start+(end-start)*(j-prev)/(i-prev);
      prev=i;
    }
    if (prev<0) return;
    for (let i=prev+1;i<size;i++) values[offset+i*stride]=values[offset+prev*stride];
  }

  function paperMap({width:w,height:h,data}) {
    // Estimar el papel a partir de las zonas claras, casi neutras, de cada
    // celda. Una firma, un sello o un reflejo aislado no deben dictar la luz.
    const step = Math.max(12,Math.round(Math.max(w,h)/72));
    const cols = Math.max(1,Math.round(w/step)), rows = Math.max(1,Math.round(h/step));
    const stride = Math.max(1,Math.floor(step/14));
    const paper = new Float32Array(rows*cols);
    const histogram = new Uint16Array(256);
    const levels = [];
    for (let j=0;j<rows;j++) for (let i=0;i<cols;i++) {
      const endX=Math.floor((i+1)*w/cols), endY=Math.floor((j+1)*h/rows);
      histogram.fill(0);
      let total=0, neutral=0;
      for (let y=Math.floor(j*h/rows);y<endY;y+=stride) {
        for (let x=Math.floor(i*w/cols);x<endX;x+=stride) {
          const k=4*(y*w+x), r=data[k], g=data[k+1], b=data[k+2];
          const value=Math.max(r,g,b);
          total++;
          if (value<88 || value-Math.min(r,g,b)>value*.18 || data[k+3]<240) continue;
          histogram[value]++;
          neutral++;
        }
      }
      if (neutral<total*.25) continue;
      let level=255, count=0;
      while (level>0 && (count+=histogram[level])<neutral*.23) level--;
      // Si no hay un tono de papel dominante, puede ser una fotografía.
      count=0;
      for (let c=level-10;c<=Math.min(255,level+6);c++) count+=histogram[c];
      if (count<total*.16) continue;
      paper[j*cols+i] = level;
      levels.push(level);
    }
    if (levels.length<paper.length*.4) return null;
    levels.sort((a,b) => a-b);
    const median = levels[levels.length>>1];
    if (median<130) return null;

    for (let y=0;y<rows;y++) fillGaps(paper,y*cols,cols,1);
    for (let x=0;x<cols;x++) fillGaps(paper,x,rows,cols);
    // Limitar las caídas bruscas evita aclarar dibujos como si fueran sombras.
    const floor = Math.max(96,median*.55);
    for (let k=0;k<paper.length;k++) {
      paper[k]=Math.max(paper[k],floor,k%cols ? paper[k-1]-8 : 0,k>=cols ? paper[k-cols]-8 : 0);
    }
    for (let k=paper.length-1;k>=0;k--) {
      if (k+cols<paper.length) paper[k]=Math.max(paper[k],paper[k+cols]-8);
      if ((k+1)%cols) paper[k]=Math.max(paper[k],paper[k+1]-8);
    }
    return {paper,cols,rows};
  }

  function enhanceDocument(image) {
    const map = paperMap(image);
    if (!map) return;
    const {paper,cols,rows}=map, {width:w,height:h,data}=image;
    const row = new Float32Array(cols+1);
    const index = new Uint16Array(w), mix = new Float32Array(w);
    for (let x=0;x<w;x++) {
      const u=Math.max(0,(x+.5)*cols/w-.5);
      index[x]=Math.floor(u);
      mix[x]=u-index[x];
    }
    // Interpolación bilineal sin guardar otra copia de la imagen a tamaño real.
    let k=0;
    for (let y=0;y<h;y++) {
      const v=Math.max(0,(y+.5)*rows/h-.5), j=Math.floor(v), f=v-j;
      const a=j*cols, b=Math.min(rows-1,j+1)*cols;
      for (let i=0;i<cols;i++) row[i]=paper[a+i]*(1-f)+paper[b+i]*f;
      row[cols]=row[cols-1];
      for (let x=0;x<w;x++,k+=4) {
        const i=index[x];
        const light=Math.min(250,row[i]+(row[i+1]-row[i])*mix[x]);
        const peak=Math.max(data[k],data[k+1],data[k+2]);
        // Misma escala para los tres canales. El papel queda cerca del blanco
        // y la transición hasta 255 conserva diferencias en las zonas claras.
        const gain=peak<=light ? (250/light)*(.82+.18*peak/light)
          : (250+5*(peak-light)/(255-light))/peak;
        data[k]*=gain;
        data[k+1]*=gain;
        data[k+2]*=gain;
      }
    }
  }

  if (typeof module!=='undefined') module.exports = enhanceDocument;
  else window.enhanceDocument = enhanceDocument;
})();
