import { test } from 'node:test';
import assert from 'node:assert/strict';
import pageDimensions from '../../causas/proporcion.js';

const frame = [[0,0],[1,0],[1,1],[0,1]];
const turn = points => [points[3],...points.slice(0,3)].map(([x,y]) => [1-y,x]);

// Proyección de un papel de dimensiones conocidas, desplazado del centro.
// Los ángulos están en radianes y las longitudes del modelo en milímetros.
function project(width,height,paperX,paperY,pitch,yaw,roll,focal) {
  const rotate = (x,y,t) => [x*Math.cos(t)-y*Math.sin(t),x*Math.sin(t)+y*Math.cos(t)];
  return frame.map(([u,v]) => {
    const [y,z] = rotate((v-.5)*paperY,0,pitch);
    const [x,depth] = rotate((u-.5)*paperX,z,yaw);
    const [a,b] = rotate(x,y,roll);
    const scale = focal/(depth+355);
    const p = [.5+(a+9)*scale/(width-1),.5+(b-8)*scale/(height-1)];
    assert.ok(p.every(v => v>=0 && v<=1));
    return p;
  });
}

test('mantiene la foto completa y las medidas de un recorte frontal', () => {
  assert.deepEqual(pageDimensions(frame,1080,1920),[1080,1920]);
  assert.deepEqual(pageDimensions([[.1,.2],[.9,.2],[.9,.9],[.1,.9]],1501,2001),[1201,1401]);
});

test('recupera la proporción de una hoja oblicua sin imponer formato ni orientación', () => {
  for (const [w,h,a,b,pitch,yaw,roll,focal] of [
    [1801,2401,210,297,.57,.39,.09,1600],
    [2401,1801,280,216,-.44,.52,-.08,1920],
    [1801,2401,142,230,.65,0,.12,1800],
    [1801,2401,150,150,0,-.52,.07,1800]
  ]) {
    const points = project(w,h,a,b,pitch,yaw,roll,focal);
    const [x,y] = pageDimensions(points,w,h);
    assert.ok(Math.abs((x/y)/(a/b)-1)<.01,'proporción incorrecta en '+[a,b,x,y]);
    assert.deepEqual(pageDimensions(turn(points),h,w),[y,x]);
  }
});

test('limita el tamaño sin deformar las páginas grandes', () => {
  assert.deepEqual(pageDimensions(frame,4801,3601),[2600,1950]);
});

test('tolera pequeños errores de posición con dos lados casi paralelos', () => {
  const points = project(1801,2401,210,297,.52,.008,.04,1870);
  points[0][0] += 2/1800;
  points[2][1] -= 2/2400;
  const [x,y] = pageDimensions(points,1801,2401);
  assert.ok(Math.abs((x/y)/(210/297)-1)<.025);
});

test('un ajuste manual extremo o degenerado devuelve dimensiones utilizables', () => {
  for (const points of [
    [[.45,.1],[.55,.1],[.98,.96],[.02,.96]],
    [[.13,.14],[.52,.47],[.88,.81],[.36,.71]],
    [[0,0],[0,0],[1,1],[1,1]]
  ]) {
    const dims = pageDimensions(points,2600,1600);
    assert.ok(dims.every(n => Number.isInteger(n) && n>=2 && n<=2600));
  }
});
