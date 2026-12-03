import { Session, TopologyChangedError } from "./Session";
import { DofIndex } from "../dofIndex";
import { Model } from "../model";
import { Dof } from "../types";
import { Element } from "../entities/element";
import { NodalLoad } from "../entities/nodalLoad";
import { ElementLoad } from "../entities/elementLoad";

/** Per-element internal end forces in local coordinates. */
export interface ElementForces {
  elementId: string;
  /** [N1, V1, M1, N2, V2, M2] on the beam, local coords. */
  local: Float64Array;
}

export interface SolveResult {
  /** Displacement per logical DOF ordinal (node x 3 + axis). */
  displacements: Float64Array;
  /** Reaction per logical DOF ordinal (0 at free DOFs). */
  reactions: Float64Array;
  elementForces: ElementForces[];
  patternVersion: number;
  nRed: number;
}

/** Both default to `true`; disabled passes yield empty result fields. */
export interface SolveOptions {
  reactions?: boolean;
  elementForces?: boolean;
}

/**
 * Receives each new solve result. `null` means no active result: none has
 * been produced yet, or the previous one was dropped via `clear()`.
 */
export type SolveListener = (result: SolveResult | null) => void;

const EMPTY_FIXED_ENDS: Map<string, Float64Array> = new Map();

/**
 * Routes model changes into the WASM session: pattern changes get a full
 * rebuild, value changes a delta scatter, load changes only a new RHS.
 * Falls back to a rebuild when `updateElements` throws
 * `TopologyChangedError`.
 */
export class Solver {
  #session: Session;
  #model: Model;
  #dofIndex: DofIndex | null = null;
  #patternVersion: number = 0;
  #lastElementStructureVersion: number = -1;
  #lastResult: SolveResult | null = null;
  #solveListeners = new Set<SolveListener>();

  constructor(model: Model) {
    this.#model = model;
    this.#session = new Session();
  }

  get session(): Session {
    return this.#session;
  }

  get patternVersion(): number {
    return this.#patternVersion;
  }

  get dofIndex(): DofIndex | null {
    return this.#dofIndex;
  }

  get lastResult(): SolveResult | null {
    return this.#lastResult;
  }

  /**
   * Subscribe to solve completions. Listeners receive the new result after
   * each successful `solve()` and `null` once `clear()` drops it. Returns an
   * unsubscribe function.
   */
  onSolve(listener: SolveListener): () => void {
    this.#solveListeners.add(listener);
    return () => {
      this.#solveListeners.delete(listener);
    };
  }

  /** Drop the active result and notify listeners with `null`. */
  clear(): void {
    this.#lastResult = null;
    this.#emitSolve(null);
  }

  #emitSolve(result: SolveResult | null): void {
    for (const listener of [...this.#solveListeners]) listener(result);
  }

  /** Displacement of a node axis from the last solve (or null). */
  displacementOf(nodeId: string, axis: Dof): number | null {
    const dof = this.#dofIndex;
    const res = this.#lastResult;
    if (!dof || !res) return null;
    return res.displacements[dof.indexlOf(nodeId, axis)]!;
  }

  solve(loadCaseId?: string, options?: SolveOptions): SolveResult {
    const elements = [...this.#model.elements.values()];
    const dof = DofIndex.build(this.#model, this.#patternVersion);

    const patternChanged =
      this.#dofIndex === null ||
      !dof.sameStructure(this.#dofIndex) ||
      this.#model.elements.structureVersion !==
        this.#lastElementStructureVersion;

    if (patternChanged) {
      this.#dofIndex = null;
      this.#rebuildPattern(dof, elements);
      this.#dofIndex = dof;
      this.#lastElementStructureVersion = this.#model.elements.structureVersion;
      this.#patternVersion++;
    } else {
      try {
        this.#updateValues(dof, elements);
      } catch (err) {
        if (!(err instanceof TopologyChangedError)) throw err;
        // structural zero picked up a nonzero delta: no scatter op for it,
        // fall back to a full pattern rebuild
        this.#dofIndex = null;
        this.#rebuildPattern(dof, elements);
        this.#dofIndex = dof;
        this.#lastElementStructureVersion =
          this.#model.elements.structureVersion;
        this.#patternVersion++;
      }
    }

    const fNodal = new Float64Array(dof.nFull);
    const fFull = this.#assembleLoads(dof, loadCaseId, fNodal);
    const wantReactions = options?.reactions ?? true;
    const wantElementForces = options?.elementForces ?? true;
    const fixedEnds =
      wantReactions || wantElementForces
        ? this.#indexElementFixedEnds(loadCaseId)
        : EMPTY_FIXED_ENDS;

    this.#session.setRhs(fFull);
    this.#session.solve();

    const displacements = new Float64Array(this.#session.uFull);
    const reactions = wantReactions
      ? this.#recoverReactions(dof, elements, fNodal, fixedEnds)
      : new Float64Array(0);
    const elementForces = wantElementForces
      ? this.#recoverElementForces(dof, elements, fixedEnds)
      : [];

    const result: SolveResult = {
      displacements,
      reactions,
      elementForces,
      patternVersion: this.#patternVersion,
      nRed: dof.nRed,
    };
    this.#lastResult = result;
    this.#emitSolve(result);
    this.#model.cleanDirty();
    return result;
  }

  destroy(): void {
    this.#session.destroy();
  }

  // pattern path

  #rebuildPattern(dof: DofIndex, elements: Element[]): void {
    const nElem = elements.length;
    const elDofs = new Int32Array(nElem * 6);
    for (let e = 0; e < nElem; e++) {
      const el = elements[e]!;
      const o0 = dof.nodeIndicies.get(el.nodeIDs[0]);
      const o1 = dof.nodeIndicies.get(el.nodeIDs[1]);
      if (o0 === undefined || o1 === undefined) {
        throw new Error(`Element ${el.id} references a missing node`);
      }
      elDofs[e * 6 + 0] = o0 * 3 + Dof.Ux;
      elDofs[e * 6 + 1] = o0 * 3 + Dof.Uy;
      elDofs[e * 6 + 2] = o0 * 3 + Dof.Rz;
      elDofs[e * 6 + 3] = o1 * 3 + Dof.Ux;
      elDofs[e * 6 + 4] = o1 * 3 + Dof.Uy;
      elDofs[e * 6 + 5] = o1 * 3 + Dof.Rz;
    }

    const kePacked = new Float64Array(nElem * 36);
    for (let e = 0; e < nElem; e++) {
      const el = elements[e]!;
      el.updateCache();
      kePacked.set(el.ke, e * 36);
    }

    this.#session.rebuildPattern({
      nRed: dof.nRed,
      nElem,
      nFull: dof.nFull,
      dofs: elDofs,
      kePacked,
      freeIndex: dof.freeIndex,
      uKnown: dof.uKnown,
      xDofs: dof.xDofs,
      xOffsets: dof.xOffsets,
      xMasters: dof.xMasters,
      xCoeffs: dof.xCoeffs,
    });
  }

  // value path

  #updateValues(dof: DofIndex, elements: Element[]): void {
    const ke = this.#session.kePacked;
    const dirty: number[] = [];
    for (let e = 0; e < elements.length; e++) {
      const el = elements[e]!;
      if (el.dirty) {
        el.updateCache();
        ke.set(el.ke, e * 36);
        dirty.push(e);
      }
    }
    // uKnown can change without a pattern change
    this.#session.uKnown.set(dof.uKnown);
    if (dirty.length > 0) {
      this.#session.updateElements(dirty);
    }
  }

  // loads

  #assembleLoads(
    dof: DofIndex,
    loadCaseId: string | undefined,
    fNodal: Float64Array
  ): Float64Array {
    const f = new Float64Array(dof.nFull);
    for (const load of this.#model.loads.values()) {
      if (loadCaseId !== undefined && load.loadCaseID !== loadCaseId) continue;
      if (load instanceof NodalLoad) {
        const node = this.#model.nodes.get(load.nodeID);
        if (!node) continue;
        const o = dof.indexlOf(load.nodeID, Dof.Ux);
        f[o]! += load.Fx;
        f[o + 1]! += load.Fy;
        f[o + 2]! += load.Mz;
        fNodal[o]! += load.Fx;
        fNodal[o + 1]! += load.Fy;
        fNodal[o + 2]! += load.Mz;
      } else if (load instanceof ElementLoad) {
        const el = this.#model.elements.get(load.elementID);
        if (!el) continue;
        const fLocal = load.getEquivalentNodalForces();
        const o0 = dof.indexlOf(el.nodeIDs[0], Dof.Ux);
        const o1 = dof.indexlOf(el.nodeIDs[1], Dof.Ux);
        const c = el.cosine;
        const s = el.sine;
        f[o0]! += c * fLocal[0]! - s * fLocal[1]!;
        f[o0 + 1]! += s * fLocal[0]! + c * fLocal[1]!;
        f[o0 + 2]! += fLocal[2]!;
        f[o1]! += c * fLocal[3]! - s * fLocal[4]!;
        f[o1 + 1]! += s * fLocal[3]! + c * fLocal[4]!;
        f[o1 + 2]! += fLocal[5]!;
      }
    }
    return f;
  }

  /** Fixed-end forces summed per element, shared by reactions and element forces. */
  #indexElementFixedEnds(loadCaseId?: string): Map<string, Float64Array> {
    const byElement = new Map<string, Float64Array>();
    for (const load of this.#model.loads.values()) {
      if (!(load instanceof ElementLoad)) continue;
      if (loadCaseId !== undefined && load.loadCaseID !== loadCaseId) continue;
      let acc = byElement.get(load.elementID);
      if (!acc) {
        acc = new Float64Array(6);
        byElement.set(load.elementID, acc);
      }
      const f = load.getEquivalentNodalForces();
      for (let i = 0; i < 6; i++) acc[i]! += f[i]!;
    }
    return byElement;
  }

  // recovery

  /**
   * Reactions at non-free DOFs, computed element-wise:
   *   beamOnNode_global = T^T (-(k_local u_local) + f_fixedEnd)
   *   R[dof] = -(sum beamOnNode) - fNodal
   */
  #recoverReactions(
    dof: DofIndex,
    elements: Element[],
    fNodal: Float64Array,
    fixedEnds: Map<string, Float64Array>
  ): Float64Array {
    const R = new Float64Array(dof.nFull);
    const u = this.#session.uFull;
    const uGlobal = new Float64Array(6);
    const uLocal = new Float64Array(6);
    const q = new Float64Array(6);
    const beamOnNode = new Float64Array(6);
    const g = new Float64Array(6);

    for (const el of elements) {
      const o0 = dof.indexlOf(el.nodeIDs[0], Dof.Ux);
      const o1 = dof.indexlOf(el.nodeIDs[1], Dof.Ux);
      uGlobal[0] = u[o0]!;
      uGlobal[1] = u[o0 + 1]!;
      uGlobal[2] = u[o0 + 2]!;
      uGlobal[3] = u[o1]!;
      uGlobal[4] = u[o1 + 1]!;
      uGlobal[5] = u[o1 + 2]!;
      toLocalInto(uGlobal, el.transform, uLocal);
      const k = el.localStiffness;
      for (let i = 0; i < 6; i++) {
        let acc = 0;
        for (let j = 0; j < 6; j++) acc += k[i * 6 + j]! * uLocal[j]!;
        q[i] = acc;
      }
      const fe = fixedEnds.get(el.id);
      if (fe) {
        for (let i = 0; i < 6; i++) beamOnNode[i] = -q[i]! + fe[i]!;
      } else {
        for (let i = 0; i < 6; i++) beamOnNode[i] = -q[i]!;
      }

      toGlobalInto(beamOnNode, el.transform, g);
      R[o0]! += g[0]!;
      R[o0 + 1]! += g[1]!;
      R[o0 + 2]! += g[2]!;
      R[o1]! += g[3]!;
      R[o1 + 1]! += g[4]!;
      R[o1 + 2]! += g[5]!;
    }

    for (let i = 0; i < dof.nFull; i++) {
      R[i] = -R[i]! - fNodal[i]!;
    }
    return R;
  }

  #recoverElementForces(
    dof: DofIndex,
    elements: Element[],
    fixedEnds: Map<string, Float64Array>
  ): ElementForces[] {
    const u = this.#session.uFull;
    const out: ElementForces[] = [];
    const uGlobal = new Float64Array(6);
    const uLocal = new Float64Array(6);
    for (const el of elements) {
      const o0 = dof.indexlOf(el.nodeIDs[0], Dof.Ux);
      const o1 = dof.indexlOf(el.nodeIDs[1], Dof.Ux);
      uGlobal[0] = u[o0]!;
      uGlobal[1] = u[o0 + 1]!;
      uGlobal[2] = u[o0 + 2]!;
      uGlobal[3] = u[o1]!;
      uGlobal[4] = u[o1 + 1]!;
      uGlobal[5] = u[o1 + 2]!;
      toLocalInto(uGlobal, el.transform, uLocal);
      const k = el.localStiffness;
      const local = new Float64Array(6);
      for (let i = 0; i < 6; i++) {
        let acc = 0;
        for (let j = 0; j < 6; j++) acc += k[i * 6 + j]! * uLocal[j]!;
        local[i] = acc;
      }
      const fe = fixedEnds.get(el.id);
      if (fe) {
        for (let i = 0; i < 6; i++) local[i]! -= fe[i]!;
      }
      out.push({ elementId: el.id, local });
    }
    return out;
  }
}

/** global -> local: uLocal = T uGlobal (T is the 6x6 rotation). */
function toLocalInto(
  v: Float64Array,
  T: Float64Array,
  out: Float64Array
): void {
  for (let r = 0; r < 6; r += 3) {
    out[r] = T[r * 6 + r]! * v[r]! + T[r * 6 + r + 1]! * v[r + 1]!;
    out[r + 1] =
      T[(r + 1) * 6 + r]! * v[r]! + T[(r + 1) * 6 + r + 1]! * v[r + 1]!;
    out[r + 2] = v[r + 2]!;
  }
}

/** local -> global: g = T^T v. */
function toGlobalInto(
  v: Float64Array,
  T: Float64Array,
  out: Float64Array
): void {
  for (let r = 0; r < 6; r += 3) {
    out[r] = T[r * 6 + r]! * v[r]! + T[(r + 1) * 6 + r]! * v[r + 1]!;
    out[r + 1] =
      T[r * 6 + r + 1]! * v[r]! + T[(r + 1) * 6 + r + 1]! * v[r + 1]!;
    out[r + 2] = v[r + 2]!;
  }
}
