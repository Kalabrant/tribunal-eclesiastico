import {test} from 'node:test';
import assert from 'node:assert/strict';
import enhanceDocument from '../../causas/documento.js';

function sheet(width,height,pixel) {
  const data = new Uint8ClampedArray(width*height*4);
  for (let y=0;y<height;y++) {
    for (let x=0;x<width;x++) data.set([...pixel(x,y),255],4*(y*width+x));
  }
  return {width,height,data};
}

function rgb({data,width},x,y) {
  const k=4*(y*width+x);
  return Array.from(data.subarray(k,k+3));
}

test('iguala la luz de la hoja de una esquina a otra y mantiene el texto oscuro', () => {
  const ink=(x,y) => y%19<3 && x>25 && x<300 && x%13>2;
  const image=sheet(320,480,(x,y) => {
    const level=(120+65*x/320+60*y/480)*(ink(x,y) ? .15 : 1);
    return [level,level,level];
  });
  const before=image.data;
  enhanceDocument(image);
  assert.equal(image.data,before);
  for (let y=0;y<480;y++) for (let x=0;x<320;x++) {
    const k=4*(y*320+x), value=before[k];
    assert.ok(ink(x,y) ? value<40 : value>=240 && value<255);
    assert.equal(before[k+1],value);
    assert.equal(before[k+2],value);
    assert.equal(before[k+3],255);
  }
});

test('conserva el tono de un sello rojo, una firma azul y una marca tenue', () => {
  const samples=[[165,34,40],[12,57,156],[168,176,183]];
  const image=sheet(280,180,(x,y) => {
    if (x>30 && x<120 && y>45 && y<135) return samples[0];
    if (x>160 && y===80) return samples[1];
    if (x>160 && y===90) return samples[2];
    return [185,185,185];
  });
  enhanceDocument(image);
  for (const [i,[x,y]] of [[70,86],[213,80],[213,90]].entries()) {
    const result=rgb(image,x,y), sample=samples[i];
    const scale=Math.max(...result)/Math.max(...sample);
    assert.ok(scale>1);
    assert.ok(result.every((v,c) => Math.abs(v-sample[c]*scale)<1));
    assert.ok(Math.max(...result)<rgb(image,210,70)[0]);
  }
});

test('mantiene los trazos finos, grises claros y detalles por encima del tono del papel', () => {
  const levels=[0,25,120,168,172,174,180,200,226,255];
  const image=sheet(181,203,(x,y) => {
    const value=y===32 && x<levels.length ? levels[x] : 180;
    return [value,value,value];
  });
  enhanceDocument(image);
  const after=levels.map((_,x) => rgb(image,x,32)[0]);
  assert.equal(after[0],0);
  assert.equal(after.at(-1),255);
  assert.ok(after.every((value,i) => !i || value>after[i-1]));
  assert.ok(rgb(image,5,31)[0]-rgb(image,5,32)[0]>=6);
});

test('mantiene intacta una imagen de color sin suficiente papel de referencia', () => {
  const image=sheet(123,95,(x,y) => [42+x,55+y,210]);
  const original=image.data.slice();
  enhanceDocument(image);
  assert.deepEqual(image.data,original);
});

test('una zona amplia de color iluminada de forma desigual no queda con bandas', () => {
  const image=sheet(340,480,(x,y) => {
    const level=125+110*y/480;
    return x>50 && x<220 && y>95 && y<335
      ? [.15*level,.45*level,.82*level] : [level,level,level];
  });
  enhanceDocument(image);
  for (let y=96;y<335;y++) {
    const blue=rgb(image,150,y)[2];
    assert.ok(blue>192 && blue<204);
  }
});
