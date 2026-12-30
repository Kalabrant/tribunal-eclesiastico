# Agenda de entrevistas del Tribunal

Para consultar el módulo privado de expedientes y permisos por asesor, véase [Gestión interna de causas](CAUSAS.md).

La web pública sigue siendo estática. La agenda usa una API para consultar y reservar turnos. El servicio local permite ensayar todo el recorrido con PostgreSQL en memoria y avisos simulados. El personal entra en [Agenda](https://tribunaleclesiasticomaracaibo.org/agenda/). Los marcadores de la antigua dirección siguen funcionando.

## Probar en este equipo

Usar Node.js 24 y npm desde la raíz del repositorio. La primera orden solo hace falta al instalar las dependencias.

```powershell
npm --prefix supabase/tests ci --ignore-scripts
npm --prefix supabase/tests test
npm --prefix supabase/tests run demo
```

1. Abrir [Solicitar entrevista](http://127.0.0.1:8523/citas.html). Elegir un día y un horario, escribir datos ficticios, marcar la casilla de WhatsApp y guardar el código que aparece al enviar.
2. Abrir el [enlace de la Agenda local](http://127.0.0.1:8523/agenda/) en otra pestaña. Pulsar **Entrar a la agenda** con los datos ya cargados. El servidor de demostración genera un acceso temporal, exclusivo de esta prueba.
3. Elegir **Por confirmar** y buscar el código. Si el panel ya estaba abierto, pulsar **Actualizar**. Abrir **Ver mensajes de prueba** para consultar el primer aviso.
4. Pulsar **Confirmar** y revisar los datos antes de aceptar. Pasar al filtro **Confirmadas** para ver la confirmación y la fecha programada del recordatorio.
5. En **Por día**, elegir la fecha en el calendario y pulsar **Retirar turno** junto a un horario disponible. Al confirmar, deja de ofrecerse al público. Para recuperarlo se puede pulsar **Publicar turno** en esa fila o seleccionar la fecha y la media hora desde **Nuevo turno**.
6. Si se rechaza una solicitud o se cancela una cita, el turno vuelve a estar disponible. La solicitud pasa a **Historial**. Para cerrar ese horario, retirar el turno libre.

La demo solo escucha en `127.0.0.1`. Al detenerla con Ctrl+C se pierden sus datos. Los turnos iniciales son ejemplos y pueden incluir festivos. No introducir datos personales reales. Las pruebas sustituyen Auth, la red de Supabase y Meta por simulaciones. Usan la lógica SQL de las migraciones, con sustitutos locales de las extensiones `pg_cron` y `pg_net`. El servidor simula el programador cada minuto mientras está encendido. Las pruebas adelantan el vencimiento para comprobar el recordatorio sin esperar un día.

## Reglas de la agenda

- Sede única en el Palacio Arzobispal de Maracaibo. La atención general es de lunes a viernes, de 08:00 a 12:00. Las **entrevistas** se ofrecen de martes a jueves en ocho turnos de media hora desde las 08:00 hasta las 12:00, en `America/Caracas`.
- El calendario comienza el martes 5 de enero de 2027. Cada día a las 04:00 UTC, la tarea `tribunal_entrevistas` publica los turnos que faltan para los siguientes 28 días, contando el día local en curso a partir de la fecha de inicio. Antes de esa fecha mantiene las primeras cuatro semanas de enero. Respeta las citas y los turnos retirados. No excluye automáticamente festivos ni cierres especiales. Para cerrar esos días, retirar los turnos en la Agenda.
- **Letra grande** guarda solo la preferencia de tamaño en este navegador. Con **Ayuda** se pueden consultar los pasos principales. Para terminar, pulsar **Cerrar sesión**.
- La solicitud queda pendiente y bloquea el turno hasta la decisión del administrador. La base impide los solapamientos y admite una sola solicitud activa por turno. El reintento de un mismo envío utiliza una clave aleatoria para evitar duplicados. Se admiten hasta tres solicitudes nuevas por teléfono en una hora.
- Para reservar se requiere un turno, nombre y teléfono. Se puede indicar un correo alternativo y el horario de llamada. El motivo, el tipo de matrimonio, el año aproximado, la zona de celebración y la situación civil son opcionales. No se importan respuestas del orientador ni se adjuntan documentos.
- La ficha **Datos de la entrevista** se despliega en la Agenda si hay respuestas. Las ve únicamente el personal autorizado. La función recibe un objeto `interview` y valida las opciones antes de guardar cada solicitud. El comprobante, la disponibilidad pública y los avisos no incluyen esos datos. El correo se facilita para contacto manual. No dispara envíos automáticos.
- Los avisos requieren autorización. Sin ella o sin la integración configurada, el equipo debe usar el teléfono. No se generan avisos retroactivos al activar WhatsApp.
- Se programa el recordatorio para 24 horas antes del inicio. Si se confirma con 24 horas o menos de antelación, se omite para evitar dos mensajes seguidos. Si la cita se cancela, se descarta el recordatorio pendiente.
- El historial del panel incluye los últimos 30 días y las solicitudes rechazadas o canceladas de fechas futuras. Ese filtro no borra los datos. Acordar un período de conservación y un procedimiento de eliminación con el Tribunal antes de operar con datos personales.

## Instalación en otro proyecto de Supabase

Los siguientes pasos son para una instalación nueva. No repetirlos en el proyecto activo. La demo funciona sin proyecto ni credenciales.

1. Preparar un proyecto dedicado y revisar las tablas existentes. Mantener `agenda` fuera de los esquemas públicos de la API. El acceso a las tres funciones RPC de `public` queda reservado a `service_role`. Usar el editor SQL del proyecto para ejecutar, una sola vez y en orden, [la estructura y las reglas](migrations/20261217000100_tribunal_agenda.sql), [los avisos programados](migrations/20261217000200_tribunal_cron.sql), [el horario de entrevistas](migrations/20261225220217_tribunal_horario_entrevistas.sql) y [la ficha de preparación](migrations/20261225221923_tribunal_preparacion_entrevista.sql). La segunda migración requiere que el proyecto admita `pg_cron` y `pg_net`.
2. En **Authentication → Users**, preparar la cuenta del responsable y verificar su correo. Desactivar el registro público si el proyecto solo se usará para la agenda. Sustituir los dos valores de ejemplo y comprobar que la primera consulta devuelve exactamente el UUID esperado.

```sql
insert into agenda.admins (user_id)
select id from auth.users
where lower(email) = lower('responsable@example.invalid')
  and email_confirmed_at is not null
returning user_id;

insert into agenda.settings (project_ref)
values ('REFERENCIA_DEL_PROYECTO')
on conflict (singleton) do update set project_ref=excluded.project_ref;
```

La referencia es el identificador de 20 caracteres del proyecto, sin el dominio. Para revocar un permiso directo, retirar el UUID de `agenda.admins` y cerrar las sesiones de la cuenta en Auth.

**Notaría gestiona la Agenda.** Tras instalar [Causas y Fumus](CAUSAS.md), se activa su cuenta desde **Causas → Activar mi cuenta** con el código que entrega Coordinación. No hay que crear otra cuenta ni añadir su UUID a `agenda.admins`. La suspensión de este perfil desde **Equipo** también retira el acceso a la Agenda. El operador de Agenda que carezca del perfil de Notaría o Coordinación no puede consultar fichas Fumus.

3. Desplegar la función **agenda** con los tres archivos de [functions/agenda](functions/agenda). El punto de entrada es `index.ts`. Mantener `verify_jwt = false` como en [config.toml](config.toml) para permitir la consulta pública, el envío de solicitudes y el acceso del programador. La función valida cada acción privada en Auth y comprueba la sesión y la lista de administradores en PostgreSQL. El programador necesita un identificador de un solo uso que vence en dos minutos.
4. Si cambia el dominio, configurar `AGENDA_ORIGINS` con los orígenes HTTPS separados por comas, sin rutas ni barras finales. Los dos nombres predeterminados son el dominio del Tribunal con y sin www. En [agenda-config.js](../agenda-config.js) colocar `https://REFERENCIA.supabase.co/functions/v1/agenda` en `AGENDA_API` y la clave **publicable** en `AGENDA_PUBLIC_KEY`. Las claves privadas se quedan en la función. Evitar cualquier secreto en Git, las páginas públicas y el almacenamiento del navegador.
5. Probar primero en un entorno separado. Comprobar los turnos publicados, el acceso denegado sin sesión, la exclusión de turnos, los cambios de estado y el cierre de sesión. Revisar los permisos y controles de abuso antes de abrir el formulario al público. El límite por teléfono no verifica la titularidad del número. Publicar la web solo después de comprobar el servicio.

Referencias de Supabase sobre [claves](https://supabase.com/docs/guides/functions/secrets), [sesiones](https://supabase.com/docs/guides/auth/sessions) y [tareas programadas](https://supabase.com/docs/guides/functions/schedule-functions).

## Activación futura de WhatsApp

La integración usa [WhatsApp Business Platform](https://developers.facebook.com/documentation/business-messaging/whatsapp/overview). Confirmar la cuenta y el número del Tribunal, aprobar las plantillas en Meta y revisar la [política de mensajería](https://whatsappbusiness.com/policy/). Guardar estos valores exclusivamente en los secretos de la función.

| Variable | Contenido |
| --- | --- |
| `WA_TOKEN` | Token de la integración con Meta |
| `WA_PHONE_NUMBER_ID` | Identificador numérico del número emisor |
| `WA_GRAPH_VERSION` | Versión habilitada de Graph API con el formato `vNN.N` |
| `WA_LANGUAGE` | Código exacto del idioma de las plantillas. Por defecto `es` |
| `WA_PENDING`, `WA_CONFIRMED`, `WA_REMINDER` | Nombres de las tres plantillas aprobadas |
| `WA_CANCELLED`, `WA_REJECTED` | Nombres opcionales para cancelación y rechazo. Si faltan, se omite ese envío y se debe llamar a la persona |

Cada plantilla lleva dos parámetros de texto en el cuerpo. `{{1}}` contiene la fecha en formato día/mes/año y `{{2}}` la hora local con «a. m.». Usar textos discretos, sin mencionar las circunstancias de la persona.

| Aviso | Texto propuesto |
| --- | --- |
| Solicitud | Recibimos su solicitud para el {{1}} a las {{2}} Está pendiente de confirmación. Espere nuestro aviso antes de acudir. |
| Confirmación | Su cita del {{1}} a las {{2}} en el Palacio Arzobispal de Maracaibo está confirmada. |
| Recordatorio | Le recordamos su cita de mañana, {{1}} a las {{2}} en el Palacio Arzobispal de Maracaibo. |
| Cancelación | Se canceló su cita del {{1}} a las {{2}} Puede solicitar otro horario. |
| Rechazo | No pudimos confirmar su cita del {{1}} a las {{2}} Puede solicitar otro horario. |

La tarea `tribunal_avisos_whatsapp` revisa cada minuto los avisos pendientes. En caso de respuesta 429 o 5xx intenta el envío hasta cuatro veces en total. Ante un resultado incierto queda marcado para revisión manual. **Aceptado por WhatsApp** indica aceptación de la API, sin constancia de entrega al dispositivo. Revisar los avisos fallidos en el panel y contactar por teléfono cuando sea necesario. Comprobar el flujo con un número de prueba autorizado antes de atender citas reales.
