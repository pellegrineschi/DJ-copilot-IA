# Puente nativo · etapa 3.2A

**La etapa 3.1 está validada por el usuario.** Además de la compilación completa de Mixxx 2.5.6 y la prueba técnica de transporte, confirmó físicamente conexión nativa, reconocimiento en ambos decks, cambios de canción, DDJ-200 y recuperación. Esa evidencia se conserva junto con MIDI v2, asociación manual y simulador.

**La nueva carga 3.2A está implementada detrás de `DJ_COPILOT_ENABLE_EMPTY_LOAD=1`.** Solo admite un destino vacío, detenido y autorizado explícitamente para una carga durante 10 s, mientras el otro deck reproduce. Verifica el MP3 por SHA-256, conserva sus bytes en una copia privada sellada y usa una transacción nueva dentro del motor. La confirmación es **`LOADED`**, con `prepared:false`: BPM y CUE siguen siendo manuales. No existe `READY` ni preparación completa nativa, carga sobre un deck ocupado, PLAY/STOP o mezcla automáticos.

**La variante completa está compilada y pasaron las cargas reales A y B desde Electron.** A seleccionó Orgullosa de la playlist y la cargó en Deck 2 vacío mediante IPC. Después de la transición manual a Orgullosa y expulsión de El Original, B conservó la misma sesión de biblioteca/historial, activó la automatización y cargó 18 Kilates en Deck 1 tras un permiso nuevo, sin pulsar **Cargar siguiente**. Antes de autorizar, la automatización esperó sin cargar. Mixxx confirmó IDs, rutas y hashes exactos, con ambos destinos pausados y `prepared:false` en sus respectivas operaciones.

Se observaron 15 segundos por carga: El Original avanzó de 122,435 a 137,366 s en A y Orgullosa de 37,804 a 52,711 s en B, manteniendo reproducción e identidad. No hubo una carga repetida ni reutilización del permiso. Las reconexiones crearon nuevas sesiones IPC sin permisos ni operaciones antiguas y apagaron la automatización. Esto comprueba el recorrido React → backend/playlist → IPC → Mixxx. El usuario confirmó por separado continuidad audible en A y B, y que 18 Kilates quedó pausado. También pasaron comprobaciones negativas contra el servidor IPC real. La matriz completa de controles/concurrencia y estabilidad física prolongada de DDJ-200 sigue pendiente.

También pasaron 27 pruebas específicas del motor, 90 de regresión upstream, 85 casos Node, 12 de transporte IPC C++, 9 comprobaciones del preparador sobre upstream real, la compilación web y el smoke de escritorio. La primera prueba de Electron verificó importación/playlist temporal, 61 mensajes durante 15 segundos y reconexión con ambos decks vacíos; la prueba posterior sí solicitó una carga real. El registro de ejecución y fallos resueltos está en [VALIDACION.md](VALIDACION.md). Las pruebas del motor procesan audio en memoria y los fixtures no equivalen a una sesión física.

## A. Investigación y decisión

Base revisada: tag `2.5.6`, commit `3ebac449e7e5fe2a0186596657696e87ce8b0e56` del repositorio oficial. No se presupone compatibilidad con otro commit.

| Alternativa                               | Evidencia y decisión                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Controller scripting 2.5.6                | La interfaz legacy no ofrece ruta/título ni una carga transaccional por ruta. Se preserva MIDI v2 como alternativa manual. [Investigación anterior](MIXXX.md).                                                                                                                                                                                                                                                                                                                                                     |
| Scripting posterior                       | Las declaraciones de `main` revisadas incorporan `getPlayer` y metadatos. No demuestran una transacción de carga por ruta con cancelación en el motor; no justifican actualizar la instalación estable. [Declaraciones oficiales](https://github.com/mixxxdj/mixxx/blob/main/res/controllers/engine-api.d.ts).                                                                                                                                                                                                     |
| `PlayerManager::slotLoadLocationToPlayer` | Existe una ruta C++ de carga mediante Library. Es asíncrona y no lleva un ID/generación de operación hasta el motor; hay además lógica de clonación por doble carga. [PlayerManager](https://github.com/mixxxdj/mixxx/blob/3ebac449e7e5fe2a0186596657696e87ce8b0e56/src/mixer/playermanager.cpp).                                                                                                                                                                                                                  |
| `BaseTrackPlayerImpl::slotLoadTrack`      | Cambia el candidato antes de terminar la decodificación. `getLoadedTrack()` por sí solo no prueba éxito. La ruta de éxito puede restablecer EQ, ganancia y pitch/tempo según preferencias. [BaseTrackPlayer](https://github.com/mixxxdj/mixxx/blob/3ebac449e7e5fe2a0186596657696e87ce8b0e56/src/mixer/basetrackplayer.cpp).                                                                                                                                                                                        |
| Carga interna de audio                    | El worker notifica carga, cierra la fuente anterior y abre la siguiente. `EngineBuffer::slotTrackLoading()` escribe `play` desde el worker. Comprobar pausa en el hilo de UI y luego llamar a cargar deja una carrera con PLAY del usuario. [Worker](https://github.com/mixxxdj/mixxx/blob/3ebac449e7e5fe2a0186596657696e87ce8b0e56/src/engine/cachingreader/cachingreaderworker.cpp), [EngineBuffer](https://github.com/mixxxdj/mixxx/blob/3ebac449e7e5fe2a0186596657696e87ce8b0e56/src/engine/enginebuffer.cpp). |
| Cargas superpuestas                       | El código advierte inconsistencias entre la pista cargada y etiquetas cuando se solicita otra carga durante la anterior. [CachingReader](https://github.com/mixxxdj/mixxx/blob/3ebac449e7e5fe2a0186596657696e87ce8b0e56/src/engine/cachingreader/cachingreader.cpp).                                                                                                                                                                                                                                               |
| Parche dentro de Mixxx                    | Elegido primero para observación y ahora para una transacción separada de carga en un deck vacío. Requiere un parche del motor y compilar una variante aislada; no se encontró una extensión oficial suficiente en las interfaces investigadas.                                                                                                                                                                                                                                                                    |

Enviar `bPlay=false` no resuelve la seguridad: puede detener un deck que empezó a reproducirse después de la comprobación. Cancelar desde Node después de llamar a cargar tampoco revierte el cierre de la fuente anterior. La implementación 3.2A usa una ruta nueva con candidato verificado y commit condicional; no habilita estas funciones normales de carga a través de IPC.

## Implementación y límite de esta entrega

```mermaid
flowchart LR
  UI[Cabina React] --> App[Backend y playlist por UUID]
  App --> Adapter[NativeAdapter]
  Adapter <-->|Unix socket privado| Server[CopilotBridgeServer]
  Server --> View[MixxxView · identidad y contexto]
  View --> Worker[Worker · copia sellada y decoder]
  Worker --> Commit[Motor · commit en destino vacío]
  Commit --> Confirm[LOADED · BPM y CUE manuales]
```

- `native/bridge_server.*`: autenticación, sesiones, revisiones, permisos separados de comprobación/carga, rutas bajo una raíz musical, progreso y respuestas asociadas al ID vigente. Un fixture nunca anuncia la transacción de carga.
- `native/mixxx/copilot_bridge.*`: observación de `BaseTrackPlayer` y controles; contexto real de ambos decks y autorización de un uso. Solo registra el cargador cuando la variable de entorno vale exactamente `1`.
- `native/mixxx/copilot_candidate.*`: abre un MP3 regular canónico de hasta **64 MiB**, lo copia leyendo en un worker, comprueba hash y estabilidad del original y aplica sellos que impiden escribir, crecer o truncar la copia. El decoder y lector de etiquetas usan esa copia; la pista temporal conserva la ruta original. No se modifican los MP3 ni se agrega esa pista temporal a la biblioteca de Mixxx.
- `native/mixxx/copilot_operation.h`: ID, plazo monotónico, cancelación y generación de intervención. Los cambios relevantes de controles invalidan el permiso y compiten con el punto de commit. Cancelar después del commit no hace rollback ni detiene un deck.
- `native/mixxx/mixxx-2.5.6-copilot.patch`: cambios sobre fuentes oficiales de controles, lector, motor, player y decoder, además de CMake e inicio del puente. La carga experimental evita la ruta habitual de resets de EQ/ganancia/pitch y clonación. El resto de las cargas sigue su ruta normal.
- `adapters/native/`: negocia capacidad y versión exactas, valida estados/progreso y exige confirmación de operación, deck, ruta, hash y pausa. El backend selecciona archivos por UUID de biblioteca; el renderer no manda rutas arbitrarias ni recibe el token.
- UI: distingue **Autorizar comprobación** de **Autorizar una carga**, ofrece **Cargar siguiente**, cancelación y **Carga automática de playlist** con alcance de solo carga. Muestra **Archivo cargado · preparación manual pendiente**; no muestra un tema nativo como preparado.

### Identidad observada y bytes cargados

La identidad de una carga manual se confirma tras `newTrackLoaded`, si coincide el objeto de pista actual, `track_loaded` está activo y no hay otra carga en curso. Ante cargas superpuestas se retiene identidad desconocida hasta expulsar y cargar sin solapamiento. El observador se enlaza antes de la primera carga; si no vio el éxito de una pista, no deduce identidad a partir de título o duración.

Node relaciona una ruta nativa con la biblioteca únicamente por ruta exacta y SHA-256 vigente. Una pista no importada puede mostrar título/artista/ruta, sin UUID ni historial automático. Para elegir una canción de playlist en modo nativo también se exige que el origen reproduciendo tenga identidad confirmada y vínculo con la biblioteca. El historial se registra por reproducción confirmada, no por completar una carga.

En una carga manual observada, volver a calcular el hash de la ruta no prueba los bytes que abrió antes el decoder. La transacción 3.2A sí verifica los bytes retenidos y decodifica esa copia sellada. Rechaza modificaciones detectadas del original durante preparación/antes del commit. El archivo original permanece intacto y disponible para el usuario.

### Condiciones de carga

Deben existir exactamente un origen cargado y reproduciendo y un destino **realmente vacío**, sin carga ni reproducción pendiente. Estar pausado, haber sido cargado antes por Copilot o quitar una reserva no permite reemplazar una canción. Para otro ciclo el DJ expulsa manualmente el tema anterior y concede una autorización nueva.

Se exige SYNC desactivado en ambos decks, Auto DJ apagado y ausencia de control por vinilo o passthrough. El motor rechaza además actividad pendiente de jog/scratch, controles temporales de rate y solicitudes de sincronización en el destino. Se capturan revisiones, identidad del origen y generación de intervención. Los cambios relevantes de PLAY, CUE, seek, tempo, SYNC y otras acciones vigiladas invalidan la transacción; no se interceptan para ignorar la orden del DJ. El avance normal del origen no consume el permiso.

El worker prepara y decodifica el candidato antes de instalarlo. El commit revisa otra vez contexto, caducidad, cancelación, generación y destino vacío. La publicación inicializa el estado interno de la pista sin enviar STOP ni resetear los controles de mezcla mediante la ruta de carga normal. Una intervención posterior al commit prevalece y puede impedir la confirmación `LOADED`; no se expulsa el archivo ni se intenta deshacer la acción del DJ.

Estas son restricciones implementadas, no una certificación de ausencia de glitches. La variante modificada requiere pruebas específicas de motor, audio y controladora antes de uso en una actuación.

## Protocolo y permisos locales

Linux, socket de archivos `bridge.sock`, sin TCP ni puerto público. Directorio canónico del usuario `0700`, socket sin permisos de grupo/otros, token aleatorio de 256 bits en archivo `0600`, creación exclusiva sin seguir symlinks y comprobación de UID con `SO_PEERCRED`. Un solo cliente autenticado, sesión nueva por conexión. No protege frente a root o un proceso malicioso del mismo usuario con acceso al token; la cadena de build local debe ser confiable.

Se conserva NDJSON, protocolo `1`, máximo 64 KiB por mensaje, límites de buffer y solicitudes. El proveedor real es `mixxx-2.5.6`. La negociación distingue:

| Build                                                           | Capacidades aceptadas                                                                     |
| --------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `copilot-2.5.6-observer-1`                                      | Identidad/estado y comprobación; ninguna carga                                            |
| `copilot-2.5.6-empty-load-1` + `transaction=empty-deck-load-v1` | Carga de un uso en vacío, `loadByPath:true`, `preflight:true`, `tempo:false`, `cue:false` |
| `fixture-only`                                                  | Rechazado en producción; nunca habilita carga ni al permitirlo en tests                   |

La variable de entorno no transforma un binario viejo en uno compatible. El build nuevo solo se anuncia al registrar su cargador. El cliente comprueba proveedor, build y transacción antes de exponer la capacidad.

Cada petición lleva `id` único, `session`, `command`, `payload`. La respuesta `reply` incluye `ok`, `code`, `message`, `value`. IDs repetidos se rechazan; el registro admite 4096 operaciones por sesión, excluyendo pings. Se publica estado cada 250 ms con secuencia y fecha. El cliente rechaza estados antiguos, futuros, regresivos o de otra sesión; tras 2 s sin estado se desconecta. Autenticación/primer estado y peticiones ordinarias tienen 2,5 s de timeout; una carga tiene 30 s de espera del cliente. **El permiso del motor sigue venciendo a los 10 s desde la autorización**, incluso durante preparación. Los pings no lo renuevan.

| Comando                   | Resultado                                                                                                                                                                                |
| ------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ping`                    | `PONG`; no concede ni extiende permisos                                                                                                                                                  |
| `authorize`               | Permiso de comprobación por 10 s, con revisiones vigentes y destino detenido; un destino ocupado requiere `replace:true` solo para comprobar                                             |
| `inspect`                 | Consume permiso de comprobación; valida ruta MP3 dentro de la raíz musical y contexto. `PREFLIGHT_ONLY`, siempre `loaded:false`, `prepared:false`; no decodifica ni autoriza carga       |
| `authorizeLoad`           | Solo build/capacidad de carga: destino vacío y origen reproduciendo, revisiones y contexto del motor. Devuelve `AUTHORIZED_LOAD`, permiso por 10 s de un uso                             |
| `load`                    | Consume el permiso incluso si falla. Exige `deckId`, `revisions`, `path` canónico y `hash` SHA-256. Progreso `PREPARING`/`LOADING`; éxito terminal `LOADED` con identidad exacta y pausa |
| `cancel`, `reserve`       | Revocan ambos permisos y cancelan transacciones pendientes. No hacen STOP, expulsión ni rollback de un commit ya realizado                                                               |
| `prepare`, `tempo`, `cue` | Bloqueados. En el build observador también se bloquea `load`                                                                                                                             |
| Cualquier otro            | Rechazado; no hay shell, PLAY, STOP, Auto DJ, EQ, efectos o faders por IPC                                                                                                               |

El estado incluye `loadAuthorizedDeck` (`0`, `1` o `2`) y `loadAuthorizedUntil`. El cliente rechaza progreso de sesión incorrecta o regresivo, y solo acepta progreso para el ID de carga pendiente. `LOADED` debe repetir exactamente ID, deck, ruta y hash, junto con `loaded:true`, `prepared:false`, `playing:false`, `state:LOADED` y `manualSteps:[tempo,cue]`. Los errores incluyen `DECK_BUSY`, `STATE_CHANGED`, `CANCELLED`, `FILE_NOT_FOUND`, `FILE_CHANGED`, `TIMEOUT` y `ERROR`.

Cambiar estado/revisión, cancelar, cambiar de modo o playlist, desconectar o vencer el permiso lo revoca. Al cancelar una solicitud pendiente, Node cierra su conexión. No hay replay, reintento de carga ni reconexión automáticos: **Reconectar** crea una sesión nueva y exige otra autorización. Un ACK tardío no restaura operaciones ni identidad.

## Preparar y compilar una variante aislada

El código oficial está fijado en `3ebac449e7e5fe2a0186596657696e87ce8b0e56`, tag `2.5.6`, en `~/src/mixxx-copilot-2.5.6`. La compilación completa 3.1 se hizo en Ubuntu 24.04.5, CMake 3.28.3, g++ 13.3, Qt6 6.4.2, QML y PortMidi. Las dependencias se descargaron y extrajeron bajo `~/src/dj-copilot-build-deps/root`, sin instalar paquetes globales. La receta exacta y el resultado de recompilar 3.2 están en [COMPILACION-NATIVA.md](COMPILACION-NATIVA.md).

Desde el proyecto, el preparador se invoca así:

```bash
node scripts/native-prepare.mjs "$HOME/src/mixxx-copilot-2.5.6"
```

Antes de escribir verifica HEAD exacto, índice sin cambios preparados, diff y archivos nuevos. Solo admite tres estados completos: upstream limpio, parche 3.1 exacto o nuevo parche idéntico. Rechaza mezclas, modificaciones locales ajenas y enlaces simbólicos. Reconstruye los archivos esperados en un directorio temporal y ejecuta allí `git apply --check` y `git apply`; valida los cuatro archivos 3.1 por hashes constantes. Copia el bundle actual de ocho archivos a `src/copilot`, incluido `mixxx_copilot_test.cpp`.

Antes de modificar conserva originales y manifiesto de hashes en `/tmp/mixxx-copilot-backup-*`, ruta que imprime. Usa reemplazos atómicos por archivo y recuperación condicionada ante fallo; no pisa una edición concurrente detectada. Una repetición idéntica no escribe archivos. Los directorios ignorados de build/perfil se conservan. No usa `git reset`, `git clean`, instalación del sistema ni borrado de perfiles. Si rechaza un árbol editado, revisá el diff y conservá esos cambios; no borres archivos para forzar la actualización.

El preparador no compila ni prueba el motor. En esta máquina ya se enlazaron `mixxx` y `mixxx-test` con el parche final; pasaron sus pruebas de motor y regresión. Para reproducir la entrega en otro checkout, verificá ese mismo build completo antes de habilitar carga. No reemplaces `/usr/bin/mixxx` ni ejecutes `cmake --install`.

## Ejecución y uso de 3.2A

Cerrá Mixxx habitual manualmente cuando sea seguro. El comando siguiente solicita la transacción experimental **solo en un binario 3.2A ya compilado**; la raíz musical debe reemplazarse por una carpeta existente:

```bash
DJ_COPILOT_ENABLE_EMPTY_LOAD=1 \
bash scripts/native-local-env.sh "$HOME/src/dj-copilot-build-deps/root" \
  node scripts/native-launch.mjs "$HOME/src/mixxx-copilot-2.5.6/build-copilot/mixxx" \
  "/ruta/a/tus/MP3" "$HOME/src/mixxx-copilot-2.5.6/res"
```

Para observación, omití `DJ_COPILOT_ENABLE_EMPTY_LOAD=1`. El lanzador rechaza otro Mixxx detectado sin detenerlo, usa los recursos del checkout, perfil independiente `~/.local/share/dj-copilot/mixxx-2.5.6-prototype` y un directorio IPC nuevo. No copia el perfil, biblioteca ni mapeo Pioneer de la instalación estable. La configuración de audio/controladora se realiza manualmente en el perfil experimental.

Después de `npm run build`, ejecutá en otra terminal **el comando exacto impreso por el lanzador**, con su directorio vigente:

```bash
DJ_COPILOT_NATIVE_DIR=/tmp/dj-native-XXXXXX npm start
```

Elegí **Conexión → Mixxx nativo · prototipo**. Verificá **Mixxx experimental 2.5.6** y la indicación de carga autorizada. Si solo aparece observación, el servidor no negoció la transacción; no se fuerza desde la UI. Nunca cambies permisos a `777`, publiques tokens ni abras un puerto de red.

1. Importá los MP3 reales en Copilot y ordená la playlist. Cargá manualmente el primer tema en Mixxx y reproducilo por decisión propia. El origen debe tener identidad confirmada y UUID de biblioteca.
2. Dejá el otro deck vacío mediante expulsión manual si hace falta. Desactivá SYNC en ambos decks, Auto DJ, vinilo y passthrough. No uses filas DEMO.
3. Pulsá **Autorizar una carga en Deck N** y, dentro de 10 s, **Cargar siguiente**. Alternativamente, **Carga automática de playlist** ejecuta esa misma acción parcial cuando hay permiso y contexto válidos; no autoriza por sí sola.
4. Comprobá ruta/título/artista del resultado **Archivo cargado · preparación manual pendiente**. Revisá y ajustá vos el BPM y CUE. Reproducción y mezcla siguen siendo manuales.
5. Después de tu transición, expulsá manualmente el tema anterior y concedé otro permiso para la siguiente carga. No se reemplaza automáticamente un deck pausado ni ocupado.

La guía de los tres temas y DDJ-200 de esta entrega está en [ETAPA-3.2.md](ETAPA-3.2.md). La prueba física de 3.2A es independiente de la 3.1 ya confirmada; requiere comprobar audio, controles y cancelaciones con el motor nuevo.

## Pruebas y evidencia

```bash
npm test
npm run build
npm run test:desktop
npm run test:native
```

`npm test` incluye contratos de carga con servidor simulado, playlist/backend, helpers sin conexión real y preparador en repositorios temporales. El smoke de escritorio usa MP3 sintético y controles simulados. `test:native` compila el servidor C++ y prueba un socket real con estados artificiales, sin abrir Mixxx, ALSA ni audio. Para headers locales, usá el wrapper o `DJ_COPILOT_QT_HEADERS` según [PRUEBAS.md](PRUEBAS.md). Un CMake independiente en `native/` compila fixtures; **no compila Mixxx**.

El script técnico de carga usa el adaptador de producción y **sí solicita una carga real**. Solo se ejecuta en una sesión preparada: cerrá Copilot temporalmente para liberar el único cliente IPC, dejá exactamente un origen reproduciendo manualmente y el otro deck vacío. No lo ejecutes durante una actuación:

```bash
npm run test:native:load -- /tmp/dj-native-XXXXXX /ruta/al/MP3.mp3 15
```

Comprueba proveedor/build, calcula el hash actual, autoriza y carga el destino vacío, exige `LOADED` con ruta/hash y pausa, verifica rechazo de otra carga sobre ese destino ocupado y cancela después del commit sin detenerlo. Observa que el origen conserve identidad/reproducción y avance de posición durante el intervalo. Al terminar solo cancela/cierra su cliente; no expulsa, reproduce, mezcla ni cierra Mixxx. Guarda `artifacts/native-3.2/load-live-report.json`. La prueba informa explícitamente que **no valida audio ni DDJ-200**, y no prueba BPM/CUE automáticos porque siguen bloqueados.

Los resultados aprobados, fallidos y no ejecutados se registran con su procedencia en [VALIDACION.md](VALIDACION.md). La carga de un fixture, la compilación de archivos C++ aislados y el build web no se presentan como compilación completa o validación física de Mixxx.

Para comprobar Electron de producción con el nuevo Mixxx, `scripts/native-load-ui-live.mjs` abre una instancia de prueba con sandbox y SQLite temporal. Su modo predeterminado importa música, crea la playlist de tres temas, observa la conexión y reconecta sin autorizar ni cargar. La opción explícita `--load` solicita una sola carga mediante los botones de Copilot y exige El Original ya reproduciendo en Deck 1 por acción del DJ y Deck 2 vacío. Las instrucciones y resultados de ambos recorridos están en [PRUEBAS.md](PRUEBAS.md); la importación/playlist temporal no modifica la biblioteca habitual de Copilot.

## Volver a la instalación estable

Apagá la automatización o cancelá desde Copilot. Cancelar no detiene un tema ni expulsa una canción ya instalada. Cerrá manualmente la variante cuando sea seguro y abrí Mixxx desde su lanzador habitual o `/usr/bin/mixxx`, sin `--settings-path` ni variables `DJ_COPILOT_NATIVE_DIR`, `DJ_COPILOT_MUSIC_ROOT` o `DJ_COPILOT_ENABLE_EMPTY_LOAD`. Su perfil y binario originales permanecen intactos.

Abrí Copilot normalmente y elegí simulación o MIDI v2; si cambió el puerto virtual, reactivá su preset según [MIXXX.md](MIXXX.md). No se requiere revertir MP3, base de Mixxx o mapeo Pioneer. Conservá checkout, perfil experimental, logs y respaldos para diagnóstico. No se eliminan automáticamente perfiles ni sockets de otras sesiones.
