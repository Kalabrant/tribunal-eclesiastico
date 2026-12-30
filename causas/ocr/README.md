# Reconocimiento local en español

Estos recursos se publican junto al escáner de GitHub Pages. El motor y el modelo se copiaron sin modificar de los siguientes paquetes de npm. Los dos paquetes de código comparten el mismo texto de licencia.

| Paquete | Archivos de origen | Licencia |
|---|---|---|
| [tesseract.js 6.0.1](https://www.npmjs.com/package/tesseract.js/v/6.0.1) | `dist/worker.min.js`, `dist/worker.min.js.LICENSE.txt` y `LICENSE.md` | [Apache 2.0](LICENSE) y [avisos de componentes](worker.min.js.LICENSE.txt) |
| [tesseract.js-core 6.0.0](https://www.npmjs.com/package/tesseract.js-core/v/6.0.0) | `tesseract-core-lstm.wasm.js`, `tesseract-core-simd-lstm.wasm.js` y `LICENSE` | [Apache 2.0](LICENSE) |
| [@tesseract.js-data/spa 1.0.0](https://www.npmjs.com/package/@tesseract.js-data/spa/v/1.0.0) | `4.0.0_best_int/spa.traineddata.gz` | El paquete declara MIT |

El navegador carga el worker, una de las dos variantes del motor y el modelo solo al solicitar OCR. El adaptador en `../ocr.js` fija las rutas al origen del sitio y utiliza el protocolo del worker de esta versión. Al actualizar, comprobar de nuevo la carga en un navegador, el formato TSV, la cancelación, la extracción de palabras con tildes y la igualdad de las imágenes con y sin texto.
