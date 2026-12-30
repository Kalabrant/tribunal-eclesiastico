// Leer únicamente las partes XML de Office que aportan texto visible.
// Todas las rutas son claves de memoria. No se resuelven enlaces externos.
function requireValid(value) {
  if (!value) throw new Error('Documento de Office no compatible.');
}

// Comprobar el directorio central y también la expansión real de cada parte.
// No se admiten ZIP cifrados ni ZIP64. No se extraen archivos a disco.
async function archive(file,signal) {
  const view = new DataView(await file.arrayBuffer());
  const u16 = i => view.getUint16(i,true), u32 = i => view.getUint32(i,true);
  const decode = new TextDecoder('utf-8',{fatal:true});
  const names = new Map();
  let end = file.size-22;
  const min = Math.max(0,end-65535);
  while (end>=min && (u32(end)!==0x06054b50 || end+22+u16(end+20)!==file.size)) end--;
  requireValid(end>=min && u32(end+4)===0);
  const count = u16(end+10), offset = u32(end+16);
  requireValid(count && count<=4096 && offset+u32(end+12)===end);
  let p = offset;
  for (let i=0;i<count;i++) {
    requireValid(p+46<=end && u32(p)===0x02014b50 && !(u16(p+8)&1));
    const length = u16(p+28);
    const name = decode.decode(new Uint8Array(view.buffer,p+46,length));
    requireValid(name && !names.has(name));
    names.set(name,p);
    p+=46+length+u16(p+30)+u16(p+32);
  }
  requireValid(p===end);
  let expanded = 0;
  async function xml(name) {
    signal.throwIfAborted();
    const entry = names.get(name);
    requireValid(entry!==undefined);
    const local = u32(entry+42), method = u16(entry+10);
    const packed = u32(entry+20), size = u32(entry+24);
    requireValid(u32(local)===0x04034b50 && (method===0 || method===8) && u16(local+8)===method);
    const start = local+30+u16(local+26)+u16(local+28);
    expanded+=size;
    requireValid(start+packed<=offset && size>0 && size<=12*1024*1024 && expanded<=48*1024*1024);
    let stream = file.slice(start,start+packed).stream();
    if (method===8) stream = stream.pipeThrough(new DecompressionStream('deflate-raw'));
    const reader = stream.getReader(), data = new Uint8Array(size);
    let n=0;
    try {
      while (true) {
        signal.throwIfAborted();
        const {done,value} = await reader.read();
        if (done) break;
        requireValid(n+value.length<=size);
        data.set(value,n);
        n+=value.length;
      }
    } finally { await reader.cancel().catch(()=>{}); }
    requireValid(n===size);
    const source = decode.decode(data);
    requireValid(!/<!DOCTYPE|<!ENTITY/i.test(source));
    const doc = new DOMParser().parseFromString(source,'application/xml');
    requireValid(!doc.doctype && !doc.getElementsByTagNameNS('*','parsererror').length);
    return doc;
  }
  return {names,xml};
}

const elements = (node,key) => node.getElementsByTagNameNS('*',key);
const attr = (node,key) => node.getAttributeNS(node.namespaceURI,key);

// Word no siempre conserva una paginación fija. Usar sus saltos de página
// explícitos o guardados al imprimir, y separar las secciones muy extensas.
async function word(zip,{add,progress,signal}) {
  const parts = [...zip.names.keys()].filter(name=>/^word\/(?:header\d+|footer\d+|footnotes|endnotes)\.xml$/.test(name));
  parts.unshift('word/document.xml');
  const pages = [];
  let text = '', length = 0;
  function flush() {
    if (!text.trim()) return;
    requireValid(pages.length<500);
    pages.push(text);
    text = '';
  }
  function append(str) {
    requireValid(str.length<=60000);
    if (text.length+str.length>60000) flush();
    text+=str;
    length+=str.length;
    requireValid(length<=2000000);
  }
  for (const part of parts) {
    const doc = await zip.xml(part);
    const root = doc.documentElement;
    if (part==='word/document.xml') requireValid(root.localName==='document');
    const stack = [root];
    while (stack.length) {
      signal.throwIfAborted();
      const node = stack.pop(), tag = node.localName;
      if (tag==='del' || tag==='moveFrom' || tag==='instrText' || tag==='delText') continue;
      if (tag==='r' && elements(node,'vanish').length) continue;
      if (tag==='t') { append(node.textContent); continue; }
      if (tag==='lastRenderedPageBreak' || (tag==='br' && attr(node,'type')==='page')) flush();
      else if (['p','br','cr','tab','tc'].includes(tag)) append(' ');
      for (let child=node.lastElementChild;child;child=child.previousElementSibling) stack.push(child);
    }
    flush();
  }
  if (!pages.length) pages.push('');
  pages.forEach((value,i) => { progress(i+1,pages.length); add(value); });
}

function stringValue(node) {
  let value='';
  for (const child of elements(node,'t')) {
    if (child.parentElement.localName!=='rPh') value+=child.textContent;
  }
  return value;
}

async function spreadsheet(zip,{add,progress,signal}) {
  const workbook = await zip.xml('xl/workbook.xml');
  const sheets = elements(workbook,'sheet');
  requireValid(sheets.length>0 && sheets.length<=500);
  const relations = new Map();
  for (const rel of elements(await zip.xml('xl/_rels/workbook.xml.rels'),'Relationship')) {
    if (rel.getAttribute('TargetMode')==='External') continue;
    const target = rel.getAttribute('Target') || '';
    if (!/^(?:\/xl\/)?worksheets\/[\w.-]+\.xml$/.test(target)) continue;
    relations.set(rel.getAttribute('Id'),target.startsWith('/') ? target.slice(1) : 'xl/'+target);
  }
  const strings = [];
  if (zip.names.has('xl/sharedStrings.xml')) {
    for (const item of elements(await zip.xml('xl/sharedStrings.xml'),'si')) strings.push(stringValue(item));
  }
  let index = 0;
  for (const sheet of sheets) {
    signal.throwIfAborted();
    progress(++index,sheets.length);
    const id = [...sheet.attributes].find(a=>a.localName==='id')?.value;
    const page = await zip.xml(relations.get(id));
    requireValid(page.documentElement.localName==='worksheet');
    const values = [];
    let length=0;
    for (const cell of elements(page,'c')) {
      const type = cell.getAttribute('t');
      // Para fórmulas usar solamente el valor guardado. Nunca evaluarlas.
      let value = type==='inlineStr' ? stringValue(cell) : elements(cell,'v')[0]?.textContent;
      if (!value) continue;
      if (type==='s') {
        requireValid(/^\d+$/.test(value) && Number(value)<strings.length);
        value = strings[Number(value)];
      }
      length+=value.length+1;
      requireValid(length<=60001);
      values.push(value);
    }
    add(values.join(' '));
  }
}

export async function readOffice(file,ext,options) {
  const zip = await archive(file,options.signal);
  return ext==='docx' ? word(zip,options) : spreadsheet(zip,options);
}
