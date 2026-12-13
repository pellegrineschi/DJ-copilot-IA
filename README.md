# DJ Copilot IA

Aplicación de escritorio para Ubuntu con Electron, React, Vite, Node.js y SQLite. Prepara una biblioteca y permite ensayar la selección del próximo tema mientras vos decidís cuándo mezclar.

**Etapa 3.1 validada:** Mixxx 2.5.6 se compiló completo y se conectó a Copilot por socket Unix autenticado, con binario y perfil separados. Después de la comprobación técnica de transporte, el usuario confirmó físicamente la conexión nativa, reconocimiento de canciones en ambos decks, cambios de canción, DDJ-200 y recuperación. El simulador, biblioteca, playlists y MIDI v2 se conservan.

**Etapa 3.2A/B · dos cargas reales comprobadas desde Copilot hasta Mixxx:** la UI cargó Orgullosa en Deck 2 y, después de la transición y expulsión manuales, la automatización eligió 18 Kilates y lo cargó en Deck 1 con un permiso nuevo. Mixxx confirmó rutas y SHA-256 exactos, destinos pausados y continuidad del estado del origen durante 15 segundos por carga. La variante completa está compilada; pasaron 27 pruebas específicas del motor, 90 de regresión de Mixxx, 85 de Node y 12 de transporte nativo. La carga requiere `DJ_COPILOT_ENABLE_EMPTY_LOAD=1`, destino vacío y autorización explícita de un uso durante 10 segundos. El resultado es **LOADED: archivo cargado, BPM y CUE manuales**. No se anuncia `READY`, no se pulsa PLAY ni se ejecuta mezcla automática. El usuario confirmó continuidad audible en ambas cargas y que 18 Kilates quedó pausado. También pasaron comprobaciones negativas contra el IPC real. Queda pendiente la matriz completa de controles/concurrencia y estabilidad física prolongada. Ver [VALIDACION.md](docs/VALIDACION.md).

El usuario confirmó físicamente **MIDI v2**, asociación manual, invalidación al cambiar de canción, desconexión/reconexión y coexistencia con la DDJ-200. Se conserva esa integración y el simulador de preparación sin audio. La asociación manual sigue disponible en modo MIDI.

## Empezar en Ubuntu

Requisitos: Node.js **24 o posterior**, npm y una sesión gráfica. Mixxx **2.5.6** es la versión investigada; Python 3 y `libasound.so.2` hacen falta para el monitor MIDI. La app, simulador y MIDI no necesitan módulos npm nativos de SQLite/MIDI, compilador C++ ni paquetes pip. Las dependencias de compilación nativa se prepararon localmente, sin instalar paquetes del sistema: ver [compilación y ejecución comprobadas](docs/COMPILACION-NATIVA.md).

```bash
cd "/opt/lampp/htdocs/DJ copilot IA"
npm ci
npm run build
npm start
```

La primera instalación y la descarga inicial del binario de Electron requieren internet. Una vez instaladas las dependencias y el binario, el funcionamiento básico es offline. No hay API keys, servicios remotos ni reproductor de audio dentro de la app.

Para desarrollar con recarga de la interfaz:

```bash
npm run dev
```

Para comprobar requisitos:

```bash
npm run doctor
```

Si aparece `ALSA sequencer: PENDIENTE`, podés usar todas las funciones de simulación y biblioteca. El monitor necesita `/dev/snd/seq` en la sesión donde corre Electron. No hay que ejecutar la aplicación como root. Ver [configuración de Mixxx](docs/MIXXX.md) y [pruebas manuales](docs/PRUEBAS.md).

## Probar el escenario de tres temas

1. Abrí **Cabina → Iniciar demo de 3 temas**. Deck 1 simula El Original y queda un deck libre.
2. Pulsá **Preparar siguiente**: Orgullosa queda en Deck 2, pausada, con el tempo y CUE del escenario de prueba.
3. Activá **Preparación automática**.
4. Pulsá **Simular cambio de deck**. Esta acción representa tu intervención manual: comienza el Deck 2 y se detiene el Deck 1, únicamente dentro del simulador.
5. El copiloto prepara 18 Kilates en Deck 1 y lo deja pausado.

La demo usa los nombres solicitados, pero **BPM, duración y CUE son fixtures ficticios**. No contiene los MP3, no reproduce sonido y no es análisis de esas grabaciones. Los datos de prueba no se exportan a M3U ni se muestran como archivos reales en modo MIDI.

## Trabajar con tus archivos

- **Importar música**: seleccioná una carpeta. Se recorren subcarpetas y se leen MP3/MP3 en mayúsculas, etiquetas ID3 y duración. No se siguen enlaces simbólicos. Los archivos no se modifican.
- Se detectan duplicados exactos por SHA-256 y por ruta. Un remaster, versión extendida o archivo recodificado distinto no se considera duplicado musical automáticamente. Los archivos corruptos se informan y no impiden importar los demás.
- En **Biblioteca**, buscá por artista, título, BPM o género. Marcá favoritos y usá `+` para agregar canciones a la playlist activa.
- **Editar** permite guardar BPM verificados y un CUE en segundos dentro de la duración del tema. Un campo vacío significa desconocido; `0` es un CUE explícito al inicio. Los CUE y cambios se guardan solo en la base del copiloto, no en Mixxx ni en etiquetas MP3.
- En simulación, **Deck…** permite cargar una canción manualmente. Queda reservada para vos. **Play demo** representa reproducción sin audio. Para usar el otro deck, **Vaciar** lo libera; el candado permite reservarlo durante una preparación manual.
- El **modo seguro** exige un CUE para la preparación completa del simulador. La acción nativa **Cargar siguiente** tiene un alcance explícito de solo carga: no exige ni posiciona un CUE y deja la preparación pendiente. Las protecciones de decks activos y ocupados permanecen encendidas.
- El tempo se ajusta en simulación solo si ambos BPM son conocidos y el cambio entra en el límite (±4 % inicial, configurable de 1 a 8 %). Si no, se conserva el original y se informa. BPM compatibles no garantizan fraseo, armonía ni una transición correcta.
- La playlist se puede reordenar, cambiar y exportar como M3U8 UTF-8. Se excluyen los temas ya reproducidos de las recomendaciones. Cambiar canciones, CUE, orden o playlist desactiva la automatización para revisar el nuevo recorrido.
- **Preparar set** calcula cantidad de temas. A 120 s por canción y 14 s de solapamiento, 4 horas requieren aproximadamente 136 temas. El orden del MVP es manual; no se inventa energía ni afinidad musical.
- **Actividad** guarda eventos e historial. Una nueva sesión permite repetir temas y conserva el historial anterior.

## Alcance y límites

| Función                                     | Simulación                 | Mixxx MIDI v2                      | Prototipo nativo                                          |
| ------------------------------------------- | -------------------------- | ---------------------------------- | --------------------------------------------------------- |
| BPM, posición, duración, reproducción y CUE | Datos de prueba/biblioteca | Telemetría validada por el usuario | Lectura de Mixxx; 3.1 validada por el usuario             |
| Título, artista e identidad                 | Biblioteca/demo            | Asociación manual                  | Identidad nativa confirmada por señales y ruta            |
| Descartar identidad al cambiar carga        | Sí                         | Generación por deck                | Señales nativas y revisión                                |
| Carga por ruta                              | Simulada y protegida       | Deshabilitada                      | 3.2A experimental; solo destino vacío y permiso de un uso |
| Automatización de playlist                  | Preparación simulada       | Deshabilitada                      | Solo carga; requiere nueva autorización en cada ciclo     |
| Ajuste de tempo y CUE                       | Simulado                   | Sin escrituras                     | Sin escrituras; preparación manual pendiente              |
| Comprobar archivo/deck sin cargar           | No aplica                  | No aplica                          | Permiso de comprobación separado por 10 s                 |
| Mezcla, faders, EQ y efectos automáticos    | Nunca                      | Nunca                              | Nunca                                                     |
| Biblioteca, playlist, favoritos, M3U        | Sí                         | Sí                                 | Sí                                                        |

## Prototipo nativo

El Mixxx estable no contiene el puente. El checkout experimental está en `~/src/mixxx-copilot-2.5.6`, fijado al commit oficial `3ebac449e7e5fe2a0186596657696e87ce8b0e56`. En esta máquina ya se aplicó el parche 3.2 y se recompilaron los targets completos `mixxx` y `mixxx-test`; el binario anterior se conserva como `build-copilot/mixxx-stage-3.1`. En otra instalación de 3.1, actualizar únicamente Copilot no agrega la nueva transacción: también hay que aplicar el parche y recompilar Mixxx. El preparador acepta el checkout limpio, la versión 3.1 exacta o una aplicación idéntica del nuevo parche; rechaza otros cambios y conserva respaldos. Ver [preparación y ejecución](docs/NATIVO.md) y [receta de compilación](docs/COMPILACION-NATIVA.md).

El lanzador usa perfil propio, recursos del checkout y un directorio IPC privado nuevo. Después de cerrar Mixxx habitual cuando sea seguro, abrí la variante y Copilot con el directorio impreso; seleccioná **Conexión → Mixxx nativo · prototipo**. La carga solo se habilita si el servidor anuncia `copilot-2.5.6-empty-load-1` y `empty-deck-load-v1`, además de la activación por entorno. El build de observación y los fixtures no habilitan carga.

En 3.2A, importá los MP3 reales y ordená la playlist. Con un tema identificado reproduciendo y el otro deck vacío, desactivá SYNC y Auto DJ, pulsá **Autorizar una carga en Deck N** y después **Cargar siguiente**. También podés activar **Carga automática de playlist** para que use ese mismo permiso. Cada ciclo exige expulsar manualmente el tema anterior y autorizar de nuevo; pausar no libera un deck. El MP3 debe estar bajo la raíz musical autorizada, medir hasta 64 MiB y coincidir con el SHA-256 importado. **Archivo cargado · preparación manual pendiente** indica que todavía tenés que comprobar BPM/CUE y decidir cuándo reproducir y mezclar. Ver [pruebas con los tres temas/DDJ-200](docs/ETAPA-3.2.md). No se incorporó OpenAI ni voz.

## Asociar tus canciones en Mixxx

1. Compilá y abrí la app con `npm run build` y `npm start`.
2. **Conexión → Guardar copia del mapeo v2**. Instalá sus dos archivos según [MIXXX.md](docs/MIXXX.md). Tienen nombres nuevos: no reemplazan v1 ni el mapeo Pioneer. Elegí el preset v2 únicamente para el puerto virtual DJ Copilot IA.
3. Importá tus MP3. Cargá el archivo en Mixxx desde su biblioteca o una playlist M3U exportada.
4. En **Cabina → Asociar canción**, elegí el archivo importado y comprobá en Mixxx que es el mismo. Guardá la asociación manual. El título y artista provienen de la biblioteca; BPM, duración, CUE y posición siguen viniendo de Mixxx.
5. Al reemplazar o expulsar una canción, reiniciar el mapeo o vencer la telemetría, la identidad vuelve a **desconocida**. Reasociá después de comprobarla. Un cambio de tempo o posición no invalida la asociación.
6. Si querés guardar esa reproducción, pulsá **Registrar reproducción manual** mientras el deck suena. Actividad indica su procedencia manual; no se genera un registro real automáticamente a partir de una asociación.

El archivo se vuelve a leer y se compara con el SHA-256 de la importación antes de asociarlo. Esto comprueba el archivo local, **no prueba qué archivo tiene cargado Mixxx**. Las asociaciones se mantienen solo durante la conexión actual. Los ensayos y el historial real tienen deduplicación separada por sesión, canción y modo.

La app no observa con certeza que el DJ esté preparando manualmente un deck real; por eso el monitor no usa «pausado» como autorización de carga. No lee ni modifica la base de Mixxx, no opera su GUI, no cambia su selección de biblioteca ni reescribe el mapeo de la DDJ-200.

Quedan pendientes la matriz completa de controles/concurrencia y estabilidad física prolongada de las cargas 3.2, el ajuste nativo seguro de BPM y CUE, selección por energía/género, temas obligatorios/de reserva, análisis de beatgrid, recomendaciones de loops/efectos, IA optativa y voz con salida de audio independiente. Los límites actuales están en [integración nativa](docs/NATIVO.md).

## Datos y privacidad

La base `library.sqlite` vive en `app.getPath('userData')` de Electron (normalmente `~/.config/DJ Copilot IA/` en Linux). Conserva biblioteca, playlists, CUE, preferencias, historial y hasta 1.000 eventos. Los decks y la automatización no se restauran activos tras reiniciar.

Para pruebas o una biblioteca separada:

```bash
DJ_COPILOT_DATA_DIR=/tmp/dj-copilot-prueba npm start
```

Cerrá la app antes de copiar su carpeta de datos para un respaldo. SQLite usa WAL; si la app sigue abierta, copiar solo el `.sqlite` puede omitir cambios. Importaciones incompletas pueden retomarse: los archivos ya guardados se detectan como duplicados.

El renderer tiene aislamiento de contexto, sandbox, Node deshabilitado, CSP y un puente IPC limitado. No hay endpoint HTTP del backend. Las rutas de importación/exportación se eligen con diálogos nativos. La API futura y la voz están documentadas en [extensions/README.md](extensions/README.md), sin servicios pagos implementados ni activados.

## Pruebas y estructura

```bash
npm test                 # pruebas unitarias/integración locales
npm run build            # compilación de producción
npm run test:desktop     # abre Electron con datos temporales; genera capturas
npm run test:native      # opcional: compila C++ y prueba IPC; requiere Qt6 dev/g++
npm run test:native:live -- /tmp/dj-native-XXXXXX 30 # exige Mixxx experimental ya abierto
npm run test:native:load -- /tmp/dj-native-XXXXXX /ruta/tema.mp3 15 # carga real optativa 3.2A
```

La prueba de escritorio usa una carpeta temporal, un MP3 sintético, controles de Mixxx simulados y diálogos controlados. Ejecuta el mapeo v2 y el decodificador de producción, sin crear otro puerto ALSA, importar tu música ni instalar mapeos. No demuestra integración física. `test:native` usa un servidor fixture; `test:native:live` exige el Mixxx real y abre Electron de producción. `test:native:load` sí solicita una carga real: requiere la variante 3.2A, un deck ya reproduciendo por acción del usuario, otro vacío y Copilot cerrado temporalmente para liberar el cliente IPC. No pulsa PLAY ni verifica el audio o la DDJ-200. Usá el directorio vigente y seguí [PRUEBAS.md](docs/PRUEBAS.md), incluido el wrapper para headers locales. Capturas y logs quedan en `artifacts/`, fuera de Git.

```text
src/                    Interfaz React y estilos locales
electron/               Ventana, aislamiento, diálogos y puente IPC
backend/                SQLite, importador de MP3 y coordinación de comandos
core/                   Motor de preparación y recomendaciones locales
adapters/simulator.mjs  Simulador bajo el mismo contrato de adaptador
adapters/midi/          Decodificador SysEx, monitor y receptor ALSA
adapters/native/        Cliente autenticado, comprobación y carga parcial negociada
native/                 Servidor C++, transacción Mixxx, parche y pruebas de contrato
mixxx/                  Mapeo independiente XML + JavaScript de solo lectura
extensions/             Contratos y límites para IA/voz futuras
tests/                  Seguridad, biblioteca, persistencia y protocolo
scripts/                Desarrollo, diagnóstico y prueba Electron
docs/                   Arquitectura, evidencia técnica y pruebas manuales
```

[Arquitectura y riesgos](docs/ARQUITECTURA.md) · [Integración Mixxx](docs/MIXXX.md) · [Prototipo nativo](docs/NATIVO.md) · [Pruebas Ubuntu](docs/PRUEBAS.md) · [Resultados de validación](docs/VALIDACION.md)
