import {
  memory,
  sessionCreate,
  sessionDestroy,
  sessionConfigure,
  sessionBuild,
  sessionUpdateElements,
  sessionSetRhs,
  sessionFactorNumeric,
  sessionSolve,
  sessionDofsPtr,
  sessionKePackedPtr,
  sessionXDofsPtr,
  sessionXOffsetsPtr,
  sessionXMastersPtr,
  sessionXCoeffsPtr,
  sessionFreeIndexPtr,
  sessionUKnownPtr,
  sessionBRedPtr,
  sessionURedPtr,
  sessionUFullPtr,
  sessionFFullPtr,
  sessionDirtySlotsPtr,
} from "@arcora/wasm";

export interface SessionConfig {
  nRed: number;
  nElem: number;
  nFull: number;
  nX: number;
  nXC: number;
}

export class TopologyChangedError extends Error {
  constructor() {
    super(
      "Session updateElements: a delta touched a structural-zero slot with no scatter op; call rebuildPattern instead"
    );
    this.name = "TopologyChangedError";
  }
}

/**
 * Packed pattern data: indices only, no UUIDs. Every element has exactly
 * 6 DOFs (`dofs.length === nElem * 6`).
 */
export interface RebuildPatternData {
  nRed: number;
  nElem: number;
  nFull: number;
  dofs: Int32Array;
  kePacked: Float64Array;
  freeIndex: Int32Array;
  uKnown: Float64Array;
  xDofs: Int32Array;
  xOffsets: Int32Array;
  xMasters: Int32Array;
  xCoeffs: Float64Array;
}

export class Session {
  #handle: number = -1;
  #config: SessionConfig | null = null;

  constructor() {
    const handle = sessionCreate();
    if (handle === -1) {
      throw new Error("Failed to create solver session");
    }
    this.#handle = handle;
  }

  get handle(): number {
    return this.#handle;
  }

  get config(): SessionConfig {
    if (!this.#config) throw new Error("Session is not configured");
    return this.#config;
  }

  configure(cfg: SessionConfig): void {
    const ok = sessionConfigure(
      this.#handle,
      cfg.nRed,
      cfg.nElem,
      cfg.nFull,
      cfg.nX,
      cfg.nXC
    );
    if (!ok) throw new Error("Session configure failed");
    this.#config = cfg;
  }

  // fresh views on every access, safe across wasm memory growth

  get dofs(): Int32Array {
    return new Int32Array(
      memory.buffer,
      sessionDofsPtr(this.#handle),
      this.config.nElem * 6
    );
  }

  get kePacked(): Float64Array {
    return new Float64Array(
      memory.buffer,
      sessionKePackedPtr(this.#handle),
      this.config.nElem * 36
    );
  }

  get xDofs(): Int32Array {
    return new Int32Array(
      memory.buffer,
      sessionXDofsPtr(this.#handle),
      this.config.nX
    );
  }

  get xOffsets(): Int32Array {
    return new Int32Array(
      memory.buffer,
      sessionXOffsetsPtr(this.#handle),
      this.config.nX + 1
    );
  }

  get xMasters(): Int32Array {
    return new Int32Array(
      memory.buffer,
      sessionXMastersPtr(this.#handle),
      this.config.nXC
    );
  }

  get xCoeffs(): Float64Array {
    return new Float64Array(
      memory.buffer,
      sessionXCoeffsPtr(this.#handle),
      this.config.nXC
    );
  }

  get freeIndex(): Int32Array {
    return new Int32Array(
      memory.buffer,
      sessionFreeIndexPtr(this.#handle),
      this.config.nFull
    );
  }

  get uKnown(): Float64Array {
    return new Float64Array(
      memory.buffer,
      sessionUKnownPtr(this.#handle),
      this.config.nFull
    );
  }

  get fFull(): Float64Array {
    return new Float64Array(
      memory.buffer,
      sessionFFullPtr(this.#handle),
      this.config.nFull
    );
  }

  get dirtySlots(): Int32Array {
    return new Int32Array(
      memory.buffer,
      sessionDirtySlotsPtr(this.#handle),
      this.config.nElem
    );
  }

  get bRed(): Float64Array {
    return new Float64Array(
      memory.buffer,
      sessionBRedPtr(this.#handle),
      this.config.nRed
    );
  }

  get uRed(): Float64Array {
    return new Float64Array(
      memory.buffer,
      sessionURedPtr(this.#handle),
      this.config.nRed
    );
  }

  get uFull(): Float64Array {
    return new Float64Array(
      memory.buffer,
      sessionUFullPtr(this.#handle),
      this.config.nFull
    );
  }

  rebuildPattern(data: RebuildPatternData): void {
    this.configure({
      nRed: data.nRed,
      nElem: data.nElem,
      nFull: data.nFull,
      nX: data.xDofs.length,
      nXC: data.xMasters.length,
    });
    this.dofs.set(data.dofs);
    this.kePacked.set(data.kePacked);
    this.freeIndex.set(data.freeIndex);
    this.uKnown.set(data.uKnown);
    this.xDofs.set(data.xDofs);
    this.xOffsets.set(data.xOffsets);
    this.xMasters.set(data.xMasters);
    this.xCoeffs.set(data.xCoeffs);
    this.build();
  }

  build(): void {
    if (!sessionBuild(this.#handle)) {
      throw new Error("Unstable model: factorization failed");
    }
  }

  /** May throw `TopologyChangedError`: fall back to `rebuildPattern`. */
  updateElements(slots: readonly number[]): void {
    if (slots.length === 0) return;
    const scratch = this.dirtySlots;
    scratch.set(slots);
    const status = sessionUpdateElements(this.#handle, slots.length);
    if (status === -1) {
      throw new TopologyChangedError();
    }
    if (status !== 1) {
      throw new Error("Session updateElements failed");
    }
  }

  setRhs(f: Float64Array): void {
    this.fFull.set(f);
    if (!sessionSetRhs(this.#handle)) {
      throw new Error("Session setRhs failed");
    }
  }

  /** No-op when the factorization is already up to date. */
  factorNumeric(): void {
    if (!sessionFactorNumeric(this.#handle)) {
      throw new Error("Unstable model: numeric factorization failed");
    }
  }

  /** Triangular solve + u_full = X u_red + u_known. */
  solve(): void {
    if (!sessionSolve(this.#handle)) {
      throw new Error("Unstable model: solve failed");
    }
  }

  destroy(): void {
    if (this.#handle !== -1) {
      sessionDestroy(this.#handle);
      this.#handle = -1;
      this.#config = null;
    }
  }
}
