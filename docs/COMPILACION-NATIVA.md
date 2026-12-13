# Mixxx experimental en Ubuntu · etapas 3.1 y 3.2

Esta guía usa el checkout oficial `3ebac449e7e5fe2a0186596657696e87ce8b0e56` de Mixxx 2.5.6. Etapa 3.1 compiló y ejecutó el observador completo; el usuario confirmó después títulos, cambios, recuperación y DDJ-200. Etapa 3.2 incorpora una ruta experimental de carga sobre deck vacío, con BPM/CUE bloqueados. Consultá el estado real de su build y pruebas en [VALIDACION.md](VALIDACION.md). La compilación no instala Mixxx sobre `/usr/bin/mixxx`.

## Entorno y dependencias

Diagnóstico del 29 de octubre de 2026: Ubuntu 24.04.5 amd64, Git 2.43.0, Node 24.14.1, npm 11.11.0 y g++ 13.3.0. Mixxx estable `2.5.6-1~noble`, Qt6 runtime 6.4.2, bibliotecas ALSA/PortAudio/PortMidi y secuenciador ALSA disponibles fuera de la sandbox. Había sesión gráfica X11/Wayland y no había un proceso Mixxx abierto durante el diagnóstico. Faltaban CMake, Ninja, pkg-config y los headers de Qt/audio.

La receta exacta está en `scripts/native-deps-ubuntu.sh`. Agrupa:

- CMake, Ninja y pkg-config: configuración, compilación y localización de bibliotecas.
- Qt6 Base, Declarative/QML, Core5Compat, SVG, ShaderTools y QtKeychain: interfaz, scripting y servidor Unix local.
- PortAudio, JACK2, PortMidi, HIDAPI/USB/UDev: audio y controladores. JACK2 se elige expresamente para conservar la familia instalada.
- MP3/FFmpeg, libsndfile, Ogg/Vorbis/Opus/FLAC/WavPack, FFTW, SoundTouch y RubberBand: decodificación y procesamiento de Mixxx.
- Protobuf, SQLite, TagLib, OpenSSL, GSL, GLib/UPower y LV2: datos, metadatos y componentes del build completo.
- GTest/GMock y Benchmark: dependencias de las pruebas upstream.

`qt6-5compat-dev` es el nombre correcto de Core5Compat en Noble. La simulación APT propuso **148 paquetes nuevos, 4 actualizaciones de GLib y ninguna eliminación**. `sudo -n apt-get ...` no instaló nada: requirió contraseña local.

### Instalación de sistema opcional

Estos comandos requieren decisión del usuario y, para instalar, su contraseña en la terminal. No enviar contraseñas al chat. No fueron necesarios para la vía local usada aquí.

```bash
cd "/opt/lampp/htdocs/DJ copilot IA"
bash scripts/native-deps-ubuntu.sh --simulate
bash scripts/native-deps-ubuntu.sh --install
```

La receta usa `--no-remove`, no instala el paquete Mixxx y no ejecuta `autoremove`, actualizaciones generales o cambios de repositorios. Si APT no puede descargar los headers FFmpeg de Ubuntu Pro, resolver las credenciales de APT con el administrador o usar la vía local siguiente; no degradar las bibliotecas del sistema.

### Dependencias locales sin sudo

Se descargaron **152 paquetes** y se extrajeron sin ejecutar scripts de instalación ni cambiar la base de paquetes. La ubicación persistente utilizada es `/home/matias/src/dj-copilot-build-deps/root`. Las bibliotecas de runtime ya instaladas se referencian mediante enlaces dentro de ese directorio. Este entorno depende de este Ubuntu; no es un SDK portable ni debe copiarse como instalador a otra máquina.

Cuatro descargas ESM (`libavformat-dev`, `libavcodec-dev`, `libavutil-dev`, `libswresample-dev`) respondieron `401 Unauthorized` en la descarga sin privilegios. Se usaron los headers públicos Ubuntu `7:6.1.1-3ubuntu5` de la misma serie FFmpeg 6.1.1. **Las bibliotecas runtime del sistema `7:6.1.1-3ubuntu5+esm15` se conservaron**; no se instaló ni degradó FFmpeg.

Los helpers reproducen la descarga y extracción realizadas. Ejecutar en un destino nuevo; la extracción rechaza destinos existentes para no sobrescribir archivos ni seguir enlaces previos:

```bash
python3 scripts/native-download-deps.py "$HOME/src/dj-copilot-build-deps" --public-ffmpeg-headers
python3 scripts/native-extract-deps.py "$HOME/src/dj-copilot-build-deps/packages" "$HOME/src/dj-copilot-build-deps/root"
bash scripts/native-local-env.sh "$HOME/src/dj-copilot-build-deps/root" cmake --version
bash scripts/native-local-env.sh "$HOME/src/dj-copilot-build-deps/root" pkg-config --modversion Qt6Core Qt6Network libavcodec
```

**En esta máquina ya existen los paquetes y `root`: no repetir la extracción.** La descarga guarda plan y log; la extracción guarda nombres y SHA-256 de los paquetes. Se comprobó la extracción reproducible en un directorio temporal nuevo: CMake 3.28.3, Qt6 Core/Network 6.4.2 y libavcodec 60.31.102 disponibles.

Este entorno local depende de los runtimes de esta máquina y de su ruta absoluta: conservá la carpeta mientras uses el ejecutable. No es un SDK portátil. El manifiesto de los 152 paquetes usados, con versiones y SHA-256, está en `artifacts/native-3.1/dependencies-manifest.json`.

El wrapper modifica PATH, rutas de bibliotecas, pkg-config e includes **solo para el comando hijo**. Los includes multiarch son necesarios para `openssl/opensslconf.h`; no se modifica `/usr/include`, el shell del usuario ni la configuración global.

## Checkout y compilación original de etapa 3.1

El checkout ya preparado está en `/home/matias/src/mixxx-copilot-2.5.6`. Se ejecutó:

```bash
git clone --branch 2.5.6 --depth 1 https://github.com/mixxxdj/mixxx.git "$HOME/src/mixxx-copilot-2.5.6"
git -C "$HOME/src/mixxx-copilot-2.5.6" rev-parse HEAD
node scripts/native-prepare.mjs "$HOME/src/mixxx-copilot-2.5.6"
git -C "$HOME/src/mixxx-copilot-2.5.6" diff --check
git -C "$HOME/src/mixxx-copilot-2.5.6" diff -- CMakeLists.txt src/mixer/playermanager.cpp
```

Estos comandos registran la preparación original de etapa 3.1. No repitas clone sobre el checkout existente. El preparador actual aplica etapa 3.2 y tiene validación de actualización, descrita a continuación. El parche original de observación solo agregaba cuatro archivos, dos entradas CMake y el arranque desde PlayerManager; etapa 3.2 sí modifica la ruta de carga del motor.

Configuración y build utilizados desde el proyecto Copilot:

```bash
bash scripts/native-local-env.sh "$HOME/src/dj-copilot-build-deps/root" \
  cmake --fresh -S "$HOME/src/mixxx-copilot-2.5.6" \
  -B "$HOME/src/mixxx-copilot-2.5.6/build-copilot" -G Ninja \
  -DCMAKE_BUILD_TYPE=RelWithDebInfo -DQT6=ON \
  -DCMAKE_INSTALL_PREFIX="$HOME/src/mixxx-copilot-2.5.6/install-copilot"
bash scripts/native-local-env.sh "$HOME/src/dj-copilot-build-deps/root" \
  cmake --build "$HOME/src/mixxx-copilot-2.5.6/build-copilot" --target mixxx --parallel 4
```

El target `mixxx` incluye aplicación gráfica, motor, controladores, bibliotecas, observador y servidor IPC. No es el ejecutable fixture. QML y PortMidi quedan habilitados. No se cambian flags de seguridad para forzar éxito. CMake descarga libdjinterop 0.24.3 y libkeyfinder 2.2.8 con los SHA-256 fijados por upstream; sus instalaciones quedan dentro del build, no en `/usr`.

El primer intento falló por `openssl/opensslconf.h` al no estar en la búsqueda multiarch del compilador. Se corrigió el wrapper y se reconfiguró con `cmake --fresh` usando los mismos argumentos anteriores. Esto regeneró las comprobaciones y archivos derivados de CMake; no se parchearon fuentes de audio. Logs de los intentos en `artifacts/native-3.1/`.

No ejecutar `cmake --install`, `sudo make install` ni copiar el binario sobre el estable. Consultar el [registro de validación](VALIDACION.md) para el resultado final de build y ejecución de esta entrega.

## Actualización de etapa 3.2

Se reutiliza el mismo entorno local, sin dependencias globales nuevas. Antes de recompilar se conservó una copia del binario anterior como `build-copilot/mixxx-stage-3.1`. La actualización no termina el proceso experimental que ya estuviera abierto: seguirá ejecutando su versión anterior hasta que el usuario lo cierre y vuelva a abrir.

El nuevo `scripts/native-prepare.mjs` exige el commit oficial exacto. Admite un checkout limpio, los cambios exactos de etapa 3.1 o la etapa 3.2 ya aplicada. Prepara el resultado en `/tmp`, revisa todo antes de escribir, guarda respaldo y rechaza modificaciones ajenas, staged, enlaces o mezclas parciales. No convierte un checkout desconocido en limpio ni usa `git reset`.

```bash
cd "/opt/lampp/htdocs/DJ copilot IA"
node scripts/native-prepare.mjs "$HOME/src/mixxx-copilot-2.5.6"
git -C "$HOME/src/mixxx-copilot-2.5.6" diff --check
```

El parche versionado `native/mixxx/mixxx-2.5.6-copilot.patch` contiene los cambios de archivos upstream. El preparador copia además ocho archivos bajo `src/copilot/`, incluido el test del motor. Conservá ambos conjuntos al revisar o reproducir esta entrega.

Componentes modificados: `BaseTrackPlayer`, `EngineBuffer`, `CachingReader`/worker, observación de intentos de controles, `RateControl`/`Rotary` para inercia, `SyncControl` para inicialización aislada y `SoundSourceProxy` para decodificar el candidato sellado conservando su ruta original. La carga manual habitual conserva su vía existente. Los cambios de audio se limitan a admitir la transacción y evitar interferencias; no se desactivan comprobaciones para obtener un build.

La configuración existente usa `RelWithDebInfo`, Qt6, QML, PortMidi y `BUILD_TESTING=ON`. Los targets completos **`mixxx` y `mixxx-test` quedaron compilados y enlazados** con el parche final. Se ejecutó desde el proyecto:

```bash
bash scripts/native-local-env.sh /home/matias/src/dj-copilot-build-deps/root \
  cmake --build /home/matias/src/mixxx-copilot-2.5.6/build-copilot \
  --target mixxx mixxx-test --parallel 4
```

`artifacts/native-3.2/build-mixxx-reader-guard.log` registra el enlazado final de producción. La corrección posterior del test de seek solo recompiló `mixxx-test` mediante el mismo comando con `--target mixxx-test`; quedó registrada en `build-mixxx-seek-test-final.log`. El resumen de incompatibilidades de compilación, errores del test y corrección del reader está en [VALIDACION.md](VALIDACION.md).

### Pruebas ejecutadas contra el motor compilado

Estos son los comandos usados: **27/27 casos Copilot y 90/90 de regresión aprobados**; tres tests upstream ya deshabilitados no se ejecutaron. Usan Qt offscreen y audio procesado en memoria, sin salida a tarjeta ni DDJ-200. Hay que ejecutar `mixxx-test` desde su ubicación real dentro del build: copiarlo a `/tmp` impide encontrar el `CMakeCache.txt` que utiliza el entorno de tests para localizar recursos.

```bash
env QT_QPA_PLATFORM=offscreen timeout -k 5s 180s \
  bash scripts/native-local-env.sh /home/matias/src/dj-copilot-build-deps/root \
  /home/matias/src/mixxx-copilot-2.5.6/build-copilot/mixxx-test \
  --resource-path /home/matias/src/mixxx-copilot-2.5.6/res \
  '--gtest_filter=Copilot*' \
  --gtest_output=xml:/tmp/copilot-engine-stage/final-test-results.xml \
  > artifacts/native-3.2/mixxx-engine-final-tests.log 2>&1

env QT_QPA_PLATFORM=offscreen timeout -k 5s 240s \
  bash scripts/native-local-env.sh /home/matias/src/dj-copilot-build-deps/root \
  /home/matias/src/mixxx-copilot-2.5.6/build-copilot/mixxx-test \
  --resource-path /home/matias/src/mixxx-copilot-2.5.6/res \
  '--gtest_filter=EngineBufferTest.*:EngineBufferE2ETest.*:EngineSyncTest.*:ControlObjectTest.*' \
  --gtest_output=xml:/tmp/copilot-engine-stage/upstream-regression-results.xml \
  > artifacts/native-3.2/mixxx-upstream-regression.log 2>&1
```

Los directorios de artefactos/XML ya existían al ejecutar estas pruebas. Se verificó además el transporte C++ con los headers Qt del entorno local:

```bash
env DJ_COPILOT_QT_HEADERS=/home/matias/src/dj-copilot-build-deps/root/usr/include/x86_64-linux-gnu/qt6 \
  npm run test:native
```

Ese último comando aprobó ocho contratos y cuatro casos de sesión/heartbeat/FIN con estados y loader artificiales. No carga canciones dentro de Mixxx. `npm test`, `npm run build` y `npm run test:desktop` también pasaron; el alcance de cada uno se detalla en [PRUEBAS.md](PRUEBAS.md).

El preparador se verificó contra copias del upstream exacto mediante `node /tmp/copilot-verify-preparer-upstream.mjs` y `node /tmp/copilot-verify-preparer-current.mjs`. Sus copias y reporte están en `artifacts/native-3.2/`. Pasaron nueve comprobaciones con el parche final: el checkout real produjo `changed:false` y conservó bytes, permisos y tiempos de modificación.

### Arranque comprobado para probar carga

Este comando abrió la variante nueva el 11/11/2026 y permitió autenticar el cliente nativo con ambos decks vacíos. Después se comprobó una carga real desde Electron mediante el comando de prueba siguiente. El usuario confirmó continuidad audible durante las cargas A y B; la matriz completa de controles y estabilidad física prolongada sigue pendiente. Antes del arranque, el usuario cerró manualmente el Mixxx anterior. Usa la carpeta actual de los tres MP3 comprobados en esta máquina:

```bash
cd "/opt/lampp/htdocs/DJ copilot IA"
env -u GSETTINGS_SCHEMA_DIR -u GTK_PATH -u GTK_EXE_PREFIX -u GTK_IM_MODULE_FILE \
  XDG_DATA_DIRS=/usr/share/ubuntu:/usr/share/gnome:/usr/local/share/:/usr/share/:/var/lib/snapd/desktop \
  DJ_COPILOT_ENABLE_EMPTY_LOAD=1 \
  bash scripts/native-local-env.sh /home/matias/src/dj-copilot-build-deps/root \
  node scripts/native-launch.mjs /home/matias/src/mixxx-copilot-2.5.6/build-copilot/mixxx \
  '/home/matias/Música/Planeta Cumbia/05 - 2000 Remix' \
  /home/matias/src/mixxx-copilot-2.5.6/res \
  > artifacts/native-3.2/mixxx-live-launch-clean-env.log 2>&1
```

El entorno de la sesión de VS Code heredaba rutas GTK/GSettings de Snap. El intento anterior abortó con `Settings schema 'org.gnome.settings-daemon.plugins.xsettings' does not contain a key named 'antialiasing'`. Se comprobaron diferencias entre los esquemas del sistema y los heredados, y se quitaron esas cuatro variables únicamente del proceso hijo; `XDG_DATA_DIRS` se fijó a las rutas del escritorio del sistema para el mismo comando. No se cambiaron esquemas, paquetes, configuración global ni protecciones. El wrapper sigue aportando las dependencias locales del build.

El log de éxito imprime el directorio IPC de la sesión; el 11/11 fue `/tmp/dj-native-Gyvgk5`. Usá siempre el directorio del arranque vigente. `real-connection-current.json` confirma proveedor `mixxx-2.5.6`, build `copilot-2.5.6-empty-load-1`, dos decks vacíos recientes, `loadByPath:true` y `tempo:false`/`cue:false`. El directorio privado tiene permisos `0700` y el token `0600`; el cliente los valida antes de autenticar. No se escribe el token en la documentación.

La ruta musical se comprobó nuevamente el 11/11/2026: los tres archivos conservan los hashes originales, pero se movieron respecto de la búsqueda del 31/10. Si la carpeta vuelve a cambiar, verificá su ubicación antes de arrancar; el lanzador rechaza una ruta inexistente.

Sin `DJ_COPILOT_ENABLE_EMPTY_LOAD=1`, el mismo binario ofrece observación y comprobación, sin carga. El permiso de un uso se otorga después desde Copilot; la variable no autoriza un deck ni inicia una canción. Para la prueba física y playlist seguí [ETAPA-3.2.md](ETAPA-3.2.md).

### Carga real comprobada desde Electron

Con esa variante abierta, el usuario cargó e inició **El Original - Te Hago El Amor - Extended Mix.mp3** manualmente en Deck 1 y dejó Deck 2 vacío. La prueba exige ambos SYNC y Auto DJ apagados. Se ejecutó en otra terminal del proyecto:

```bash
env -u GSETTINGS_SCHEMA_DIR -u GTK_PATH -u GTK_EXE_PREFIX -u GTK_IM_MODULE_FILE \
  XDG_DATA_DIRS=/usr/share/ubuntu:/usr/share/gnome:/usr/local/share/:/usr/share/:/var/lib/snapd/desktop \
  node scripts/native-load-ui-live.mjs /tmp/dj-native-Gyvgk5 \
  '/home/matias/Música/Planeta Cumbia/05 - 2000 Remix' 15 --load \
  > artifacts/native-3.2/load-ui.log 2>&1
```

**Pasó:** React/Electron seleccionó Orgullosa desde la playlist, autorizó el destino vacío y envió la carga al Mixxx real. El motor confirmó ruta, SHA-256 y pausa de Deck 2 (`LOADED`, `prepared:false`). El origen conservó reproducción/identidad y su posición avanzó durante 60 mensajes en 15 s. La reconexión posterior creó una sesión nueva sin permisos ni operación anterior. No se usó el fixture ni se pulsó PLAY/STOP/eject desde el test. La SQLite y playlist pertenecen a un directorio temporal; el test cierra solo su Electron.

`/tmp/dj-native-Gyvgk5` identifica únicamente esta sesión: al relanzar hay que sustituirlo por el directorio nuevo. Sin `--load`, el mismo script solo observa/importa y reconecta; ese recorrido también pasó. Reportes y capturas están en `artifacts/native-3.2/observe-ui-*` y `load-ui-*`. Los detalles y límites están en [VALIDACION.md](VALIDACION.md). La prueba directa del adaptador `npm run test:native:load` no fue la utilizada para esta carga.

### Segundo ciclo automático comprobado

El usuario realizó manualmente la transición a Orgullosa en Deck 2 y expulsó El Original de Deck 1. Un intento previo quedó `not_run` porque el destino todavía estaba ocupado; no se inició automatización ni carga. Después de la expulsión real se ejecutó:

```bash
env -u GSETTINGS_SCHEMA_DIR -u GTK_PATH -u GTK_EXE_PREFIX -u GTK_IM_MODULE_FILE \
  XDG_DATA_DIRS=/usr/share/ubuntu:/usr/share/gnome:/usr/local/share/:/usr/share/:/var/lib/snapd/desktop \
  node scripts/native-playlist-ui-live.mjs /tmp/dj-native-Gyvgk5 \
  artifacts/native-3.2/load-ui-report.json 15 --load-next \
  > artifacts/native-3.2/playlist-ui.log 2>&1
```

**Pasó:** recuperó la misma SQLite temporal, sesión de biblioteca e historial de A. Con Orgullosa identificada y reproduciendo, activó la automatización, comprobó que esperara sin permiso y autorizó una carga en Deck 1 vacío. El motor eligió 18 Kilates de la playlist y lo cargó automáticamente, sin pulsar **Cargar siguiente**. El ACK confirmó operación nueva, archivo/ruta/hash exactos y pausa. Durante 60 mensajes en 15 segundos, el origen avanzó y no hubo cargas repetidas. La reconexión apagó la automatización y no recuperó permisos antiguos. Reporte/log/captura: `artifacts/native-3.2/playlist-ui-report.json`, `playlist-ui.log` y `playlist-ui.png`.

El script exige el reporte A aprobado y su directorio temporal aún disponible; no reconstruye el historial con datos simulados. Tampoco inicia reproducción, expulsa archivos ni realiza la transición. El usuario confirmó que el origen siguió sonando normalmente durante ambas cargas y que 18 Kilates quedó pausado. El conjunto sigue pendiente de la matriz física completa y la sesión prolongada.

### Comprobaciones negativas contra el IPC real

Después de A y B se ejecutó un runner de diagnóstico local, conservado junto con sus resultados en los artefactos:

```bash
node artifacts/native-3.2/negative-ipc-live.mjs /tmp/dj-native-Gyvgk5 \
  > artifacts/native-3.2/negative-ipc.log 2>&1
```

Pasaron doce comprobaciones: destino ocupado rechazado, preparación/BPM/CUE bloqueados, comandos de reproducción/mezcla/sistema desconocidos, cancelación poscommit sin expulsión, ID duplicado rechazado y recuperación de sesiones sin permisos antiguos. Solo se cerró la conexión del test; no se autorizó ninguna carga ni se inició/detuvo audio. `negative-ipc-report.json` registra el resultado. Este runner local y sus artefactos están excluidos de Git; no se presentan como doce pruebas físicas adicionales ni como validación completa de concurrencia con DDJ-200.

## Ejecutar y conectar

La ejecución de observación de etapa 3.1 ya fue comprobada. Para el binario nuevo verificá primero [VALIDACION.md](VALIDACION.md). Cerrá Mixxx habitual manualmente cuando sea seguro. El lanzador rechaza iniciar si detecta otro Mixxx; nunca lo mata.

```bash
cd "/opt/lampp/htdocs/DJ copilot IA"
bash scripts/native-local-env.sh "$HOME/src/dj-copilot-build-deps/root" \
  node scripts/native-launch.mjs "$HOME/src/mixxx-copilot-2.5.6/build-copilot/mixxx" \
  "/ruta/a/la/carpeta/de/tus/MP3" "$HOME/src/mixxx-copilot-2.5.6/res"
```

Reemplazá únicamente la carpeta musical: tiene que existir. El perfil experimental es `~/.local/share/dj-copilot/mixxx-2.5.6-prototype`, con recursos del checkout y socket en un directorio privado nuevo `/tmp/dj-native-*`. No se copia el perfil ni la base estable. Completá los diálogos iniciales en ese perfil.

En otra terminal, ejecutá el comando impreso por el lanzador, que contiene **el directorio real de esa sesión**. Compilá la interfaz antes si cambió:

```bash
npm run build
DJ_COPILOT_NATIVE_DIR=/tmp/dj-native-XXXXXX npm start
```

Elegí **Conexión → Mixxx nativo · prototipo**. El estado debe indicar **Mixxx experimental 2.5.6**, con ambos decks recientes. No se reconoce un servidor `fixture-only` como Mixxx. Sin la opción de carga, cargar/automático permanecen bloqueados; tempo y CUE automáticos siguen bloqueados en ambos modos.

### Ejecución histórica realizada en etapa 3.1

Se ejecutó este comando exacto con una carpeta vacía, sin aportar ni cargar MP3:

```bash
mkdir -p artifacts/native-3.1/music
bash scripts/native-local-env.sh /home/matias/src/dj-copilot-build-deps/root \
  node scripts/native-launch.mjs /home/matias/src/mixxx-copilot-2.5.6/build-copilot/mixxx \
  '/opt/lampp/htdocs/DJ copilot IA/artifacts/native-3.1/music' \
  /home/matias/src/mixxx-copilot-2.5.6/res
npm run test:native:live -- /tmp/dj-native-0gKzVE 30
```

El test se ejecutó en otra terminal mientras Mixxx seguía abierto. `/tmp/dj-native-0gKzVE` identifica únicamente esa sesión del 29/10/2026: **después de cerrar o reiniciar Mixxx hay que usar el nuevo directorio**. La carpeta vacía delimita la comprobación de archivos de esa sesión; para comprobar tus MP3, relanzá con su carpeta siguiendo el comando anterior. No se cargan archivos al indicar esa raíz.

La conexión real pasó con dos decks vacíos. El arranque emitió avisos ALSA/JACK, controles aún inexistentes durante la construcción inicial de PlayerManager y una ubicación de red inaccesible consultada por GTK. No se habilitó JACK ni se cambió audio, montajes o mapeos para ocultar esos avisos. Si sigue abierto un diálogo inicial, completalo en el perfil experimental; el test IPC no certifica que el audio esté configurado ni sustituye la inspección de la cabina.

### Prueba técnica de conexión real

Con Mixxx experimental abierto y sin otro Copilot conectado al socket:

```bash
npm run test:native:live -- /tmp/dj-native-XXXXXX 30
```

Usá el directorio impreso, no el texto de ejemplo. Esta prueba exige el proveedor real, observa estados, comprueba rechazo de escrituras, corta únicamente su propio socket y reconecta con otra sesión. Después abre Electron de producción con biblioteca temporal, selecciona el modo nativo y verifica los bloqueos y reconexión. No abre ni cierra Mixxx, no carga archivos y no toca PLAY/PAUSE. Al finalizar cierra solo su Electron de prueba y guarda `live-report.json` y `mixxx-real-electron.png` en `artifacts/native-3.1/`.

Si no hubo cargas manuales durante la observación, el resultado prueba transporte y decks vacíos, **no título/artista/ruta ni reproducción**. El usuario confirmó posteriormente las funciones físicas de etapa 3.1. La regresión de esa versión está en [la guía física](DDJ200-NATIVO.md); la nueva carga requiere [la guía 3.2](ETAPA-3.2.md). Los reportes pueden contener rutas y títulos; quedan locales, excluidos de Git.

## Regresar al Mixxx estable

Cerrá manualmente el experimental cuando sea seguro. Abrí Mixxx desde su icono habitual o `/usr/bin/mixxx`, sin el wrapper, variables nativas ni `--settings-path`. El wrapper no exporta sus cambios a tu terminal. Su binario, perfil, música y mapeos originales siguen separados.

Abrí Copilot normalmente y elegí MIDI v2. Si cambió el puerto virtual, reactivá su preset según [MIXXX.md](MIXXX.md). No es necesario desinstalar paquetes del sistema, porque la vía local no instaló ninguno. Conservá el checkout/perfil experimental para diagnóstico; no se eliminan automáticamente.
