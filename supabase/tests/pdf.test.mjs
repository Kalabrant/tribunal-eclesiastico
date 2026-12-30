import {test} from 'node:test';
import assert from 'node:assert/strict';
import documentPDF from '../../causas/pdf.js';

// Marcadores binarios para comprobar que la imagen se incrusta sin cambios.
const bytes=Buffer.from([255,216,0,10,128,233,13,255,217]);
const page={blob:new Blob([bytes],{type:'image/jpeg'}),width:1224,height:1584};
const word=(text,x0=120,y0=200,x1=220,y1=240) => ({text,x0,y0,x1,y1});

async function build(pages) {
  const blob=documentPDF(pages);
  assert.equal(blob.type,'application/pdf');
  const raw=Buffer.from(await blob.arrayBuffer()).toString('latin1');
  const xref=Number(/startxref\n(\d+)\n%%EOF\n$/.exec(raw)[1]);
  const [header,size,empty,...refs]=raw.slice(xref).split('\n');
  assert.equal(header,'xref');
  assert.equal(empty,'0000000000 65535 f ');
  const count=Number(size.split(' ')[1]);
  for (let id=1;id<count;id++) {
    const offset=Number(refs[id-1].slice(0,10));
    assert.ok(raw.startsWith(id+' 0 obj\n',offset));
  }
  assert.equal(refs[count-1],'trailer');
  for (const match of raw.matchAll(/\/Length (\d+) >>\nstream\n/g)) {
    const end=match.index+match[0].length+Number(match[1]);
    assert.ok(raw.startsWith('endstream',end) || raw.startsWith('\nendstream',end));
  }
  return raw;
}

test('sin texto o con coordenadas inválidas conserva el PDF de imagen',async () => {
  const original=await build([page]);
  const skipped=await build([{...page,lines:[[],null,[null,word(' '),word('a',-70,3,-40,30),
    word('b',900,20,800,100),word('c',1,20,10,NaN),word('d',10,1700,30,1800)]]}]);
  assert.equal(skipped,original);
  assert.doesNotMatch(original,/\/Font|\/ToUnicode|3 Tr/);
  assert.ok(original.includes('q\n612 0 0 792 0 0 cm\n/Scan Do\nQ\nendstream'));
  assert.ok(original.includes('stream\n'+bytes.toString('latin1')+'\nendstream'));
});

test('cada hoja conserva su imagen y geometría, con texto invisible solo donde hay palabras',async () => {
  const landscape={...page,width:1584,height:1224};
  const raw=await build([{...page,lines:[[word('Ana'),word('de',232,202,275,239)]]},
    page,{...landscape,lines:[[word('Oficio')]]}]);
  assert.equal(raw.split(bytes.toString('latin1')).length-1,3);
  assert.equal(raw.match(/\/MediaBox \[0 0 612 792\]/g).length,2);
  assert.match(raw,/\/MediaBox \[0 0 792 612\]/);
  assert.equal(raw.match(/\/Scan Do\nQ\nBT\n\/OCR 1 Tf\n3 Tr\n/g).length,2);
  assert.equal(raw.match(/\/BaseFont \/Helvetica/g).length,1);
  assert.equal(raw.match(/\/ToUnicode/g).length,1);
  // La página vertical reduce las coordenadas a la mitad. La horizontal
  // cambia el origen vertical pero mantiene el mismo factor de escala.
  assert.match(raw,/ 0 0 17 60 676 Tm <416e6120> Tj\n[\d.]+ 0 0 17 116 676 Tm <6465> Tj/);
  assert.match(raw,/ 0 0 17 60 496 Tm <4f666963696f> Tj/);
});

test('asocia letras españolas y signos a Unicode, incluso con acentos combinados',async () => {
  const raw=await build([{...page,lines:[[word('¿A\u0301ñez?')],[word('¡Sí!')],[word('Müller')]]}]);
  assert.ok(raw.includes('<bfc1f1657a3f> Tj'));
  assert.ok(raw.includes('<a153ed21> Tj'));
  assert.ok(raw.includes('<4dfc6c6c6572> Tj'));
  for (const code of ['bf','c1','f1','a1','ed','fc']) assert.ok(raw.includes('<'+code+'> <00'+code+'>'));
  assert.ok(raw.includes('<20> <7e> <0020>'));
});

test('en una hoja girada coloca cada palabra sobre su tramo de la línea vertical',async () => {
  for (const direction of [1,-1]) {
    const line=[word('Prueba',100,80,140,200),word('local',100,220,140,320)];
    if (direction<0) line.reverse();
    const raw=await build([{...page,lines:[line]}]);
    if (direction>0) {
      assert.match(raw,/0 -[\d.]+ 17 0 54 752 Tm/);
      assert.match(raw,/0 -[\d.]+ 17 0 54 682 Tm/);
    } else {
      assert.match(raw,/0 [\d.]+ -17 0 66 632 Tm/);
      assert.match(raw,/0 [\d.]+ -17 0 66 692 Tm/);
    }
  }
});

test('las palabras se codifican como datos y no forman instrucciones PDF',async () => {
  const raw=await build([{...page,lines:[[word('a) Tj ET /JS /JavaScript (<hola>) /Launch /EmbeddedFile')],
    [word('/Type /Page\nendstream\nendobj')],[word('«López» — N.º 3')]]}]);
  assert.doesNotMatch(raw,/\/(JavaScript|JS|Launch|EmbeddedFile)\b|<hola>/);
  assert.equal(raw.match(/\/Type\s*\/Page\b/g).length,1);
  assert.equal(raw.match(/ Tm <[0-9a-f]+> Tj/g).length,3);
  assert.ok(raw.includes('<97> <2014>'));
});
