// One REAL load into an explicitly authorized EMPTY deck of an already-running
// experimental Mixxx. The user starts the source deck manually before this test.
// Never starts/stops playback, ejects a track, opens/closes Mixxx or changes mix controls.
import assert from 'node:assert/strict';
import { access, mkdir, realpath, stat, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { NativeAdapter } from '../adapters/native/adapter.mjs';
import { NATIVE_LOAD_BUILD } from '../adapters/native/protocol.mjs';
import { hashFile } from '../backend/library.mjs';

const delay = (ms) => new Promise((r) => setTimeout(r, ms));
const output = 'artifacts/native-3.2';
const usage =
  'Uso: node scripts/native-load-live.mjs /tmp/dj-native-XXXX /ruta/archivo.mp3 [segundos: 5..300; predeterminado 15]';

export function parseLiveArgs(args) {
  const [directory, file, duration = '15'] = args;
  const seconds = Number(duration);
  if (
    args.length < 2 ||
    args.length > 3 ||
    !directory ||
    !file ||
    !Number.isInteger(seconds) ||
    seconds < 5 ||
    seconds > 300
  )
    throw new Error(usage);
  return { directory: resolve(directory), file: resolve(file), seconds };
}

export function validateReadyState(state) {
  assert.equal(state.connected, true, state.message || 'Sin conexión nativa reciente.');
  assert.equal(state.fixture, false, 'Un fixture no puede validar una carga real.');
  assert.equal(state.provider, 'mixxx-2.5.6');
  assert.equal(
    state.build,
    NATIVE_LOAD_BUILD,
    'La variante conectada no implementa el build de carga revisado.',
  );
  assert.equal(state.capabilities.loadByPath, true, 'El motor conectado no ofrece carga segura.');
  assert.equal(state.capabilities.tempo, false);
  assert.equal(state.capabilities.cue, false);
  assert.equal(state.decks.length, 2);
  assert.ok(
    state.decks.every((d) => d.fresh && d.available),
    'Se requieren ambos decks disponibles y recientes.',
  );
  const active = state.decks.filter((d) => d.playing);
  assert.equal(
    active.length,
    1,
    'Iniciá PLAY manualmente en un solo deck de Mixxx. El otro debe estar vacío; este script nunca pulsa PLAY.',
  );
  const source = active[0];
  const target = state.decks.find((d) => d.id !== source.id);
  assert.equal(source.loaded, true);
  assert.equal(source.loading, false);
  assert.equal(
    source.identity?.status,
    'confirmed',
    'El origen necesita identidad confirmada por Mixxx.',
  );
  assert.ok(
    source.identity.path && source.identity.path === source.path,
    'La ruta del origen no está confirmada.',
  );
  assert.equal(
    target.loaded,
    false,
    'El destino está ocupado: expulsá su canción manualmente antes de ejecutar la prueba.',
  );
  assert.equal(target.loading, false);
  assert.equal(target.playing, false);
  return { source, target, session: state.session };
}

export function assertSourceContinues(state, expected, previousPosition) {
  assert.equal(state.connected, true, state.message || 'Se perdió la conexión.');
  assert.equal(
    state.session,
    expected.session,
    'Cambió la sesión durante la prueba; no se reintenta.',
  );
  const source = state.decks.find((d) => d.id === expected.source.id);
  assert.ok(source?.fresh && source.available, 'Caducó el estado del origen.');
  assert.equal(source.loaded, true, 'El origen dejó de tener una canción cargada.');
  assert.equal(
    source.playing,
    true,
    'El origen dejó de reproducir; puede haber intervención manual o fin de canción.',
  );
  assert.equal(source.loading, false, 'El origen comenzó otra carga.');
  assert.equal(source.identity?.status, 'confirmed', 'El origen perdió identidad confirmada.');
  assert.equal(source.path, expected.source.path, 'Cambió el archivo del origen.');
  assert.equal(source.identity.path, expected.source.path);
  assert.ok(Number.isFinite(source.positionSeconds));
  if (previousPosition !== null)
    assert.ok(
      source.positionSeconds >= previousPosition - 0.05,
      'La posición del origen retrocedió; no se certifica continuidad con loops/seek/intervención.',
    );
  return source.positionSeconds;
}

export function assertLoadedTarget(state, targetId, path) {
  const target = state.decks.find((d) => d.id === targetId);
  assert.ok(target?.fresh && target.available, 'Caducó el destino.');
  assert.equal(target.loaded, true, 'El archivo no aparece instalado en el destino.');
  assert.equal(target.loading, false);
  assert.equal(target.playing, false, 'El destino está reproduciendo; el script no lo detendrá.');
  assert.equal(target.identity?.status, 'confirmed');
  assert.equal(target.path, path, 'Mixxx informó otra ruta en el destino.');
  assert.equal(target.identity.path, path);
  return target;
}

export function assertLoadResult(result, expected) {
  assert.equal(result.state, 'LOADED');
  assert.equal(result.loaded, true);
  assert.equal(result.prepared, false);
  assert.equal(result.playing, false);
  assert.equal(result.deckId, expected.targetId);
  assert.equal(result.path, expected.path);
  assert.equal(result.hash, expected.hash);
  assert.match(result.operationId, /^[0-9a-f-]{36}$/);
  assert.deepEqual([...result.manualSteps].sort(), ['cue', 'tempo']);
}

export async function runLive(args) {
  const config = parseLiveArgs(args);
  await mkdir(output, { recursive: true });
  const report = {
    startedAt: new Date().toISOString(),
    status: 'running',
    phase: 'preflight',
    seconds: config.seconds,
    checks: [],
    sourceSamples: [],
    progress: [],
    audioVerified: false,
    ddj200Verified: false,
    limits:
      'Solo estados observados por IPC. No comprueba ausencia de cortes de audio, cambios de volumen/EQ ni el funcionamiento físico de DDJ-200.',
  };
  let native;
  let monitorFailure;
  let interrupted = false;
  let lastSequence = 0;
  let lastPosition = null;
  let expected;
  let targetConfirmed = false;
  let cancelSent = false;
  const signal = () => {
    interrupted = true;
    native?.cancelPending();
  };
  process.once('SIGINT', signal);
  process.once('SIGTERM', signal);
  const guard = () => {
    if (interrupted)
      throw Object.assign(new Error('Prueba interrumpida; no se reintentará la carga.'), {
        code: 'CANCELLED',
      });
    if (monitorFailure) throw monitorFailure;
  };
  const until = async (predicate, timeout = 10000) => {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      guard();
      const state = native.snapshot();
      if (predicate(state)) return state;
      if (!native.socket && !native.connecting)
        throw new Error(
          `${state.message} Si otro Copilot o test está conectado, cerralo temporalmente: el socket admite un solo cliente. Comprobá también que el directorio corresponde al Mixxx experimental abierto.`,
        );
      await delay(50);
    }
    throw new Error(
      `No llegó el estado esperado: ${native.snapshot().message}. Cerrá temporalmente otro Copilot conectado y verificá el directorio IPC vigente; no se forzará su desconexión.`,
    );
  };
  try {
    console.log(
      'Esta prueba hará UNA carga real en un deck vacío autorizado. Cerrá temporalmente Copilot para dejar libre el socket.',
    );
    console.log(
      'Antes de continuar, iniciá manualmente un tema en Mixxx y dejá el otro deck vacío. Evitá cambios, loops y seek durante la observación.',
    );
    const path = await realpath(config.file);
    const info = await stat(path);
    assert.ok(
      info.isFile() && extname(path).toLowerCase() === '.mp3',
      'Indicá un archivo MP3 regular existente.',
    );
    await access(path, constants.R_OK);
    const hash = await hashFile(path);
    report.file = { path, hash, bytes: info.size };
    guard();
    native = new NativeAdapter({ directory: config.directory });
    const initial = await until((s) => s.connected);
    expected = validateReadyState(initial);
    assert.notEqual(
      expected.source.path,
      path,
      'Elegí un archivo diferente al que ya reproduce el origen.',
    );
    report.initial = initial;
    report.sourceDeck = expected.source.id;
    report.targetDeck = expected.target.id;
    report.checks.push(
      'Mixxx real con build de carga, autenticado; un origen reproduciendo con identidad y un destino vacío.',
    );
    const watch = (state) => {
      if (monitorFailure || interrupted) return;
      try {
        lastPosition = assertSourceContinues(state, expected, lastPosition);
        if (targetConfirmed) assertLoadedTarget(state, expected.target.id, path);
        if (native.sequence !== lastSequence) {
          lastSequence = native.sequence;
          report.sourceSamples.push({
            sequence: lastSequence,
            at: Date.now(),
            positionSeconds: lastPosition,
            playing: true,
          });
        }
        const op = state.operation;
        if (op && report.progress.at(-1)?.state !== op.state)
          report.progress.push({ id: op.id, state: op.state, at: Date.now(), message: op.message });
      } catch (error) {
        monitorFailure = error;
        native.cancelPending(); // Cancels only a pending transaction/client; never writes PLAY.
      }
    };
    native.on('state', watch);
    watch(initial);
    guard();
    const authorization = await native.authorizeLoad(expected.target.id);
    assert.equal(authorization.code, 'AUTHORIZED_LOAD');
    assert.equal(authorization.ok, true);
    assert.equal(authorization.session, expected.session);
    const authorized = await until((s) => s.decks[expected.target.id - 1].nativeLoadAuthorized);
    validateReadyState(authorized);
    report.checks.push(
      'Autorización de carga explícita para un deck vacío, independiente del preflight.',
    );
    const source = authorized.decks[expected.source.id - 1];
    const target = authorized.decks[expected.target.id - 1];
    report.phase = 'loading';
    console.log(
      `Solicitando ${basename(path)} → Deck ${target.id}. El Deck ${source.id} permanece bajo control manual.`,
    );
    const result = await native.prepare({
      track: { id: 'live-file', path, hash, title: basename(path), isDemo: false },
      sourceId: source.id,
      targetId: target.id,
      sourceRevision: source.revision,
      targetRevision: target.revision,
      loadOnly: true,
      isCancelled: () => interrupted || Boolean(monitorFailure),
    });
    guard();
    assertLoadResult(result, { targetId: target.id, path, hash });
    report.load = result;
    const loaded = await until((s) => {
      const d = s.decks[target.id - 1];
      return (
        d.loaded &&
        !d.loading &&
        !d.playing &&
        d.identity?.status === 'confirmed' &&
        d.path === path
      );
    });
    assertLoadedTarget(loaded, target.id, path);
    targetConfirmed = true;
    report.checks.push(
      'LOADED confirma operación, ruta y SHA-256 solicitados; telemetría confirma destino pausado con la misma identidad. No es READY.',
    );
    report.phase = 'observing';

    // Negative test: the now-occupied target has no grant. The server must reject
    // this fresh request BEFORE its loader. It requests the SAME file, never another song.
    await assert.rejects(
      native.request('load', { ...native.context(), deckId: target.id, path, hash }),
      { code: 'DECK_BUSY' },
    );
    guard();
    report.checks.push(
      'Reintento sobre el destino ocupado rechazado por el servidor con DECK_BUSY.',
    );
    cancelSent = true;
    const cancelled = await native.request('cancel');
    assert.equal(cancelled.code, 'CANCELLED');
    report.checks.push(
      'Cancelar después del commit revoca permisos; no solicita STOP ni elimina el archivo cargado.',
    );
    console.log(
      `Archivo cargado, BPM/CUE manuales. Observando ${config.seconds} s; no se iniciará reproducción en el destino.`,
    );
    const observeStart = Date.now();
    const sequenceStart = native.sequence;
    const positionStart = lastPosition;
    while (Date.now() - observeStart < config.seconds * 1000) {
      guard();
      watch(native.snapshot());
      guard();
      await delay(100);
    }
    guard();
    assert.ok(
      native.sequence - sequenceStart >= config.seconds * 2,
      'Frecuencia de telemetría insuficiente.',
    );
    assert.ok(
      lastPosition > positionStart + 0.2,
      'PLAY siguió marcado, pero no se observó avance de la posición del origen.',
    );
    report.observation = {
      elapsedMs: Date.now() - observeStart,
      messages: native.sequence - sequenceStart,
      sourcePositionStart: positionStart,
      sourcePositionEnd: lastPosition,
    };
    report.final = native.snapshot();
    report.checks.push(
      'Origen conservó identidad/PLAY y avanzó sin retrocesos observados; destino siguió cargado y pausado tras el rechazo y la cancelación.',
    );
    report.status = 'passed';
    console.log(
      'OK técnico de carga real y telemetría. Audio, mezcla y DDJ-200 NO validados por este script.',
    );
  } catch (error) {
    report.status = report.phase === 'preflight' ? 'not_run' : 'failed';
    report.error = { code: error.code ?? null, message: error.message };
    console.error(
      `Prueba ${report.status === 'not_run' ? 'no iniciada' : 'fallida'}: ${error.message}`,
    );
    process.exitCode = interrupted ? 130 : 1;
  } finally {
    if (native) {
      native.removeAllListeners('state');
      if (native.session && !cancelSent) {
        try {
          await native.request('cancel');
        } catch {
          /* Closing the socket also revokes its session. */
        }
      }
      native.close();
    }
    process.removeListener('SIGINT', signal);
    process.removeListener('SIGTERM', signal);
    report.endedAt = new Date().toISOString();
    await writeFile(join(output, 'load-live-report.json'), JSON.stringify(report, null, 2) + '\n');
    console.log(
      `Reporte local: ${join(output, 'load-live-report.json')}. Mixxx sigue bajo tu control; no se cerró ni se expulsó ninguna canción.`,
    );
  }
  return report;
}

// Importing this module for pure helper tests cannot connect to or control Mixxx.
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  await runLive(process.argv.slice(2));
}
