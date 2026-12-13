// Production Electron + REAL Mixxx. Default: observation only.
// --load explicitly requests ONE load through the visible UI; the DJ must have
// started El Original manually and left Deck 2 empty. Never PLAY/STOP/eject.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, realpath, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { hashFile } from '../backend/library.mjs';
import { NATIVE_LOAD_BUILD } from '../adapters/native/protocol.mjs';
import {
  validateReadyState,
  assertSourceContinues,
  assertLoadedTarget,
  assertLoadResult,
} from './native-load-live.mjs';

export const SCENARIO_FILES = [
  {
    name: 'El Original - Te Hago El Amor - Extended Mix.mp3',
    hash: 'b8740ec562d7d1f6f1b8f8f0c03fdd8cdb75f3b56cfffbae0303e94a8ab994b3',
  },
  {
    name: 'Eh Guacho - Orgullosa 2k26 - Dj Luc14no Antileo Ft Dj Cossio.mp3',
    hash: '07ab7991f243b97269bd4c733dd9fb69eb6b5a8700f342c80f6dcdf3f6e220dd',
  },
  {
    name: '18 Kilates - Me Olvide De Ti - Dj Rodrigo Chain.mp3',
    hash: '91bf3853930a5893f41f8f7a5b1379fdd6adb13699ef6ca6ddaffa4968dcf1b4',
  },
];
const usage =
  'Uso: node scripts/native-load-ui-live.mjs DIRECTORIO_IPC CARPETA_MP3 [segundos: 5..300] [--load]';
const delay = (ms) => new Promise((r) => setTimeout(r, ms));

export function parseUiArgs(args) {
  const load = args.at(-1) === '--load';
  const values = load ? args.slice(0, -1) : args;
  const [directory, music, duration = '15'] = values;
  const seconds = Number(duration);
  if (
    values.length < 2 ||
    values.length > 3 ||
    !directory ||
    !music ||
    values.some((v) => v.startsWith('--')) ||
    !Number.isInteger(seconds) ||
    seconds < 5 ||
    seconds > 300
  )
    throw new Error(usage);
  return { directory: resolve(directory), music: resolve(music), seconds, load };
}

export function assertRealUiState(state, { expectedAuto = false } = {}) {
  const native = state.connection;
  assert.equal(native.mode, 'native');
  assert.equal(native.connected, true, native.message);
  assert.equal(native.provider, 'mixxx-2.5.6');
  assert.equal(native.fixture, false);
  assert.equal(native.build, NATIVE_LOAD_BUILD);
  assert.equal(native.capabilities.loadByPath, true);
  assert.equal(native.capabilities.tempo, false);
  assert.equal(native.capabilities.cue, false);
  assert.equal(native.decks.length, 2);
  assert.ok(native.decks.every((d) => d.available && d.fresh));
  assert.equal(state.engine.auto, expectedAuto, 'Estado de automatización inesperado.');
  assert.equal(state.engine.safeMode, true);
  return native;
}

export function assertUiLoadSource(state, tracks) {
  const native = assertRealUiState(state);
  try {
    const expected = validateReadyState(native);
    assert.equal(expected.source.id, 1, 'Iniciá El Original manualmente en Deck 1.');
    assert.equal(expected.target.id, 2);
    assert.equal(
      expected.source.path,
      tracks[0].path,
      `El Deck 1 reproduce otro archivo. Actual: ${expected.source.path}. Requerido: ${tracks[0].path}. Cargá e iniciá manualmente el archivo requerido; no se autorizó ninguna carga.`,
    );
    return expected;
  } catch (error) {
    throw Object.assign(new Error(error.message), { code: 'LOAD_PRECONDITION' });
  }
}

export function assertUiLoadContext(state, tracks) {
  const expected = assertUiLoadSource(state, tracks);
  assert.equal(
    expected.source.trackId,
    tracks[0].id,
    'Falta vincular la identidad a la biblioteca.',
  );
  assert.equal(expected.source.identity.libraryLinked, true);
  assert.deepEqual(
    state.queue.map((t) => t.id),
    tracks.map((t) => t.id),
  );
  assert.equal(state.recommendation?.track.id, tracks[1].id, 'La siguiente debe ser Orgullosa.');
  return expected;
}

export async function runUiLive(args) {
  const config = parseUiArgs(args);
  const output = 'artifacts/native-3.2';
  await mkdir(output, { recursive: true });
  const report = {
    startedAt: new Date().toISOString(),
    mode: config.load ? 'one-ui-load' : 'observe-only',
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
      'Telemetría y UI reales; no certifica sonido, DDJ-200 ni dos ciclos de playlist. BPM/CUE manuales. Datos de Copilot en directorio temporal.',
  };
  let app, page, expected, targetConfirmed;
  let interrupted = false;
  let previousPosition = null;
  let lastReceivedAt = 0;
  const onSignal = () => {
    interrupted = true;
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  const guard = () => {
    if (interrupted) throw new Error('Prueba interrumpida; no se reintentará la carga.');
  };
  let tracks;
  const read = async () => {
    guard();
    const state = await page.evaluate(() => window.copilot.snapshot());
    if (expected) {
      previousPosition = assertSourceContinues(state.connection, expected, previousPosition);
      if (targetConfirmed) assertLoadedTarget(state.connection, 2, tracks[1].path);
    }
    const operation = state.connection.operation;
    if (operation && report.progress.at(-1)?.state !== operation.state)
      report.progress.push({ id: operation.id, state: operation.state, at: Date.now() });
    if (state.connection.mode === 'native' && state.connection.receivedAt !== lastReceivedAt) {
      lastReceivedAt = state.connection.receivedAt;
      report.samples.push({
        at: Date.now(),
        receivedAt: lastReceivedAt,
        connected: state.connection.connected,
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
  const until = async (predicate, timeout = 10000, timeoutMessage) => {
    const deadline = Date.now() + timeout;
    let state;
    while (Date.now() < deadline) {
      state = await read();
      if (predicate(state)) return state;
      await delay(50);
    }
    throw new Error(
      timeoutMessage ||
        `No llegó el estado esperado: ${state?.connection?.message || 'sin estado'}. Usá la sesión IPC vigente y dejá cerrado otro Copilot: se admite un cliente.`,
    );
  };
  try {
    console.log(
      config.load
        ? 'Prueba UI con UNA carga real: Deck 1 debe reproducir El Original y Deck 2 estar vacío. No se pulsa PLAY ni se expulsan temas.'
        : 'Prueba UI de observación: no autoriza ni carga canciones; no controla reproducción.',
    );
    const music = await realpath(config.music);
    assert.ok((await stat(music)).isDirectory());
    report.files = [];
    for (const file of SCENARIO_FILES) {
      const path = await realpath(join(music, file.name));
      const hash = await hashFile(path);
      assert.equal(hash, file.hash, `Cambió la identidad del MP3: ${file.name}`);
      report.files.push({ path, hash });
    }
    guard();
    const dataDir = await mkdtemp(join(tmpdir(), 'dj-copilot-load-ui-'));
    report.dataDir = dataDir;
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
    assert.equal(await page.evaluate(() => typeof window.require), 'undefined');
    // Only the folder selection is deterministic; the production importer parses
    // and hashes real files and writes exclusively to this fresh temporary DB.
    await app.evaluate(({ dialog }, directory) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [directory] });
    }, music);
    await page.getByRole('button', { name: 'Importar música', exact: true }).click();
    const imported = await until(
      (s) =>
        !s.importing &&
        report.files.every((file) =>
          s.tracks.some((t) => t.path === file.path && t.hash === file.hash && !t.isDemo),
        ),
      120000,
    );
    tracks = report.files.map((file) => imported.tracks.find((t) => t.path === file.path));
    report.import = imported.importProgress;
    report.tracks = tracks;
    for (const track of tracks) {
      assert.equal(imported.tracks.filter((t) => t.title === track.title).length, 1);
      assert.ok(track.duration > 0);
    }
    await page.getByRole('button', { name: 'Crear playlist', exact: true }).click();
    await page.getByLabel('Nombre', { exact: true }).fill('Validación real 3.2 · tres MP3');
    await page.getByRole('button', { name: 'Crear playlist', exact: true }).last().click();
    await until((s) =>
      s.playlists.some((p) => p.id === s.playlistId && p.name === 'Validación real 3.2 · tres MP3'),
    );
    await page
      .getByRole('button', { name: /Biblioteca/ })
      .first()
      .click();
    for (const [index, track] of tracks.entries()) {
      await page.getByLabel('Buscar canciones').fill(track.title);
      await page
        .getByRole('button', { name: `Agregar ${track.title} a playlist`, exact: true })
        .click();
      await until((s) => s.queue[index]?.id === track.id);
    }
    const queued = await read();
    assert.deepEqual(
      queued.queue.map((t) => t.id),
      tracks.map((t) => t.id),
    );
    report.checks.push(
      'Importación real de los MP3 y playlist El Original → Orgullosa → 18 Kilates mediante la UI, con hashes verificados y SQLite temporal.',
    );

    await page.getByRole('button', { name: 'Conexión', exact: true }).click();
    await page.getByRole('button', { name: /Mixxx nativo · prototipo/ }).click();
    const connected = await until((s) => s.connection.mode === 'native' && s.connection.connected);
    assertRealUiState(connected);
    report.initial = connected;
    report.phase = 'connected';
    await page.getByRole('button', { name: 'Cabina', exact: true }).click();
    assert.equal(
      await page.getByRole('switch', { name: 'Preparación automática' }).isDisabled(),
      false,
    );
    assert.equal(
      await page
        .getByRole('switch', { name: 'Preparación automática' })
        .getAttribute('aria-checked'),
      'false',
    );
    report.checks.push(
      'Electron de producción conectado al build real de carga: dos decks recientes, carga disponible, BPM/CUE bloqueados y automatización apagada.',
    );

    if (config.load) {
      report.phase = 'load-preflight';
      assertUiLoadSource(await read(), tracks);
      const linked = await until(
        (s) => {
          assertUiLoadSource(s, tracks);
          return s.connection.decks[0].identity.libraryLinked;
        },
        10000,
        'El archivo del origen coincide, pero Copilot no confirmó su vínculo con la biblioteca importada. No se autorizó ninguna carga; revisá su ruta y SHA-256.',
      );
      expected = assertUiLoadContext(linked, tracks);
      previousPosition = expected.source.positionSeconds;
      report.phase = 'authorizing';
      await page
        .getByRole('button', { name: 'Autorizar una carga en Deck 2', exact: true })
        .click();
      const authorized = await until((s) => s.connection.decks[1].nativeLoadAuthorized);
      assertUiLoadContext(authorized, tracks);
      guard();
      report.phase = 'loading';
      report.loadAttempted = true;
      await page.getByRole('button', { name: 'Cargar siguiente', exact: true }).click();
      const loaded = await until((s) => {
        const op = s.connection.operation;
        if (op && !['REQUESTED', 'PREPARING', 'LOADING', 'LOADED'].includes(op.state))
          throw new Error(`${op.state}: ${op.message}`);
        return op?.state === 'LOADED' && !s.engine.pending;
      }, 35000);
      assertLoadResult(loaded.connection.operation, { targetId: 2, ...report.files[1] });
      await until(
        (s) =>
          s.connection.decks[1].path === tracks[1].path &&
          s.connection.decks[1].identity.libraryLinked,
      );
      assertLoadedTarget((await read()).connection, 2, tracks[1].path);
      targetConfirmed = true;
      report.load = loaded.connection.operation;
      await page
        .getByRole('heading', {
          name: 'Archivo cargado · preparación manual pendiente',
          exact: true,
        })
        .waitFor();
      assert.equal(
        await page
          .getByRole('button', { name: 'Autorizar una carga en Deck 2', exact: true })
          .isDisabled(),
        true,
      );
      assert.equal(
        await page.getByRole('button', { name: 'Cargar siguiente', exact: true }).isDisabled(),
        true,
      );
      report.checks.push(
        'Autorizar y Cargar siguiente desde React → Electron → motor de playlist → IPC → Mixxx: Orgullosa confirmada por ID/ruta/hash y pausada; UI muestra LOADED y nunca READY.',
      );
    }

    report.phase = 'observing';
    const samplesStart = report.samples.length;
    const positionStart = previousPosition;
    const deadline = Date.now() + config.seconds * 1000;
    while (Date.now() < deadline) {
      const state = await read();
      assertRealUiState(state);
      assert.equal(state.connection.session, connected.connection.session);
      if (!config.load) {
        assert.equal(state.connection.operation, null);
        assert.ok(state.connection.decks.every((d) => !d.nativeLoadAuthorized));
      }
      await delay(100);
    }
    assert.ok(
      report.samples.length - samplesStart >= config.seconds * 2,
      'Telemetría insuficiente.',
    );
    if (config.load) assert.ok(previousPosition > positionStart + 0.2, 'No avanzó el origen.');
    report.observation = {
      messages: report.samples.length - samplesStart,
      sourcePositionStart: positionStart,
      sourcePositionEnd: previousPosition,
    };
    await page.screenshot({
      path: join(output, config.load ? 'load-ui.png' : 'observe-ui.png'),
      fullPage: true,
    });
    report.checks.push(
      `Telemetría/UI frescas durante ${config.seconds} segundos; no constituye validación audible.`,
    );

    // Recreate only this application's adapter/session. No Mixxx process or
    // playback control is touched. An old LOADED badge must not survive reconnect.
    const beforeReconnect = await read();
    expected = null;
    await page.getByRole('button', { name: 'Conexión', exact: true }).click();
    await page.getByRole('button', { name: 'Reiniciar puente', exact: true }).click();
    const recovered = await until(
      (s) => s.connection.connected && s.connection.session !== beforeReconnect.connection.session,
    );
    assertRealUiState(recovered);
    assert.equal(recovered.connection.operation, null);
    assert.equal(recovered.engine.pending, false);
    assert.ok(
      recovered.connection.decks.every((d) => !d.nativeAuthorized && !d.nativeLoadAuthorized),
    );
    if (config.load) {
      assertLoadedTarget(recovered.connection, 2, tracks[1].path);
      assertSourceContinues(
        recovered.connection,
        { source: beforeReconnect.connection.decks[0], session: recovered.connection.session },
        previousPosition,
      );
    }
    report.final = recovered;
    report.checks.push(
      'Reinicio del adaptador desde la UI: nueva sesión autenticada, sin permisos ni operación antigua y automatización apagada.',
    );
    assert.deepEqual(errors, []);
    report.status = 'passed';
    console.log(
      `OK: ${report.mode}. Audio físico y DDJ-200 pendientes; no se inició reproducción.`,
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
    if (app) await app.close(); // Closes only this isolated test Electron client.
    report.endedAt = new Date().toISOString();
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    const name = config.load ? 'load-ui-report.json' : 'observe-ui-report.json';
    await writeFile(join(output, name), JSON.stringify(report, null, 2) + '\n');
    console.log(`Reporte: ${join(output, name)}. Mixxx permanece bajo control del DJ.`);
  }
  return report;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url)
  await runUiLive(process.argv.slice(2));
