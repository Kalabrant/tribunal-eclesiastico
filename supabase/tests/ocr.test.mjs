import {test} from 'node:test';
import assert from 'node:assert/strict';
import ocr from '../../causas/ocr.js';

const row = (text,x,y,w,h,confidence=95,line=1,block=1) =>
  [5,1,block,1,line,1,x,y,w,h,confidence,text].join('\t');

test('conserva las coordenadas y agrupa palabras españolas por línea y por bloque',() => {
  const lines=ocr.linesFromTSV([
    'level\tpage_num\tblock_num',
    row('¿Que\u0301',1,5,21,10), row('año?',26,5,35,10),
    row('2027',2,27,24,12,92,2),
    row('Rúbrica',2,45,95,11,94,1,2)
  ].join('\n'),95,55);
  assert.deepEqual(lines,[
    [{text:'¿Qué',x0:1,y0:5,x1:22,y1:15},{text:'año?',x0:26,y0:5,x1:61,y1:15}],
    [{text:'2027',x0:2,y0:27,x1:26,y1:39}],
    [{text:'Rúbrica',x0:2,y0:45,x1:95,y1:55}]
  ]);
});

test('descarta recuadros vacíos y marcas anchas dudosas sin perder cifras ni protocolos',() => {
  assert.deepEqual(ocr.linesFromTSV('',300,250),[]);
  assert.throws(()=>ocr.linesFromTSV(null,300,250));
  const result=ocr.linesFromTSV([
    row('mal',NaN,10,20,20), row('fuera',301,10,100,10), row('mal',10,10,0,10),
    row('   ',10,15,20,20), row('____',10,18,60,8), row('7',10,64,200,65,21,2),
    row('7',20,132,9,16,21,3),row('TE-2027-001',50,132,110,16,23,3)
  ].join('\n'),300,250);
  assert.deepEqual(result.map(line=>line.map(word=>word.text)),[['7','TE-2027-001']]);
});

function setup(t,respond) {
  const requests=[];
  const workers=[];
  globalThis.document={baseURI:'https://example.test/causas/escanear.html'};
  globalThis.Worker=class {
    constructor(url) {
      this.url=url;
      workers.push(this);
    }
    postMessage(job) {
      requests.push(job);
      queueMicrotask(()=>respond(this,job));
    }
    terminate(){ this.closed=true; }
  };
  t.after(()=>{
    delete globalThis.Worker;
    delete globalThis.document;
  });
  const image=n=>({width:200,height:200,blob:new Blob([Uint8Array.of(n)])});
  return {requests,workers,pages:[image(1),image(2)]};
}

test('procesa en orden los JPEG de salida con un lector local y termina el worker',async t=>{
  const {pages,workers,requests}=setup(t,(worker,{jobId,action,payload})=>{
    const data=action==='recognize' ? {tsv:row(String(payload.image[0]),0,0,10,20)} : {};
    worker.onmessage({data:{jobId,action,status:'resolve',data}});
  });
  const result=await ocr.recognizePages(pages,{signal:new AbortController().signal,progress(){}});
  assert.equal(workers.length,1);
  assert.equal(workers[0].url,'https://example.test/causas/ocr/worker.min.js');
  assert.equal(workers[0].closed,true);
  assert.deepEqual(requests.map(r=>r.action),['load','loadLanguage','initialize','recognize','recognize']);
  assert.equal(requests[0].payload.options.corePath,'https://example.test/causas/ocr/');
  assert.equal(requests[1].payload.options.langPath,'https://example.test/causas/ocr/');
  assert.equal(requests[1].payload.options.cacheMethod,'none');
  assert.equal(requests[1].payload.langs,'spa');
  result.forEach(({blob,lines},index)=>{
    assert.equal(blob,pages[index].blob);
    assert.equal(lines[0][0].text,String(index+1));
    assert.equal(pages[index].lines,undefined);
  });
});

test('cancelar durante la descarga termina la lectura y conserva las páginas',async t=>{
  const controller=new AbortController();
  const {pages,workers,requests}=setup(t,()=>controller.abort());
  await assert.rejects(ocr.recognizePages(pages,{signal:controller.signal,progress(){}}),{name:'AbortError'});
  assert.equal(workers[0].closed,true);
  assert.equal(requests.length,1);
  assert.equal(pages[0].blob.size,1);
});

test('un fallo del motor libera el worker y no devuelve una lectura parcial',async t=>{
  const {pages,workers}=setup(t,(worker,{jobId})=>{
    worker.onmessage({data:{jobId,status:'reject'}});
  });
  await assert.rejects(ocr.recognizePages(pages,{signal:new AbortController().signal,progress(){}}),/OCR/);
  assert.equal(workers[0].closed,true);
});
