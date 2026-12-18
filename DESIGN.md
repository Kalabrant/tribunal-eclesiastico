---
name: Tribunal Eclesiástico Metropolitano de Maracaibo
description: Identidad institucional, orientación sobre nulidad matrimonial y atención al público.
colors:
  green: "#0d4033"
  gold: "#f8cc71"
  yellow: "#f6d893"
  sage: "#c5dbc1"
  ink: "#082f25"
  paper: "#fff9e9"
  ivory: "#fff5d9"
  rule: "rgb(8 47 37 / 23%)"
  option: "#ecebdc"
  ochre: "#9c6514"
  error: "#942715"
typography:
  display:
    fontFamily: "Barlow Condensed, sans-serif"
    fontSize: "min(10.65vw, max(100px, 16svh), 190px)"
    fontWeight: 800
    lineHeight: 0.93
    letterSpacing: "-.014em"
  headline:
    fontFamily: "Barlow Condensed, sans-serif"
    fontSize: "clamp(40px, 5vw, 84px)"
    fontWeight: 800
    lineHeight: 0.96
    letterSpacing: "-.025em"
  title:
    fontFamily: "Barlow Condensed, sans-serif"
    fontSize: "clamp(1.8rem, 2.45vw, 2.75rem)"
    fontWeight: 800
    lineHeight: 1
    letterSpacing: "-.02em"
  body:
    fontFamily: "Instrument Sans, sans-serif"
    fontSize: "1rem"
    fontWeight: 400
    lineHeight: 1.55
    letterSpacing: "-.012em"
  label:
    fontFamily: "Instrument Sans, sans-serif"
    fontSize: "1rem"
    fontWeight: 600
    lineHeight: 1.15
    letterSpacing: "-.012em"
rounded:
  arrow: "4px"
  button: "7px"
  field: "8px"
  guide: "8px"
  portrait-mobile: "9px"
  control: "12px"
  portrait: "14px"
  panel: "16px"
spacing:
  inline: "1rem"
  section: "clamp(64px, 8vw, 128px)"
  gutter: "max(5vw, (100vw - 1280px) / 2)"
  edge: "max(3.2vw, (100vw - 1680px) / 2)"
components:
  masthead:
    textColor: "{colors.ivory}"
    typography: "{typography.display}"
  button-primary:
    backgroundColor: "{colors.gold}"
    textColor: "{colors.ink}"
    typography: "{typography.label}"
    rounded: "{rounded.button}"
    padding: "5px 5px 5px 1.35rem"
  button-primary-hover:
    backgroundColor: "{colors.yellow}"
  button-dark:
    backgroundColor: "{colors.green}"
    textColor: "{colors.paper}"
    rounded: "{rounded.button}"
  button-ghost:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.button}"
  button-whatsapp:
    backgroundColor: "{colors.yellow}"
    textColor: "{colors.ink}"
    rounded: "{rounded.button}"
  button-contact:
    backgroundColor: "transparent"
    textColor: "{colors.paper}"
    rounded: "{rounded.button}"
    padding: "4px 4px 4px 1.2rem"
  button-print:
    backgroundColor: "{colors.green}"
    textColor: "{colors.paper}"
    rounded: "{rounded.field}"
    padding: ".6rem 1rem"
  navigation:
    backgroundColor: "{colors.green}"
    textColor: "{colors.paper}"
  field:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.field}"
    padding: ".8rem 1rem"
  option:
    backgroundColor: "{colors.option}"
    textColor: "{colors.ink}"
    rounded: "{rounded.control}"
    padding: "1.2rem 1.4rem"
  option-selected:
    backgroundColor: "{colors.gold}"
  progress-current:
    backgroundColor: "{colors.ochre}"
  guide-step:
    backgroundColor: "{colors.yellow}"
    textColor: "{colors.ink}"
    rounded: "{rounded.guide}"
    padding: "0 clamp(20px, 2.7vw, 40px)"
  guide-interview:
    backgroundColor: "{colors.sage}"
  guide-process:
    backgroundColor: "{colors.paper}"
  office-hours:
    backgroundColor: "{colors.green}"
    textColor: "{colors.paper}"
---

# Tribunal Eclesiástico Metropolitano de Maracaibo

## Overview

**Identidad del Tribunal**

La portada presenta el nombre oficial del Tribunal en tres líneas. Debajo, el visitante encuentra una explicación breve y el botón «Iniciar orientación».

El escudo y el nombre de la Arquidiócesis de Maracaibo identifican la sede. Las fotografías de los miembros del Tribunal y del Palacio Arzobispal acompañan la información de servicio.

- Titulares condensados en mayúsculas y párrafos en caja mixta.
- Botones dorados y pasos numerados.
- Retratos fijos y alineados en una fila.

## Colors

**Contraste de lectura.** Use marfil sobre verde (11,11 a 1) y tinta verde sobre los fondos claros. El texto del botón dorado alcanza un contraste de 9,61 a 1.

El dorado marca la acción principal y la selección. El amarillo claro destaca el formulario, el glosario y la lista de documentos. El verde salvia distingue la entrevista, el PDF y los cargos del directorio. El rojo indica errores.

## Typography

**Jerarquía de lectura.** Reserve las mayúsculas de Barlow Condensed para títulos, nombres y rótulos breves. Use Instrument Sans en párrafos, formularios y botones.

Cada palabra del nombre ocupa una línea centrada. «Tribunal» precede a «Eclesiástico» y «Metropolitano» cierra el título. Las letras aparecen en secuencia. Deje espacio para la tilde al recortar cada línea.

Las introducciones de sección ocupan hasta 56 ch por línea. Los capítulos admiten 66 ch y las respuestas frecuentes, 70 ch.

## Layout

El contenido central alcanza 1280 px y la cabecera, 1680 px. La guía y los capítulos reparten el espacio en dos columnas de 40 y 60 %. Hasta 900 px se apilan y la navegación pasa a un menú desplegable.

El titular mide hasta 14.25vw en teléfonos y 13.95vw en esas tabletas. En pantallas bajas se reduce para dejar espacio al botón.

«Atención al público» reparte el ancho por igual entre los datos de la sede y la fotografía del Palacio. Hasta 800 px, la imagen pasa debajo del texto y adopta una proporción de 16 por 9.

## Elevation & Depth

**Profundidad por superposición.** El arco marfil cubre la portada al avanzar. El acceso circular a WhatsApp lleva una sombra suave.

## Shapes

Los arcos unen las secciones. Las flechas tienen un radio menor que los botones. La guía y los retratos de portada comparten curvas de 8 px, que aumentan a 9 px en los retratos móviles. Las esquinas del directorio y los paneles son más amplias.

## Components

- **Navegación.** Un punto dorado señala la página activa. En el menú móvil, el enlace activo se vuelve amarillo claro.
- **Botones.** La flecha atraviesa su recuadro al pasar el puntero. El foco de teclado combina un contorno de tinta de 3 px, separado 4 px del botón, con un halo marfil de 5 px.
- **Orientador.** Cinco segmentos muestran el avance. El ocre marca la pregunta en curso y el verde, las completadas. Cada respuesta se vuelve amarilla al pasar el puntero y dorada al seleccionarla.
- **Guía.** Los tres pasos usan amarillo claro, salvia y marfil, en ese orden. Un control circular alterna entre más y menos.
- **Atención al público.** Destaque las horas en seminegrita. Sitúe el enlace de ubicación y el botón de WhatsApp junto al horario.
- **Contacto.** Cada campo marfil lleva la etiqueta encima, un contorno oscuro al recibir el foco y un mensaje bajo el campo si hay un error.

## Do's and Don'ts

- Conserve el escudo oficial y las fotografías reales.
- Mantenga visible «Iniciar orientación» en la primera pantalla.
- Mantenga la portada libre de trazos decorativos, subrayados y destellos.
- No condicione la lectura al movimiento. Respete la preferencia de movimiento reducido.
