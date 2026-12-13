// Contract tests with synthetic messages: these do not run Mixxx or decode MP3.
import test from 'node:test';
import assert from 'node:assert/strict';
import { NativeAdapter } from '../adapters/native/adapter.mjs';
import {
  NATIVE_BUILD,
  NATIVE_LOAD_BUILD,
  NATIVE_LOAD_TRANSACTION,
  validateNativeState,
} from '../adapters/native/protocol.mjs';
import { PreparationEngine } from '../core/engine.mjs';
import { CopilotApplication } from '../backend/application.mjs';
import { SimulatorAdapter } from '../adapters/simulator.mjs';

const session = '12345678-1234-1234-1234-123456789abc';
const track = {
  id: 'next',
  title: 'Siguiente de prueba',
  artist: 'Prueba',
  path: '/music/next.mp3',
  hash: 'a'.repeat(64),
  isDemo: false,
  cueSeconds: null,
  bpm: null,
};
const empty = (id) => ({
  id,
  available: true,
  revision: 1,
  loaded: false,
  playing: false,
  loading: false,
  path: null,
  title: '',
  artist: '',
  bpm: null,
  originalBpm: null,
  duration: null,
  positionSeconds: 0,
  tempoRatio: 1,
  cueSeconds: null,
});
function rig(
  t,
  {
    build = NATIVE_LOAD_BUILD,
    provider = 'mixxx-2.5.6',
    allowFixture = false,
    capabilities = { loadByPath: true, transaction: NATIVE_LOAD_TRANSACTION },
  } = {},
) {
  const writes = [];
  const adapter = new NativeAdapter({
    start: false,
    allowFixture,
    resolveTrack: async (path) => ({ id: path === '/music/current.mp3' ? 'current' : 'next' }),
  });
  t.after(() => adapter.close());
  adapter.helloId = 'hello';
  adapter.receive({
    type: 'reply',
    id: 'hello',
    ok: true,
    code: 'HELLO',
    session,
    value: { protocol: 1, provider, build, capabilities },
  });
  const decks = [empty(1), empty(2)];
  Object.assign(decks[0], {
    loaded: true,
    playing: true,
    path: '/music/current.mp3',
    title: 'Actual',
    duration: 180,
    bpm: 100,
    originalBpm: 100,
  });
  const raw = {
    type: 'state',
    session,
    sequence: 1,
    sentAt: Date.now(),
    decks,
    authorizedDeck: 0,
    authorizedUntil: 0,
    loadAuthorizedDeck: 2,
    loadAuthorizedUntil: Date.now() + 10000,
  };
  if (adapter.session) adapter.receive(raw);
  adapter.socket = {
    write: (line) => writes.push(JSON.parse(line)),
    removeAllListeners() {},
    destroy() {},
  };
  const options = {
    track,
    sourceId: 1,
    targetId: 2,
    sourceRevision: 1,
    targetRevision: 1,
    loadOnly: true,
    isCancelled: () => false,
  };
  const terminal = (request, patch = {}, ok = true) =>
    adapter.receive({
      type: 'reply',
      session,
      id: request.id,
      ok,
      code: ok ? 'LOADED' : 'STATE_CHANGED',
      message: 'Resultado de prueba',
      value: {
        operationId: request.id,
        deckId: 2,
        path: track.path,
        hash: track.hash,
        loaded: true,
        prepared: false,
        playing: false,
        state: 'LOADED',
        manualSteps: ['tempo', 'cue'],
        ...patch,
      },
    });
  return { adapter, writes, raw, options, terminal };
}

test('solo el build, proveedor y transacción revisados habilitan carga', (t) => {
  for (const options of [
    { build: NATIVE_BUILD },
    { capabilities: { loadByPath: true } },
    { capabilities: { loadByPath: true, transaction: 'otra-transaccion' } },
    { capabilities: { loadByPath: false, transaction: NATIVE_LOAD_TRANSACTION } },
    { provider: 'fixture-only', allowFixture: true },
  ])
    assert.equal(rig(t, options).adapter.snapshot().capabilities.loadByPath, false);
  assert.equal(rig(t).adapter.snapshot().capabilities.loadByPath, true);
});

test('el build de carga exige campos de autorización válidos; observer permanece compatible', (t) => {
  const { raw } = rig(t);
  for (const patch of [
    { loadAuthorizedDeck: 3 },
    { loadAuthorizedUntil: -1 },
    { loadAuthorizedUntil: 1.5 },
    { loadAuthorizedDeck: undefined },
  ]) {
    assert.equal(validateNativeState({ ...raw, ...patch }, session, 0, Date.now(), true), false);
  }
  const legacy = { ...raw };
  delete legacy.loadAuthorizedDeck;
  delete legacy.loadAuthorizedUntil;
  assert.equal(validateNativeState(legacy, session, 0), true);
});

test('permiso de comprobación no libera para carga y un destino ocupado permanece reservado', async (t) => {
  const { adapter, raw, options, writes } = rig(t);
  raw.sequence++;
  raw.authorizedDeck = 2;
  raw.authorizedUntil = Date.now() + 10000;
  raw.loadAuthorizedDeck = 0;
  adapter.receive(raw);
  assert.equal(adapter.snapshot().decks[1].nativeAuthorized, true);
  assert.equal(adapter.snapshot().decks[1].locked, true);
  await assert.rejects(adapter.prepare(options), { code: 'STATE_CHANGED' });
  raw.sequence++;
  raw.loadAuthorizedDeck = 2;
  Object.assign(raw.decks[1], { loaded: true, path: '/music/manual.mp3' });
  adapter.receive(raw);
  assert.equal(adapter.snapshot().decks[1].locked, true);
  await assert.rejects(adapter.authorizeLoad(2), /Expulsá manualmente/);
  assert.equal(writes.length, 0);
});

test('progreso y confirmación real del contrato distinguen LOADED de READY y consumen permiso', async (t) => {
  const { adapter, options, writes, terminal } = rig(t);
  const loading = adapter.prepare(options);
  const request = writes.at(-1);
  assert.equal(request.command, 'load');
  assert.deepEqual(request.payload, {
    deckId: 2,
    revisions: [1, 1],
    path: track.path,
    hash: track.hash,
  });
  assert.equal(adapter.snapshot().decks[1].nativeLoadAuthorized, false);
  for (const state of ['PREPARING', 'LOADING']) {
    adapter.receive({ type: 'operation', session, id: request.id, state, message: state });
    assert.equal(adapter.snapshot().operation.state, state);
  }
  terminal(request);
  const result = await loading;
  assert.equal(result.state, 'LOADED');
  assert.equal(result.prepared, false);
  assert.equal(adapter.snapshot().operation.state, 'LOADED');
  assert.equal(adapter.snapshot().decks[1].locked, true);
  adapter.receive({
    type: 'operation',
    session,
    id: request.id,
    state: 'PREPARING',
    message: 'Tardío',
  });
  assert.equal(adapter.snapshot().operation.state, 'LOADED');
  await assert.rejects(adapter.prepare(options), { code: 'STATE_CHANGED' });
  adapter.fail('Pérdida del socket de prueba.');
  assert.equal(adapter.snapshot().operation, null);
});

test('respuesta con archivo, hash, deck, ID o estado distintos nunca confirma la carga', async (t) => {
  for (const patch of [
    { path: '/music/other.mp3' },
    { hash: 'b'.repeat(64) },
    { deckId: 1 },
    { operationId: 'old' },
    { playing: true },
    { prepared: true },
    { state: 'READY' },
    { manualSteps: [] },
  ]) {
    const { adapter, options, writes, terminal } = rig(t);
    const loading = adapter.prepare(options);
    terminal(writes.at(-1), patch);
    await assert.rejects(loading, /Confirmación de carga inválida/);
    assert.equal(adapter.snapshot().connected, false);
    assert.notEqual(adapter.snapshot().operation.state, 'LOADED');
  }
});

test('progreso regresivo o de otra sesión cierra la transacción sin aceptar éxito tardío', async (t) => {
  for (const invalid of ['regression', 'session']) {
    const { adapter, options, writes, terminal } = rig(t);
    const loading = adapter.prepare(options);
    const request = writes.at(-1);
    adapter.receive({
      type: 'operation',
      session,
      id: request.id,
      state: 'LOADING',
      message: 'Cargando',
    });
    adapter.receive({
      type: 'operation',
      session: invalid === 'session' ? 'otra' : session,
      id: request.id,
      state: 'PREPARING',
      message: 'Inválido',
    });
    await assert.rejects(loading);
    terminal(request);
    assert.notEqual(adapter.snapshot().operation.state, 'LOADED');
    assert.equal(adapter.snapshot().connected, false);
  }
});

test('cancelar descarta la sesión, no reenvía y un ACK tardío no restaura la operación', async (t) => {
  const { adapter, options, writes, terminal } = rig(t);
  const loading = adapter.prepare(options);
  const request = writes.at(-1);
  adapter.cancelPending();
  await assert.rejects(loading, { code: 'CANCELLED' });
  terminal(request);
  assert.equal(adapter.snapshot().connected, false);
  assert.equal(adapter.snapshot().capabilities.loadByPath, false);
  assert.equal(adapter.snapshot().operation.state, 'CANCELLED');
  assert.equal(writes.filter((r) => r.command === 'load').length, 1);
});

test('preparación completa, demos, hashes ausentes y cambios previos se rechazan antes de enviar carga', async (t) => {
  const { adapter, options, writes } = rig(t);
  await assert.rejects(adapter.prepare({ ...options, loadOnly: false }), /preparación completa/);
  for (const altered of [
    { ...track, isDemo: true },
    { ...track, hash: null },
  ])
    await assert.rejects(adapter.prepare({ ...options, track: altered }), /MP3 importado real/);
  await assert.rejects(adapter.prepare({ ...options, targetRevision: 2 }), {
    code: 'STATE_CHANGED',
  });
  await assert.rejects(adapter.prepare({ ...options, isCancelled: () => true }), {
    code: 'STATE_CHANGED',
  });
  assert.equal(writes.length, 0);
});

function engineRig() {
  const current = {
    id: 'current',
    path: '/music/current.mp3',
    title: 'Actual',
    bpm: 100,
    cueSeconds: null,
  };
  const third = { ...track, id: 'third', path: '/music/third.mp3', title: 'Tercera' };
  const decks = [
    {
      ...empty(1),
      loaded: true,
      playing: true,
      trackId: current.id,
      identity: { status: 'confirmed' },
      locked: true,
      owner: 'manual',
    },
    { ...empty(2), locked: false, owner: 'manual', nativeLoadAuthorized: true },
  ];
  const logs = [],
    calls = [],
    played = new Set([current.id]);
  const adapter = {
    snapshot: () => ({
      mode: 'native',
      connected: true,
      receivedAt: Date.now(),
      decks: structuredClone(decks),
      capabilities: { loadByPath: true, cue: false, tempo: false },
    }),
    cancelPending() {},
    async prepare(request) {
      calls.push(request);
      const target = decks[request.targetId - 1];
      Object.assign(target, {
        loaded: true,
        locked: true,
        nativeLoadAuthorized: false,
        trackId: request.track.id,
        path: request.track.path,
        identity: { status: 'confirmed' },
      });
      return { loaded: true, prepared: false, state: 'LOADED' };
    },
  };
  const engine = new PreparationEngine({
    adapter,
    getQueue: () => [current, track, third],
    getPlayed: () => played,
    log: (level, message) => logs.push({ level, message }),
  });
  return { engine, decks, logs, calls, played, third };
}

test('playlist nativa requiere alcance carga explícito y no llama preparado a LOADED', async () => {
  const { engine, logs, calls } = engineRig();
  assert.equal(engine.safeMode, true);
  assert.throws(() => engine.setAuto(true), /carga automática/);
  await assert.rejects(engine.prepare(), /preparación completa/);
  engine.setAuto(true, 'load');
  await engine.tick();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].track.id, track.id);
  assert.equal(calls[0].loadOnly, true);
  assert.equal(engine.safeMode, true);
  assert.ok(logs.some((l) => l.level === 'success' && /archivo cargado/.test(l.message)));
  assert.ok(!logs.some((l) => /preparado y pausado/.test(l.message)));
  await engine.tick();
  assert.equal(calls.length, 1);
});

test('dos ciclos exigen expulsión y permiso nuevos; no se repiten temas ni se usa una pausa como liberación', async () => {
  const { engine, decks, calls, played, third } = engineRig();
  engine.setAuto(true, 'load');
  await engine.tick();
  decks[1].playing = true;
  decks[0].playing = false;
  played.add(track.id);
  await engine.tick();
  assert.equal(calls.length, 1);
  Object.assign(decks[0], { loaded: false, trackId: null, locked: true });
  await engine.tick();
  assert.equal(calls.length, 1);
  Object.assign(decks[0], { locked: false, nativeLoadAuthorized: true, revision: 2 });
  await engine.tick();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].track.id, third.id);
  assert.equal(calls[1].targetId, 1);
  await engine.tick();
  assert.equal(calls.length, 2);
});

test('playlist no infiere la canción activa sin vínculo de identidad y biblioteca', async () => {
  const { engine, decks, calls } = engineRig();
  decks[0].trackId = null;
  await assert.rejects(engine.prepare({ loadOnly: true }), { code: 'UNKNOWN_IDENTITY' });
  assert.equal(calls.length, 0);
});

test('backend no acepta carga parcial en simulador ni una ruta del renderer', async (t) => {
  const app = new CopilotApplication({
    adapterFactory: () => new SimulatorAdapter({ clock: false }),
  });
  t.after(() => app.close());
  await assert.rejects(app.command('native.loadNext', { path: '/arbitrary.mp3' }), /puente nativo/);
  await assert.rejects(app.command('native.authorizeLoad', { deckId: 1 }), /puente nativo/);
});
