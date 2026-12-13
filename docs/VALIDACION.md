# Validación · etapa 3.2

Implementación y pruebas automáticas: **31 de octubre de 2026**. Reanudación de la prueba gráfica: **11 de noviembre de 2026**. Base Copilot `30785e27e4a871ccec057746ca06202cab6fe344`, rama `main`, sin cambios locales al comenzar la etapa. Al finalizar la validación del 11/11, los cambios permanecían locales, sin commit, push ni merge.

Revisión para publicación: **13 de diciembre de 2026**. Se volvieron a ejecutar `npm test`, `npm run build`, `npm run format:check` y `git diff --check`, todos aprobados. Las pruebas de Mixxx y audio registradas abajo corresponden a sus fechas originales; no se repitieron durante esta revisión para publicar.

## Confirmación física recibida del usuario

Al solicitar esta etapa, el usuario confirmó que etapa 3.1 funciona físicamente: arranque de Copilot y Mixxx experimental, conexión nativa, títulos de ambos decks, cambios de canción, DDJ-200, recuperación tras reiniciar y simulador. Esta confirmación actualiza los pendientes del registro histórico siguiente. No equivale a validar la **nueva carga nativa de etapa 3.2** ni certifica detalles de artista, BPM, duración o CUE no mencionados por el usuario.

Después de la carga real A del 11/11, se consultó al usuario por cortes, saltos o cambios de volumen en El Original. Confirmó: **«Sí, siguió sonando normalmente»**. Esta evidencia humana se limita a la continuidad audible durante esa carga; no certifica toda la matriz de controles, concurrencia ni estabilidad prolongada de la DDJ-200 con etapa 3.2.

Después de B, se consultó si Orgullosa siguió sonando sin cortes, saltos ni cambios de volumen mientras 18 Kilates quedó pausado en Deck 1. Confirmó: **«Sí, todo eso se cumplió»**. Las dos respuestas están registradas en `human-validation.json`, separadas de los reportes automatizados que no escuchan audio. La matriz completa de controles y la sesión prolongada permanecen pendientes.

## Estado de esta entrega

Implementados el contrato de carga, autorización de un uso, candidato MP3 inmutable, commit condicional del motor, interfaz de solo carga y selección desde playlist. La capacidad requiere la variante exacta y la variable `DJ_COPILOT_ENABLE_EMPTY_LOAD=1`; sin ella se conserva la observación. **BPM y CUE automáticos deshabilitados; LOADED no significa READY.**

| Comprobación                                       | Resultado y alcance                                                                                                                                                                                                         |
| -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm test`                                         | **85 casos aprobados el 11/11** en diez archivos: los 55 anteriores, 12 de carga/playlist, 5 helpers de carga real, 6 helpers de UI y 7 del preparador. Mensajes artificiales y repositorios temporales; no prueba de audio |
| `npm run build`                                    | Aprobado: interfaz de producción                                                                                                                                                                                            |
| `npm run test:desktop`                             | Aprobado: Electron con sandbox, simulador y MIDI artificial. No prueba física                                                                                                                                               |
| `npm run test:native`                              | **12 casos aprobados**: ocho contratos y cuatro casos nuevos de vigencia de sesión/FIN/reconexión; servidor C++ con loader artificial, sin motor ni audio                                                                   |
| Compilación completa Mixxx 3.2                     | **Aprobada**: targets completos `mixxx` y `mixxx-test` enlazados con las correcciones finales; no son archivos C++ aislados                                                                                                 |
| Pruebas específicas del motor `Copilot*`           | **27/27 aprobadas** en 4889 ms: motor, worker, decoder, identidad, commit, controles concurrentes, cancelación y caché; audio procesado en memoria                                                                          |
| Regresión upstream del motor y controles           | **90/90 aprobadas** en 1534 ms; tres tests previamente deshabilitados no se ejecutaron                                                                                                                                      |
| Preparador sobre upstream real                     | **9 comprobaciones aprobadas con el parche final**: aplicación limpia y desde 3.1, rechazo de cambios ajenos, conservación de build/perfil e idempotencia; checkout real sin escrituras                                     |
| Arranque gráfico y conexión IPC de la variante 3.2 | **Aprobados el 11/11**: build real `copilot-2.5.6-empty-load-1`, autenticación y dos decks vacíos recientes; carga anunciada, BPM/CUE bloqueados                                                                            |
| Electron de producción con Mixxx 3.2 real          | **Observación aprobada el 11/11**: sandbox, importación/playlist con SQLite temporal, 61 mensajes en 15 s y reconexión con sesión nueva sin permisos; ambos decks vacíos, sin carga ni PLAY                                 |
| Carga A desde UI/playlist hasta Mixxx real por IPC | **Aprobada el 11/11**: Orgullosa en Deck 2, ID/ruta/SHA-256 confirmados, pausada y `prepared:false`; El Original continuó reproduciendo y avanzó durante 60 mensajes/15 s; reconexión sin permisos anteriores               |
| Segundo ciclo automático B con 18 Kilates          | **Aprobado el 11/11:** misma biblioteca/sesión/historial real de A, espera sin permiso, una autorización en Deck 1 vacío y carga automática exacta/pausada sin pulsar Cargar siguiente; 60 mensajes/15 s y reconexión       |
| Seguridad C parcial contra servidor real           | **12 comprobaciones aprobadas:** destino ocupado, comandos bloqueados/desconocidos, cancelación poscommit, ID duplicado, desconexión, sesión vieja y recuperación; sin autorizar cargas ni acciones audibles                |
| Audio de A/B y controles físicos de DDJ-200        | **Confirmado por el usuario:** ambos orígenes siguieron sonando normalmente durante sus cargas; 18 Kilates quedó pausado. Matriz de controles, concurrencia y estabilidad prolongada pendientes                             |
| BPM/CUE automáticos                                | Bloqueados; no se declara preparación completa                                                                                                                                                                              |

Los resúmenes de `npm test` de este entorno agrupan por archivo: diez archivos contienen los 85 casos, también ejecutados individualmente con `node --test --test-isolation=none tests/*.test.mjs`. El resultado del 31/10 era 79; el 11/11 se agregaron seis helpers de las pruebas de Electron para carga solicitada y segundo ciclo automático. El fixture de transporte permanece `fixture-only` y no ofrece carga. Las cuatro pruebas de sesión usan un loader artificial exclusivo de tests. La prueba de motor usa clases reales de Mixxx y decodificación de MP3 de prueba, incluidos tonos sintéticos; no sustituye una sesión gráfica con hardware.

## Correcciones y límites de seguridad

- La ruta normal de Mixxx carga de forma asíncrona y puede escribir PLAY/resetear controles. La operación nativa tiene una ruta separada que solo acepta destino vacío; no usa STOP para resolver carreras ni reemplaza una canción pausada.
- Hash y decodificación usan una copia Linux `memfd` sellada, de hasta **64 MiB**, conservada mientras se usa su fuente. Se verifican archivo regular, ruta canónica, raíz autorizada, identidad del archivo y SHA-256. El `Track` temporal conserva la ruta original y no exporta etiquetas al MP3.
- Un epoch atómico invalida el permiso por intervención; se observa el intento antes del filtrado de controles para detectar PLAY incluso sobre un deck vacío. La autorización vence en diez segundos y el commit compite atómicamente con cancelación/intervención.
- Se separaron instalación del reader, inicialización y notificaciones para evitar bloqueo reentrante con EJECT. Las órdenes estructurales reentrantes del destino se conservan y ejecutan al terminar esa inicialización; PLAY/jog/seek no se bloquean.
- La posición inicial usa una vía separada de la cola de seek manual. El motor no debe sobrescribir una orden del DJ recibida durante la carga. La caché de muestras se invalida antes de admitir la nueva fuente. Se detectó que un deck inactivo podía dejar pendiente la notificación de expulsión del worker; la corrección drena esa limpieza existente desde audio, protegida por un try-lock, sin activar PLAY ni realizar I/O de archivo. Esa limpieza de Mixxx puede asignar/liberar nodos; no se afirma que toda la ruta de audio carezca de asignaciones.
- El estado residual de jog/scratch se consulta mediante un valor atómico publicado por audio. Puede provocar un rechazo conservador después de expulsar durante un gesto; no se reinicia ese gesto para forzar una carga.
- SYNC, Auto DJ, vinilo y passthrough impiden autorizar. BPM/CUE permanecen manuales porque su aislamiento requiere otra validación; no se habilitan por haber cargado un archivo.
- Una intervención posterior al commit puede dejar el candidato instalado y producir STATE_CHANGED. No se deshace una acción manual ni se fuerza pausa para convertir ese resultado en éxito.
- La sesión IPC se revalida inmediatamente antes del commit, sin depender del próximo timer de Qt: cliente/ID/sesión actuales, heartbeat vigente y socket sin FIN, incluso si quedan bytes pendientes. Cuatro pruebas reproducen esos límites con sockets locales.
- El preparador valida el commit oficial y el conjunto completo antes de escribir. Admite upstream limpio, etapa 3.1 exacta o etapa 3.2 exacta; rechaza modificaciones ajenas y conserva respaldo.

La primera ejecución de una copia de `mixxx-test` fuera de su build no encontró recursos/fixtures: el test consulta el `CMakeCache.txt` junto al ejecutable. Ese intento tuvo 21 fallos por preparación incorrecta del entorno y no valida el motor. Las ejecuciones siguientes usaron el ejecutable dentro de su directorio original.

La primera ejecución válida dio 22/27. Cuatro fallos provenían del test: sus callbacks observaban el mismo `ControlObject` que originaba el cambio, cuya notificación propia se filtra; se corrigió la observación mediante `ControlProxy`. El quinto reveló un fallo real: después de expulsar una pista, el reader de un deck inactivo podía permanecer en `Unloading`. Se agregó la limpieza del reader descrita arriba, con `tryLock` y una nueva comprobación de que el deck siga vacío y sin carga; el test de caché posterior a la expulsión pasó.

Una repetición dio 26/27. El test restante pedía seek a `0.5`, que ya era el valor inicial del control: el filtro normal de Mixxx descartaba la solicitud sin despachar un seek. Se verificó con GDB y se corrigió el test para solicitar `0.6`, comprobar que difiere del valor anterior y contrastar posición del motor y control. No se cambió la semántica de seek para hacer pasar ese caso. La repetición final aprobó **27/27**. También pasaron **90/90** de regresión upstream con el motor final.

Se encontraron incompatibilidades de compilación en la inicialización de un tipo anidado con GCC y en `OpenParams::setChannelCount`, que requiere `mixxx::audio::ChannelCount::stereo()`. Se corrigieron las llamadas/tipos; no se quitaron protecciones de compilación.

El 11/11, un intento gráfico abortó por esquemas GTK/GSettings incompatibles heredados del entorno Snap de VS Code: faltaba la clave `antialiasing` del esquema `org.gnome.settings-daemon.plugins.xsettings`. El arranque posterior funcionó al quitar `GSETTINGS_SCHEMA_DIR`, `GTK_PATH`, `GTK_EXE_PREFIX` y `GTK_IM_MODULE_FILE`, y fijar `XDG_DATA_DIRS` al escritorio del sistema **solo para el proceso hijo**. No se cambiaron esquemas ni configuración global. El comando exacto comprobado está en [COMPILACION-NATIVA.md](COMPILACION-NATIVA.md). Persisten avisos de dispositivos ALSA/JACK y política de tiempo real; la conexión IPC no demuestra que el audio esté configurado o libre de cortes.

## Evidencia y preservación

Los tres MP3 se localizaron mediante consulta de solo lectura y se calcularon sus hashes; ver nombres/tamaños en la [guía de pruebas](ETAPA-3.2.md). No se cargaron ni reprodujeron automáticamente durante esa búsqueda. La biblioteca Copilot consultada el 31/10 no contenía esos tres archivos, por lo que hay que importarlos antes del escenario de playlist. La base experimental consultada no aportó artista separado para ellos.

Al reanudar el 11/11, la carpeta anterior ya no existía y el primer intento de arranque terminó con `ENOENT` antes de abrir la GUI. Se localizaron los mismos tres archivos en `/home/matias/Música/Planeta Cumbia/05 - 2000 Remix` y se verificó que sus hashes coinciden con los registrados el 31/10. El reporte `music-current-before.json` conserva esta comprobación. Los comandos de uso se actualizaron a la ruta actual; `music-discovery.json` conserva la búsqueda histórica.

La prueba de Electron del 11/11 usó su propia SQLite en `/tmp/dj-copilot-load-ui-gY6HKd`, sin importar archivos en la biblioteca habitual de Copilot. La UI examinó 48 MP3, importó 46 y reconoció dos duplicados, sin errores. Se armó la playlist de tres temas en el orden solicitado y se verificaron sus rutas y hashes. Electron de producción recibió 61 mensajes durante 15 segundos del Mixxx nuevo, con ambos decks vacíos; después recreó su adaptador y autenticó una sesión distinta sin permisos ni operación antigua. La automatización permaneció apagada y `loadAttempted:false`. Esta prueba inicial valida importación, UI, protocolo y recuperación; **por sí sola no valida una carga, transición, audio o DDJ-200 de etapa 3.2**. Las cargas posteriores se registran a continuación.

El primer intento de la prueba UI con `--load` no llegó a autorizar ni solicitar una carga: el origen cargado manualmente era otro tema de El Original, no el archivo **Te Hago El Amor - Extended Mix.mp3** requerido por el escenario. La espera de vínculo con la playlist terminó sin satisfacer el contexto; el reporte registró `loadAttempted:false`. Se conserva en `load-ui-wrong-source-report.json`/`.log`. Ese resultado no prueba un fallo de la transacción del motor, porque no se ejecutó.

**La repetición con el origen correcto aprobó la prueba A.** El usuario inició El Original manualmente en Deck 1. Desde la UI de producción, Copilot eligió Orgullosa de la playlist y autorizó/cargó Deck 2 vacío. Mixxx confirmó la ruta actual `/home/matias/Música/Planeta Cumbia/05 - 2000 Remix/Eh Guacho - Orgullosa 2k26 - Dj Luc14no Antileo Ft Dj Cossio.mp3`, SHA-256 `07ab7991f243b97269bd4c733dd9fb69eb6b5a8700f342c80f6dcdf3f6e220dd`, el ID de la operación y `LOADED`, `playing:false`, `prepared:false`. La UI mostró archivo cargado y preparación manual pendiente, sin `READY`.

Durante 60 mensajes en 15 segundos, El Original mantuvo identidad y reproducción; su posición avanzó de **122,435 a 137,366 s**. Mixxx informó para el origen 96 BPM y duración 227,109 s. Orgullosa permaneció pausada; su BPM era desconocido y su CUE observado era cero. Ese cero no fue un posicionamiento de CUE solicitado por Copilot: tempo y CUE automáticos siguieron bloqueados. La reconexión posterior recuperó ambos decks mediante una sesión nueva, sin permisos ni operación antigua y con automatización apagada.

Esta evidencia verifica una carga real por **React → Electron/backend → selección de playlist → IPC → Mixxx**, junto con la continuidad del estado del origen. La telemetría no acredita por sí sola ausencia de cortes audibles; el usuario confirmó por separado que El Original siguió sonando normalmente durante A. La matriz física completa sigue pendiente. No se ejecutó el script alternativo `test:native:load` de adaptador directo; el recorrido aprobado usó los botones de la aplicación de producción.

El primer intento de B se detuvo en la comprobación previa: Orgullosa reproducía en Deck 2, pero Deck 1 todavía conservaba El Original pausado. Se registró `status:not_run`, `LOAD_PRECONDITION` y `loadAttempted:false`; no se activó automatización ni se concedió permiso. Esto verifica que el preflight de UI no considera libre un destino pausado y ocupado. No es una carga fallida del motor ni una prueba B completada. Se solicitó la expulsión manual hasta que desaparecieran el título y la onda antes de repetir.

**B pasó después de la expulsión manual.** `native-playlist-ui-live.mjs` reutilizó la misma SQLite temporal y sesión persistente de biblioteca de A. El historial conservó la reproducción confirmada de El Original y agregó Orgullosa por telemetría real, sin edición artificial del historial. La UI recomendó 18 Kilates, activó automatización con alcance de solo carga y esperó 750 ms sin permiso: no cargó nada. Al autorizar Deck 1 vacío una sola vez, el motor automático eligió y cargó el siguiente tema sin pulsar **Cargar siguiente**.

Mixxx confirmó una nueva operación, la ruta `/home/matias/Música/Planeta Cumbia/05 - 2000 Remix/18 Kilates - Me Olvide De Ti - Dj Rodrigo Chain.mp3`, SHA-256 `91bf3853930a5893f41f8f7a5b1379fdd6adb13699ef6ca6ddaffa4968dcf1b4`, `LOADED`, `playing:false` y `prepared:false`. Deck 1 quedó pausado en posición cero. Durante 60 mensajes en 15 segundos, Orgullosa mantuvo identidad/reproducción y avanzó de **37,804 a 52,711 s**. No apareció otra carga, permiso reutilizado o recomendación repetida. La reconexión creó una sesión IPC nueva y conservó biblioteca/historial; la automatización quedó apagada, sin permisos ni operación anterior. El usuario confirmó continuidad audible de Orgullosa durante B y que 18 Kilates quedó pausado. La matriz completa de controles/concurrencia y estabilidad prolongada sigue pendiente.

**C parcial pasó contra el servidor real después de A y B.** Se registraron doce comprobaciones, distintas de los doce casos automatizados de transporte C++: el servidor rechazó una carga sobre Deck 1 ocupado (`DECK_BUSY`), bloqueó `prepare`/`tempo`/`cue` y respondió `UNKNOWN_COMMAND` a `play`, `stop`, `eq`, `crossfader`, `AutoDJ` y `system`. Cancelar después del commit conservó ambos archivos; repetir el ID de cancelación devolvió `DUPLICATE`. Al cerrar solo el socket del test se invalidaron identidades; la reconexión creó otra sesión sin permisos. Un heartbeat con la sesión antigua provocó desconexión y otra reconexión conservó ambos archivos cargados. No se concedió autorización ni se ejecutó ninguna acción audible.

Estos negativos no completan toda la matriz C con hardware: PLAY/carga manual simultáneos, gestos de DDJ-200 y estabilidad prolongada siguen en la guía física. Los casos de carreras, archivo corrupto/cambiado y otras intervenciones sí tienen pruebas de motor/contrato, sin presentarlas como ensayos humanos nuevos.

Evidencia local excluida de Git, bajo `artifacts/native-3.2/`:

- `node-tests.log`, `node-cases.log` (79 casos individuales del 31/10), `node-tests-current.log`, `node-cases-current.log` (85 casos del 11/11) y `native-contract-final.log` (8 + 4).
- `build-mixxx-reader-guard.log`: enlazado final de producción de `mixxx` y `mixxx-test`. `build-mixxx-seek-test-final.log`: última recompilación, solo del test.
- `mixxx-engine-final-tests.log` (27/27) y `mixxx-upstream-regression.log` (90/90, tres deshabilitados). Los intentos anteriores se conservaron con nombres distintos para no ocultar los fallos.
- `preparer-upstream-report.json`: nueve comprobaciones finales; parche SHA-256 `312fe115f38191aa181cbf438cfae534e36c1d5a3ac47e26ea66f4016489e369`, 19 archivos upstream y ocho del bundle. Los runners usados se conservaron junto al reporte.
- `stable-before.json` / `stable-after.json`: **ocho hashes sin cambios** en binario estable, configuración y seis archivos de mapeo, incluidos los dos de DDJ-200. `music-after.json`: **tres MP3 sin cambios** al finalizar las pruebas automáticas. No se midió el hash de la base SQLite estable.
- `stable-current-before.json` / `stable-current-after.json`: **ocho hashes sin cambios** durante la sesión gráfica/IPC/Electron del 11/11, incluidas las cargas A y B y las comprobaciones negativas IPC (`phase:after-both-ui-loads-and-negative-ipc`). `music-current-before.json` / `music-current-after.json`: **tres MP3 sin cambios** después de ambas cargas y las comprobaciones negativas.
- `mixxx-live-launch.log`: intento fallido por ruta musical anterior inexistente. `mixxx-live-launch-current.log`: fallo por esquemas GTK heredados. `mixxx-live-launch-clean-env.log`: arranque gráfico exitoso con entorno del proceso corregido.
- `real-connection-current.json`: cliente de producción autenticado al Mixxx real, build `copilot-2.5.6-empty-load-1`, dos decks vacíos y recientes, `loadByPath:true`, `tempo:false`, `cue:false`. Se validaron permisos de directorio `0700` y token `0600`. No constituye prueba de carga ni validación audible.
- `observe-ui-report.json`, `observe-ui.log` y `observe-ui.png`: prueba de Electron de producción conectada al nuevo Mixxx real, importación/playlist temporal, observación y recuperación; `audioVerified:false` y `ddj200Verified:false`.
- `load-ui-report.json`, `load-ui.log` y `load-ui.png`: **prueba A aprobada**, `loadAttempted:true`, archivo exacto cargado/pausado y estado del origen continuo; `audioVerified:false`, `ddj200Verified:false`. `load-ui-wrong-source-report.json`/`.log` preservan el intento inicial sin carga.
- `playlist-ui-occupied-report.json`/`.log`: primer intento B **no ejecutado** por destino ocupado; rechazo en preflight de UI, sin automatización, autorización ni carga. Las confirmaciones audibles de A y B proceden del usuario y no cambian los campos de los reportes automatizados, que no escuchan audio.
- `playlist-ui-report.json`, `playlist-ui.log` y `playlist-ui.png`: **prueba B aprobada**, automatización por playlist, segunda carga con identidad exacta, destino pausado, continuidad del origen y reconexión; `audioVerified:false`, `ddj200Verified:false`.
- `human-validation.json`: respuestas del usuario sobre continuidad audible de A y B y pausa del destino de B, limitadas a esas operaciones; sin certificación de todos los controles DDJ-200 ni sesión prolongada.
- `negative-ipc-report.json`, `negative-ipc.log` y runner local `negative-ipc-live.mjs`: doce comprobaciones de C parcial contra el servidor real, sin cargas autorizadas ni acciones audibles. Permanecen en artefactos excluidos de Git.

El proceso Mixxx anterior se dejó bajo control del usuario, quien confirmó su cierre antes del nuevo arranque. Se conservó el binario experimental anterior en `build-copilot/mixxx-stage-3.1`. No se instalaron dependencias globales ni se cambió el mapping DDJ-200.

Los comandos y dependencias utilizados están en [COMPILACION-NATIVA.md](COMPILACION-NATIVA.md). El registro siguiente describe exclusivamente las ejecuciones anteriores del 29/10; sus pendientes no reemplazan la confirmación física posterior del usuario.

## Registro histórico · etapa 3.1 (29/10/2026)

Fecha: **29 de octubre de 2026**. Repositorio Copilot en rama `main`, commit inicial `c64ab7a9b7a7976eddfc395e08bfc8b63623510f`, sin cambios locales al comenzar. No se hizo push ni merge durante esta etapa.

**Mixxx 2.5.6 completo compiló, enlazó y se ejecutó con el puente nativo. Copilot de producción se conectó al servidor real.** Se verificaron dos decks vacíos, continuidad durante 30 segundos, rechazo de escrituras y recuperación con sesión nueva. **Identidad con canciones, audio y DDJ-200 nativa siguen pendientes de prueba humana.** Carga automática, ajuste de BPM y CUE pertenecen a etapa 3.2 y permanecen bloqueados.

## Resultados y procedencia

| Comprobación                                                    | Resultado y alcance                                                                                              |
| --------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `npm test`                                                      | 55 casos aprobados en cinco archivos: 22 motor, 4 biblioteca, 6 MIDI v1, 14 MIDI v2/identidad y 9 cliente nativo |
| `npm run test:native` con wrapper local                         | 8 casos aprobados; servidor C++ y sockets Unix reales, **decks y archivos fixture**                              |
| `npm run build`                                                 | Producción React/Vite aprobada                                                                                   |
| `npm run test:desktop`                                          | Aprobado; Electron con sandbox, simulación, MIDI artificial y modo nativo sin puente                             |
| Compilación completa Mixxx                                      | Aprobada: target `mixxx`, 841 pasos del build final, incluido enlazado de `libmixxx-lib.a` y ejecutable gráfico  |
| Ejecutable completo con perfil propio                           | Iniciado; proceso real y recursos del checkout comprobados; audio no validado                                    |
| `npm run test:native:live -- /tmp/dj-native-0gKzVE 30`          | Aprobado contra **Mixxx real**, 120 mensajes/120 muestras en 30 s y Electron de producción                       |
| Identidad/estado de ambos decks                                 | Vacíos, sin reproducción, identidad desconocida; no se inventaron BPM ni títulos                                 |
| Autenticación, pérdida de socket y recuperación                 | Aprobadas contra Mixxx real; sesiones nuevas sin permisos anteriores                                             |
| Carga/prepare/tempo/CUE y comandos arbitrarios                  | Rechazados por servidor real; automático/preparar también bloqueados en UI y backend                             |
| Título, artista, ruta, BPM/duración con MP3 reales              | **No ejecutados; pendientes de cargas manuales**                                                                 |
| Cargas, reemplazos y expulsiones en Mixxx real                  | **No ejecutados**; contrato/señales revisados y casos artificiales aprobados                                     |
| Reproducción, latencia, estabilidad prolongada y DDJ-200 nativa | **No ejecutadas; pendientes de prueba física**                                                                   |
| MIDI v2, asociación y DDJ-200 de etapa 2                        | Confirmados físicamente por el usuario antes de esta etapa; no se repitió hardware                               |
| Binario/configuración/mapeos estables                           | SHA-256 de los 8 archivos registrados antes/después: **sin cambios**                                             |

`npm run format:check`, `git diff --check` y la comprobación de sintaxis de los nuevos scripts Bash/JavaScript/Python también pasaron. El resumen de Node de este entorno cuenta cinco archivos; contienen los 55 casos indicados.

## Entorno y compilación completa

Ubuntu **24.04.5 Noble amd64**, Git 2.43.0, Node 24.14.1, npm 11.11.0, g++ 13.3.0, Electron 44.9.3 y Mixxx instalado `2.5.6-1~noble`. Qt6 runtime 6.4.2, sesión gráfica y dispositivos ALSA disponibles en el host. La sandbox no expone los mismos dispositivos ni permite las pruebas de socket/GUI; se ejecutaron con autorización fuera de ella. No se desactivó el sandbox de Electron.

Faltaban CMake, Ninja, pkg-config y headers Qt/audio. La simulación de APT propuso 148 paquetes nuevos y cuatro actualizaciones GLib, sin eliminaciones. `sudo -n apt-get install ...` no pudo autenticarse y **no instaló nada**. Se continuó con 152 paquetes `.deb` descargados y extraídos en un prefijo local, sin `dpkg --install`, scripts de instalación ni cambios globales.

Dependencias persistentes: `/home/matias/src/dj-copilot-build-deps/root`. CMake 3.28.3, Ninja 1.11.1, pkg-config 1.8.1 y Qt6 de desarrollo 6.4.2 quedaron disponibles a través de `scripts/native-local-env.sh`. Los helpers de descarga/extracción se verificaron; una extracción nueva en `/tmp` encontró las herramientas y bibliotecas esperadas. Los detalles y comandos exactos están en [COMPILACION-NATIVA.md](COMPILACION-NATIVA.md).

El checkout oficial nuevo `/home/matias/src/mixxx-copilot-2.5.6` está exactamente en `3ebac449e7e5fe2a0186596657696e87ce8b0e56`, tag 2.5.6. `native-prepare.mjs` aplicó el parche existente. El diff contiene dos entradas CMake, un include y una llamada en PlayerManager, más los cuatro archivos nuevos de `src/copilot/`. No hubo cambios en el motor de audio.

Se configuró `RelWithDebInfo`, Qt6/QML y PortMidi habilitados, generador Ninja, cuatro trabajos y prefijo de instalación dentro del checkout. **No se ejecutó instalación**. El build final terminó con `Linking CXX executable mixxx`, salida 0. El binario de aproximadamente 540 MiB, con símbolos de depuración, está en:

```text
/home/matias/src/mixxx-copilot-2.5.6/build-copilot/mixxx
```

`ldd` no informó bibliotecas ausentes. El log de ejecución identifica `Mixxx 2.5.6 (git 2.5.6-modified (HEAD))`. Esto sustituye la evidencia limitada de etapa 3, que solo había compilado el observador a objeto: ahora se enlazaron interfaz, motor, controladores y puente juntos.

## Problemas encontrados y resolución

- **Dependencias sin permisos administrativos:** la contraseña de sudo no estaba disponible para ejecución automática. Se resolvió con descarga/extracción local; no hace falta completar la instalación administrativa para usar este build.
- **Cuatro headers FFmpeg ESM con HTTP 401:** la descarga sin privilegios no pudo obtener `libavformat-dev`, `libavcodec-dev`, `libavutil-dev` y `libswresample-dev` de `7:6.1.1-3ubuntu5+esm15`. Se extrajeron headers públicos `7:6.1.1-3ubuntu5`. Las bibliotecas runtime ESM instaladas se conservan y se referencian mediante enlaces locales; no se degradó FFmpeg.
- **Primer build falló en `openssl/opensslconf.h`:** faltaba la búsqueda de includes multiarch en el entorno extraído. Se agregaron `C_INCLUDE_PATH` y `CPLUS_INCLUDE_PATH` al wrapper del proceso hijo y se reconfiguró con `cmake --fresh`. El build completo siguiente pasó; no se cambiaron fuentes de audio ni protecciones.
- **Avisos del primer arranque:** ALSA no pudo abrir algunos dispositivos enumerados; JACK no estaba ejecutándose. GTK también consultó una ubicación de red inaccesible. No se alteraron servicios, dispositivos ni montajes. Los avisos iniciales de controles inexistentes ocurrieron al construir PlayerManager; luego ambos decks estuvieron disponibles en la telemetría. No impidieron el IPC, pero el audio sigue sin validar.
- **Perfil nuevo y diálogos iniciales:** la variante se abrió con un perfil vacío, que puede pedir carpeta musical/configuración de audio. Se solicitó al usuario confirmar la cabina. La conexión por IPC puede funcionar durante un diálogo modal; por eso el test no certifica por sí solo el arranque visual completo ni audio operativo.

## Pruebas automatizadas sin Mixxx real

Los 55 casos Node conservan el motor del simulador, biblioteca, importación sin modificar bytes, SQLite, M3U, SysEx, asociación manual y migración de historial. Los nueve casos nativos comprueban proveedor/build, rechazo de fixture en producción, validación de mensajes/sesiones/frescura, resolución de ruta/hash, descarte de resultados tardíos, timeout, cancelación e historial compartido MIDI/nativo. Se agregaron aserciones para la identificación explícita de Mixxx experimental.

`test:native` compila `native/bridge_server.cpp` con `native/tests/fixture.cpp`. Sus ocho casos verifican permisos/directorio/token/socket, autenticación, permiso de 10 s y vencimiento real, comprobación sin carga, ocupación, revisiones de ambos decks, rutas inexistentes/fuera de raíz/symlinks, cancelación, reconexión con sesión nueva, IDs duplicados y credencial incorrecta. Los archivos `.mp3` contienen texto de fixture; no se decodifican.

`test:desktop` ensaya simulación y MIDI con controles artificiales, biblioteca temporal y un MP3 sintético. Usa ventana/preload/IPC/backend de producción, pero `desktop-entry.mjs` sustituye el arranque ALSA por la VM del mapeo. No crea un puerto MIDI ni opera la DDJ-200. También prueba conexión nativa ausente y botones bloqueados. Sus capturas quedan en `artifacts/`.

## Conexión real Mixxx → Copilot

El lanzador abrió el binario completo con recursos del checkout y perfil `~/.local/share/dj-copilot/mixxx-2.5.6-prototype`. La raíz musical fue `artifacts/native-3.1/music`, vacía. Creó `/tmp/dj-native-0gKzVE` con permisos 0700, socket privado y token 0600. Ese directorio corresponde solo a esa ejecución; un relanzamiento crea otro.

`native-live-smoke.mjs` usó el **NativeAdapter de producción** y exigió `provider=mixxx-2.5.6`, build del observador, autenticación y ambos decks disponibles. Observó 120 estados en 30 segundos, sin pérdida ni caducidad durante ese intervalo. Solicitó comandos que el servidor debe rechazar: carga, prepare, tempo, CUE, play, stop, EQ, crossfader, AutoDJ y system. Todos fueron rechazados, sin ejecutar acciones.

Después cortó exclusivamente su socket cliente, comprobó estado desconectado/identidades desconocidas y reconectó con una sesión distinta, sin permisos anteriores. No cerró Mixxx ni manipuló su audio. Abrió `electron/main.mjs` con SQLite temporal y sandbox activo, seleccionó el modo nativo, verificó el proveedor real y los bloqueos de UI/backend, y pulsó Reiniciar puente para obtener otra sesión. No hubo errores JavaScript de página. Cerró su Electron de prueba al terminar.

La captura de Copilot muestra el banner **Mixxx experimental 2.5.6**, ambos decks sin canción y preparación deshabilitada. Se inspeccionó esa captura. **No se cargaron ni reprodujeron los tres MP3 del usuario.** La prueba de desconexión con decks vacíos no sustituye comprobar la invalidación de una identidad cargada real; eso queda en la guía física.

Evidencia local, excluida de Git porque puede incluir rutas/metadatos:

- `artifacts/native-3.1/diagnostic-before.json`, `dependencies-simulation.log`, `dependencies-manifest.json` (152 paquetes, versiones y SHA-256).
- `configure.log`, `build.log` y logs del primer intento fallido.
- `linked-libraries.log`, `launch.log`.
- [Reporte de conexión real](../artifacts/native-3.1/live-report.json).
- [Copilot conectado a Mixxx real](../artifacts/native-3.1/mixxx-real-electron.png).
- `stable-before.json`, `stable-after.json`: comparación de binario estable, `mixxx.cfg` y seis mapeos, incluidos Pioneer DDJ-200.

## Pendiente de intervención humana

Seguir [DDJ200-NATIVO.md](DDJ200-NATIVO.md) con **El Original — Te Hago el Amor**, **Eh Guacho — Orgullosa** y **18 Kilates — Me Olvidé de Ti**. Falta confirmar título/artista/ruta exacta, valores de BPM/duración, reemplazos/expulsión, reproducción, controles físicos, estabilidad prolongada y recuperación tras cerrar/reabrir Mixxx. No se asume que los MP3 estén disponibles en desarrollo.

La variante permanece experimental. Para volver al estable, cerrar la variante cuando sea seguro y abrir `/usr/bin/mixxx` desde el entorno habitual, sin wrapper ni perfil/variables experimentales. Copilot puede volver a MIDI v2. No hay modificaciones de MP3, faders, EQ, crossfader o AutoDJ que deshacer. No se habilita etapa 3.2 por aprobar transporte: requiere su implementación y validación específica posterior.
