import {test} from 'node:test';
import assert from 'node:assert/strict';
import followSheet from '../../causas/camara.js';

const page=[[.12,.08],[.9,.13],[.84,.93],[.08,.87]];
const shift = offset => page.map(([x,y])=>[x+offset,y]);

test('espera una hoja estable más de un segundo antes de disparar', () => {
  const see=followSheet();
  for (let t=0;t<=1000;t+=200) assert.ok(see(shift(.005*Math.cos(t)),t).progress<1);
  assert.equal(see(page,1200).progress,1);
});

test('la deriva, una interrupción o una detección perdida reinician la captura', () => {
  const see=followSheet();
  for (let i=0;i<10;i++) assert.ok(see(shift(.01*i),i*180).progress<1);
  assert.equal(see(page,1800).progress,0);
  assert.ok(see(page,2000).progress>0);
  assert.equal(see(null,2200).progress,0);
  assert.equal(see(page,2400).progress,0);
  assert.equal(see(page,3600).progress,0);
  assert.ok(see(page,4100).progress<1);
  assert.ok(see(page,4600).progress<1);
  assert.ok(see(page,4800).progress<1);
});

test('orienta sobre distancia y encuadre sin capturar hojas pequeñas o cortadas', () => {
  const see=followSheet();
  const tiny=page.map(([x,y])=>[x*.3+.35,y*.3+.35]);
  assert.match(see(tiny,0).hint,/Acerque/);
  assert.match(see(shift(-.075),100).hint,/espacio/);
  assert.match(see(null,200).hint,/cuatro esquinas/);
  for (let t=300;t<3000;t+=150) {
    assert.equal(see(tiny,t).progress,0);
    assert.equal(see(shift(-.075),t+50).progress,0);
    assert.equal(see(null,t+100).progress,0);
  }
});

test('distingue un borde desenfocado de una hoja nítida aunque esté en blanco', () => {
  const see=followSheet();
  const points=[[.1,.1],[.9,.1],[.9,.9],[.1,.9]];
  const data=new Uint8ClampedArray(200*200*4);
  for (const spread of [6,1]) {
    for (let y=0;y<200;y++) for (let x=0;x<200;x++) {
      const d=Math.min(x-19.5,179.5-x,y-19.5,179.5-y);
      const k=4*(200*y+x);
      data.fill(145+95*Math.max(-1,Math.min(1,d/spread)),k,k+3);
      data[k+3]=255;
    }
    for (let i=0;i<8;i++) {
      const state=see(points,(i+(spread===1 ? 8 : 0))*200,{data,width:200,height:200});
      if (spread===6) {
        assert.match(state.hint,/enfoque/);
        assert.equal(state.progress,0);
      } else if (i===7) assert.equal(state.progress,1);
    }
  }
});
