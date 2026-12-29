import { test } from 'node:test';
import assert from 'node:assert/strict';
import detectPage from '../../causas/recorte.js';

// Las coordenadas de las fotos de prueba se expresan en píxeles. En el
// sentido horario de la pantalla la distancia es positiva dentro de la hoja.
function sides(points) {
  return points.map(([x,y],i) => {
    const [u,v] = points[(i+1)%4];
    const dx = u-x, dy = v-y, length = Math.hypot(dx,dy);
    return (a,b) => (dx*(b-y)-dy*(a-x))/length;
  });
}

// Fondo, luz y renglones deterministas. No se necesitan fotos de expedientes,
// canvas ni bibliotecas externas para comprobar las esquinas del detector.
function photo(width,height,points,{texture=false,shadow=false,text=true,deskLight=70}={}) {
  const data = new Uint8ClampedArray(width*height*4);
  const [top,right,bottom,left] = sides(points);
  let k = 0;
  for (let y=0;y<height;y++) {
    for (let x=0;x<width;x++) {
      const t=top(x,y), r=right(x,y), b=bottom(x,y), l=left(x,y);
      const u = l/(l+r), v = t/(t+b);
      const ink = text && u>.09 && u<.88 && v>.11 && v<.89 &&
        (v*24)%1<.14 && (u*23)%1>.08;
      const grain = texture ? 8*Math.sin(.28*y+.01*x)+4*Math.cos(1.7*x-2*y) : 0;
      const light = shadow ? .58+.42*(x/width+y/height)/2 : 1;
      const fraction = Math.min(1,Math.max(0,.5+Math.min(t,r,b,l)/2));
      const paper = ink ? 55 : 240;
      const desk = deskLight+grain;
      const value = (desk*(1-fraction)+paper*fraction)*light;
      data[k++]=value+13*(1-fraction);
      data[k++]=value;
      data[k++]=value-8*(1-fraction);
      data[k++]=255;
    }
  }
  return {width,height,data};
}

function checkPage(width,height,points,options) {
  const result = detectPage(photo(width,height,points,options));
  assert.ok(Array.isArray(result),'se esperaba detectar una hoja');
  assert.equal(result.length,4);
  const pixels = result.map(([x,y],i) => {
    assert.ok(x>=0 && x<=1 && y>=0 && y<=1,'coordenadas fuera de la imagen');
    const [a,b] = points[i];
    assert.ok(Math.abs(x-a/(width-1))<=.02 && Math.abs(y-b/(height-1))<=.02,
      'esquina '+(i+1)+' alejada del borde esperado '+JSON.stringify([a,b]));
    return [x*(width-1),y*(height-1)];
  });
  // El error simétrico de posición por sí solo podría ocultar un recorte
  // demasiado estrecho. Admitir solo el redondeo del borde suavizado.
  for (const distance of sides(pixels)) {
    for (const point of points) {
      assert.ok(distance(...point)>=-1.5,'se recortó parte de la hoja en '+JSON.stringify(point));
    }
  }
}

test('recorta una hoja vertical en blanco sobre una mesa lisa', () => {
  checkPage(360,480,[[47,61],[300,61],[300,407],[47,407]],{text:false});
});

test('reconoce los cuatro bordes de una hoja girada sobre un fondo con textura', () => {
  checkPage(360,480,[[106,35],[330,91],[247,427],[23,371]],{texture:true});
});

test('encuentra una hoja horizontal en perspectiva con luz desigual y texto', () => {
  checkPage(480,360,[[58,40],[423,75],[390,292],[32,324]],{texture:true,shadow:true});
});

test('distingue la hoja de una mesa clara', () => {
  checkPage(320,480,[[44,49],[292,57],[280,432],[31,420]],{deskLight:212});
});

test('un recuadro impreso en la hoja no se toma por el borde del papel', () => {
  const image = photo(320,480,[[-12,-16],[335,-16],[335,495],[-12,495]]);
  for (let y=48;y<=432;y++) {
    for (let x=35;x<=285;x++) {
      if (Math.min(x-35,285-x,y-48,432-y)>1) continue;
      const at = 4*(y*image.width+x);
      image.data.fill(35,at,at+3);
    }
  }
  assert.equal(detectPage(image),null);
});

test('mantiene la foto completa cuando la hoja llena el encuadre y solo se ven renglones', () => {
  const image = photo(360,480,[[-12,-16],[371,-16],[371,495],[-12,495]]);
  assert.equal(detectPage(image),null);
});

test('no inventa un recorte en una imagen sin contraste', () => {
  const data = new Uint8ClampedArray(320*240*4).fill(255);
  assert.equal(detectPage({width:320,height:240,data}),null);
});

test('conserva la foto cuando una esquina de la hoja está fuera del encuadre', () => {
  const image = photo(360,480,[[48,-45],[325,63],[289,446],[29,402]],{texture:true});
  assert.equal(detectPage(image),null);
});
