# Mantenimiento de la memoria social de Grim

Guía para revisar periódicamente la memoria de Grim y retirar únicamente contenido que
sea claramente basura, incorrecto o inútil para su continuidad social. Está escrita para
que una persona o una IA pueda seguir el mismo proceso sin borrar conversaciones valiosas
por error.

## Qué se está limpiando

La memoria vive en `data/grim-memory.db` (SQLite con WAL) y contiene varias clases de datos:

| Tabla | Qué representa | Criterio general |
|---|---|---|
| `messages` | Mensajes de usuario y respuestas de Grim procesados por `processMessage` | El historial puede ayudar a conservar continuidad. No borrar por ser corto, informal o repetitivo sin evaluar el contexto. |
| `user_profiles` | Primera/última actividad y contador de mensajes de viewers | Conservar si hay mensajes del usuario. Revisar perfiles huérfanos, pero no borrarlos solo por inactividad. |
| `entities` y `relations` | Hechos y relaciones extraídos o recordados | Revisar falsedades, contradicciones, duplicados y datos pasajeros. Las relaciones fijadas (`is_pinned`) requieren especial cuidado. |
| `episodes` | Resúmenes de streams | Conservar episodios que aporten contexto social, eventos o continuidad entre streams. |
| `daily_summaries` | Resumen y temas calculados por día | Son resúmenes estadísticos; no tratarlos como hechos detallados ni como memoria aprendida por sí sola. |
| `vectors` | Índices semánticos asociados a mensajes, relaciones o episodios | No son recuerdos independientes. Mantenerlos sincronizados con sus registros de origen. |
| `messages_fts` | Índice de búsqueda de `messages` | Los triggers de SQLite lo actualizan al insertar, actualizar o borrar mensajes. No editarlo manualmente salvo que se esté reparando el índice. |

La memoria no incluye todo el chat de Kick, Twitch o YouTube. Guarda principalmente las
interacciones que pasan por el módulo de IA. La charla proactiva usa `skipLog` para no
crear conversaciones o perfiles artificiales.

## Qué suele ser basura

Marcar como candidato a limpiar, no borrar automáticamente:

- Mensajes vacíos, compuestos solo por espacios o claramente dañados.
- Respuestas repetidas por un fallo técnico, respuestas de prueba o texto que no llegó a
  ser una conversación real.
- Hechos que el propio contexto demuestra falsos, contradictorios o atribuidos al viewer
  equivocado.
- Relaciones duplicadas, triviales, pasajeras o de baja confianza que no ayudan a Grim a
  reconocer a la comunidad ni a conversar con ella.
- Episodios o resúmenes vacíos, corruptos o duplicados.
- Vectores sin registro de origen, o vectores cuyo registro de origen ya no existe.

No considerar basura automáticamente:

- Un mensaje breve, una broma, un albur, una expresión informal o un tema que aparece una
  sola vez.
- Un viewer inactivo o con pocos mensajes. La actividad baja no demuestra que sus datos no
  aporten valor.
- Una opinión, preferencia o relación personal solo porque no coincida con la de Grim.
- Una mención a una polémica. Verificar el contexto y no convertir rumores o acusaciones en
  hechos guardados.
- Un dato personal sensible. Evitar conservarlo si no es necesario, pero no exponerlo ni
  reproducirlo en el informe de limpieza.

## Procedimiento seguro

### 1. Inspeccionar sin modificar

1. Confirmar la ruta de la base y que corresponde al proyecto activo.
2. Abrir SQLite en modo de solo lectura para inventariar tablas, recuentos, fechas y
   anomalías. Usar consultas acotadas; no volcar la base completa ni incluir secretos o
   datos personales innecesarios en el informe.
3. Revisar los candidatos con su contexto cercano: autor, rol, fecha, mensajes relacionados,
   relación o episodio asociado. No decidir por una palabra clave o una métrica aislada.
4. Presentar una lista numerada con ID, tipo de dato, motivo y efecto secundario previsto.
   Diferenciar claramente entre:
   - **Seguro:** contenido objetivamente vacío o corrupto.
   - **Recomendado:** contenido claramente repetido, falso o sin valor contextual.
   - **Dudoso:** requiere decisión de la persona responsable.
5. No hacer cambios en esta etapa. Pedir confirmación antes de borrar cualquier candidato
   no vacío o cualquier conjunto de datos.

### 2. Crear una copia recuperable

Antes de modificar la base, crear una copia con la API de backup de SQLite, por ejemplo
`better-sqlite3` (`await db.backup(rutaDeBackup)`). No copiar únicamente el archivo `.db`
mientras la aplicación está activa: los cambios recientes pueden estar en los archivos WAL.

- Guardar la copia fuera de `data/` y fuera de cualquier carpeta sincronizada públicamente.
- Usar un nombre con fecha y hora, no sobrescribir respaldos existentes.
- Comprobar que el archivo de respaldo se puede abrir en modo de solo lectura y que sus
  recuentos coinciden con los recuentos previos a la limpieza.
- Si el respaldo falla, detenerse sin modificar la base.

### 3. Aplicar solo los cambios aprobados

- Usar una transacción SQLite y limitar cada operación a los IDs aprobados.
- Para borrar un mensaje, borrar primero su vector con `kind = 'message'` y `ref_id` igual
  al ID del mensaje; luego borrar el mensaje. El trigger mantiene actualizado `messages_fts`.
- Para borrar una relación, borrar primero su vector `kind = 'relation'`. Preferir marcarla
  con `soft_deleted = 1` cuando baste con excluirla de la recuperación. No reactivar ni
  eliminar relaciones `is_pinned = 1` sin aprobación explícita.
- Para borrar un episodio, borrar también su vector `kind = 'episode'`.
- No borrar una entidad compartida mientras otras relaciones dependan de ella. Revisar las
  relaciones entrantes y salientes antes de tocar `entities`.
- No borrar un perfil solo para reducir el contador: confirmar que no quedan mensajes ni
  relaciones útiles asociados y obtener aprobación.
- No usar `clearAll()`, `POST /api/vtuber/memory/clear` sin usuario, ni operaciones
  equivalentes para una limpieza selectiva. Esos caminos pueden borrar la memoria completa.
- Nunca eliminar conversaciones enteras por edad sin una política de retención aprobada.

### 4. Verificar y reportar

Después de la transacción:

1. Confirmar que solo se modificaron los IDs autorizados.
2. Verificar los recuentos de mensajes, perfiles, relaciones, episodios y vectores, además
   de que no queden los candidatos aprobados.
3. Comprobar que cada vector apunta a un registro existente del tipo correspondiente.
4. Verificar una búsqueda FTS de mensajes y confirmar que los registros borrados ya no
   aparecen.
5. Reabrir la base y el respaldo en modo de solo lectura. Conservar el respaldo hasta que
   la persona responsable confirme que la aplicación funciona correctamente.
6. Informar qué se limpió, qué se conservó, los recuentos antes/después, la ubicación del
   respaldo y cualquier incertidumbre. No incluir contenido personal innecesario.

Si una verificación falla, no seguir limpiando. Restaurar solo con autorización y usando
el respaldo; no sobrescribir la base activa a ciegas.

## Prompt reutilizable para una revisión con IA

```text
Revisa la memoria social de Grim siguiendo docs/guias/limpiar-memoria-grim.md.
Empieza exclusivamente en modo de solo lectura. Inspecciona la estructura y los recuentos
de data/grim-memory.db, busca candidatos concretos y evalúa cada uno con su contexto.
No confundas mensajes cortos o informales con basura, no expongas datos personales y no
borres nada durante la auditoría. Devuélveme una lista numerada con ID, tipo, motivo,
confianza y efecto de borrar; separa casos seguros, recomendados y dudosos. Espera mi
aprobación explícita de los IDs antes de modificar la base.

Si apruebo cambios, crea primero una copia consistente con la API de backup de SQLite,
comprueba el respaldo y aplica solo los IDs aprobados en una transacción. Mantén
sincronizados los vectores y los índices. No uses clearAll ni borres datos por antigüedad
sin una política aprobada. Al final valida los recuentos, las referencias y la búsqueda,
y reporta los resultados y la ubicación del respaldo.
```

## Frecuencia recomendada

Hacer una revisión cada uno o dos meses, o después de detectar respuestas repetidas,
recuerdos incorrectos o problemas en una migración. Si no aparecen candidatos claros,
no es necesario borrar nada. Esta tarea es mantenimiento de calidad, no una obligación de
reducir el tamaño de la base.
