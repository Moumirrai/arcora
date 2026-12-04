import { describe, it, expect } from "vitest";
import { Element } from "../../../src/core/entities/element";
import { Node } from "../../../src/core/entities/node";
import { Material } from "../../../src/core/entities/material";
import { Crossection } from "../../../src/core/entities/crossection";
import { Model } from "../../../src/core/model";

describe("Element class", () => {
  const model = new Model();

  const nodeA = new Node(model, { coords: { x: 0, z: 0 } });
  const nodeB = new Node(model, { coords: { x: 3, z: 4 } });
  const nodeC = new Node(model, { coords: { x: -1, z: -1 } });

  const nodesMap = new Map<string, Node>([
    [nodeA.id, nodeA],
    [nodeB.id, nodeB],
    [nodeC.id, nodeC],
  ]);

  model.setNodes(nodesMap);

  const material = new Material(model, {
    E: 210e9,
    G: 80e9,
    alpha: 1.2e-5,
    density: 7850,
  });
  const crossection = new Crossection(model, {
    area: 0.01,
    height: 0.5,
    Iy: 8.333e-6,
    Iz: 8.333e-6,
  });
  model.materials.set(material.id, material);
  model.crossections.set(crossection.id, crossection);

  const materialID = material.id;
  const crossectionID = crossection.id;

  it("returns correct length", () => {
    const element = new Element(model, {
      id: "element-1",
      nodeIDs: [nodeA.id, nodeB.id],
      materialID,
      crossectionID,
    });
    expect(element.length).toBe(5); // 3-4-5 triangle
  });

  it("throws error if node IDs do not exist in model", () => {
    expect(() => {
      new Element(model, {
        id: "element-2",
        nodeIDs: ["nonexistent-node-1", "nonexistent-node-2"],
        materialID,
        crossectionID,
      });
    }).toThrowError(
      `Node nonexistent-node-1 or nonexistent-node-2 does not exist`
    );
  });

  it("return right cosine and sine values", () => {
    const element = new Element(model, {
      id: "element-3",
      nodeIDs: [nodeA.id, nodeB.id],
      materialID,
      crossectionID,
    });
    expect(element.cosine).toBeCloseTo(0.6); // 3/5
    expect(element.sine).toBeCloseTo(0.8); // 4/5
  });

  it("computes stiffness matrix correctly", () => {
    const element = new Element(model, {
      id: "element-4",
      nodeIDs: [nodeA.id, nodeB.id],
      materialID,
      crossectionID,
    });

    const k = element.stiffnessMatrix;
    expect(k).toBeDefined();
  });

  it("computes stiffness matrix values correctly", () => {
    const element = new Element(model, {
      id: "element-10",
      nodeIDs: [nodeA.id, nodeB.id],
      materialID,
      crossectionID,
    });

    const k = element.stiffnessMatrix!;
    expect(k.at(0, 0)).toBeCloseTo(420000000);
    expect(k.at(0, 3)).toBeCloseTo(-420000000);
    expect(k.at(1, 1)).toBeCloseTo(167993.28);
    expect(k.at(1, 2)).toBeCloseTo(-419983.2);
    expect(k.at(2, 2)).toBeCloseTo(1399944);
    expect(k.at(3, 3)).toBeCloseTo(420000000);
    expect(k.at(4, 4)).toBeCloseTo(167993.28);
    expect(k.at(5, 5)).toBeCloseTo(1399944);
  });

  it("updates cache correctly when updateCache is called after node changes", () => {
    nodeA.cleanDirty();
    nodeB.cleanDirty();
    const element = new Element(model, {
      id: "element-11",
      nodeIDs: [nodeA.id, nodeB.id],
      materialID,
      crossectionID,
    });
    expect(element.length).toBe(5);
    expect(element.cosine).toBeCloseTo(0.6);
    expect(element.sine).toBeCloseTo(0.8);

    // Clean and change node position
    nodeB.cleanDirty();
    nodeB.pos = { x: 0, z: 5 }; // now from (0,0) to (0,5), length 5, cosine=0, sine=1
    expect(element.dirty).toBe(true);

    // Call updateCache
    element.updateCache();

    expect(element.length).toBe(5);
    expect(element.cosine).toBeCloseTo(0);
    expect(element.sine).toBeCloseTo(1);
    expect(element.dirty).toBe(true); // node is still dirty
  });

  it("returns false for dirty after creation", () => {
    nodeA.cleanDirty();
    nodeB.cleanDirty();
    const element = new Element(model, {
      id: "element-5",
      nodeIDs: [nodeA.id, nodeB.id],
      materialID,
      crossectionID,
    });
    expect(element.dirty).toBe(false);
  });

  it("returns true for dirty when node position changes", () => {
    nodeA.cleanDirty();
    nodeB.cleanDirty();
    const element = new Element(model, {
      id: "element-6",
      nodeIDs: [nodeA.id, nodeB.id],
      materialID,
      crossectionID,
    });
    expect(element.dirty).toBe(false);
    nodeA.pos = { x: 1, z: 0 };
    expect(element.dirty).toBe(true);
  });

  it("returns true for dirty even after cleanDirty if nodes are dirty", () => {
    const element = new Element(model, {
      id: "element-7",
      nodeIDs: [nodeA.id, nodeB.id],
      materialID,
      crossectionID,
    });
    nodeB.pos = { x: 4, z: 4 };
    expect(element.dirty).toBe(true);
    element.cleanDirty();
    expect(element.dirty).toBe(true); // still true because node is dirty
  });

  it("returns false for dirty after cleaning node dirty", () => {
    const element = new Element(model, {
      id: "element-8",
      nodeIDs: [nodeA.id, nodeB.id],
      materialID,
      crossectionID,
    });
    nodeA.cleanDirty();
    nodeB.cleanDirty();
    nodeA.pos = { x: 2, z: 0 };
    expect(element.dirty).toBe(true);
    nodeA.cleanDirty();
    expect(element.dirty).toBe(false);
  });

  it("condenses stiffness matrix with hinge at node 1", () => {
    nodeA.pos = { x: 0, z: 0 };
    nodeB.pos = { x: 3, z: 4 };
    const element = new Element(model, {
      id: "element-hinge-1",
      nodeIDs: [nodeA.id, nodeB.id],
      materialID,
      crossectionID,
      hinges: [true, false],
    });

    const k = element.stiffnessMatrix!;
    // Released θ1 row/col is zeroed
    for (let j = 0; j < 6; j++) {
      expect(k.at(2, j)).toBeCloseTo(0);
      expect(k.at(j, 2)).toBeCloseTo(0);
    }
    // Axial block unchanged
    expect(k.at(0, 0)).toBeCloseTo(420000000);
    // Transverse block: 3EI/L³, 3EI/L², 3EI/L (propped cantilever)
    expect(k.at(1, 1)).toBeCloseTo((3 * 210e9 * 8.333e-6) / 125);
    expect(k.at(1, 4)).toBeCloseTo((-3 * 210e9 * 8.333e-6) / 125);
    expect(k.at(4, 5)).toBeCloseTo((3 * 210e9 * 8.333e-6) / 25);
    expect(k.at(5, 5)).toBeCloseTo((3 * 210e9 * 8.333e-6) / 5);
  });

  it("condenses stiffness matrix with hinge at node 2", () => {
    nodeA.pos = { x: 0, z: 0 };
    nodeB.pos = { x: 3, z: 4 };
    const element = new Element(model, {
      id: "element-hinge-2",
      nodeIDs: [nodeA.id, nodeB.id],
      materialID,
      crossectionID,
      hinges: [false, true],
    });

    const k = element.stiffnessMatrix!;
    for (let j = 0; j < 6; j++) {
      expect(k.at(5, j)).toBeCloseTo(0);
      expect(k.at(j, 5)).toBeCloseTo(0);
    }
    expect(k.at(1, 1)).toBeCloseTo((3 * 210e9 * 8.333e-6) / 125);
    expect(k.at(4, 1)).toBeCloseTo((-3 * 210e9 * 8.333e-6) / 125);
    expect(k.at(1, 2)).toBeCloseTo((-3 * 210e9 * 8.333e-6) / 25);
    expect(k.at(2, 2)).toBeCloseTo((3 * 210e9 * 8.333e-6) / 5);
  });

  it("reduces to axial-only stiffness with hinges at both ends", () => {
    nodeA.pos = { x: 0, z: 0 };
    nodeB.pos = { x: 3, z: 4 };
    const element = new Element(model, {
      id: "element-hinge-3",
      nodeIDs: [nodeA.id, nodeB.id],
      materialID,
      crossectionID,
      hinges: [true, true],
    });

    const k = element.stiffnessMatrix!;
    expect(k.at(0, 0)).toBeCloseTo(420000000);
    expect(k.at(0, 3)).toBeCloseTo(-420000000);
    for (let j = 0; j < 6; j++) {
      for (let i = 1; i < 6; i++) {
        if (i === 3 && j === 0) continue;
        if (i === 0 && j === 3) continue;
        if (i === 3 && j === 3) continue;
        expect(Math.abs(k.at(i, j))).toBeLessThan(1e-3);
      }
    }
  });

  it("marks dirty when hinge flags change", () => {
    const element = new Element(model, {
      id: "element-hinge-4",
      nodeIDs: [nodeA.id, nodeB.id],
      materialID,
      crossectionID,
    });
    element.hingeStart = true;
    expect(element.dirty).toBe(true);
    expect(element.releasedDofs).toEqual([2]);
    element.hingeStart = false;
    expect(element.dirty).toBe(true);
  });

  it("condenses equivalent nodal forces for hinged element", () => {
    nodeA.pos = { x: 0, z: 0 };
    nodeB.pos = { x: 3, z: 4 };
    const element = new Element(model, {
      id: "element-hinge-5",
      nodeIDs: [nodeA.id, nodeB.id],
      materialID,
      crossectionID,
      hinges: [true, false],
    });
    element.updateCache();
    // uniform transverse load qz=1 (fixed-end forces in the new convention)
    const f = element.condenseLocalForces(
      new Float64Array([0, 5 / 2, -25 / 12, 0, 5 / 2, 25 / 12])
    );
    expect(f[0]).toBeCloseTo(0);
    expect(f[1]).toBeCloseTo((3 * 5) / 8);
    expect(f[2]).toBeCloseTo(0);
    expect(f[4]).toBeCloseTo((5 * 5) / 8);
    expect(f[5]).toBeCloseTo(25 / 8);
  });

  it("handles zero-length element (nodes at same position)", () => {
    const nodeD = new Node(model, { coords: { x: 0, z: 0 } });
    const nodeE = new Node(model, { coords: { x: 0, z: 0 } });
    model.setNodes(
      new Map([...nodesMap, [nodeD.id, nodeD], [nodeE.id, nodeE]])
    );
    const element = new Element(model, {
      id: "element-9",
      nodeIDs: [nodeD.id, nodeE.id],
      materialID,
      crossectionID,
    });
    expect(element.length).toBe(0);
    expect(isNaN(element.sine)).toBe(true);
    expect(isNaN(element.cosine)).toBe(true);
    expect(element.stiffnessMatrix).toBeDefined();
  });
});
