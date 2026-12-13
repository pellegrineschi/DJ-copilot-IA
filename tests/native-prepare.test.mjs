// Temporary miniature Git repositories only. Never patches the user's Mixxx tree.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile, stat, symlink, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import {
  BUNDLE_FILES,
  LEGACY_HASHES,
  legacyTracked,
  patchPaths,
  prepareNative,
} from '../scripts/native-prepare.mjs';

const hash = (data) => createHash('sha256').update(data).digest('hex');
const git = (cwd, ...args) =>
  execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
const put = async (root, path, data) => {
  await mkdir(dirname(join(root, path)), { recursive: true });
  await writeFile(join(root, path), data);
};
async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'copilot-prepare-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const source = join(root, 'mixxx');
  const projectRoot = join(root, 'copilot');
  await mkdir(source);
  await mkdir(projectRoot);
  git(source, 'init', '-q');
  const base = new Map([
    [
      'CMakeLists.txt',
      Buffer.from('set(SOURCES\n  src/mixer/playermanager.cpp\n  src/engine/enginebuffer.cpp\n)\n'),
    ],
    [
      'src/mixer/playermanager.cpp',
      Buffer.from(
        '#include "mixer/playermanager.h"\nvoid PlayerManager::initialize() {\n    m_cloneTimer.start();\n}\n',
      ),
    ],
    ['src/engine/enginebuffer.cpp', Buffer.from('void original_engine() {}\n')],
  ]);
  for (const [path, data] of base) await put(source, path, data);
  await put(source, '.gitignore', 'build-copilot/\nprofile/\n');
  git(source, 'add', '.');
  git(
    source,
    '-c',
    'user.name=Copilot test',
    '-c',
    'user.email=test@example.invalid',
    'commit',
    '-qm',
    'pinned miniature upstream',
  );
  const expectedRevision = git(source, 'rev-parse', 'HEAD');
  const oldTracked = legacyTracked(base);
  const next = new Map(oldTracked);
  next.set(
    'CMakeLists.txt',
    Buffer.from(next.get('CMakeLists.txt').toString() + '# stage 3.2 loader and test\n'),
  );
  next.set(
    'src/mixer/playermanager.cpp',
    Buffer.from(
      next
        .get('src/mixer/playermanager.cpp')
        .toString()
        .replace(
          'startCopilotBridge(this);',
          'startCopilotBridge(this); // stage 3.2\n    // engine transaction attached',
        ),
    ),
  );
  next.set('src/engine/enginebuffer.cpp', Buffer.from('void safe_empty_deck_engine() {}\n'));
  for (const [path, data] of next) await put(source, path, data);
  const patch = execFileSync('git', ['-C', source, 'diff', '--binary', 'HEAD'], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await put(projectRoot, 'native/mixxx/mixxx-2.5.6-copilot.patch', patch);
  for (const [path, data] of base) await put(source, path, data);
  const legacySources = new Map();
  for (const [destination, origin] of Object.entries(BUNDLE_FILES)) {
    const value = Buffer.from(`// stage 3.2 ${destination}\n`);
    await put(projectRoot, origin, value);
    next.set(destination, value);
    if (Object.hasOwn(LEGACY_HASHES, destination))
      legacySources.set(destination, Buffer.from(`// stage 3.1 ${destination}\n`));
  }
  const legacyHashes = Object.fromEntries(
    [...legacySources].map(([path, data]) => [path, hash(data)]),
  );
  await put(source, 'build-copilot/user-build-data', 'existing build remains');
  await put(source, 'profile/user-profile', 'existing profile remains');
  const options = { source, projectRoot, expectedRevision, legacyHashes };
  const prepare = () => prepareNative(options);
  const writeLegacy = async () => {
    for (const [path, data] of [...oldTracked, ...legacySources]) await put(source, path, data);
  };
  const checkExpected = async () => {
    for (const [path, data] of next)
      assert.deepEqual(await readFile(join(source, path)), data, path);
    assert.equal(
      await readFile(join(source, 'build-copilot/user-build-data'), 'utf8'),
      'existing build remains',
    );
    assert.equal(
      await readFile(join(source, 'profile/user-profile'), 'utf8'),
      'existing profile remains',
    );
  };
  const cleanupBackup = (result) => {
    if (result.backup) t.after(() => rm(result.backup, { recursive: true, force: true }));
  };
  return {
    root,
    source,
    projectRoot,
    base,
    next,
    options,
    prepare,
    writeLegacy,
    checkExpected,
    cleanupBackup,
  };
}

test('preparador aplica desde upstream limpio, respalda originales y conserva build/perfil', async (t) => {
  const f = await fixture(t);
  const result = await f.prepare();
  f.cleanupBackup(result);
  assert.equal(result.priorState, 'upstream');
  assert.equal(result.changed, true);
  await f.checkExpected();
  const manifest = JSON.parse(await readFile(join(result.backup, 'manifest.json')));
  assert.equal(manifest.revision, f.options.expectedRevision);
  for (const [path, data] of f.base) {
    assert.deepEqual(await readFile(join(result.backup, 'files', path)), data);
    assert.equal(manifest.files.find((file) => file.path === path).beforeSha256, hash(data));
  }
  assert.ok(
    manifest.files
      .filter((file) => file.path.startsWith('src/copilot/'))
      .every((file) => file.existed === false),
  );
});

test('upgrade exacto de etapa 3.1 preserva respaldo de las fuentes anteriores', async (t) => {
  const f = await fixture(t);
  await f.writeLegacy();
  const old = await readFile(join(f.source, 'src/copilot/bridge_server.cpp'));
  const result = await f.prepare();
  f.cleanupBackup(result);
  assert.equal(result.priorState, 'stage-3.1');
  assert.equal(result.changed, true);
  await f.checkExpected();
  assert.deepEqual(await readFile(join(result.backup, 'files/src/copilot/bridge_server.cpp')), old);
});

test('etapa 3.2 exacta es idempotente sin tocar contenido ni timestamps', async (t) => {
  const f = await fixture(t);
  f.cleanupBackup(await f.prepare());
  const path = join(f.source, 'src/engine/enginebuffer.cpp');
  const before = await stat(path);
  const result = await f.prepare();
  assert.equal(result.changed, false);
  assert.equal(result.priorState, 'stage-3.2');
  assert.equal(result.backup, null);
  assert.equal((await stat(path)).mtimeMs, before.mtimeMs);
  await f.checkExpected();
});

test('se rechazan cambios ajenos, archivos sin seguimiento y staged sin alterar fuentes', async (t) => {
  for (const kind of ['untracked', 'tracked', 'staged']) {
    const f = await fixture(t);
    if (kind === 'untracked') await put(f.source, 'nota-del-usuario.txt', 'no borrar');
    if (kind === 'tracked') await put(f.source, '.gitignore', 'cambio del usuario\n');
    if (kind === 'staged') {
      await put(f.source, 'CMakeLists.txt', 'cambio staged\n');
      git(f.source, 'add', 'CMakeLists.txt');
    }
    const before = await readFile(join(f.source, 'CMakeLists.txt'));
    await assert.rejects(f.prepare(), /ajenos|staged/);
    assert.deepEqual(await readFile(join(f.source, 'CMakeLists.txt')), before);
    assert.deepEqual(
      await readFile(join(f.source, 'src/engine/enginebuffer.cpp')),
      f.base.get('src/engine/enginebuffer.cpp'),
    );
  }
});

test('mezclas entre 3.1 y 3.2 y modificaciones de fuentes antiguas no se sobrescriben', async (t) => {
  for (const kind of ['mixed', 'edited']) {
    const f = await fixture(t);
    await f.writeLegacy();
    const path = kind === 'mixed' ? 'CMakeLists.txt' : 'src/copilot/bridge_server.cpp';
    const own =
      kind === 'mixed' ? f.next.get(path) : Buffer.from('// cambio del usuario sobre 3.1\n');
    await put(f.source, path, own);
    const beforeEngine = await readFile(join(f.source, 'src/engine/enginebuffer.cpp'));
    await assert.rejects(f.prepare(), /mezclas/);
    assert.deepEqual(await readFile(join(f.source, path)), own);
    assert.deepEqual(await readFile(join(f.source, 'src/engine/enginebuffer.cpp')), beforeEngine);
  }
});

test('revision incorrecta, symlinks y patches de traversal se rechazan', async (t) => {
  const f = await fixture(t);
  await assert.rejects(
    prepareNative({ ...f.options, expectedRevision: '0'.repeat(40) }),
    /exactamente/,
  );
  await mkdir(join(f.root, 'outside'));
  await symlink(join(f.root, 'outside'), join(f.source, 'src/copilot'));
  await assert.rejects(f.prepare(), /ajenos|enlace/);
  assert.deepEqual(await readFile(join(f.source, 'CMakeLists.txt')), f.base.get('CMakeLists.txt'));
  assert.throws(() => patchPaths(Buffer.from('diff --git a/../file b/../file\n')), /Ruta|completo/);
  assert.throws(() => patchPaths(Buffer.from('diff --git a/src/file b/src/other\n')), /renombres/);
});

test('parche que no aplica se prueba en temporal y no deja cambios parciales', async (t) => {
  const f = await fixture(t);
  const patchFile = join(f.projectRoot, 'native/mixxx/mixxx-2.5.6-copilot.patch');
  const patch = await readFile(patchFile, 'utf8');
  await writeFile(patchFile, patch.replace('original_engine', 'wrong_upstream_context'));
  await assert.rejects(f.prepare());
  for (const [path, data] of f.base) assert.deepEqual(await readFile(join(f.source, path)), data);
  await assert.rejects(readFile(join(f.source, 'src/copilot/bridge_server.cpp')), {
    code: 'ENOENT',
  });
});
