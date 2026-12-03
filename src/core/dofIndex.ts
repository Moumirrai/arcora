import type { Model } from "./model";
import { Dof } from "./types";
import type { Node } from "./entities/node";

export interface LogicalDof {
  nodeId: string;
  axis: Dof;
}

const AXES: readonly Dof[] = [Dof.Ux, Dof.Uy, Dof.Rz];

export class DofIndex {
  readonly patternVersion: number;
  readonly nRed: number;
  readonly nFull: number;
  readonly nX: number;
  readonly nXC: number;

  readonly nodes: readonly Node[];
  readonly nodeIndicies: ReadonlyMap<string, number>;

  readonly freeIndex: Int32Array;
  readonly uKnown: Float64Array;

  readonly xDofs: Int32Array;
  readonly xOffsets: Int32Array;
  readonly xMasters: Int32Array;
  readonly xCoeffs: Float64Array;

  private constructor(
    patternVersion: number,
    nodes: readonly Node[],
    nodeIndicies: ReadonlyMap<string, number>,
    freeIndex: Int32Array,
    uKnown: Float64Array,
    xDofs: Int32Array,
    xOffsets: Int32Array,
    xMasters: Int32Array,
    xCoeffs: Float64Array
  ) {
    this.patternVersion = patternVersion;
    this.nodes = nodes;
    this.nodeIndicies = nodeIndicies;
    this.freeIndex = freeIndex;
    this.uKnown = uKnown;
    this.xDofs = xDofs;
    this.xOffsets = xOffsets;
    this.xMasters = xMasters;
    this.xCoeffs = xCoeffs;
    this.nFull = freeIndex.length;
    this.nX = xDofs.length;
    this.nXC = xMasters.length;
    this.nRed = this.nFull - this.nX;
  }

  indexlOf(nodeId: string, axis: Dof): number {
    const o = this.nodeIndicies.get(nodeId);
    if (o === undefined) throw new Error(`Node ${nodeId} does not exist`);
    return o * 3 + axis;
  }

  reducedIndexOf(nodeId: string, axis: Dof): number {
    return this.freeIndex[this.indexlOf(nodeId, axis)]!;
  }

  sameStructure(o: DofIndex): boolean {
    if (
      this.nFull !== o.nFull ||
      this.nRed !== o.nRed ||
      this.nX !== o.nX ||
      this.nXC !== o.nXC
    ) {
      return false;
    }
    return (
      eqArray(this.freeIndex, o.freeIndex) &&
      eqArray(this.xDofs, o.xDofs) &&
      eqArray(this.xOffsets, o.xOffsets) &&
      eqArray(this.xMasters, o.xMasters) &&
      eqArray(this.xCoeffs, o.xCoeffs)
    );
  }

  static build(model: Model, patternVersion: number): DofIndex {
    const nodes = [...model.nodes.values()];
    const nodeIndicies = new Map<string, number>();
    nodes.forEach((n, i) => nodeIndicies.set(n.id, i));

    const nFull = nodes.length * 3;
    const freeIndex = new Int32Array(nFull); // >= 0 = reduced index, -1 = non-free
    const uKnown = new Float64Array(nFull);

    interface Row {
      masters: Map<number, number>;
      constant: number;
    }
    const rows = new Map<number, Row>();

    const expand = (
      nodeId: string,
      axis: Dof,
      mul: number,
      row: Row,
      visited: Set<number>
    ): void => {
      if (mul === 0) return;
      const bc = model.boundaryConditions.get(nodeId);
      const dep = bc?.dependent?.[axis];
      const dir = bc?.dirichlet?.[axis];

      if (dir !== undefined) {
        row.constant += mul * dir;
        return;
      }
      if (dep !== undefined) {
        const nodeOrdinal = nodeIndicies.get(nodeId);
        if (nodeOrdinal === undefined) {
          throw new Error(`Master node ${nodeId} does not exist`);
        }
        const key = nodeOrdinal * 3 + axis;
        if (visited.has(key)) throw new Error("Dependent DOF cycle detected");

        visited.add(key);
        row.constant += mul * (dep.constant ?? 0);
        for (const m of dep.masters) {
          expand(m.nodeId, m.dof, mul * m.coefficient, row, visited);
        }
        visited.delete(key);
        return;
      }

      const nodeOrdinal = nodeIndicies.get(nodeId);
      if (nodeOrdinal === undefined) {
        throw new Error(`Master node ${nodeId} does not exist`);
      }
      const index = nodeOrdinal * 3 + axis;
      row.masters.set(index, (row.masters.get(index) ?? 0) + mul);
    };

    let nRed = 0;
    const nonFree: number[] = [];

    for (let o = 0; o < nodes.length; o++) {
      const nodeId = nodes[o]!.id;
      const bc = model.boundaryConditions.get(nodeId);

      for (const axis of AXES) {
        const index = o * 3 + axis;
        const dep = bc?.dependent?.[axis];
        const dirichlet = bc?.dirichlet?.[axis];

        if (dep !== undefined) {
          freeIndex[index] = -1;
          nonFree.push(index);

          const row: Row = { masters: new Map(), constant: dep.constant ?? 0 };
          const visited = new Set<number>([index]);

          for (const m of dep.masters) {
            expand(m.nodeId, m.dof, m.coefficient, row, visited);
          }
          rows.set(index, row);
          uKnown[index] = row.constant;
        } else if (dirichlet !== undefined) {
          freeIndex[index] = -1;
          nonFree.push(index);
          uKnown[index] = dirichlet;
        } else {
          freeIndex[index] = nRed++;
        }
        //TODO: Implement spring BC
      }
    }

    const xDofs = new Int32Array(nonFree.length);
    const xOffsets = new Int32Array(nonFree.length + 1);
    const mastersArr: number[] = [];
    const coeffsArr: number[] = [];

    for (let r = 0; r < nonFree.length; r++) {
      const index = nonFree[r]!;
      xDofs[r] = index;
      xOffsets[r] = mastersArr.length;

      const row = rows.get(index);
      if (row) {
        for (const [master, coeff] of row.masters) {
          if (coeff === 0) continue;
          const masterActive = freeIndex[master]!;
          if (masterActive < 0) {
            throw new Error(
              `Dependent DOF ${index} references a non-free master ${master}`
            );
          }
          mastersArr.push(masterActive);
          coeffsArr.push(coeff);
        }
      }
    }
    xOffsets[nonFree.length] = mastersArr.length;

    return new DofIndex(
      patternVersion,
      nodes,
      nodeIndicies,
      freeIndex,
      uKnown,
      xDofs,
      xOffsets,
      Int32Array.from(mastersArr),
      Float64Array.from(coeffsArr)
    );
  }
}

function eqArray(
  a: { length: number; [i: number]: number },
  b: { length: number; [i: number]: number }
): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}
