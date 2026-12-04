import { describe, it, expect } from "vitest";
import { Model } from "@arcora/core/model";
import { Node } from "@arcora/core/entities/node";
import { Dof } from "@arcora/core/types";
import { DofIndex } from "@arcora/core/dofIndex";
import type { BCData } from "@arcora/core/entities/boundaryCondition";

function makeModel(nodes: { x: number; z: number }[]): Model {
  const model = new Model();
  const map = new Map<string, Node>();
  for (const c of nodes) {
    const n = new Node(model, { coords: c });
    map.set(n.id, n);
  }
  model.setNodes(map);
  return model;
}

function bc(
  nodeId: string,
  partial: Omit<BCData, "nodeId" | "rotation">
): [string, BCData] {
  return [nodeId, { nodeId, rotation: 0, ...partial }];
}

describe("DofIndex", () => {
  it("classifies fixed and free dofs", () => {
    const model = makeModel([
      { x: 0, z: 0 },
      { x: 5, z: 0 },
    ]);
    const a = [...model.nodes.keys()][0]!;
    const b = [...model.nodes.keys()][1]!;
    model.boundaryConditions.set(
      ...bc(a, { dirichlet: { [Dof.Ux]: 0, [Dof.Uz]: 0, [Dof.Ry]: 0 } })
    );

    const idx = DofIndex.build(model, 1);
    expect(idx.nFull).toBe(6);
    expect(idx.nRed).toBe(3);
    expect(idx.nX).toBe(3);
    // B's dofs are active 0,1,2
    expect(idx.reducedIndexOf(b, Dof.Ux)).toBe(0);
    expect(idx.reducedIndexOf(b, Dof.Uz)).toBe(1);
    expect(idx.reducedIndexOf(b, Dof.Ry)).toBe(2);
    expect(idx.reducedIndexOf(a, Dof.Ux)).toBe(-1);
    expect(idx.uKnown[idx.indexlOf(a, Dof.Ux)]).toBe(0);
  });

  it("keeps dofs non-free even when prescribed value is zero", () => {
    const model = makeModel([{ x: 0, z: 0 }]);
    const a = [...model.nodes.keys()][0]!;
    model.boundaryConditions.set(...bc(a, { dirichlet: { [Dof.Ux]: 0 } }));

    const idx = DofIndex.build(model, 1);
    expect(idx.nRed).toBe(2);
    expect(idx.reducedIndexOf(a, Dof.Ux)).toBe(-1);
    expect(idx.reducedIndexOf(a, Dof.Uz)).toBe(0);
  });

  it("flattens dependent chains into direct masters", () => {
    const model = makeModel([
      { x: 0, z: 0 },
      { x: 5, z: 0 },
      { x: 9, z: 0 },
    ]);
    const [a, b, c] = [...model.nodes.keys()] as [string, string, string];
    // A fixed. B free. C depends on B (uC.x = uB.x).
    model.boundaryConditions.set(
      ...bc(a, { dirichlet: { [Dof.Ux]: 0, [Dof.Uz]: 0, [Dof.Ry]: 0 } })
    );
    model.boundaryConditions.set(
      ...bc(c, {
        dependent: {
          [Dof.Ux]: {
            masters: [{ nodeId: b, dof: Dof.Ux, coefficient: 1 }],
          },
        },
      })
    );

    const idx = DofIndex.build(model, 1);
    expect(idx.nRed).toBe(5);
    const cOrd = idx.indexlOf(c, Dof.Ux);
    expect(idx.reducedIndexOf(c, Dof.Ux)).toBe(-1);
    // C's X row must be a single master pointing at B's active index 0.
    expect(idx.xDofs).toEqual(Int32Array.from([0, 1, 2, cOrd]));
    const r = [...idx.xDofs].indexOf(cOrd);
    expect(idx.xMasters[idx.xOffsets[r]!]).toBe(0);
    expect(idx.xCoeffs[idx.xOffsets[r]!]).toBe(1);
  });

  it("folds fixed masters and constants into uKnown", () => {
    const model = makeModel([
      { x: 0, z: 0 },
      { x: 5, z: 0 },
    ]);
    const [a, b] = [...model.nodes.keys()] as [string, string];
    model.boundaryConditions.set(...bc(a, { dirichlet: { [Dof.Ux]: 3 } }));
    // B.x = 2 * A.x + 4  -> constant 2*3 + 4 = 10, no masters
    model.boundaryConditions.set(
      ...bc(b, {
        dependent: {
          [Dof.Ux]: {
            masters: [{ nodeId: a, dof: Dof.Ux, coefficient: 2 }],
            constant: 4,
          },
        },
      })
    );

    const idx = DofIndex.build(model, 1);
    expect(idx.reducedIndexOf(b, Dof.Ux)).toBe(-1);
    expect(idx.uKnown[idx.indexlOf(b, Dof.Ux)]).toBe(10);
    // B's other dofs still free (assigned in ordinal order).
    expect(idx.reducedIndexOf(b, Dof.Uz)).toBe(2);
  });

  it("detects dependent cycles", () => {
    const model = makeModel([
      { x: 0, z: 0 },
      { x: 5, z: 0 },
    ]);
    const [a, b] = [...model.nodes.keys()] as [string, string];
    model.boundaryConditions.set(
      ...bc(a, {
        dependent: {
          [Dof.Ux]: {
            masters: [{ nodeId: b, dof: Dof.Ux, coefficient: 1 }],
          },
        },
      })
    );
    model.boundaryConditions.set(
      ...bc(b, {
        dependent: {
          [Dof.Ux]: {
            masters: [{ nodeId: a, dof: Dof.Ux, coefficient: 1 }],
          },
        },
      })
    );

    expect(() => DofIndex.build(model, 1)).toThrow(/cycle/);
  });

  it("sameStructure ignores uKnown values but catches mapping changes", () => {
    const model = makeModel([
      { x: 0, z: 0 },
      { x: 5, z: 0 },
    ]);
    const [a] = [...model.nodes.keys()] as [string];
    model.boundaryConditions.set(
      ...bc(a, { dirichlet: { [Dof.Ux]: 0, [Dof.Uz]: 0, [Dof.Ry]: 0 } })
    );
    const idx1 = DofIndex.build(model, 1);
    model.boundaryConditions.set(
      ...bc(a, { dirichlet: { [Dof.Ux]: 0, [Dof.Uz]: 0, [Dof.Ry]: 0 } })
    );
    const idx2 = DofIndex.build(model, 2);
    expect(idx2.sameStructure(idx1)).toBe(true);

    // Removing one constraint changes the mapping.
    model.boundaryConditions.set(
      ...bc(a, { dirichlet: { [Dof.Ux]: 0, [Dof.Uz]: 0 } })
    );
    const idx3 = DofIndex.build(model, 3);
    expect(idx3.sameStructure(idx1)).toBe(false);
  });
});
