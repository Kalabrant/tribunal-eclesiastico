// Una imagen JPEG por página. El OCR solo agrega instrucciones de texto
// invisible y nunca pinta ni vuelve a codificar la imagen de la hoja.
(() => {
  'use strict';

  // Avance de los caracteres de Helvetica en milésimas de em, en WinAnsi
  // desde el espacio (32). Permite ajustar cada palabra a su ancho original.
  const widths = [
    278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,
    556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,
    1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,
    667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,
    333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,
    556,556,333,500,278,556,500,722,500,500,500,334,260,334,584,350,
    556,350,222,556,333,1000,556,556,333,1000,667,333,1000,350,611,350,
    350,222,222,333,333,350,556,1000,333,1000,500,333,944,350,500,667,
    278,333,556,556,556,556,260,556,333,737,370,556,584,333,737,333,
    400,584,333,333,333,556,537,278,333,333,365,556,834,834,834,611,
    667,667,667,667,667,667,1000,722,667,667,667,667,278,278,278,278,
    722,722,778,778,778,778,778,584,778,722,722,722,722,667,667,611,
    556,556,556,556,556,556,889,500,556,556,556,556,278,278,278,278,
    556,556,556,556,556,556,556,584,611,556,556,556,556,500,556,500
  ];
  const extended = new TextDecoder('windows-1252').decode(Uint8Array.from({length:128},(_,i) => 128+i));
  const hex = n => n.toString(16).padStart(2,'0');
  const number = n => +n.toFixed(3);

  // Reservar los códigos habituales del español. Para otros caracteres de
  // nombres propios se aprovechan códigos libres y el mapa Unicode del PDF.
  function byte(char,codes) {
    if (char.charCodeAt(0)<128) return char.charCodeAt(0);
    if (codes.has(char)) return codes.get(char);
    if (codes.size>=128) return 63;
    const taken = new Set(codes.values());
    let code = 128+extended.indexOf(char);
    if (code<128 || taken.has(code)) {
      code=255;
      while (taken.has(code)) code--;
    }
    codes.set(char,code);
    return code;
  }

  function unicodeMap(codes) {
    const entries = [];
    for (const [char,code] of codes) {
      let units='';
      for (let i=0;i<char.length;i++) units+=char.charCodeAt(i).toString(16).padStart(4,'0');
      entries.push('<'+hex(code)+'> <'+units+'>');
    }
    let map = '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n'+
      '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n'+
      '/CMapName /ScanUnicode def\n/CMapType 2 def\n1 begincodespacerange\n<00> <ff>\nendcodespacerange\n'+
      '1 beginbfrange\n<20> <7e> <0020>\nendbfrange\n';
    for (let i=0;i<entries.length;i+=100) {
      const batch = entries.slice(i,i+100);
      map+=batch.length+' beginbfchar\n'+batch.join('\n')+'\nendbfchar\n';
    }
    return map+'endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n';
  }

  // El motor puede leer una hoja de lado. Seguir el orden de las cajas
  // para orientar la selección sin girar el JPEG de la página.
  function verticalDirection(line) {
    if (!Array.isArray(line) || line.length<2) return 0;
    const first=line[0], last=line[line.length-1];
    if (!first || !last) return 0;
    const dx=last.x0+last.x1-first.x0-first.x1;
    const dy=last.y0+last.y1-first.y0-first.y1;
    return Math.abs(dy)>2*Math.abs(dx) ? Math.sign(dy) : 0;
  }

  function textLayer(lines,width,height,w,h,codes) {
    if (!Array.isArray(lines)) return '';
    const sx=w/width, sy=h/height, commands=[];
    const direction=Math.sign(lines.reduce((sum,line)=>sum+verticalDirection(line),0));
    for (const line of lines) {
      if (!Array.isArray(line)) continue;
      const words=[];
      let vertical=verticalDirection(line);
      if (direction && line.length===1 && line[0]?.text?.length>=3 &&
          line[0].y1-line[0].y0>1.6*(line[0].x1-line[0].x0)) vertical=direction;
      let top=vertical ? width : height, bottom=0;
      for (const word of line) {
        if (typeof word?.text!=='string') continue;
        const {x0,y0,x1,y1}=word;
        if (![x0,y0,x1,y1].every(Number.isFinite)) continue;
        const left=Math.max(0,x0), right=Math.min(width,x1);
        const first=Math.max(0,y0), last=Math.min(height,y1);
        if (right<=left || last<=first) continue;
        const text=word.text.normalize('NFC').replace(/[\s\x00-\x1f\x7f-\x9f]+/g,' ').trim();
        if (!text) continue;
        // El OCR nunca entra como sintaxis PDF, ni siquiera si lee < > ( ) o /.
        let encoded='', advance=0;
        for (const char of text) {
          const code = byte(char,codes);
          encoded+=hex(code);
          advance+=widths[code-32];
        }
        const start=vertical ? h-(vertical>0 ? first : last)*sy : left*sx;
        const length=vertical ? (last-first)*sy : (right-left)*sx;
        words.push({encoded,start,scale:length*1000/advance});
        top=Math.min(top,vertical ? left : first);
        bottom=Math.max(bottom,vertical ? right : last);
      }
      if (!words.length) continue;
      // Una línea base común mantiene juntas las palabras al seleccionar.
      // En la foto el origen está arriba y en la página PDF está abajo.
      const size=(bottom-top)*(vertical ? sx : sy);
      const baseline=vertical ? (vertical>0 ? top*sx+size*.2 : bottom*sx-size*.2) : h-bottom*sy+size*.2;
      words.forEach(({encoded,start,scale},i) => {
        const a=Math.max(.001,number(scale)), b=Math.max(.001,number(.85*size));
        const matrix=vertical ? [0,-vertical*a,vertical*b,0,number(baseline),number(start)]
          : [a,0,0,b,number(start),number(baseline)];
        const space=i+1<words.length ? '20' : '';
        commands.push(matrix.join(' ')+' Tm <'+encoded+space+'> Tj\n');
      });
    }
    return commands.length ? 'BT\n/OCR 1 Tf\n3 Tr\n'+commands.join('')+'ET\n' : '';
  }

  // Los comandos y encabezados solo contienen ASCII. Los desplazamientos y
  // longitudes corresponden a bytes incluso con tildes y varias páginas.
  function documentPDF(pages) {
    const parts = [], offsets = [0], codes = new Map();
    const font = 3+pages.length*3;
    let size = 0, hasText = false;
    function append(value) {
      parts.push(value);
      size += typeof value==='string' ? value.length : value.size;
    }
    function object(id,...content) {
      offsets[id] = size;
      append(id+' 0 obj\n');
      content.forEach(append);
      append('\nendobj\n');
    }
    function stream(id,content) {
      object(id,'<< /Length '+content.length+' >>\nstream\n',content,'endstream');
    }
    append('%PDF-1.4\n');
    object(1,'<< /Type /Catalog /Pages 2 0 R >>');
    const refs = pages.map((_,i) => (3+i*3)+' 0 R').join(' ');
    object(2,'<< /Type /Pages /Count '+pages.length+' /Kids ['+refs+'] >>');
    pages.forEach(({blob,width,height,lines},i) => {
      const id = 3+i*3;
      const scale = Math.min(612/Math.min(width,height),1008/Math.max(width,height));
      const w = Math.max(1,Math.round(width*scale)), h = Math.max(1,Math.round(height*scale));
      const text = textLayer(lines,width,height,w,h,codes);
      if (text) hasText=true;
      const resource = text ? '/Font << /OCR '+font+' 0 R >> ' : '';
      const commands = 'q\n'+[w,0,0,h,0,0].join(' ')+' cm\n/Scan Do\nQ\n'+text;
      object(id,'<< /Type /Page /Parent 2 0 R /MediaBox [0 0 '+w+' '+h+'] /Resources << '+resource+'/XObject << /Scan '+
        (id+1)+' 0 R >> >> /Contents '+(id+2)+' 0 R >>');
      object(id+1,'<< /Type /XObject /Subtype /Image /ColorSpace /DeviceRGB /BitsPerComponent 8 /Width '+
        width+' /Height '+height+' /Filter /DCTDecode /Length '+blob.size+' >>\nstream\n',blob,'\nendstream');
      stream(id+2,commands);
    });
    if (hasText) {
      object(font,'<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding /ToUnicode '+(font+1)+' 0 R >>');
      stream(font+1,unicodeMap(codes));
    }
    const xref = size;
    append('xref\n0 '+offsets.length+'\n0000000000 65535 f \n');
    offsets.slice(1).forEach(n => append(String(n).padStart(10,'0')+' 00000 n \n'));
    append('trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+xref+'\n%%EOF\n');
    return new Blob(parts,{type:'application/pdf'});
  }

  if (typeof module!=='undefined') module.exports = documentPDF;
  else window.documentPDF = documentPDF;
})();
