// Imports are inert: these tests never open Electron or connect to Mixxx.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseUiArgs,
  assertRealUiState,
  assertUiLoadSource,
  assertUiLoadContext,
} from '../scripts/native-load-ui-live.mjs';
import { NATIVE_LOAD_BUILD } from '../adapters/native/protocol.mjs';

const tracks = [
  { id: 'original', path: '/music/original.mp3' },
  { id: 'orgullosa', path: '/music/orgullosa.mp3' },
  { id: 'kilates', path: '/music/kilates.mp3' },
];
function state() {
  return {
    connection: {
      mode: 'native',
      connected: true,
      provider: 'mixxx-2.5.6',
      fixture: false,
      build: NATIVE_LOAD_BUILD,
      session: '12345678-1234-1234-1234-123456789abc',
      capabilities: { loadByPath: true, tempo: false, cue: false },
      decks: [
        {
          id: 1,
          loaded: true,
          loading: false,
          playing: true,
          available: true,
          fresh: true,
          path: tracks[0].path,
          trackId: tracks[0].id,
          positionSeconds: 30,
          identity: { status: 'confirmed', path: tracks[0].path, libraryLinked: true },
        },
        {
          id: 2,
          loaded: false,
          loading: false,
          playing: false,
          available: true,
          fresh: true,
          path: null,
          identity: { status: 'unknown' },
        },
      ],
    },
    engine: { auto: false, safeMode: true },
    queue: tracks,
    recommendation: { track: tracks[1] },
  };
}

test('UI live CLI observa por defecto y exige --load explícito; rechaza flags ambiguos', () => {
  assert.equal(parseUiArgs(['/tmp/session', '/music']).load, false);
  assert.deepEqual(parseUiArgs(['/tmp/session', '/music', '30', '--load']), {
    directory: '/tmp/session',
    music: '/music',
    seconds: 30,
    load: true,
  });
  assert.equal(parseUiArgs(['/tmp/session', '/music', '--load']).load, true);
  for (const args of [
    [],
    ['/tmp/session'],
    ['/tmp/session', '/music', '--load', '--load'],
    ['/tmp/session', '/music', '--loads'],
    ['/tmp/session', '/music', '4'],
    ['/tmp/session', '/music', '301'],
    ['/tmp/session', '/music', '5.5'],
  ])
    assert.throws(() => parseUiArgs(args), /Uso:/);
});

test('UI live no acepta fixture, build observador, datos vencidos ni automatización encendida', () => {
  assert.equal(assertRealUiState(state()).provider, 'mixxx-2.5.6');
  for (const edit of [
    (s) => {
      s.connection.fixture = true;
    },
    (s) => {
      s.connection.build = 'observer';
    },
    (s) => {
      s.connection.decks[0].fresh = false;
    },
    (s) => {
      s.connection.capabilities.tempo = true;
    },
    (s) => {
      s.engine.auto = true;
    },
    (s) => {
      s.engine.safeMode = false;
    },
  ]) {
    const changed = state();
    edit(changed);
    assert.throws(() => assertRealUiState(changed));
  }
});

test('carga UI exige El Original enlazado, Orgullosa siguiente y destino vacío', () => {
  assert.equal(assertUiLoadContext(state(), tracks).target.id, 2);
  const unlinked = state();
  unlinked.connection.decks[0].identity.libraryLinked = false;
  unlinked.connection.decks[0].trackId = null;
  assert.equal(assertUiLoadSource(unlinked, tracks).source.path, tracks[0].path);
  assert.throws(() => assertUiLoadContext(unlinked, tracks));
  const wrongSource = state();
  wrongSource.connection.decks[0].path = '/music/another.mp3';
  wrongSource.connection.decks[0].identity.path = '/music/another.mp3';
  wrongSource.connection.decks[0].identity.libraryLinked = false;
  assert.throws(
    () => assertUiLoadSource(wrongSource, tracks),
    (error) => {
      assert.equal(error.code, 'LOAD_PRECONDITION');
      assert.ok(error.message.includes('Actual: /music/another.mp3'));
      assert.ok(error.message.includes('Requerido: /music/original.mp3'));
      return true;
    },
  );
  for (const edit of [
    (s) => {
      s.connection.decks[0].path = '/music/another.mp3';
    },
    (s) => {
      s.connection.decks[0].trackId = null;
    },
    (s) => {
      s.connection.decks[0].identity.libraryLinked = false;
    },
    (s) => {
      s.connection.decks[0].playing = false;
    },
    (s) => {
      s.connection.decks[1].loaded = true;
    },
    (s) => {
      s.recommendation.track = tracks[2];
    },
    (s) => {
      s.queue = [...tracks].reverse();
    },
  ]) {
    const changed = state();
    edit(changed);
    assert.throws(() => assertUiLoadContext(changed, tracks));
  }
});
