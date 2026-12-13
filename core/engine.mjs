import { recommend } from './recommendations.mjs';

export class SafetyError extends Error {
  constructor(message, code = 'UNSAFE') {
    super(message);
    this.code = code;
  }
}

// Adapter contract: snapshot(), prepare(request), on('state'), close().
// A command contains revisions of BOTH decks; adapters must check them at commit.
export class PreparationEngine {
  constructor({ adapter, getQueue, getPlayed, log, onChange = () => {} }) {
    Object.assign(this, { adapter, getQueue, getPlayed, log, onChange });
    this.auto = false;
    this.autoScope = 'prepare';
    this.safeMode = true;
    this.maxTempoPercent = 4;
    this.pending = false;
    this.generation = 0;
    this.skipped = new Set();
    this.lastAutoError = '';
  }

  cancel() {
    this.generation++;
    this.auto = false;
    this.adapter.cancelPending?.();
    this.onChange();
  }
  setAuto(enabled, scope = 'prepare') {
    if (typeof enabled !== 'boolean') throw new Error('Estado de automatización inválido.');
    const state = this.adapter.snapshot();
    if (!['prepare', 'load'].includes(scope) || (scope === 'load' && state.mode !== 'native'))
      throw new SafetyError('Alcance de automatización inválido.', 'UNSUPPORTED');
    if (enabled && !this.adapter.snapshot().capabilities.loadByPath) {
      throw new SafetyError(
        this.adapter.snapshot().mode === 'native'
          ? this.adapter.snapshot().automationReason
          : 'El puente MIDI de esta versión es de solo lectura. La preparación automática está disponible en simulación.',
        'UNSUPPORTED',
      );
    }
    if (enabled && state.mode === 'native' && scope !== 'load')
      throw new SafetyError(
        'Seleccioná carga automática: BPM y CUE siguen bajo control manual.',
        'UNSUPPORTED',
      );
    this.generation++;
    if (this.pending || !enabled) this.adapter.cancelPending?.();
    this.auto = enabled;
    this.autoScope = scope;
    this.lastAutoError = '';
    this.onChange();
  }

  selection() {
    const state = this.adapter.snapshot();
    const active = state.decks.filter((d) => d.playing);
    const occupied = new Set(state.decks.filter((d) => d.loaded).map((d) => d.trackId));
    const played = this.getPlayed();
    const next = this.getQueue().find(
      (t) => !played.has(t.id) && !occupied.has(t.id) && !this.skipped.has(t.id),
    );
    return recommend(next, active.length === 1 ? active[0] : null, this);
  }

  skip() {
    const next = this.selection();
    if (next) this.skipped.add(next.track.id);
    this.generation++;
    this.adapter.cancelPending?.();
    this.onChange();
  }

  context() {
    const state = this.adapter.snapshot();
    if (!state.connected || Date.now() - state.receivedAt > 2000)
      throw new SafetyError(
        'Sin estado reciente de los decks. Reconectá antes de preparar.',
        'STALE',
      );
    if (!state.capabilities.loadByPath)
      throw new SafetyError(
        state.mode === 'native'
          ? state.automationReason
          : 'Carga por archivo no disponible en el puente MIDI. Exportá la playlist y cargá el tema manualmente en Mixxx.',
        'UNSUPPORTED',
      );
    const active = state.decks.filter((d) => d.playing);
    if (active.length !== 1)
      throw new SafetyError(
        active.length
          ? 'Ambos decks están reproduciendo. Esperando a que termine la transición.'
          : 'Necesitamos exactamente un deck reproduciendo como referencia.',
        'AMBIGUOUS',
      );
    const source = active[0];
    if (state.mode === 'native' && (!source.trackId || source.identity?.status !== 'confirmed'))
      throw new SafetyError(
        'Importá el archivo del deck activo y esperá su identidad confirmada antes de recorrer la playlist.',
        'UNKNOWN_IDENTITY',
      );
    const target = state.decks.find((d) => d.id !== source.id);
    if (!target || target.playing || target.locked)
      throw new SafetyError(
        'El otro deck está reservado. Liberalo cuando hayas terminado de prepararlo manualmente.',
        'LOCKED',
      );
    if (
      target.loaded &&
      (state.mode === 'native' ||
        target.owner !== 'copilot' ||
        !this.getPlayed().has(target.trackId))
    ) {
      throw new SafetyError(
        'El otro deck ya tiene un tema preparado o cargado manualmente.',
        'OCCUPIED',
      );
    }
    return { source, target, state };
  }

  async prepare({ loadOnly = false } = {}) {
    if (this.pending) throw new SafetyError('Ya hay una preparación en curso.', 'BUSY');
    const { source, target, state } = this.context();
    if (loadOnly && state.mode !== 'native')
      throw new SafetyError(
        'La carga parcial corresponde únicamente al modo nativo.',
        'UNSUPPORTED',
      );
    if (state.mode === 'native' && !loadOnly)
      throw new SafetyError(
        'La preparación completa de BPM/CUE no está habilitada. Usá Cargar siguiente.',
        'UNSUPPORTED',
      );
    const next = this.selection();
    if (!next) throw new SafetyError('No quedan canciones pendientes en la playlist.', 'EMPTY');
    if (!loadOnly && this.safeMode && !next.cueKnown)
      throw new SafetyError(
        'Guardá un CUE verificado para este tema. El modo seguro no inventa puntos de entrada.',
        'NO_CUE',
      );
    const generation = this.generation;
    this.pending = true;
    this.onChange();
    this.log(
      'info',
      `${loadOnly ? 'Solicitando carga de' : 'Preparando'} «${next.track.title}» en Deck ${target.id}.`,
    );
    try {
      const result = await this.adapter.prepare({
        track: next.track,
        sourceId: source.id,
        targetId: target.id,
        sourceRevision: source.revision,
        targetRevision: target.revision,
        tempoRatio: next.tempoRatio,
        cueSeconds: next.track.cueSeconds,
        loadOnly,
        isCancelled: () => this.generation !== generation,
      });
      if (
        loadOnly &&
        (result?.loaded !== true || result.prepared !== false || result.state !== 'LOADED')
      )
        throw new SafetyError('No se confirmó una carga parcial válida.', 'ERROR');
      this.log(
        'success',
        loadOnly
          ? `Deck ${target.id}: archivo cargado y pausado al confirmar. BPM y CUE necesitan preparación manual; no se declaró listo.`
          : `Deck ${target.id} preparado y pausado. ${next.warning || 'Vos decidís cuándo mezclar.'}`,
      );
      this.lastAutoError = '';
      return result;
    } catch (error) {
      this.log('error', `Preparación cancelada: ${error.message}`);
      throw error;
    } finally {
      this.pending = false;
      this.onChange();
    }
  }

  async tick() {
    if (!this.auto || this.pending) return;
    try {
      await this.prepare({ loadOnly: this.autoScope === 'load' });
    } catch (error) {
      if (error.code === 'STALE') this.cancel();
      if (error.message !== this.lastAutoError) {
        this.log('info', error.message);
        this.lastAutoError = error.message;
      }
    }
  }
}
