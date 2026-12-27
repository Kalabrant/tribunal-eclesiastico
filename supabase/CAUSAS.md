# Gestión interna de causas

El panel está en [Gestión de causas](https://tribunaleclesiasticomaracaibo.org/causas/). La cuenta de Agenda necesita un permiso adicional para entrar. Las solicitudes de cita no abren causas ni dan acceso al sistema interno. Este módulo registra protocolo, nombre de la causa, año, etapa y asesor. No almacena los documentos del proceso.

## Responsabilidades

| Perfil | Acceso |
| --- | --- |
| Coordinación | Gestiona las causas, revisa avances y consulta los informes de todo el Tribunal. Registra asesores, entrega códigos de activación y suspende o reactiva accesos. |
| Notaría | Registra causas, verifica su historial, cambia asesor o etapa, revisa avances y consulta los informes de todo el Tribunal. No administra cuentas. |
| Asesor | Consulta las causas a su cargo, registra avances y consulta su informe personal. No accede a los avances de otros asesores, al equipo ni al historial de cambios de la causa. |

## Entrega de cuentas

1. Coordinación ingresa con su correo y contraseña. En **Equipo**, comprueba el nombre, el correo y el rol. Si el perfil ya se encuentra en la lista, omite el alta. Para un asesor nuevo usa **Nuevo asesor**.
2. Pulsa **Generar código** junto a la persona. Tras comprobar su identidad, entrega el código únicamente a esa persona por un canal privado. Quien tenga el correo y el código podrá activar la cuenta. El panel muestra el código una vez y lo oculta al cerrar. Caduca en 24 horas. Generar otro invalida el anterior.
3. La persona abre **Activar mi cuenta**, escribe el correo registrado y el código y establece una contraseña de 12 caracteres como mínimo y 72 bytes como máximo. A continuación entra con su correo y contraseña. El servidor crea el usuario en Auth al activar el perfil, sin enviar un correo de verificación. No se piden contraseñas a los asesores.
4. Si el correo ya pertenece a un usuario de Auth, el alta no sustituye su contraseña. El responsable técnico debe verificar la identidad y la vinculación. Si se interrumpe el alta después de crear la cuenta, revisar el perfil y Auth antes de repetir. No se puede emitir un código para un perfil ya activado.
5. Para retirar permisos, usa **Suspender**. La suspensión invalida las sesiones de causas y los códigos pendientes. Las causas conservan su responsable hasta que se reasignen. Reactivar exige un nuevo inicio de sesión. El permiso de Agenda se administra aparte.

## Gestión diaria

En **Nueva causa**, escribe el protocolo oficial, nombre, año, etapa y asesor. Se admite dejarla sin asignar. El protocolo es único. Para reasignar, abre la causa y pulsa **Cambiar asesor**. Para registrar una nueva etapa pulsa **Cambiar etapa**. En ambos casos deja un motivo breve. Si otra persona ya modificó la causa, vuelve a leerla antes de guardar. El historial conserva el autor, la fecha y el cambio.

La base de datos comprueba los permisos en cada consulta. La pantalla vuelve a consultar el listado al recuperar el foco y cada 30 segundos si está visible. Para retirar antes los datos de una pantalla compartida, cierra la sesión. Deshabilitar el acceso impide nuevas consultas, pero no puede recuperar copias ya vistas o impresas.

## Avances e informes

1. En **Mis causas**, el asesor abre una causa y elige **Registrar avance**. Indica la fecha de la gestión y una descripción de 3 a 800 caracteres. Puede añadir el próximo paso y su fecha prevista. Evitar datos íntimos, nombres de testigos y números de identificación. Las causas archivadas ya no admiten avances.
2. Al pulsar **Guardar avance**, quedan registrados el autor y la hora del servidor. Si hace falta aclarar un dato, se añade otro avance. Coordinación o Notaría pueden pulsar **Marcar como revisado** en la causa. Se conserva quién revisó y cuándo. Ninguna de estas acciones cambia la etapa.
3. En **Informe mensual**, elige el mes. Coordinación y Notaría pueden consultar todas las causas o filtrar por el asesor asignado al corte. Se distinguen las activas con avances, las activas sin avances y las archivadas ese mes. Se incluyen las gestiones pendientes de revisión. **Imprimir o guardar PDF** vuelve a comprobar el acceso y abre el diálogo de impresión. Custodiar los archivos y las copias impresas como documentación interna.

El mes en curso se actualiza al consultar. Se cuenta cada avance en el mes de su registro, aunque la gestión corresponda a una fecha anterior. El cierre conserva la etapa, el responsable y el estado de revisión al terminar el último día del mes en Maracaibo. Las revisiones posteriores se ven en la causa. Los informes cerrados permanecen sin cambios. No se envían correos ni mensajes.

Al reasignar, el asesor anterior pierde el acceso a la causa incluso en los informes históricos. El nuevo asesor solo ve sus propias gestiones y únicamente ve la causa en los meses en que la tenía al corte. El informe del personal conserva las gestiones de todos los autores, identificados por separado. El filtro por asesor se aplica a la asignación al corte.

## Instalación y controles

El esquema privado `causas` se instala con [la migración de causas](migrations/20261226011539_tribunal_causas.sql). No repetirla en el proyecto activo. Las tablas tienen RLS y los clientes no reciben permisos sobre el esquema ni sobre `public.tribunal_causas`. La función `causas` valida el token mediante Supabase Auth. La RPC contrasta el identificador de sesión, el correo confirmado y el perfil activo antes de permitir consultas. En la activación solo se conserva el resumen del código y la reserva temporal de su uso. La clave de servicio permanece en el servidor.

Una vez instalado el esquema base, con `pg_cron` habilitado y en UTC, aplicar [la migración de seguimiento](migrations/20261226173258_tribunal_seguimiento.sql). Esta añade tablas privadas y la RPC `public.tribunal_seguimiento`, reservada para el servidor. La tarea `tribunal_cierre_causas` comprueba cada día a las 00:05 de Maracaibo si quedan meses completos por cerrar desde la instalación. Guarda cada informe una sola vez, aunque se repita la ejecución. No requiere que alguien abra el panel. Si falta un cierre, consultar el historial del trabajo en Supabase Cron. La siguiente ejecución recupera los meses pendientes. No se reconstruyen informes anteriores a la instalación.

Después, desplegar la función de [causas](functions/causas/index.ts) junto con su módulo [api.mjs](functions/causas/api.mjs) antes de publicar la interfaz. Configurar los orígenes permitidos mediante `CAUSAS_ORIGINS` si difieren del dominio del Tribunal. El navegador obtiene la URL y la clave publicable del mismo proyecto que Agenda. El operador de la base vincula la coordinación inicial por UUID de Auth y correo verificados en `causas.profiles`. Los perfiles de Notaría se dan de alta por el operador tras autorización, con rol `notaria`. No incluir datos personales ni códigos en el repositorio.

Antes de ampliar el piloto con información sensible, revisar las políticas de contraseña, el segundo factor, la custodia y la recuperación de datos con el Tribunal.

## Pruebas aisladas

Desde la raíz, con Node.js 24 y las dependencias de [Agenda](README.md) instaladas, ejecutar `npm --prefix supabase/tests test`. Para probar en local, ejecutar `npm --prefix supabase/tests run demo:causas` y abrir [la simulación](http://127.0.0.1:8531/causas/). Usa las cuentas ficticias de `causas-local.mjs`, una base en memoria y las dos migraciones. Las pruebas simulan el calendario y ejecutan el comando de cierre sin un programador externo. No escribir datos reales. Al cerrar el proceso se pierden los registros de prueba.
