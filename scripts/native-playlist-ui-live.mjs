// Second REAL playlist cycle. Requires a successful first UI load report and
// the DJ's manual transition/ejection. Never PLAY/STOP/eject or edit history.
import assert from 'node:assert/strict';
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { hashFile } from '../backend/library.mjs';
import { SCENARIO_FILES, assertRealUiState } from './native-load-ui-live.mjs';
import {
  validateReadyState,
  assertSourceContinues,
  assertLoadedTarget,
  assertLoadResult,
} from './native-load-live.mjs';

const usage =
  'Uso: node scripts/native-playlist-ui-live.mjs DIRECTORIO_IPC REPORTE_UI_A [segundos: 5..300] --load-next';
const delay = (ms) => new Promise((r) => setTimeout(r, ms));
export function parsePlaylistUiArgs(args) {
  if (args.at(-1) !== '--load-next') throw new Error(usage);
  const values = args.slice(0, -1);
  const [directory, firstReport, duration = '15'] = values;
  const seconds = Number(duration);
  if (
    values.length < 2 ||
    values.length > 3 ||
    !directory ||
    !firstReport ||
    values.some((v) => v.startsWith('--')) ||
    !Number.isInteger(seconds) ||
    seconds < 5 ||
    seconds > 300
  )
    throw new Error(usage);
  return { directory: resolve(directory), firstReport: resolve(firstReport), seconds };
}

export function assertFirstCycle(report) {
  assert.equal(report.status, 'passed', 'La prueba A debe haber terminado correctamente.');
  assert.equal(report.mode, 'one-ui-load');
  assert.equal(report.loadAttempted, true);
  assert.ok(report.initial.sessionId && report.final.sessionId === report.initial.sessionId);
  assert.ok(typeof report.final.playlistId === 'string' && report.final.playlistId);
  assert.equal(report.tracks.length, 3);
  assert.equal(new Set(report.tracks.map((t) => t.id)).size, 3);
  for (const [index, track] of report.tracks.entries()) {
    assert.ok(typeof track.id === 'string' && track.id);
    assert.equal(basename(track.path), SCENARIO_FILES[index].name);
    assert.equal(track.hash, SCENARIO_FILES[index].hash);
    assert.equal(track.isDemo, false);
  }
  const tracks = report.tracks;
  assertLoadResult(report.load, { targetId: 2, path: tracks[1].path, hash: tracks[1].hash });
  assert.deepEqual(
    report.final.queue.map((t) => t.id),
    tracks.map((t) => t.id),
  );
  assert.ok(
    report.final.history.some(
      (h) =>
        h.session_id === report.final.sessionId &&
        h.track_id === tracks[0].id &&
        h.mode === 'native' &&
        h.identity_source === 'confirmed' &&
        h.deck_id === 1,
    ),
    'Falta evidencia del historial nativo de El Original.',
  );
  return { tracks, sessionId: report.final.sessionId, playlistId: report.final.playlistId };
}

export function assertSecondCycleSource(state, context) {
  const native = assertRealUiState(state);
  assert.equal(state.sessionId, context.sessionId, 'Cambió la sesión persistente de Copilot.');
  assert.equal(state.playlistId, context.playlistId);
  assert.deepEqual(
    state.queue.map((t) => t.id),
    context.tracks.map((t) => t.id),
  );
  assert.ok(
    state.playedIds.includes(context.tracks[0].id),
    'El historial real de El Original no se conservó.',
  );
  try {
    const expected = validateReadyState(native);
    assert.equal(
      expected.source.id,
      2,
      'Iniciá Orgullosa manualmente en Deck 2 y dejá Deck 1 vacío.',
    );
    assert.equal(expected.target.id, 1);
    assert.equal(
      expected.source.path,
      context.tracks[1].path,
      `Archivo incorrecto en Deck 2. Actual: ${expected.source.path}. Requerido: ${context.tracks[1].path}.`,
    );
    assert.ok(
      native.decks.every((d) => !d.nativeLoadAuthorized),
      'Se requiere una sesión sin permisos previos.',
    );
    return expected;
  } catch (error) {
    throw Object.assign(new Error(error.message), { code: 'LOAD_PRECONDITION' });
  }
}

export function assertSecondCycleLinked(state, context) {
  const expected = assertSecondCycleSource(state, context);
  assert.equal(expected.source.trackId, context.tracks[1].id);
  assert.equal(expected.source.identity.libraryLinked, true);
  assert.ok(
    state.playedIds.includes(context.tracks[1].id),
    'Orgullosa todavía no tiene reproducción confirmada.',
  );
  assert.equal(
    state.recommendation?.track.id,
    context.tracks[2].id,
    'La próxima canción debe ser 18 Kilates, sin repetir El Original ni Orgullosa.',
  );
  return expected;
}

export async function runPlaylistUiLive(args) {
  const config = parsePlaylistUiArgs(args);
  const output = 'artifacts/native-3.2';
  await mkdir(output, { recursive: true });
  const report = {
    startedAt: new Date().toISOString(),
    mode: 'second-playlist-ui-load',
    status: 'running',
    phase: 'preflight',
    loadAttempted: false,
    seconds: config.seconds,
    checks: [],
    progress: [],
    samples: [],
    audioVerified: false,
    ddj200Verified: false,
    limits:
      'Segunda carga automática después de transición y expulsión manuales. No certifica audio físico ni DDJ-200. BPM y CUE manuales.',
  };
  let app, page, context, expected, targetConfirmed;
  let previousPosition = null;
  let lastReceivedAt = 0;
  let interrupted = false;
  const onSignal = () => {
    interrupted = true;
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  const guard = () => {
    if (interrupted) throw new Error('Prueba interrumpida; no se reintentará la carga.');
  };
  const read = async () => {
    guard();
    const state = await page.evaluate(() => window.copilot.snapshot());
    if (expected) {
      previousPosition = assertSourceContinues(state.connection, expected, previousPosition);
      if (targetConfirmed) assertLoadedTarget(state.connection, 1, context.tracks[2].path);
    }
    const op = state.connection.operation;
    if (op && report.progress.at(-1)?.state !== op.state)
      report.progress.push({ id: op.id, state: op.state, at: Date.now() });
    if (state.connection.mode === 'native' && state.connection.receivedAt !== lastReceivedAt) {
      lastReceivedAt = state.connection.receivedAt;
      report.samples.push({
        at: Date.now(),
        receivedAt: lastReceivedAt,
        auto: state.engine.auto,
        decks: state.connection.decks.map((d) => ({
          id: d.id,
          path: d.path,
          playing: d.playing,
          positionSeconds: d.positionSeconds,
        })),
      });
    }
    return state;
  };
  const until = async (
    predicate,
    timeout = 10000,
    message = 'No llegó el estado esperado; verificá la sesión IPC y que no haya otro Copilot conectado.',
  ) => {
    const end = Date.now() + timeout;
    while (Date.now() < end) {
      const state = await read();
      if (predicate(state)) return state;
      await delay(50);
    }
    throw new Error(message);
  };
  try {
    const first = JSON.parse(await readFile(config.firstReport, 'utf8'));
    context = assertFirstCycle(first);
    report.firstReport = config.firstReport;
    report.firstOperationId = first.load.operationId;
    report.sessionId = context.sessionId;
    report.tracks = context.tracks;
    const dataDir = await realpath(first.dataDir);
    assert.equal(dataDir, resolve(first.dataDir));
    assert.equal(
      dirname(dataDir),
      await realpath(tmpdir()),
      'Solo se permite reutilizar el directorio temporal de la prueba A.',
    );
    assert.ok(basename(dataDir).startsWith('dj-copilot-load-ui-'));
    const info = await lstat(dataDir);
    assert.equal(info.uid, process.getuid());
    assert.equal(info.mode & 0o777, 0o700);
    const dbPath = join(dataDir, 'library.sqlite');
    assert.ok((await lstat(dbPath)).isFile(), 'La base temporal no puede ser un enlace.');
    const db = new DatabaseSync(dbPath, { readOnly: true });
    try {
      assert.equal(
        JSON.parse(db.prepare('SELECT value FROM settings WHERE key=?').get('sessionId').value),
        context.sessionId,
      );
      const original = db
        .prepare(
          'SELECT mode,identity_source,deck_id FROM history WHERE session_id=? AND track_id=?',
        )
        .get(context.sessionId, context.tracks[0].id);
      assert.deepEqual(
        { ...original },
        { mode: 'native', identity_source: 'confirmed', deck_id: 1 },
      );
    } finally {
      db.close();
    }
    for (const track of context.tracks)
      assert.equal(await hashFile(track.path), track.hash, `Cambió ${track.path}`);
    report.dataDir = dataDir;
    report.checks.push(
      'Reporte A aprobado, misma base temporal y sesión persistente; historial confirmado de El Original y hashes de los tres MP3 conservados. No se alteró artificialmente el historial.',
    );
    console.log(
      'Prueba B: Orgullosa debe reproducirse manualmente en Deck 2 y Deck 1 debe estar vacío. Se autorizará UNA carga automática de 18 Kilates; nunca PLAY/STOP/expulsión.',
    );
    guard();
    const env = {
      ...process.env,
      DJ_COPILOT_NATIVE_DIR: config.directory,
      DJ_COPILOT_DATA_DIR: dataDir,
      DJ_COPILOT_DEV: '0',
    };
    delete env.ELECTRON_RUN_AS_NODE;
    const { _electron: electron } = await import('playwright');
    report.phase = 'desktop';
    app = await electron.launch({
      args: ['electron/main.mjs'],
      env,
      chromiumSandbox: true,
      timeout: 30000,
    });
    page = await app.firstWindow();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.getByRole('heading', { name: 'Tu cabina, en control.' }).waitFor();
    const startup = await read();
    assert.equal(startup.sessionId, context.sessionId);
    assert.equal(startup.engine.auto, false);
    await page.getByRole('button', { name: 'Conexión', exact: true }).click();
    await page.getByRole('button', { name: /Mixxx nativo · prototipo/ }).click();
    const connected = await until((s) => s.connection.mode === 'native' && s.connection.connected);
    report.initial = connected;
    report.phase = 'load-preflight';
    assertSecondCycleSource(connected, context);
    const linked = await until(
      (s) => {
        assertSecondCycleSource(s, context);
        return (
          s.connection.decks[1].identity.libraryLinked && s.playedIds.includes(context.tracks[1].id)
        );
      },
      10000,
      'Orgullosa coincide, pero su vínculo/historial nativo aún no está confirmado. No se activó la automatización.',
    );
    expected = assertSecondCycleLinked(linked, context);
    previousPosition = expected.source.positionSeconds;
    report.checks.push(
      'Orgullosa identificada y reproduciendo en Deck 2, Deck 1 vacío; historial conserva El Original y añade Orgullosa por telemetría real. La recomendación es 18 Kilates.',
    );
    await page.getByRole('button', { name: 'Cabina', exact: true }).click();
    report.phase = 'automation';
    await page.getByRole('switch', { name: 'Preparación automática', exact: true }).click();
    await until((s) => s.engine.auto && s.engine.autoScope === 'load');
    const noGrantUntil = Date.now() + 750;
    while (Date.now() < noGrantUntil) {
      const s = await read();
      assertRealUiState(s, { expectedAuto: true });
      assert.equal(s.connection.operation, null);
      assert.equal(s.connection.decks[0].loaded, false);
      assert.ok(s.connection.decks.every((d) => !d.nativeLoadAuthorized));
      assert.equal(s.recommendation?.track.id, context.tracks[2].id);
      await delay(100);
    }
    report.checks.push(
      'Automatización activada con alcance solo carga: permaneció sin cargar mientras el destino no tenía autorización.',
    );
    guard();
    report.phase = 'loading';
    report.loadAttempted = true;
    await page.getByRole('button', { name: 'Autorizar una carga en Deck 1', exact: true }).click();
    // Do not click Cargar siguiente: the production playlist engine must react.
    const loaded = await until(
      (s) => {
        const op = s.connection.operation;
        if (op && !['REQUESTED', 'PREPARING', 'LOADING', 'LOADED'].includes(op.state))
          throw new Error(`${op.state}: ${op.message}`);
        return op?.state === 'LOADED' && !s.engine.pending;
      },
      35000,
      'La automatización no confirmó la carga de 18 Kilates tras autorizar Deck 1.',
    );
    assertRealUiState(loaded, { expectedAuto: true });
    assertLoadResult(loaded.connection.operation, {
      targetId: 1,
      path: context.tracks[2].path,
      hash: context.tracks[2].hash,
    });
    assert.notEqual(loaded.connection.operation.operationId, first.load.operationId);
    report.load = loaded.connection.operation;
    await until(
      (s) =>
        s.connection.decks[0].path === context.tracks[2].path &&
        s.connection.decks[0].identity.libraryLinked,
    );
    assertLoadedTarget((await read()).connection, 1, context.tracks[2].path);
    targetConfirmed = true;
    await page
      .getByRole('heading', { name: 'Archivo cargado · preparación manual pendiente', exact: true })
      .waitFor();
    assert.equal(
      await page
        .getByRole('button', { name: 'Autorizar una carga en Deck 1', exact: true })
        .isDisabled(),
      true,
    );
    report.checks.push(
      'El motor automático eligió y cargó 18 Kilates en Deck 1 tras un solo permiso, sin pulsar Cargar siguiente. ACK verifica operación nueva, ruta/hash exactos y pausa; UI muestra LOADED, BPM/CUE pendientes.',
    );
    report.phase = 'observing';
    const samplesStart = report.samples.length;
    const positionStart = previousPosition;
    const end = Date.now() + config.seconds * 1000;
    while (Date.now() < end) {
      const s = await read();
      assertRealUiState(s, { expectedAuto: true });
      assert.equal(
        s.connection.operation?.operationId,
        report.load.operationId,
        'La automatización inició otra operación inesperada.',
      );
      assert.equal(s.engine.pending, false);
      assert.equal(s.recommendation, null, 'No debe repetir ni saltar a otro tema.');
      assert.ok(s.connection.decks.every((d) => !d.nativeLoadAuthorized));
      await delay(100);
    }
    assert.ok(report.samples.length - samplesStart >= config.seconds * 2);
    assert.ok(previousPosition > positionStart + 0.2);
    report.observation = {
      messages: report.samples.length - samplesStart,
      sourcePositionStart: positionStart,
      sourcePositionEnd: previousPosition,
    };
    await page.screenshot({ path: join(output, 'playlist-ui.png'), fullPage: true });
    report.checks.push(
      `${config.seconds} segundos de origen avanzando y destino pausado, sin permiso reutilizado, nueva carga ni recomendación repetida.`,
    );
    const beforeReconnect = await read();
    expected = null;
    await page.getByRole('button', { name: 'Conexión', exact: true }).click();
    await page.getByRole('button', { name: 'Reiniciar puente', exact: true }).click();
    const recovered = await until(
      (s) => s.connection.connected && s.connection.session !== beforeReconnect.connection.session,
    );
    assertRealUiState(recovered);
    assert.equal(recovered.sessionId, context.sessionId);
    assert.equal(recovered.connection.operation, null);
    assert.equal(recovered.engine.pending, false);
    assert.ok(
      recovered.connection.decks.every((d) => !d.nativeAuthorized && !d.nativeLoadAuthorized),
    );
    assertLoadedTarget(recovered.connection, 1, context.tracks[2].path);
    assertSourceContinues(
      recovered.connection,
      { source: beforeReconnect.connection.decks[1], session: recovered.connection.session },
      previousPosition,
    );
    report.final = recovered;
    report.checks.push(
      'Reconexión desde UI con nueva sesión IPC, misma sesión de biblioteca, automatización apagada, sin permisos ni operación antigua.',
    );
    assert.deepEqual(errors, []);
    report.status = 'passed';
    console.log(
      'OK técnico del segundo ciclo automático de playlist real. Audio y DDJ-200 requieren validación humana.',
    );
  } catch (error) {
    report.status =
      report.phase === 'preflight' ||
      (report.phase === 'load-preflight' &&
        !report.loadAttempted &&
        error.code === 'LOAD_PRECONDITION')
        ? 'not_run'
        : 'failed';
    report.error = { message: error.message, code: error.code ?? null };
    process.exitCode = interrupted ? 130 : 1;
    console.error(error);
  } finally {
    if (app) await app.close();
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    report.endedAt = new Date().toISOString();
    await writeFile(
      join(output, 'playlist-ui-report.json'),
      JSON.stringify(report, null, 2) + '\n',
    );
    console.log(
      `Reporte: ${join(output, 'playlist-ui-report.json')}. Mixxx continúa bajo control manual.`,
    );
  }
  return report;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  await runPlaylistUiLive(process.argv.slice(2));
