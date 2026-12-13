# Arquitectura y decisiones · etapa 3.2A

## Componentes

```mermaid
flowchart LR
  UI[React · interfaz en español] <-->|IPC limitado| Main[Electron main]
  Main --> App[CopilotApplication]
  App --> DB[(SQLite propia)]
  App --> Lib[Importador MP3 de solo lectura]
  App --> Engine[PreparationEngine]
  Engine --> Recs[Recomendaciones locales]
  Engine --> Sim[SimulatorAdapter]
  Engine --> Monitor[MidiMonitorAdapter · lectura]
  Engine --> Native[NativeAdapter · lectura y carga parcial negociada]
  Native <-->|Unix socket privado| Bridge[Servidor C++ en variante Mixxx]
  Bridge --> Transaction[Candidato verificado y commit en deck vacío]
  Mixxx[Mixxx · script separado] -->|SysEx| ALSA[Puerto virtual ALSA]
  ALSA -->|ctypes + JSON lines| Monitor
```

El script corre dentro del JavaScript de Mixxx, no en Node. El proceso Python es un adaptador pequeño de las funciones de `libasound`, sin dependencias de pip y sin bindings nativos que recompilar para Electron. El resto del backend y el motor están en JavaScript. El renderer no tiene acceso a Node, al filesystem ni a APIs de Electron abiertas.

## Contrato de adaptador

`snapshot()` entrega modo, conexión, fecha de recepción, capacidades, operación vigente y dos decks. Cada deck contiene identidad opcional, BPM, reproducción, duración, posición, CUE opcional, reserva, dueño y revisión. `prepare(request)` recibe canción, deck fuente/destino, revisiones esperadas, ratio, CUE y callback de cancelación; en nativo 3.2A exige además `loadOnly:true`. Los adaptadores emiten `state` y liberan recursos mediante `close()`.

`capabilities.loadByPath=false` bloquea carga y automatización en MIDI y en el build nativo de observación. La capacidad solo se acepta para el proveedor real, build exacto `copilot-2.5.6-empty-load-1` y transacción `empty-deck-load-v1`. El servidor anuncia esa combinación únicamente al registrar el cargador experimental mediante `DJ_COPILOT_ENABLE_EMPTY_LOAD=1`. `tempo` y `cue` permanecen `false`. La automatización nativa requiere el alcance explícito `load`; la preparación completa continúa bloqueada en UI, motor y adaptador. No se confunde puerto creado con conexión: se exige telemetría completa y reciente.

## Identidad y eventos de carga

`core/identity.mjs` separa transporte e identidad. Los estados son `unknown`, `manual` y `confirmed`; el último se usa únicamente para las señales verificadas del puente nativo experimental. El usuario confirmó físicamente el reconocimiento nativo y los cambios de canción en etapa 3.1. Ningún paquete v1/v2 ni comando del renderer puede otorgar identidad confirmada. `trackIdentity=false` y `loadByPath=false` se conservan al asociar manualmente en MIDI.

El mapeo v1 y `alsa_bridge.py` se mantienen intactos. Un preset v2 independiente agrega un nonce de arranque, generación de carga, secuencia y fecha de emisión. Una conexión **buffered** a `track_loaded` incrementa la generación en cada callback, incluso 1→1. La generación se repite en todos los latidos: perder el paquete inmediato se corrige al siguiente. No se compara BPM, duración, título ni posición para identificar archivos. La evidencia de Mixxx 2.5.6 está en [MIXXX.md](MIXXX.md).

El monitor descarta duplicados, secuencias/generaciones regresivas, paquetes incompletos, checksums inválidos, arranques retirados y fechas fuera de tolerancia. Exige ambos decks recientes, seguimiento v2 operativo, un deck cargado y dos muestras durante al menos 500 ms de la misma carga antes de permitir una asociación. Esa espera reduce la exposición a controles que terminan de actualizarse después del evento; no convierte la selección en identidad automática.

`identity.associate` recibe UUID de biblioteca, deck, comprobación explícita del usuario y token de contexto. El backend valida el token, vuelve a leer el archivo y verifica SHA-256, y valida otra vez al terminar la lectura. El token cambia con nuevas cargas, expulsión, caducidad, pérdida del seguimiento, reinicio, cambio de modo y al guardar/quitar una asociación. Una ventana vieja o una operación concurrente se rechaza. El renderer nunca manda rutas arbitrarias ni puede elegir el origen `confirmed`.

La asociación guarda título/artista/ruta/hash de biblioteca por UUID, sin reemplazar BPM/duración/posición/CUE reales. Editar título/artista actualiza la etiqueta asociada. Las asociaciones no se persisten ni sobreviven a una reconexión. Los números pueden quedar como última lectura al vencer la señal, pero la identidad del deck vencido se borra y las acciones se bloquean. Un deck todavía fresco puede conservar su etiqueta manual, aunque ninguna acción se permite hasta recuperar ambos.

## Puente nativo experimental

El servidor C++ se integra de forma optativa en un checkout fijado de Mixxx 2.5.6. Recibe señales de `BaseTrackPlayer`, publica identidad solo tras éxito de carga y observa los controles. El cliente autentica por token local, exige permiso de filesystem, sesión, secuencia y frescura; revoca operaciones/identidad al desconectar. No hay reintentos de carga ni reconexión automática. El permiso de comprobación y la autorización de carga son independientes: comprobar un archivo nunca autoriza instalarlo en el motor.

En etapa 3.1 se compiló el target completo `mixxx` con Qt6/QML y PortMidi y se verificó el transporte durante 30 segundos con dos decks vacíos. Posteriormente el usuario confirmó conexión, identidad con canciones, cambios, DDJ-200 y recuperación. Esa evidencia pertenece al observador 3.1. La nueva transacción 3.2A modifica también fuentes del motor, lector, controles y decodificación; requiere su propia compilación, pruebas de concurrencia y validación física, registradas en [VALIDACION.md](VALIDACION.md).

El handshake conserva protocolo `1`, proveedor `mixxx-2.5.6` y compatibilidad con `copilot-2.5.6-observer-1`. La interfaz muestra «Mixxx experimental 2.5.6» y distingue observación de carga autorizada. El proveedor `fixture-only` sigue rechazado en producción; permitirlo dentro de un test tampoco concede capacidad de carga. No basta con que un servidor anuncie `loadByPath:true`: se verifica proveedor, build y versión de transacción.

El lanzador separa binario, recursos, perfil y directorio IPC; rechaza iniciar junto a otro Mixxx detectado. Las dependencias Ubuntu extraídas en `~/src/dj-copilot-build-deps/root` se activan solo en el proceso hijo mediante un wrapper. No se instaló Mixxx ni se cambió la configuración global. Las pruebas Electron usan otra SQLite temporal. Ver [build y ejecución](COMPILACION-NATIVA.md).

La comprobación toma revisiones de ambos decks y valida la ruta MP3 bajo una raíz musical explícita. No certifica decodificación, no reserva los bytes del archivo y no permite cargar después. El modo manual/cancelar, cambios de playlist/modo y desconexión invalidan operaciones. La UI muestra el resultado como comprobación, nunca como preparación.

Una ruta nativa puede identificarse sin pertenecer a la biblioteca. Para recomendaciones/historial y el origen de una carga de playlist se exige ruta exacta importada y hash vigente; resultados asíncronos de otra carga/sesión se descartan. Se trata la carga superpuesta como identidad desconocida hasta una expulsión completa. Ver [protocolo y límites del motor](NATIVO.md).

### Transacción de carga parcial 3.2A

1. El backend elige un UUID de la playlist y obtiene ruta canónica y SHA-256 de su biblioteca. El renderer no selecciona una ruta arbitraria. Debe haber exactamente un origen reproduciendo e identificado y un destino vacío; el motor exige SYNC, Auto DJ, control de vinilo y passthrough desactivados.
2. `authorizeLoad` captura revisiones, identidad del origen y una generación de intervención del motor. La autorización dura 10 s, se consume al primer intento incluso si falla y no se renueva con pings. El cliente también marca el permiso como consumido para impedir un segundo envío antes de la siguiente instantánea.
3. El worker conserva una copia privada del MP3 de hasta 64 MiB en un `memfd` sellado, verifica SHA-256 y estabilidad del archivo original, y abre el decoder sobre esos bytes. La pista temporal mantiene la ruta original. No se reescribe el MP3 ni se incorpora esa pista temporal a la base de Mixxx.
4. Se preparan candidato y recursos antes de instalarlo. El commit vuelve a comprobar contexto, destino vacío, plazo, cancelación y generación de intervención. Una comparación atómica ordena el commit respecto de las intervenciones observadas por el motor. La publicación inicializa los controles internos del nuevo destino mediante una ruta separada de los resets normales de EQ, ganancia, pitch y clonación. No se envía STOP para forzar que el destino esté libre.
5. Los estados de progreso `PREPARING` y `LOADING` solo son aceptados para el ID de carga pendiente y la sesión vigente. La respuesta `LOADED` exige coincidencia de ID, deck, ruta y hash, archivo instalado y pausa confirmada. El resultado incluye `prepared:false` y pasos manuales `tempo`/`cue`; nunca se transforma en `READY`.
6. Cancelar antes del commit invalida el candidato. Después del commit no se hace rollback, expulsión ni STOP: el archivo puede permanecer cargado y cualquier intervención del DJ prevalece. Si el contexto cambió antes de confirmar, no se devuelve un éxito de preparación. Una reconexión nunca reenvía una carga.

El plazo útil del motor sigue limitado por los 10 s de autorización originales. Los 30 s de timeout del cliente son un límite de espera de respuesta, no un permiso de carga adicional. La instrumentación del motor y sus pruebas reducen carreras específicas; no equivalen a una prueba física de audio o de todos los gestos de la DDJ-200.

## Preparación del simulador y exclusión mutua

1. El estado debe ser reciente y el adaptador debe permitir carga por archivo.
2. Debe reproducir exactamente un deck. Dos decks reproduciendo significan transición en curso; cero decks no ofrecen referencia inequívoca.
3. El destino debe estar detenido y sin reserva. Una canción cargada manualmente no se sobrescribe aunque el usuario quite el candado.
4. Solo se reutiliza un deck ocupado cuando el tema fue preparado por el copiloto y ya se registró su reproducción en esta sesión. Un tema preparado pero aún no reproducido permanece protegido.
5. Se toma la primera canción pendiente en el orden de la playlist, excluyendo temas reproducidos, cargados y saltados. El MVP no da una puntuación de compatibilidad inventada.
6. Se exige CUE guardado en modo seguro. BPM desconocido o fuera de rango conserva el tempo original y se comunica.
7. Un mutex evita cargas concurrentes. La operación conserva las revisiones de **ambos** decks.
8. Antes de confirmar, el adaptador vuelve a verificar reproducción, reserva, revisiones y generación de cancelación. El simulador aplica la preparación atómicamente y deja el tema pausado.
9. Cualquier fallo libera el mutex, registra el evento y permite reintentar. Apagar automático o cambiar configuración invalida operaciones pendientes.

Las actualizaciones periódicas de posición no incrementan la revisión del simulador; play/pause, carga, reserva y vaciado sí. Así no se confunden el avance normal de una canción con una intervención del DJ.

El modo nativo comparte selección de playlist, exclusión mutua, historial y cancelación, con reglas más restrictivas: nunca reutiliza un destino ocupado, ni siquiera si lo cargó antes Copilot. El DJ debe expulsarlo manualmente y autorizar otra carga. `autoScope=load` permite únicamente esa acción parcial; no desactiva las reglas de CUE del modo seguro para preparaciones completas. Apagar automático, cambiar playlist/configuración, saltar un tema o cambiar de modo cancela la operación pendiente. `LOADED` no marca un tema como reproducido: el historial requiere reproducción real confirmada y UUID verificado.

## Persistencia

Una base propia con tablas `tracks`, `playlists`, `playlist_tracks`, `history`, `settings`, `events`. Las listas se reemplazan dentro de una transacción; UUID y SHA-256 de pistas evitan duplicados. Una migración transaccional conserva filas, IDs y fechas del historial v1 y agrega procedencia, deck y generación de carga. La unicidad ahora es `(session_id, track_id, mode)`: ensayar una canción no la marca como reproducida en MIDI. Nunca se abre la base de Mixxx.

`canRecordAutomatically` admite simulación y el adaptador nativo con capacidad de identidad, estado reciente `confirmed` y vínculo verificado con el UUID de biblioteca. Una asociación manual nunca genera un registro automático. `identity.record` requiere acción explícita, conexión vigente, token actual, identidad manual y deck reproduciendo; registra `identity_source=manual`. Clics repetidos y cambios entre decks no duplican esa canción en la misma sesión. MIDI y nativo comparten historial real; se evita insertar una segunda fila al cambiar entre ambos modos. La simulación sigue separada. El historial es una lista de canciones usadas en la sesión, no un registro de cada repetición. Las filas antiguas reales quedan con procedencia desconocida.

La sesión y preferencias persisten. Al reiniciar se vuelve a simulación con decks vacíos y automático apagado. Las demo se agregan solo al pulsar el botón correspondiente y tienen `is_demo=1`. La misma importación se puede repetir sin duplicar filas. Las credenciales de IA no existen todavía.

## Riesgos y límites conocidos

- **Validación de la nueva transacción:** la implementación 3.2A permanece detrás de una activación explícita hasta completar sus pruebas. Los tests de Node, fixture IPC y simulador no demuestran ausencia de fallos de audio. La validación física de 3.1 no valida el motor modificado.
- **Preparación incompleta:** `LOADED` confirma carga y pausa en ese instante; no confirma BPM compatible, CUE, fraseo, nivel ni que el tema esté listo para mezclar. Esas acciones siguen siendo manuales.
- **Identidad y bytes:** la carga 3.2A retiene los bytes verificados en una copia sellada. En una carga manual observada, el SHA-256 de la biblioteca solo relaciona el archivo local; no demuestra qué bytes abrió antes el decoder de Mixxx.
- **Intención manual desconocida:** «pausado» no prueba que esté libre. El simulador usa reservas y propiedad; el monitor no escribe.
- **Frescura y desconexión:** estado MIDI caduca a los dos segundos; los datos antiguos pueden quedar visibles como última lectura, acompañados por «Sin señal».
- **Entorno ALSA:** contenedores, permisos, sandbox de paquetes de Mixxx y disponibilidad de `/dev/snd/seq` afectan la conexión. No se cambia el sistema automáticamente.
- **Importaciones grandes:** lectura secuencial y hash por streams, sin cargar todo el MP3 en RAM. Límite de 20.000 archivos por importación, sin seguir symlinks. El parsing de metadatos y las consultas SQLite comparten el proceso principal; un worker dedicado y paginación serían mejoras antes de bibliotecas masivas. La UI recibe solo datos de estado durante ticks, no toda la biblioteca.
- **Transiciones:** no hay análisis de transitorios, tonalidad o beatgrid. La recomendación es condicional, nunca garantía de mezcla. No se ejecutan loops o efectos.
- **CUE local:** se basa en dato explícito del usuario o fixture demo; no se sincroniza a la base de Mixxx.
- **Distribución:** ejecución de desarrollo/producción desde el proyecto; instaladores `.deb`/AppImage y firma quedan para una entrega posterior.

## Extensiones futuras

Mantener el proveedor de recomendaciones separado del motor de seguridad. IA optativa deberá tener consentimiento, límites de gasto y fallback local. Voz optativa deberá requerir dispositivo de audio específico. Ver [puntos de extensión](../extensions/README.md).
