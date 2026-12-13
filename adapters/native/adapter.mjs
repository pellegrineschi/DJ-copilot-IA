import { EventEmitter } from 'node:events';
import { createConnection } from 'node:net';
import { lstat, open, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import { join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { emptyDeck } from '../simulator.mjs';
import { unknownIdentity } from '../../core/identity.mjs';
import {
  NATIVE_PROTOCOL,
  NATIVE_BUILD,
  NATIVE_LOAD_BUILD,
  NATIVE_LOAD_TRANSACTION,
  NATIVE_LIMIT,
  NATIVE_AGE,
  NATIVE_BLOCK,
  validateNativeState,
} from './protocol.mjs';

export class NativeAdapter extends EventEmitter {
  constructor({
    directory = process.env.DJ_COPILOT_NATIVE_DIR,
    resolveTrack = async () => null,
    clock = () => Date.now(),
    requestTimeout = 2500,
    allowFixture = false,
    start = true,
  } = {}) {
    super();
    Object.assign(this, { directory, resolveTrack, clock, requestTimeout, allowFixture });
    this.closed = false;
    this.connected = false;
    this.sequence = 0;
    this.receivedAt = 0;
    this.session = null;
    this.fixture = false;
    this.raw = null;
    this.linked = [null, null];
    this.linking = [null, null];
    this.pending = new Map();
    this.message =
      'Esperando puente nativo aislado. La instalación estable no incluye este servicio.';
    this.lastCheck = null;
    this.operation = null;
    this.loadEnabled = false;
    this.connecting = false;
    this.timer = setInterval(() => this.tick(), 500);
    if (start) void this.connect();
  }
  async connect() {
    if (this.closed || this.connecting || this.socket) return;
    this.connecting = true;
    try {
      if (!this.directory)
        throw new Error('Iniciá la variante aislada y configurá DJ_COPILOT_NATIVE_DIR.');
      const directory = resolve(this.directory);
      const info = await lstat(directory);
      if (
        !info.isDirectory() ||
        info.uid !== process.getuid() ||
        (info.mode & 0o777) !== 0o700 ||
        (await realpath(directory)) !== directory
      )
        throw new Error(
          'El directorio del puente debe ser canónico, privado (0700) y de tu usuario.',
        );
      const tokenFile = await open(
        join(directory, 'token'),
        constants.O_RDONLY | constants.O_NOFOLLOW,
      );
      let token;
      try {
        const metadata = await tokenFile.stat();
        if (
          !metadata.isFile() ||
          metadata.uid !== process.getuid() ||
          (metadata.mode & 0o777) !== 0o600 ||
          metadata.size !== 64
        )
          throw new Error('Permisos o formato de credencial nativa inválidos.');
        token = await tokenFile.readFile('utf8');
      } finally {
        await tokenFile.close();
      }
      if (!/^[0-9a-f]{64}$/.test(token)) throw new Error('Credencial nativa inválida.');
      const address = join(directory, 'bridge.sock');
      const socketInfo = await lstat(address);
      if (!socketInfo.isSocket() || socketInfo.uid !== process.getuid() || socketInfo.mode & 0o077)
        throw new Error('Socket nativo inseguro o de otro usuario.');
      if (this.closed) return;
      this.buffer = Buffer.alloc(0);
      const socket = (this.socket = createConnection(address));
      socket.on('error', () =>
        this.fail('No se pudo conectar con el puente nativo. Revisá la variante aislada.'),
      );
      socket.on('close', () =>
        this.fail('Puente nativo desconectado. Operaciones y autorizaciones descartadas.'),
      );
      socket.on('data', (chunk) => this.consume(chunk));
      socket.on('connect', () => {
        const id = (this.helloId = randomUUID());
        socket.write(
          JSON.stringify({ type: 'hello', id, protocol: NATIVE_PROTOCOL, token }) + '\n',
        );
      });
      this.authTimer = setTimeout(
        () => this.fail('El puente no completó la autenticación a tiempo.'),
        this.requestTimeout,
      );
    } catch (error) {
      this.fail(
        error.code === 'ENOENT'
          ? 'No está disponible el puente de esta sesión. Abrí la variante aislada y usá el directorio indicado por su lanzador.'
          : error.code === 'EACCES'
            ? 'No hay permiso para acceder al puente. Usá una sesión privada creada por tu usuario.'
            : error.message,
      );
    } finally {
      this.connecting = false;
    }
  }
  consume(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    let index;
    while ((index = this.buffer.indexOf(10)) !== -1) {
      if (index > NATIVE_LIMIT) return this.fail('Mensaje nativo demasiado grande.');
      const line = this.buffer.subarray(0, index).toString('utf8');
      this.buffer = this.buffer.subarray(index + 1);
      try {
        this.receive(JSON.parse(line));
      } catch {
        this.fail('Mensaje nativo inválido.');
        return;
      }
      if (!this.socket) return;
    }
    if (this.buffer.length > NATIVE_LIMIT)
      this.fail('Mensaje nativo incompleto o demasiado grande.');
  }
  receive(message) {
    if (!this.session) {
      if (
        !message ||
        message.type !== 'reply' ||
        message.id !== this.helloId ||
        message.ok !== true ||
        message.code !== 'HELLO' ||
        typeof message.session !== 'string' ||
        !/^[0-9a-f-]{36}$/.test(message.session) ||
        message.value?.protocol !== NATIVE_PROTOCOL ||
        ![NATIVE_BUILD, NATIVE_LOAD_BUILD].includes(message.value?.build) ||
        !['mixxx-2.5.6', ...(this.allowFixture ? ['fixture-only'] : [])].includes(
          message.value?.provider,
        )
      )
        return this.fail('Fuente nativa no compatible o de prueba. No se confirmó identidad.');
      this.fixture = message.value.provider === 'fixture-only';
      this.provider = message.value.provider;
      this.build = message.value.build;
      this.loadEnabled =
        !this.fixture &&
        this.build === NATIVE_LOAD_BUILD &&
        message.value.capabilities?.loadByPath === true &&
        message.value.capabilities?.transaction === NATIVE_LOAD_TRANSACTION;
      this.session = message.session;
      clearTimeout(this.authTimer);
      this.authTimer = setTimeout(
        () => this.fail('El puente autenticó pero no entregó un estado válido a tiempo.'),
        this.requestTimeout,
      );
      this.message = this.fixture
        ? 'Prueba IPC nativa · sin Mixxx ni audio'
        : this.loadEnabled
          ? 'Mixxx experimental 2.5.6 · carga en deck vacío autorizado; BPM/CUE manuales'
          : 'Mixxx experimental 2.5.6 · identidad y comprobación nativa';
      return;
    }
    if (message.type === 'operation') {
      if (message.session !== this.session) return this.fail('Sesión de operación incorrecta.');
      const pending = this.pending.get(message.id);
      // A late progress frame must never recreate a completed/cancelled operation.
      if (!pending) return;
      if (
        pending.command !== 'load' ||
        !['PREPARING', 'LOADING'].includes(message.state) ||
        typeof message.message !== 'string' ||
        message.message.length > 2000 ||
        (this.operation?.state === 'LOADING' && message.state === 'PREPARING')
      )
        return this.fail('Progreso de carga nativa inválido.');
      this.operation = {
        ...this.operation,
        id: message.id,
        state: message.state,
        message: message.message,
      };
      this.emit('state', this.snapshot());
      return;
    }
    if (message.type === 'reply') {
      if (message.session !== this.session) return this.fail('Sesión nativa incorrecta.');
      const pending = this.pending.get(message.id);
      if (!pending) return; // Late replies never mutate state or resurrect requests.
      if (
        typeof message.ok !== 'boolean' ||
        typeof message.message !== 'string' ||
        typeof message.code !== 'string'
      )
        return this.fail('Confirmación nativa inválida.');
      clearTimeout(pending.timer);
      this.pending.delete(message.id);
      if (message.ok) pending.resolve(message);
      else pending.reject(Object.assign(new Error(message.message), { code: message.code }));
      return;
    }
    if (
      !validateNativeState(
        message,
        this.session,
        this.sequence,
        this.clock(),
        this.build === NATIVE_LOAD_BUILD,
      )
    )
      return this.fail('Telemetría nativa inválida, antigua o fuera de orden.');
    if (this.raw && message.decks.some((d, i) => d.revision < this.raw.decks[i].revision))
      return this.fail('Revisión nativa regresiva.');
    clearTimeout(this.authTimer);
    this.sequence = message.sequence;
    this.receivedAt = Math.min(this.clock(), message.sentAt);
    this.raw = message;
    this.connected = message.decks.every((d) => d.available);
    for (const deck of message.decks) {
      const key = deck.path ? `${this.session}:${deck.revision}:${deck.path}` : null;
      if (this.linked[deck.id - 1]?.key !== key) this.linked[deck.id - 1] = null;
      if (!key || this.fixture || this.linking[deck.id - 1] === key || this.linked[deck.id - 1])
        continue;
      this.linking[deck.id - 1] = key;
      const expectedPath = deck.path,
        expectedSession = this.session,
        expectedRevision = deck.revision;
      void Promise.resolve(this.resolveTrack(expectedPath))
        .then((track) => {
          if (
            this.closed ||
            !this.connected ||
            this.session !== expectedSession ||
            this.raw?.decks[deck.id - 1].revision !== expectedRevision ||
            this.raw?.decks[deck.id - 1].path !== expectedPath
          )
            return;
          this.linked[deck.id - 1] = { key, trackId: track?.id ?? null };
          this.emit('state', this.snapshot());
        })
        .catch(() => {})
        .finally(() => {
          if (this.linking[deck.id - 1] === key) this.linking[deck.id - 1] = null;
        });
    }
    this.emit('state', this.snapshot());
  }
  request(
    command,
    payload = {},
    { requireState = true, id = randomUUID(), timeout = this.requestTimeout } = {},
  ) {
    if (
      !this.socket ||
      !this.session ||
      this.closed ||
      (requireState && !this.snapshot().connected)
    )
      return Promise.reject(new Error('Sin conexión nativa reciente. Reconectá explícitamente.'));
    if (this.pending.size >= 16)
      return Promise.reject(new Error('Demasiadas solicitudes nativas pendientes.'));
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.fail('Timeout nativo: conexión cerrada y solicitudes descartadas.', 'TIMEOUT');
      }, timeout);
      this.pending.set(id, { resolve, reject, timer, command });
      this.socket.write(
        JSON.stringify({ type: 'request', id, session: this.session, command, payload }) + '\n',
      );
    });
  }
  tick() {
    if (this.closed) return;
    if (
      this.raw &&
      (this.clock() - this.receivedAt > NATIVE_AGE || this.clock() < this.receivedAt)
    ) {
      this.fail('Telemetría nativa vencida. Reconectá y autorizá nuevamente.');
      return;
    }
    if (this.session && !this.pinging) {
      this.pinging = true;
      void this.request('ping', {}, { requireState: false })
        .catch(() => {})
        .finally(() => {
          this.pinging = false;
        });
    }
    this.emit('state', this.snapshot());
  }
  fail(message, code = 'ERROR') {
    if (this.closed) return;
    this.message = message;
    this.connected = false;
    this.receivedAt = 0;
    this.session = null;
    this.raw = null;
    this.sequence = 0;
    this.linked = [null, null];
    this.linking = [null, null];
    this.lastCheck = null;
    this.consumedLoadPermit = null;
    this.loadEnabled = false;
    if (this.operation?.state === 'LOADED') this.operation = null;
    if (this.operation && ['REQUESTED', 'PREPARING', 'LOADING'].includes(this.operation.state))
      this.operation = {
        ...this.operation,
        state: 'CANCELLED',
        message:
          'Conexión cerrada; operación cancelada. Si el commit ya ocurrió, comprobá el archivo en Mixxx.',
      };
    clearTimeout(this.authTimer);
    const socket = this.socket;
    this.socket = null;
    socket?.removeAllListeners();
    socket?.destroy();
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(Object.assign(new Error(message), { code }));
    }
    this.pending.clear();
    this.emit('state', this.snapshot());
  }
  snapshot() {
    const fresh =
      this.connected &&
      this.clock() >= this.receivedAt &&
      this.clock() - this.receivedAt <= NATIVE_AGE;
    const decks = (this.raw?.decks ?? [emptyDeck(1), emptyDeck(2)]).map((d, index) => {
      const confirmed = fresh && !this.fixture && !d.loading && Boolean(d.path);
      const authorized =
        fresh && this.raw.authorizedDeck === d.id && this.clock() <= this.raw.authorizedUntil;
      const loadAuthorized =
        fresh &&
        this.loadEnabled &&
        this.raw.loadAuthorizedDeck === d.id &&
        this.clock() <= this.raw.loadAuthorizedUntil &&
        this.consumedLoadPermit !== `${this.session}:${d.id}:${this.raw.loadAuthorizedUntil}` &&
        !d.loaded &&
        !d.playing &&
        !d.loading;
      const trackId = confirmed ? (this.linked[index]?.trackId ?? null) : null;
      return {
        ...d,
        trackId,
        fresh,
        locked: !loadAuthorized,
        owner: 'manual',
        canAssociate: false,
        nativeAuthorized: authorized,
        nativeLoadAuthorized: loadAuthorized,
        title: confirmed
          ? d.title || 'Título sin etiqueta'
          : d.loaded
            ? 'Identidad desconocida'
            : null,
        artist: confirmed ? d.artist || 'Artista sin etiqueta' : null,
        identity: confirmed
          ? {
              status: 'confirmed',
              source: 'mixxx-native',
              path: d.path,
              trackId,
              reason: 'Ruta y metadatos informados por el puente nativo de Mixxx.',
              libraryLinked: Boolean(trackId),
            }
          : unknownIdentity('Esperando confirmación nativa de carga.'),
        associationReason: this.loadEnabled
          ? 'La identidad aparece después de confirmar el archivo cargado en Mixxx.'
          : NATIVE_BLOCK,
      };
    });
    return {
      mode: 'native',
      connected: fresh,
      receivedAt: this.receivedAt,
      message: this.message,
      decks,
      fixture: this.fixture,
      provider: this.session ? this.provider : null,
      build: this.session ? this.build : null,
      session: this.session,
      lastCheck: this.lastCheck,
      operation: this.operation,
      pending: [...this.pending.values()].some((p) => p.command !== 'ping'),
      // Only the reviewed build and exact transaction enable loading. Legacy
      // observation and fixtures remain read-only even with claimed capabilities.
      capabilities: {
        telemetry: true,
        trackIdentity: !this.fixture,
        manualIdentity: false,
        loadByPath: fresh && this.loadEnabled,
        tempo: false,
        cue: false,
        preflight: true,
      },
      automationReason: this.loadEnabled
        ? 'Carga de playlist solo en deck vacío y autorizado; BPM y CUE requieren preparación manual.'
        : NATIVE_BLOCK,
    };
  }
  context() {
    const state = this.snapshot();
    if (!state.connected) throw new Error('Sin estado nativo reciente.');
    return { revisions: state.decks.map((d) => d.revision) };
  }
  async authorize(deckId, replace = false) {
    if (![1, 2].includes(deckId) || typeof replace !== 'boolean')
      throw new Error('Autorización inválida.');
    this.lastCheck = null;
    return this.request('authorize', { ...this.context(), deckId, replace });
  }
  async authorizeLoad(deckId) {
    const state = this.snapshot();
    if (!state.capabilities.loadByPath) throw new Error(NATIVE_BLOCK);
    const deck = state.decks.find((d) => d.id === deckId);
    if (!deck || deck.loaded || deck.playing || deck.loading)
      throw new Error(
        'Expulsá manualmente la canción de un deck detenido antes de autorizar su carga.',
      );
    return this.request('authorizeLoad', { ...this.context(), deckId });
  }
  async inspect(track) {
    const state = this.snapshot();
    const target = state.decks.find((d) => d.nativeAuthorized);
    if (!target) throw new Error('Autorizá un deck detenido para comprobar el archivo.');
    if (!track || track.isDemo || !track.path) throw new Error('Elegí un MP3 importado real.');
    const result = await this.request('inspect', {
      ...this.context(),
      deckId: target.id,
      path: track.path,
    });
    if (
      result.code !== 'PREFLIGHT_ONLY' ||
      result.value?.path !== track.path ||
      result.value?.deckId !== target.id ||
      result.value?.loaded !== false ||
      result.value?.prepared !== false
    ) {
      this.fail('Resultado de comprobación inválido. No se confirmó ninguna preparación.');
      throw new Error(this.message);
    }
    this.lastCheck = { ...result.value, message: result.message, at: this.clock() };
    this.emit('state', this.snapshot());
    return result.value;
  }
  async reserve() {
    this.lastCheck = null;
    return this.request('reserve');
  }
  cancelPending() {
    // No automatic replay: close the session, which revokes native authorization.
    if ([...this.pending.values()].some((p) => p.command !== 'ping'))
      this.fail('Solicitud cancelada. Reconectá para continuar.', 'CANCELLED');
    else if (this.session) void this.request('cancel').catch(() => {});
  }
  async prepare(request = {}) {
    const state = this.snapshot();
    if (!state.capabilities.loadByPath) throw new Error(NATIVE_BLOCK);
    if (request.loadOnly !== true)
      throw new Error(
        'La preparación completa de BPM/CUE no está habilitada. Usá Cargar siguiente.',
      );
    if (this.operation && ['REQUESTED', 'PREPARING', 'LOADING'].includes(this.operation.state))
      throw new Error('Ya hay una carga nativa en curso.');
    const { track, sourceId, targetId, sourceRevision, targetRevision } = request;
    const source = state.decks.find((d) => d.id === sourceId);
    const target = state.decks.find((d) => d.id === targetId);
    if (
      sourceId === targetId ||
      !source?.playing ||
      source.loading ||
      !target?.nativeLoadAuthorized ||
      target.loaded ||
      target.playing ||
      target.loading ||
      source.revision !== sourceRevision ||
      target.revision !== targetRevision ||
      request.isCancelled?.()
    )
      throw Object.assign(new Error('El estado o el permiso de carga cambió.'), {
        code: 'STATE_CHANGED',
      });
    if (
      !track ||
      track.isDemo ||
      typeof track.path !== 'string' ||
      !/^[0-9a-f]{64}$/.test(track.hash ?? '')
    )
      throw new Error('Elegí un MP3 importado real con identidad SHA-256.');
    const id = randomUUID();
    const session = this.session;
    this.consumedLoadPermit = `${session}:${targetId}:${this.raw.loadAuthorizedUntil}`;
    this.operation = {
      id,
      deckId: targetId,
      path: track.path,
      title: track.title,
      state: 'REQUESTED',
      message: 'Solicitud enviada; esperando validación de Mixxx.',
      loaded: false,
      prepared: false,
    };
    const revisions = state.decks.map((d) => d.revision);
    try {
      const reply = await this.request(
        'load',
        { deckId: targetId, revisions, path: track.path, hash: track.hash },
        { id, timeout: 30000 },
      );
      const value = reply.value;
      if (
        this.session !== session ||
        request.isCancelled?.() ||
        reply.code !== 'LOADED' ||
        value?.operationId !== id ||
        value.deckId !== targetId ||
        value.path !== track.path ||
        value.hash !== track.hash ||
        value.loaded !== true ||
        value.prepared !== false ||
        value.playing !== false ||
        value.state !== 'LOADED' ||
        !Array.isArray(value.manualSteps) ||
        value.manualSteps.length !== 2 ||
        !['tempo', 'cue'].every((step) => value.manualSteps.includes(step))
      ) {
        this.fail('Confirmación de carga inválida. Comprobá el estado real en Mixxx.');
        throw new Error(this.message);
      }
      this.operation = {
        ...this.operation,
        ...value,
        id,
        message: 'Archivo cargado y pausado al confirmar. BPM y CUE requieren preparación manual.',
      };
      this.emit('state', this.snapshot());
      return value;
    } catch (error) {
      this.operation = {
        ...this.operation,
        state: error.code || 'ERROR',
        message: error.message,
        prepared: false,
      };
      this.emit('state', this.snapshot());
      throw error;
    }
  }
  close() {
    this.fail('Conexión nativa cerrada.');
    this.closed = true;
    clearInterval(this.timer);
    this.removeAllListeners();
  }
}
