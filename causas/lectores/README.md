# Lectores de documentos

El navegador carga el lector necesario al preparar el índice de un documento. Los archivos permanecen en la memoria del navegador durante la lectura.

Los módulos `pdf.min.js` y `pdf.worker.min.js` corresponden a `legacy/build/pdf.min.mjs` y `legacy/build/pdf.worker.min.mjs` de [pdfjs-dist 5.7.284](https://www.npmjs.com/package/pdfjs-dist/v/5.7.284), con [licencia Apache 2.0](LICENSE). Solo se cambió la extensión del archivo para servirlos como JavaScript. Los dos decodificadores de imagen `*_nowasm_fallback.js` y sus licencias se copiaron de la carpeta `wasm` de ese mismo paquete. Se usan bajo demanda para imágenes JBIG2 y JPEG 2000.

El lector de Word y Excel utiliza el descompresor nativo del navegador y lee las partes XML. Los resultados de fórmulas se obtienen del último valor guardado en el archivo. Los bloques de un archivo Word pueden diferir de sus páginas impresas.
