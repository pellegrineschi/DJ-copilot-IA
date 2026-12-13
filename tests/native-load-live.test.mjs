// Pure helpers only: importing the live script must not connect to Mixxx.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseLiveArgs,
  validateReadyState,
  assertSourceContinues,
  assertLoadedTarget,
  assertLoadResult,
} from '../scripts/native-load-live.mjs';
import { NATIVE_LOAD_BUILD } from '../adapters/native/protocol.mjs';

const session = '12345678-1234-1234-1234-123456789abc';
function state() {
  return {
    connected: true,
    fixture: false,
    provider: 'mixxx-2.5.6',
    build: NATIVE_LOAD_BUILD,
    session,
    capabilities: { loadByPath: true, tempo: false, cue: false },
    decks: [
      {
        id: 1,
        available: true,
        fresh: true,
        loaded: true,
        playing: true,
        loading: false,
        path: '/music/source.mp3',
        identity: { status: 'confirmed', path: '/music/source.mp3' },
        positionSeconds: 30,
      },
      {
        id: 2,
        available: true,
        fresh: true,
        loaded: false,
        playing: false,
        loading: false,
        path: null,
        identity: { status: 'unknown' },
        positionSeconds: 0,
      },
    ],
  };
}

test('CLI tiene duración acotada y rutas concretas; no ejecuta la prueba al importar', () => {
  assert.deepEqual(parseLiveArgs(['/tmp/dj-native-test', '/music/song.mp3']), {
    directory: '/tmp/dj-native-test',
    file: '/music/song.mp3',
    seconds: 15,
  });
  assert.equal(parseLiveArgs(['/tmp/session', '/music/song.mp3', '30']).seconds, 30);
  for (const args of [
    [],
    ['/tmp/session'],
    ['/tmp/session', '/music/song.mp3', '0'],
    ['/tmp/session', '/music/song.mp3', '301'],
    ['/tmp/session', '/music/song.mp3', '5.5'],
  ])
    assert.throws(() => parseLiveArgs(args), /Uso:/);
});

test('precondiciones rechazan fixture, build observador, origen detenido y destino ocupado', () => {
  assert.equal(validateReadyState(state()).target.id, 2);
  for (const edit of [
    (s) => {
      s.fixture = true;
    },
    (s) => {
      s.build = 'copilot-2.5.6-observer-1';
    },
    (s) => {
      s.capabilities.loadByPath = false;
    },
    (s) => {
      s.decks[0].playing = false;
    },
    (s) => {
      s.decks[0].identity.status = 'unknown';
    },
    (s) => {
      s.decks[1].loaded = true;
    },
    (s) => {
      s.decks[1].playing = true;
    },
    (s) => {
      s.decks[1].loading = true;
    },
  ]) {
    const altered = state();
    edit(altered);
    assert.throws(() => validateReadyState(altered));
  }
});

test('continuidad exige mismo origen, sesión, PLAY e identidad; detecta retrocesos', () => {
  const initial = state();
  const expected = validateReadyState(initial);
  const next = state();
  next.decks[0].positionSeconds = 30.25;
  assert.equal(assertSourceContinues(next, expected, 30), 30.25);
  for (const edit of [
    (s) => {
      s.connected = false;
    },
    (s) => {
      s.session = 'otra';
    },
    (s) => {
      s.decks[0].playing = false;
    },
    (s) => {
      s.decks[0].path = '/music/other.mp3';
    },
    (s) => {
      s.decks[0].loading = true;
    },
    (s) => {
      s.decks[0].positionSeconds = 2;
    },
  ]) {
    const altered = state();
    edit(altered);
    assert.throws(() => assertSourceContinues(altered, expected, 30));
  }
});

test('el destino necesita identidad exacta y pausa confirmadas después de cargar', () => {
  const snapshot = state();
  Object.assign(snapshot.decks[1], {
    loaded: true,
    path: '/music/target.mp3',
    identity: { status: 'confirmed', path: '/music/target.mp3' },
  });
  assert.equal(assertLoadedTarget(snapshot, 2, '/music/target.mp3').id, 2);
  assert.throws(() => assertLoadedTarget(snapshot, 2, '/music/other.mp3'));
  snapshot.decks[1].playing = true;
  assert.throws(() => assertLoadedTarget(snapshot, 2, '/music/target.mp3'), /no lo detendrá/);
});

test('LOADED debe conservar ruta/hash/deck/pausa sin afirmar READY ni preparación completa', () => {
  const expected = { targetId: 2, path: '/music/target.mp3', hash: 'a'.repeat(64) };
  const result = {
    operationId: session,
    state: 'LOADED',
    loaded: true,
    prepared: false,
    playing: false,
    deckId: 2,
    path: expected.path,
    hash: expected.hash,
    manualSteps: ['tempo', 'cue'],
  };
  assertLoadResult(result, expected);
  for (const patch of [
    { state: 'READY' },
    { prepared: true },
    { playing: true },
    { path: '/wrong.mp3' },
    { hash: 'b'.repeat(64) },
    { deckId: 1 },
    { manualSteps: [] },
    { operationId: 'invalid' },
  ])
    assert.throws(() => assertLoadResult({ ...result, ...patch }, expected));
});
