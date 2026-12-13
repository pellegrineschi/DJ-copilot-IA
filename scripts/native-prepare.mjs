// Reproducible upgrade of a separate, pinned Mixxx checkout. Validate the entire
// tree before writing anything; never reset, clean, install or touch user profiles.
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  lstat,
  readFile,
  writeFile,
  mkdir,
  mkdtemp,
  realpath,
  rename,
  rm,
  open,
} from 'node:fs/promises';
import { resolve, join, dirname, posix } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';

const project = dirname(dirname(fileURLToPath(import.meta.url)));
export const MIXXX_REVISION = '3ebac449e7e5fe2a0186596657696e87ce8b0e56';
export const BUNDLE_FILES = {
  'src/copilot/bridge_server.cpp': 'native/bridge_server.cpp',
  'src/copilot/bridge_server.h': 'native/bridge_server.h',
  'src/copilot/copilot_bridge.cpp': 'native/mixxx/copilot_bridge.cpp',
  'src/copilot/copilot_bridge.h': 'native/mixxx/copilot_bridge.h',
  'src/copilot/copilot_candidate.cpp': 'native/mixxx/copilot_candidate.cpp',
  'src/copilot/copilot_candidate.h': 'native/mixxx/copilot_candidate.h',
  'src/copilot/copilot_operation.h': 'native/mixxx/copilot_operation.h',
  'src/copilot/mixxx_copilot_test.cpp': 'native/tests/mixxx_copilot_test.cpp',
};
// Immutable stage 3.1 sources from DJ Copilot commit 30785e2. This manifest works
// even in a shallow clone without that historical Git commit.
export const LEGACY_HASHES = {
  'src/copilot/bridge_server.cpp':
    '88b2d5d735b78aabe5b55201fc7ca9d53adb4ae946c67920b7e931db7decdede',
  'src/copilot/bridge_server.h': '1a0e30565c98bf60eed06d1aa2f1b6e9783d9d69747430e688000734dff133d6',
  'src/copilot/copilot_bridge.cpp':
    'acf5a09a4d437b2ff22b74c115e00a82d5f5c321084e7688fa57f94a7a89391e',
  'src/copilot/copilot_bridge.h':
    '2a3bbe36d543f54233cb8e1795078e574b54d74b689900ca6af5e3ab93770995',
};
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const equal = (left, right) =>
  left === null || right === null ? left === right : left.equals(right);
const git = (directory, args, options = {}) =>
  execFileSync('git', ['-C', directory, ...args], {
    stdio: ['ignore', 'pipe', 'pipe'],
    maxBuffer: 32 * 1024 * 1024,
    ...options,
  });
const gitText = (directory, ...args) => git(directory, args).toString('utf8').trim();
const splitNull = (buffer) => buffer.toString('utf8').split('\0').filter(Boolean);

export function patchPaths(patch) {
  const paths = [];
  for (const line of patch.toString('utf8').split('\n')) {
    if (!line.startsWith('diff --git ')) continue;
    const match = /^diff --git a\/([A-Za-z0-9_./-]+) b\/([A-Za-z0-9_./-]+)$/.exec(line);
    if (!match || match[1] !== match[2])
      throw new Error('El parche contiene rutas o renombres no admitidos.');
    const path = match[1];
    if (
      path !== posix.normalize(path) ||
      path.startsWith('/') ||
      path.startsWith('-') ||
      path.split('/').some((part) => !part || part === '..' || part === '.' || part === '.git') ||
      !(path === 'CMakeLists.txt' || path.startsWith('src/'))
    )
      throw new Error(`Ruta del parche no admitida: ${path}`);
    if (paths.includes(path)) throw new Error(`Archivo repetido en el parche: ${path}`);
    paths.push(path);
  }
  if (
    !paths.length ||
    !paths.includes('CMakeLists.txt') ||
    !paths.includes('src/mixer/playermanager.cpp')
  )
    throw new Error('Falta el parche completo de integración de Mixxx 2.5.6.');
  if (
    /^\+\+\+ \/dev\/null$|^(?:old mode|deleted file mode|rename from|rename to|GIT binary patch) /m.test(
      patch.toString('utf8'),
    )
  )
    throw new Error('El parche no puede eliminar, renombrar ni cambiar modos de archivos.');
  return paths;
}

// Reject symlinks in every component, including parents of an absent new file.
async function inspectFile(root, relative) {
  const parts = relative.split('/');
  for (let index = 0; index < parts.length; index++) {
    const path = join(root, ...parts.slice(0, index + 1));
    let metadata;
    try {
      metadata = await lstat(path);
    } catch (error) {
      if (error.code === 'ENOENT') return { data: null, mode: null };
      throw error;
    }
    if (
      metadata.isSymbolicLink() ||
      (index < parts.length - 1 && !metadata.isDirectory()) ||
      (index === parts.length - 1 && !metadata.isFile())
    )
      throw new Error(`Se rechaza un enlace o tipo de archivo inesperado: ${relative}`);
    if (index === parts.length - 1)
      return { data: await readFile(path), mode: metadata.mode & 0o777 };
  }
}

async function stageFile(destination, data, mode) {
  const temporary = join(
    dirname(destination),
    `.${posix.basename(destination)}.copilot-${randomUUID()}`,
  );
  // Record ownership only after exclusive creation succeeds; never remove an
  // unrelated existing file if exclusive creation reports EEXIST.
  const handle = await open(temporary, 'wx', mode);
  try {
    await handle.writeFile(data);
    await handle.chmod(mode);
    await handle.close();
    return temporary;
  } catch (error) {
    await handle.close().catch(() => {});
    await rm(temporary, { force: true });
    throw error;
  }
}

export function legacyTracked(base) {
  const cmake = base.get('CMakeLists.txt')?.toString('utf8');
  const players = base.get('src/mixer/playermanager.cpp')?.toString('utf8');
  const anchor = '    m_cloneTimer.start();\n}';
  if (
    !cmake?.includes('  src/mixer/playermanager.cpp\n') ||
    !players?.includes(anchor) ||
    !players.includes('#include "mixer/playermanager.h"')
  )
    throw new Error('Las anclas del commit upstream no coinciden con la integración 3.1 revisada.');
  return new Map([
    [
      'CMakeLists.txt',
      Buffer.from(
        cmake.replace(
          '  src/mixer/playermanager.cpp\n',
          '  src/mixer/playermanager.cpp\n  src/copilot/bridge_server.cpp\n  src/copilot/copilot_bridge.cpp\n',
        ),
      ),
    ],
    [
      'src/mixer/playermanager.cpp',
      Buffer.from(
        players
          .replace(
            '#include "mixer/playermanager.h"',
            '#include "mixer/playermanager.h"\n#include "copilot/copilot_bridge.h"',
          )
          .replace(anchor, '    m_cloneTimer.start();\n    startCopilotBridge(this);\n}'),
      ),
    ],
  ]);
}

function checkGitState(source, allowed, expectedRevision) {
  if (
    gitText(source, 'rev-parse', '--show-toplevel') !== source ||
    gitText(source, 'rev-parse', 'HEAD') !== expectedRevision
  )
    throw new Error(`Se requiere un checkout separado exactamente en ${expectedRevision}.`);
  if (git(source, ['diff', '--cached', '--name-only', '-z']).length)
    throw new Error('Hay cambios staged en el índice de Mixxx; se rechaza modificarlos.');
  const changed = splitNull(git(source, ['diff', '--name-only', '-z', 'HEAD']));
  const untracked = splitNull(git(source, ['ls-files', '--others', '--exclude-standard', '-z']));
  const unexpected = [...changed, ...untracked].filter((path) => !allowed.has(path));
  if (unexpected.length)
    throw new Error(
      `Cambios o archivos sin seguimiento ajenos al parche: ${unexpected.join(', ')}`,
    );
}

// Options are injectable for temporary repository tests. The CLI has no override
// for the pinned revision, source manifest or trusted bundle directory.
export async function prepareNative({
  source: sourceArgument,
  projectRoot = project,
  expectedRevision = MIXXX_REVISION,
  legacyHashes = LEGACY_HASHES,
} = {}) {
  if (!sourceArgument)
    throw new Error('Uso: node scripts/native-prepare.mjs /checkout-aislado-mixxx-2.5.6');
  const source = await realpath(resolve(sourceArgument));
  const root = await realpath(projectRoot);
  if (source === root || source === '/' || source === '/usr' || source.startsWith('/usr/'))
    throw new Error('Indicá un checkout experimental separado; nunca la instalación estable.');
  if (
    gitText(source, 'rev-parse', '--show-toplevel') !== source ||
    gitText(source, 'rev-parse', 'HEAD') !== expectedRevision
  )
    throw new Error(`Se requiere un checkout separado exactamente en ${expectedRevision}.`);
  const patchRelative = 'native/mixxx/mixxx-2.5.6-copilot.patch';
  const patchFile = await inspectFile(root, patchRelative);
  if (!patchFile.data) throw new Error(`Falta ${patchRelative}; no se modificó el checkout.`);
  const paths = patchPaths(patchFile.data);
  const allowed = new Set([...paths, ...Object.keys(BUNDLE_FILES)]);
  checkGitState(source, allowed, expectedRevision);

  const base = new Map();
  const modes = new Map();
  for (const item of splitNull(git(source, ['ls-tree', '-rz', 'HEAD', '--', ...allowed]))) {
    const match = /^(100644|100755) blob [0-9a-f]+\t(.+)$/.exec(item);
    if (!match || !allowed.has(match[2]))
      throw new Error('Tipo upstream inesperado en el conjunto del parche.');
    modes.set(match[2], Number.parseInt(match[1], 8) & 0o777);
  }
  for (const path of allowed)
    base.set(path, modes.has(path) ? git(source, ['show', `HEAD:${path}`]) : null);
  for (const path of paths)
    if (!modes.has(path))
      throw new Error(
        `El parche debe modificar fuentes upstream existentes; las fuentes nuevas usan el bundle explícito: ${path}.`,
      );
  const legacy = legacyTracked(base);
  const materialized = await mkdtemp(join(tmpdir(), 'mixxx-copilot-materialize-'));
  const expected = new Map();
  let backup;
  try {
    for (const path of paths) {
      const data = base.get(path);
      if (data !== null) {
        await mkdir(dirname(join(materialized, path)), { recursive: true });
        await writeFile(join(materialized, path), data);
      }
    }
    const localPatch = join(materialized, 'integration.patch');
    await writeFile(localPatch, patchFile.data);
    const actualPaths = splitNull(git(materialized, ['apply', '--numstat', '-z', localPatch])).map(
      (item) => item.split('\t').slice(2).join('\t'),
    );
    if (actualPaths.length !== paths.length || actualPaths.some((path) => !paths.includes(path)))
      throw new Error('Las rutas efectivas del parche no coinciden con sus encabezados.');
    // No --unsafe-paths, git reset, or mutation of the real checkout here.
    git(materialized, ['apply', '--check', '--whitespace=error-all', localPatch]);
    git(materialized, ['apply', '--whitespace=error-all', localPatch]);
    for (const path of paths) {
      const file = await inspectFile(materialized, path);
      if (!file.data) throw new Error(`El parche no produjo el archivo ${path}.`);
      expected.set(path, file.data);
    }
    for (const [path, bundle] of Object.entries(BUNDLE_FILES)) {
      const file = await inspectFile(root, bundle);
      if (!file.data) throw new Error(`Falta la fuente requerida: ${bundle}.`);
      if (expected.has(path) && !equal(expected.get(path), file.data))
        throw new Error(`El parche y la fuente de Copilot difieren: ${path}.`);
      expected.set(path, file.data);
    }
    const checkBundleUnchanged = async () => {
      if (!equal((await inspectFile(root, patchRelative)).data, patchFile.data))
        throw new Error(
          'El parche cambió durante la preparación. Volvé a ejecutar cuando termine la edición.',
        );
      for (const [path, bundle] of Object.entries(BUNDLE_FILES))
        if (!equal((await inspectFile(root, bundle)).data, expected.get(path)))
          throw new Error(
            `La fuente ${bundle} cambió durante la preparación. No se aplicará un bundle mezclado.`,
          );
    };
    const current = new Map();
    for (const path of allowed) {
      const file = await inspectFile(source, path);
      if (file.data !== null && (file.mode & 0o111) !== ((modes.get(path) ?? 0o644) & 0o111))
        throw new Error(`Modo ejecutable inesperado: ${path}.`);
      current.set(path, file);
    }
    const matches = (kind) =>
      [...allowed].every((path) => {
        const actual = current.get(path).data;
        if (kind === 'new') return equal(actual, expected.get(path));
        if (kind === 'legacy' && legacyHashes[path])
          return actual !== null && sha256(actual) === legacyHashes[path];
        return equal(
          actual,
          kind === 'legacy' && legacy.has(path) ? legacy.get(path) : base.get(path),
        );
      });
    const priorState = matches('new')
      ? 'stage-3.2'
      : matches('legacy')
        ? 'stage-3.1'
        : matches('base')
          ? 'upstream'
          : null;
    if (!priorState)
      throw new Error(
        'El checkout no es upstream limpio, etapa 3.1 exacta ni etapa 3.2 exacta. Se rechazan cambios locales o mezclas; no se escribió ningún archivo.',
      );
    await checkBundleUnchanged();
    if (priorState === 'stage-3.2')
      return { source, changed: false, priorState, backup: null, files: allowed.size };

    // Back up every original affected file before creating/replacing source files.
    backup = await mkdtemp(join(tmpdir(), 'mixxx-copilot-backup-'));
    const manifest = {
      source,
      revision: expectedRevision,
      priorState,
      createdAt: new Date().toISOString(),
      patchSha256: sha256(patchFile.data),
      files: [],
    };
    for (const path of allowed) {
      const original = current.get(path);
      manifest.files.push({
        path,
        existed: original.data !== null,
        mode: original.mode,
        beforeSha256: original.data === null ? null : sha256(original.data),
        afterSha256: sha256(expected.get(path)),
      });
      if (original.data !== null) {
        const destination = join(backup, 'files', path);
        await mkdir(dirname(destination), { recursive: true });
        await writeFile(destination, original.data);
      }
    }
    await writeFile(join(backup, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
    const staged = new Map();
    const replaced = [];
    try {
      // Recheck all inputs after materialization and backup, before any checkout write.
      await checkBundleUnchanged();
      checkGitState(source, allowed, expectedRevision);
      for (const path of allowed) {
        const observed = await inspectFile(source, path);
        if (
          !equal(observed.data, current.get(path).data) ||
          observed.mode !== current.get(path).mode
        )
          throw new Error(`El archivo cambió durante la preparación: ${path}.`);
      }
      for (const path of allowed) {
        const destination = join(source, path);
        await mkdir(dirname(destination), { recursive: true });
        const temporary = await stageFile(
          destination,
          expected.get(path),
          current.get(path).mode ?? 0o644,
        );
        staged.set(path, temporary);
      }
      for (const path of allowed) {
        if (gitText(source, 'rev-parse', 'HEAD') !== expectedRevision)
          throw new Error('El commit de Mixxx cambió durante la preparación.');
        const observed = await inspectFile(source, path);
        if (
          !equal(observed.data, current.get(path).data) ||
          observed.mode !== current.get(path).mode
        )
          throw new Error(`Edición concurrente detectada antes de reemplazar: ${path}.`);
        await rename(staged.get(path), join(source, path));
        staged.delete(path);
        replaced.push(path);
      }
    } catch (error) {
      const notRestored = [];
      for (const path of replaced.reverse()) {
        try {
          const observed = await inspectFile(source, path);
          if (
            !equal(observed.data, expected.get(path)) ||
            observed.mode !== (current.get(path).mode ?? 0o644)
          ) {
            notRestored.push(path);
            continue;
          }
          const original = current.get(path);
          if (original.data === null)
            await rm(join(source, path)); // Only our own newly-created, unchanged file.
          else {
            const temporary = await stageFile(join(source, path), original.data, original.mode);
            try {
              await rename(temporary, join(source, path));
            } finally {
              await rm(temporary, { force: true });
            }
          }
        } catch {
          notRestored.push(path);
        }
      }
      error.message += ` Respaldo conservado en ${backup}.${notRestored.length ? ` Restauración manual necesaria: ${notRestored.join(', ')}.` : ' Los archivos reemplazados se restauraron.'}`;
      throw error;
    } finally {
      for (const path of staged.values()) await rm(path, { force: true });
    }
    return { source, changed: true, priorState, backup, files: allowed.size };
  } finally {
    await rm(materialized, { recursive: true, force: true });
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  if (process.argv.length !== 3)
    throw new Error('Uso: node scripts/native-prepare.mjs /checkout-aislado-mixxx-2.5.6');
  const result = await prepareNative({ source: process.argv[2] });
  console.log(
    result.changed
      ? `Integración 3.2 aplicada desde ${result.priorState}. Respaldo: ${result.backup}`
      : 'La integración 3.2 ya coincide exactamente; no se modificó ningún archivo.',
  );
  console.log(
    'No se instalaron binarios ni se tocaron perfiles, música, mapeos o directorios de build.',
  );
}
