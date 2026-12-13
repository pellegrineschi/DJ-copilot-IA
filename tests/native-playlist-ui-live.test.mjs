// Only pure guards; importing the live script must never open Electron/Mixxx.
import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { SCENARIO_FILES } from '../scripts/native-load-ui-live.mjs';
import { NATIVE_LOAD_BUILD } from '../adapters/native/protocol.mjs';
import {
  parsePlaylistUiArgs,
  assertFirstCycle,
  assertSecondCycleSource,
  assertSecondCycleLinked,
} from '../scripts/native-playlist-ui-live.mjs';

const sessionId = '11111111-1111-1111-1111-111111111111';
const tracks = SCENARIO_FILES.map((file, index) => ({
  id: `track-${index}`,
  path: join('/music', file.name),
  hash: file.hash,
  isDemo: false,
}));
function firstCycle() {
  return {
    status: 'passed',
    mode: 'one-ui-load',
    loadAttempted: true,
    tracks,
    initial: { sessionId },
    final: {
      sessionId,
      playlistId: 'playlist',
      queue: tracks,
      history: [
        {
          session_id: sessionId,
          track_id: tracks[0].id,
          mode: 'native',
          identity_source: 'confirmed',
          deck_id: 1,
        },
      ],
    },
    load: {
      operationId: '22222222-2222-2222-2222-222222222222',
      state: 'LOADED',
      loaded: true,
      prepared: false,
      playing: false,
      deckId: 2,
      path: tracks[1].path,
      hash: tracks[1].hash,
      manualSteps: ['tempo', 'cue'],
    },
  };
}
function secondCycle() {
  return {
    sessionId,
    playlistId: 'playlist',
    queue: tracks,
    playedIds: [tracks[0].id, tracks[1].id],
    recommendation: { track: tracks[2] },
    engine: { auto: false, safeMode: true },
    connection: {
      mode: 'native',
      connected: true,
      provider: 'mixxx-2.5.6',
      fixture: false,
      build: NATIVE_LOAD_BUILD,
      session: '33333333-3333-3333-3333-333333333333',
      capabilities: { loadByPath: true, tempo: false, cue: false },
      decks: [
        {
          id: 1,
          available: true,
          fresh: true,
          loaded: false,
          loading: false,
          playing: false,
          nativeLoadAuthorized: false,
          path: null,
          identity: { status: 'unknown' },
        },
        {
          id: 2,
          available: true,
          fresh: true,
          loaded: true,
          loading: false,
          playing: true,
          nativeLoadAuthorized: false,
          path: tracks[1].path,
          trackId: tracks[1].id,
          positionSeconds: 20,
          identity: { status: 'confirmed', path: tracks[1].path, libraryLinked: true },
        },
      ],
    },
  };
}

test('segundo ciclo exige flag explícito y duración acotada', () => {
  assert.equal(parsePlaylistUiArgs(['/tmp/ipc', '/tmp/report.json', '--load-next']).seconds, 15);
  for (const args of [
    [],
    ['/tmp/ipc', '/tmp/report.json'],
    ['/tmp/ipc', '/tmp/report.json', '--load'],
    ['/tmp/ipc', '/tmp/report.json', '301', '--load-next'],
    ['/tmp/ipc', '/tmp/report.json', '--load-next', '--load-next'],
  ])
    assert.throws(() => parsePlaylistUiArgs(args), /Uso:/);
});

test('reutilización exige carga A real aprobada, sesión persistente e historial confirmado', () => {
  assert.equal(assertFirstCycle(firstCycle()).sessionId, sessionId);
  for (const edit of [
    (r) => {
      r.status = 'failed';
    },
    (r) => {
      r.mode = 'observe-only';
    },
    (r) => {
      r.loadAttempted = false;
    },
    (r) => {
      r.final.sessionId = 'different';
    },
    (r) => {
      r.final.history = [];
    },
    (r) => {
      r.final.history[0].identity_source = 'manual';
    },
    (r) => {
      r.load.hash = 'wrong';
    },
    (r) => {
      r.final.queue = [...tracks].reverse();
    },
  ]) {
    const report = firstCycle();
    edit(report);
    assert.throws(() => assertFirstCycle(report));
  }
});

test('segundo ciclo no repite temas ni autoriza sobre otra fuente o destino ocupado', () => {
  const context = assertFirstCycle(firstCycle());
  assert.equal(assertSecondCycleLinked(secondCycle(), context).target.id, 1);
  const unlinked = secondCycle();
  unlinked.connection.decks[1].identity.libraryLinked = false;
  unlinked.connection.decks[1].trackId = null;
  assert.equal(assertSecondCycleSource(unlinked, context).source.id, 2);
  assert.throws(() => assertSecondCycleLinked(unlinked, context));
  for (const edit of [
    (s) => {
      s.sessionId = 'different';
    },
    (s) => {
      s.playedIds = [tracks[1].id];
    },
    (s) => {
      s.playedIds = [tracks[0].id];
    },
    (s) => {
      s.recommendation.track = tracks[0];
    },
    (s) => {
      s.connection.decks[0].loaded = true;
    },
    (s) => {
      s.connection.decks[1].playing = false;
    },
    (s) => {
      s.connection.decks[1].path = '/music/another.mp3';
      s.connection.decks[1].identity.path = '/music/another.mp3';
    },
    (s) => {
      s.connection.decks[0].nativeLoadAuthorized = true;
    },
    (s) => {
      s.engine.auto = true;
    },
  ]) {
    const state = secondCycle();
    edit(state);
    assert.throws(() => assertSecondCycleLinked(state, context));
  }
});
