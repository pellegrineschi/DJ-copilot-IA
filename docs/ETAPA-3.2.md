# Etapa 3.2 · carga nativa y pruebas con DDJ-200

Esta entrega distingue **archivo cargado (LOADED)** de **canción preparada (READY)**. La carga experimental admite un destino realmente vacío, autorizado explícitamente por diez segundos y para una sola operación. BPM y CUE automáticos siguen bloqueados: el DJ debe prepararlos en Mixxx. Copilot nunca pulsa PLAY ni realiza la transición.

Antes de probar, consultá el resultado de compilación y pruebas en [VALIDACION.md](VALIDACION.md). Los casos con motor y audio procesado en memoria no certifican la salida de sonido ni la controladora. La validación física de etapa 3.1 fue confirmada por el usuario; estas pruebas corresponden a la **nueva ruta de carga** de etapa 3.2.

## Arranque y recuperación

Usá el checkout, las dependencias locales y el lanzador de [COMPILACION-NATIVA.md](COMPILACION-NATIVA.md). Cerrá manualmente cualquier Mixxx anterior cuando sea seguro; el lanzador rechaza otra instancia y no la detiene. La carga requiere iniciar el binario nuevo con `DJ_COPILOT_ENABLE_EMPTY_LOAD=1`. Sin esa variable sigue disponible el observador. Usá siempre el directorio IPC nuevo que imprime el lanzador.

Abrí Copilot con ese directorio y elegí **Conexión → Mixxx nativo · prototipo**. Debe identificar Mixxx experimental y la capacidad de carga. Un binario de etapa 3.1 o un fixture no puede habilitarla. Mantené modo seguro activado, Auto DJ apagado y SYNC desactivado en ambos decks.

Para volver a etapa 3.1, cerrá manualmente la nueva variante y ejecutá el lanzador con `build-copilot/mixxx-stage-3.1`, copia conservada antes de recompilar. Para volver al estable, cerrá la variante y abrí `/usr/bin/mixxx` desde el entorno habitual, sin wrapper ni variables experimentales. No borres perfiles, bases, mapeos ni música para recuperarte.

## Archivos comprobados en esta máquina

El 11 de noviembre de 2026 se localizaron nuevamente los tres archivos reales: la carpeta cambió desde la revisión inicial, pero sus SHA-256 siguen siendo idénticos. Se leyeron sin modificarlos. Carpeta actual:

```text
/home/matias/Música/Planeta Cumbia/05 - 2000 Remix/
```

| Orden | Archivo exacto                                                     | Tamaño en bytes |
| ----- | ------------------------------------------------------------------ | --------------: |
| 1     | `El Original - Te Hago El Amor - Extended Mix.mp3`                 |         9100282 |
| 2     | `Eh Guacho - Orgullosa 2k26 - Dj Luc14no Antileo Ft Dj Cossio.mp3` |         4526765 |
| 3     | `18 Kilates - Me Olvide De Ti - Dj Rodrigo Chain.mp3`              |         6605067 |

Los SHA-256 completos y la comparación con la revisión inicial están en el reporte local `artifacts/native-3.2/music-current-before.json`; `music-discovery.json` conserva las rutas anteriores. La base experimental consultada no tenía artista en un campo separado para estos archivos: no se declara verificada esa etiqueta ni se inventa a partir del nombre. Compará lo que realmente informa Mixxx.

Importá estos MP3 en **Biblioteca** de Copilot y creá una playlist con ellos en ese orden. Al revisar la biblioteca existente no estaban esos tres temas: las filas DEMO no sirven para una carga real. Seleccioná esa playlist. La identidad del deck de origen debe estar confirmada por Mixxx y vinculada al mismo archivo importado, incluido su hash.

## Prueba A · una carga solicitada

1. Cargá **El Original** manualmente en Deck 1 y comenzá a reproducir desde la DDJ-200. Dejá margen antes del final del tema. Copilot no inicia esa reproducción.
2. Dejá Deck 2 vacío mediante la expulsión manual de Mixxx. Pausar un tema, quitar una reserva o bajar su fader no lo vacía.
3. Comprobá que Copilot muestra El Original como actual y Orgullosa como siguiente, con identidad y ruta correctas. Compará BPM y duración observados; no confundir valores editados en Biblioteca con datos confirmados del deck.
4. Pulsá **Autorizar una carga en Deck 2** y luego **Cargar siguiente** antes de diez segundos. Si venció el permiso o tocaste un control relevante, volvé a autorizar.
5. Observá PREPARING, LOADING y LOADED. Las fases pueden ser breves. Mixxx debe mostrar Orgullosa en Deck 2, con la ruta exacta solicitada, sin reproducirla. Copilot debe decir **Archivo cargado · preparación manual pendiente**, nunca READY.
6. Durante la operación escuchá Deck 1: no debe haber cortes, saltos, cambios de volumen, EQ, fader ni crossfader. Anotá cualquier anomalía aunque el estado IPC diga PLAY.
7. Revisá título, artista si existe, duración, BPM original/actual y posición. Prepará tempo y CUE manualmente desde Mixxx/DDJ-200. Copilot no debe presentar esos pasos como hechos por él.

## Prueba B · playlist y transición manual

1. Repetí desde un origen reproduciendo y destino vacío. Activá la automatización de **solo carga** y autorizá Deck 2. Debe elegir Orgullosa una sola vez.
2. Iniciá Orgullosa y realizá la mezcla manualmente con la DDJ-200. Copilot no elige el instante de PLAY ni mueve controles de mezcla.
3. Detené El Original manualmente cuando corresponda. Deck 1 sigue ocupado: Copilot no debe cargar sobre él.
4. Expulsá El Original manualmente y autorizá una carga en Deck 1. Debe cargar 18 Kilates, permanecer pausado y mostrar BPM/CUE pendientes.
5. Comprobá que no repite El Original, no carga Orgullosa otra vez ni salta canciones sin una acción explícita. Cambiar de playlist, desconectar o cancelar debe desactivar el plan anterior.

## Prueba C · intervención y errores

Realizá cada caso por separado, renovando el permiso solo cuando el estado vuelva a ser correcto. No corrompas ni renombres tus originales: para archivos inválidos usá copias desechables en otra carpeta autorizada.

| Caso                                                                           | Resultado esperado                                                                              |
| ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| Ambos decks reproduciendo                                                      | Rechazo; ninguna carga ni STOP                                                                  |
| Destino pausado con una canción manual o previamente cargada                   | Rechazo; conserva la canción                                                                    |
| Permiso vencido o estado cambiado                                              | Rechazo; requiere autorización nueva                                                            |
| PLAY, jog, scratch, seek o carga manual durante PREPARING                      | Invalida el plan; la orden del DJ conserva su comportamiento                                    |
| Intervención inmediatamente después del commit                                 | Puede quedar el archivo cargado; no se revierte ni se fuerza pausa. Se informa cambio de estado |
| Cancelar antes del commit                                                      | No instala el candidato                                                                         |
| Cancelar después del commit                                                    | Revoca permisos; no expulsa ni detiene la canción ya cargada                                    |
| Archivo ausente, ilegible, fuera de raíz, corrupto, cambiado o mayor de 64 MiB | Rechazo; no sustituye por un archivo parecido                                                   |
| SYNC, Auto DJ, vinilo o passthrough activos                                    | Rechazo conservador                                                                             |
| Desconexión/reinicio                                                           | Limpia permisos y operaciones antiguas; no reintenta al reconectar                              |
| BPM incompatible o CUE ausente                                                 | La carga no se presenta como preparación completa; ambos ajustes son manuales                   |

Si expulsaste mientras había movimiento de jog/scratch, el motor puede conservar inercia interna aunque el control visible sea cero. La carga se rechaza en ese caso. No se reinicia el gesto para forzarla: usá la carga manual habitual o reiniciá la variante cuando sea seguro.

## Prueba D · controladora y audio

Con ambos temas cargados, ensayá manualmente PLAY/PAUSE, CUE, Hot CUE, SYNC, jogs, pitch, faders, EQ y crossfader. Repetí autorización/cancelación mientras el origen avanza. Verificá que los controles responden como en Mixxx habitual y que el origen no cambia de posición, velocidad o volumen por una carga de Copilot.

Hacé una sesión de al menos quince minutos con varias transiciones manuales y reconexiones. Registrá fecha, binario, archivos, salida de audio, mapping, resultado por caso y cualquier corte audible. No se considera aprobada esta sección por pasar un test automatizado.

## Script opcional de una carga real

`npm run test:native:load -- DIRECTORIO_IPC ARCHIVO_MP3 15` usa el adaptador de producción y el servidor del Mixxx abierto. **Hace una carga real**, no pulsa PLAY, no expulsa canciones y no cierra Mixxx. Antes debés iniciar manualmente un único deck, dejar el otro vacío y cerrar temporalmente otro Copilot conectado, porque el socket admite un cliente.

El script comprueba autorización, resultado con ID/ruta/SHA-256, destino pausado, rechazo de carga repetida sobre el destino ocupado, cancelación posterior y avance del origen durante quince segundos. Guarda `artifacts/native-3.2/load-live-report.json`. La continuidad de telemetría no demuestra ausencia de cortes audibles; los campos `audioVerified` y `ddj200Verified` permanecen `false`.

No lo ejecutes contra una sesión que esté usando otra persona. Si el requisito inicial no se cumple, debe informar que la prueba no se inició. Consultá [VALIDACION.md](VALIDACION.md) para distinguir las ejecuciones realizadas de los pasos todavía pendientes.

## Prueba de interfaz con datos temporales

Para comprobar Electron, la importación y la conexión sin modificar tu biblioteca de Copilot:

```bash
node scripts/native-load-ui-live.mjs DIRECTORIO_IPC \
  '/home/matias/Música/Planeta Cumbia/05 - 2000 Remix' 15
```

El modo predeterminado **solo observa**: abre una instancia de Copilot con SQLite temporal, importa la carpeta, crea la playlist de los tres MP3 y verifica la telemetría y una reconexión. Otro Copilot debe estar cerrado porque el socket admite un cliente. El script cierra únicamente su instancia de prueba; deja Mixxx abierto.

Agregar `--load` al final solicita **una carga real desde los botones de Copilot**. Exige El Original reproduciendo manualmente en Deck 1, Deck 2 vacío y las condiciones de la prueba A. Confirma Orgullosa por operación, ruta y hash; comprueba que permanece pausada y que la interfaz indica preparación manual pendiente. No pulsa PLAY, no expulsa archivos y no realiza la transición. Este modo tampoco verifica los dos ciclos de la prueba B ni el sonido físico.

Los reportes son `artifacts/native-3.2/observe-ui-report.json` y `load-ui-report.json`, con capturas separadas. Si aparece un error de esquemas GTK al abrir una GUI desde VS Code Snap, usá el entorno por proceso documentado y probado en [COMPILACION-NATIVA.md](COMPILACION-NATIVA.md).

## Segundo ciclo automático con la misma sesión de prueba

Después de que `native-load-ui-live.mjs ... --load` termine correctamente, hacé la transición manual a Orgullosa y expulsá El Original. El título y la onda de Deck 1 deben desaparecer: una pausa conserva el archivo y el ensayo se detiene sin autorizar. Dejá al menos treinta segundos de reproducción por delante.

```bash
node scripts/native-playlist-ui-live.mjs DIRECTORIO_IPC \
  artifacts/native-3.2/load-ui-report.json 15 --load-next
```

Este ensayo reutiliza **la misma SQLite temporal y el historial confirmado de la prueba A**. No fabrica reproducciones ni modifica tu biblioteca habitual. Exige Orgullosa en Deck 2, Deck 1 vacío y 18 Kilates como siguiente; activa la automatización por la interfaz, comprueba que no carga sin permiso y después autoriza Deck 1. No pulsa «Cargar siguiente»: la selección y carga deben salir del motor automático.

Comprueba ruta, hash, pausa, avance del origen, ausencia de repeticiones y reconexión con automatización apagada. Guarda `playlist-ui-report.json` y `playlist-ui.png` en `artifacts/native-3.2/`. El archivo de la prueba A y su directorio temporal deben seguir disponibles. No copies esa base sobre la biblioteca habitual: importá tus MP3 y creá la playlist desde Copilot para el uso diario.

El 11/11/2026 pasaron la carga solicitada de Orgullosa y este segundo ciclo automático de 18 Kilates con Mixxx real. El usuario confirmó que ambos orígenes siguieron sonando normalmente durante las cargas. Esa confirmación acotada no sustituye la sesión prolongada ni los controles de la prueba D; ver el alcance completo en [VALIDACION.md](VALIDACION.md).
