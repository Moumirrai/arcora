import { describe, it, expect } from "vitest";
import { Model } from "@arcora/core/model";
import { Node } from "@arcora/core/entities/node";
import { Element } from "@arcora/core/entities/element";
import { Material } from "@arcora/core/entities/material";
import { Crossection } from "@arcora/core/entities/crossection";
import { LoadCase, LoadCaseType } from "@arcora/core/entities/loadCase";
import { NodalLoad } from "@arcora/core/entities/nodalLoad";
import { UniformLoad } from "@arcora/core/entities/uniformLoad";
import { TrapezoidalLoad } from "@arcora/core/entities/trapezoidalLoad";
import { PointLoadOnSpan } from "@arcora/core/entities/pointLoadOnSpan";
import { ThermalLoad } from "@arcora/core/entities/thermalLoad";
import {
  MODEL_SNAPSHOT_FORMAT,
  MODEL_SNAPSHOT_VERSION,
} from "@arcora/core/modelSnapshot";
import type { ModelSnapshot } from "@arcora/core/modelSnapshot";
import { Solver } from "@arcora/core/solver/Solver";
import { Dof } from "@arcora/core/types";
import { ModelRepository } from "@arcora/repository/modelRepository";
import { Transaction } from "@arcora/repository/Transaction";
import type { RepositoryEvent } from "@arcora/repository/changes";
import { AddNodeOperation } from "@arcora/repository/operations/nodeCreate";

interface FullFixture {
  model: Model;
  nodeIDs: [string, string, string];
  elementIDs: [string, string];
  materialID: string;
  crossectionID: string;
  loadCaseID: string;
  loadIDs: {
    nodal: string;
    uniform: string;
    trapezoidal: string;
    pointOnSpan: string;
    thermal: string;
  };
}

function buildFullModel(): FullFixture {
  const model = new Model();

  const material = new Material(model, {
    E: 200e9,
    G: 80e9,
    alpha: 1.2e-5,
    density: 7850,
  });
  model.materials.set(material.id, material);

  const xs = new Crossection(model, {
    area: 0.01,
    height: 0.2,
    Iy: 8e-6,
    Iz: 2e-6,
  });
  model.crossections.set(xs.id, xs);

  const lc = new LoadCase(model, {
    name: "LC1",
    type: LoadCaseType.Dead,
    selfWeight: true,
  });
  model.loadCases.set(lc.id, lc);

  const n1 = new Node(model, { coords: { x: 0, z: 0 }, name: "A" });
  const n2 = new Node(model, { coords: { x: 3, z: 0 } });
  const n3 = new Node(model, {
    coords: { x: 6, z: 2 },
    prescribedDisplacement: { ux: 0.5 },
  });
  model.nodes.set(n1.id, n1);
  model.nodes.set(n2.id, n2);
  model.nodes.set(n3.id, n3);

  const el1 = new Element(model, {
    nodeIDs: [n1.id, n2.id],
    materialID: material.id,
    crossectionID: xs.id,
    hinges: [true, false],
  });
  model.elements.set(el1.id, el1);
  const el2 = new Element(model, {
    nodeIDs: [n2.id, n3.id],
    materialID: material.id,
    crossectionID: xs.id,
  });
  model.elements.set(el2.id, el2);

  const nodal = new NodalLoad(model, {
    nodeID: n3.id,
    loadCaseID: lc.id,
    Fx: 100,
    Fz: -500,
    My: 20,
  });
  model.loads.set(nodal.id, nodal);
  const uniform = new UniformLoad(model, {
    elementID: el1.id,
    loadCaseID: lc.id,
    qx: 0,
    qz: 2,
  });
  model.loads.set(uniform.id, uniform);
  const trapezoidal = new TrapezoidalLoad(model, {
    elementID: el1.id,
    loadCaseID: lc.id,
    q1x: 0,
    q1z: 1,
    q2x: 0,
    q2z: 3,
  });
  model.loads.set(trapezoidal.id, trapezoidal);
  const point = new PointLoadOnSpan(model, {
    elementID: el2.id,
    loadCaseID: lc.id,
    position: 0.5,
    Fx: 0,
    Fz: 10,
    My: 0,
  });
  model.loads.set(point.id, point);
  const thermal = new ThermalLoad(model, {
    elementID: el2.id,
    loadCaseID: lc.id,
    deltaTtop: 10,
    deltaTbottom: -5,
  });
  model.loads.set(thermal.id, thermal);

  model.boundaryConditions.set(n1.id, {
    nodeId: n1.id,
    rotation: 0,
    dirichlet: { [Dof.Ux]: 0, [Dof.Uz]: 0 },
    spring: { [Dof.Ry]: { stiffness: 1000, preload: 5 } },
    dependent: {
      [Dof.Uz]: {
        masters: [{ nodeId: n2.id, dof: Dof.Uz, coefficient: 1 }],
        constant: 0.01,
      },
    },
  });

  return {
    model,
    nodeIDs: [n1.id, n2.id, n3.id],
    elementIDs: [el1.id, el2.id],
    materialID: material.id,
    crossectionID: xs.id,
    loadCaseID: lc.id,
    loadIDs: {
      nodal: nodal.id,
      uniform: uniform.id,
      trapezoidal: trapezoidal.id,
      pointOnSpan: point.id,
      thermal: thermal.id,
    },
  };
}

function buildCantilever(): { model: Model; loadCaseID: string } {
  const model = new Model();
  const material = new Material(model, {
    E: 200e9,
    G: 80e9,
    alpha: 0,
    density: 0,
  });
  model.materials.set(material.id, material);
  const xs = new Crossection(model, {
    area: 0.1,
    height: 0.5,
    Iy: 1e-4,
    Iz: 1e-4,
  });
  model.crossections.set(xs.id, xs);
  const lc = new LoadCase(model, {
    name: "LC1",
    type: LoadCaseType.Live,
    selfWeight: false,
  });
  model.loadCases.set(lc.id, lc);

  const a = new Node(model, { coords: { x: 0, z: 0 } });
  const b = new Node(model, { coords: { x: 3, z: 0 } });
  model.nodes.set(a.id, a);
  model.nodes.set(b.id, b);

  const el = new Element(model, {
    nodeIDs: [a.id, b.id],
    materialID: material.id,
    crossectionID: xs.id,
  });
  model.elements.set(el.id, el);

  model.boundaryConditions.set(a.id, {
    nodeId: a.id,
    rotation: 0,
    dirichlet: { [Dof.Ux]: 0, [Dof.Uz]: 0, [Dof.Ry]: 0 },
  });

  const load = new NodalLoad(model, {
    nodeID: b.id,
    loadCaseID: lc.id,
    Fx: 0,
    Fz: 1000,
    My: 0,
  });
  model.loads.set(load.id, load);

  return { model, loadCaseID: lc.id };
}

function jsonRoundTrip(snapshot: ModelSnapshot): unknown {
  return JSON.parse(JSON.stringify(snapshot));
}

function arraysClose(a: Float64Array, b: Float64Array, eps = 1e-9): boolean {
  if (a.length !== b.length) return false;
  return a.every((value, i) => Math.abs(value - b[i]!) <= eps);
}

describe("Model snapshots", () => {
  it("snapshots an empty model in the current format", () => {
    const snapshot = new Model().toSnapshot();

    expect(snapshot.format).toBe(MODEL_SNAPSHOT_FORMAT);
    expect(snapshot.version).toBe(MODEL_SNAPSHOT_VERSION);
    expect(snapshot.nodes).toEqual([]);
    expect(snapshot.materials).toEqual([]);
    expect(snapshot.crossections).toEqual([]);
    expect(snapshot.loadCases).toEqual([]);
    expect(snapshot.elements).toEqual([]);
    expect(snapshot.loads).toEqual([]);
    expect(snapshot.boundaryConditions).toEqual([]);
    expect(JSON.parse(JSON.stringify(snapshot))).toEqual(snapshot);
  });

  it("round-trips a full model through JSON", () => {
    const fx = buildFullModel();
    const restored = Model.fromSnapshot(jsonRoundTrip(fx.model.toSnapshot()));

    expect(restored.nodes.size).toBe(3);
    expect(restored.materials.size).toBe(1);
    expect(restored.crossections.size).toBe(1);
    expect(restored.loadCases.size).toBe(1);
    expect(restored.elements.size).toBe(2);
    expect(restored.loads.size).toBe(5);
    expect(restored.boundaryConditions.size).toBe(1);

    const n1 = restored.nodes.get(fx.nodeIDs[0])!;
    const n2 = restored.nodes.get(fx.nodeIDs[1])!;
    const n3 = restored.nodes.get(fx.nodeIDs[2])!;
    expect(n1.name).toBe("A");
    expect(n1.pos).toEqual({ x: 0, z: 0 });
    expect(n2.pos).toEqual({ x: 3, z: 0 });
    expect(n3.prescribedDisplacement).toEqual({ ux: 0.5 });

    const el1 = restored.elements.get(fx.elementIDs[0])!;
    const el2 = restored.elements.get(fx.elementIDs[1])!;
    expect(el1.hingeStart).toBe(true);
    expect(el1.hingeEnd).toBe(false);
    expect(el2.hingeStart).toBe(false);

    // element caches were rebuilt from restored nodes
    const originalEl1 = fx.model.elements.get(fx.elementIDs[0])!;
    expect(el1.length).toBe(originalEl1.length);
    expect(el1.cosine).toBeCloseTo(originalEl1.cosine, 12);
    expect(el1.sine).toBeCloseTo(originalEl1.sine, 12);
    expect(arraysClose(el1.ke, originalEl1.ke)).toBe(true);

    // node -> element connectivity was rebuilt by ElementsMap
    expect(n1.connectedElementIDs).toEqual(new Set([fx.elementIDs[0]]));
    expect(n2.connectedElementIDs).toEqual(
      new Set([fx.elementIDs[0], fx.elementIDs[1]])
    );
    expect(n3.connectedElementIDs).toEqual(new Set([fx.elementIDs[1]]));

    const loads = fx.loadIDs;
    const nodal = restored.loads.get(loads.nodal)! as NodalLoad;
    expect(nodal.Fx).toBe(100);
    expect(nodal.Fz).toBe(-500);
    expect(nodal.My).toBe(20);
    expect(nodal.nodeID).toBe(fx.nodeIDs[2]);
    const uniform = restored.loads.get(loads.uniform)! as UniformLoad;
    expect(uniform.qx).toBe(0);
    expect(uniform.qz).toBe(2);
    const trapezoidal = restored.loads.get(
      loads.trapezoidal
    )! as TrapezoidalLoad;
    expect(trapezoidal.q1z).toBe(1);
    expect(trapezoidal.q2z).toBe(3);
    const point = restored.loads.get(loads.pointOnSpan)! as PointLoadOnSpan;
    expect(point.position).toBe(0.5);
    expect(point.Fz).toBe(10);
    const thermal = restored.loads.get(loads.thermal)! as ThermalLoad;
    expect(thermal.deltaTtop).toBe(10);
    expect(thermal.deltaTbottom).toBe(-5);

    expect(restored.boundaryConditions.get(fx.nodeIDs[0])).toEqual(
      fx.model.boundaryConditions.get(fx.nodeIDs[0])
    );
    expect(restored.dirty).toBe(false);
  });

  it("restores into the same model, keeping map identities", () => {
    const fx = buildFullModel();
    const nodesMap = fx.model.nodes;
    const elementsMap = fx.model.elements;

    fx.model.restore(fx.model.toSnapshot());

    expect(fx.model.nodes).toBe(nodesMap);
    expect(fx.model.elements).toBe(elementsMap);
    expect(fx.model.nodes.size).toBe(3);
    expect(fx.model.nodes.get(fx.nodeIDs[1])!.pos).toEqual({ x: 3, z: 0 });
  });

  it("resets dirty state after restore", () => {
    const fx = buildFullModel();
    fx.model.nodes.get(fx.nodeIDs[0])!.pos = { x: 999, z: 999 };
    expect(fx.model.dirty).toBe(true);

    fx.model.restore(fx.model.toSnapshot());

    expect(fx.model.dirty).toBe(false);
    expect(fx.model.nodes.get(fx.nodeIDs[0])!.dirty).toBe(false);
  });

  it("bumps element structure version even for an empty snapshot", () => {
    const fx = buildFullModel();
    const versionBefore = fx.model.elements.structureVersion;

    fx.model.restore(new Model().toSnapshot());

    expect(fx.model.nodes.size).toBe(0);
    expect(fx.model.elements.structureVersion).toBeGreaterThan(versionBefore);
  });

  it("snapshot and restored model share nothing with their sources", () => {
    const fx = buildFullModel();

    const snapshot = fx.model.toSnapshot();
    const snapshotNode = snapshot.nodes.find((n) => n.id === fx.nodeIDs[0])!;
    fx.model.nodes.get(fx.nodeIDs[0])!.pos = { x: 999, z: 999 };
    expect(snapshotNode.coords).toEqual({ x: 0, z: 0 });

    const value = jsonRoundTrip(fx.model.toSnapshot());
    const restored = Model.fromSnapshot(value);
    const valueNodes = (value as ModelSnapshot).nodes;
    valueNodes[0]!.coords = { x: -123, z: 0 };
    fx.model.nodes.get(fx.nodeIDs[0])!.name = "mutated";

    expect(restored.nodes.get(fx.nodeIDs[0])!.pos.x).toBe(999);
    expect(restored.nodes.get(fx.nodeIDs[0])!.name).toBe("A");
  });
});

describe("Model snapshot errors", () => {
  it("rejects non-snapshot values without touching the model", () => {
    const fx = buildFullModel();
    const before = fx.model.toSnapshot();

    for (const bad of [null, 42, "nope", [], {}]) {
      expect(() => fx.model.restore(bad)).toThrow(/Unsupported model snapshot/);
    }
    expect(fx.model.toSnapshot()).toEqual(before);
  });

  it("rejects wrong format and unsupported versions", () => {
    const fx = buildFullModel();
    const before = fx.model.toSnapshot();

    expect(() =>
      fx.model.restore({ ...before, format: "something.else" })
    ).toThrow(/Unsupported model snapshot/);
    expect(() => fx.model.restore({ ...before, version: 2 })).toThrow(
      /Unsupported model snapshot/
    );

    expect(fx.model.toSnapshot()).toEqual(before);
  });

  it("rolls back when a later collection fails to construct", () => {
    const fx = buildFullModel();
    const before = fx.model.toSnapshot();

    // Nodes were replaced before the failure; the model must roll back.
    const broken = structuredClone(before);
    broken.elements[0]!.nodeIDs = ["ghost-node", "also-ghost"];

    expect(() => fx.model.restore(broken)).toThrow();
    expect(fx.model.toSnapshot()).toEqual(before);
    expect(fx.model.nodes.size).toBe(3);
  });
});

describe("Solver after restore", () => {
  it("produces identical results after restoring into the same model", () => {
    const { model, loadCaseID } = buildCantilever();
    const solver = new Solver(model);
    const before = solver.solve(loadCaseID);

    model.restore(model.toSnapshot());
    const after = solver.solve(loadCaseID);

    expect(arraysClose(after.displacements, before.displacements)).toBe(true);
    expect(arraysClose(after.reactions, before.reactions)).toBe(true);
    expect(after.patternVersion).toBeGreaterThan(before.patternVersion);
  });

  it("produces identical results in a fresh model from a JSON snapshot", () => {
    const { model, loadCaseID } = buildCantilever();
    const solver = new Solver(model);
    const before = solver.solve(loadCaseID);

    const restored = Model.fromSnapshot(jsonRoundTrip(model.toSnapshot()));
    const restoredCaseID = restored.loadCases.values().next().value!.id;
    const after = new Solver(restored).solve(restoredCaseID);

    expect(arraysClose(after.displacements, before.displacements)).toBe(true);
    expect(after.elementForces.length).toBe(before.elementForces.length);
  });
});

describe("ModelRepository snapshots", () => {
  function commitNode(repo: ModelRepository, x: number, z: number): void {
    const txn = new Transaction("Add node");
    txn.addCommand(new AddNodeOperation({ x, z }));
    repo.commit(txn);
  }

  it("toSnapshot delegates to the model", () => {
    const fx = buildFullModel();
    const repo = new ModelRepository(fx.model);
    expect(repo.toSnapshot()).toEqual(fx.model.toSnapshot());
  });

  it("restore clears undo/redo history and emits reset", () => {
    const model = new Model();
    const repo = new ModelRepository(model);
    commitNode(repo, 0, 0);
    commitNode(repo, 1, 1);
    expect(repo.undoStack.length).toBe(2);

    const emitted: RepositoryEvent[] = [];
    repo.onChange((event) => emitted.push(event));

    repo.restore(new Model().toSnapshot());

    expect(model.nodes.size).toBe(0);
    expect(repo.undoStack.length).toBe(0);
    expect(repo.redoStack.length).toBe(0);
    expect(emitted).toEqual([{ type: "reset" }]);

    repo.undo();
    repo.redo();
    expect(model.nodes.size).toBe(0);
  });

  it("restore applies the snapshot and emits reset", () => {
    const model = new Model();
    const repo = new ModelRepository(model);
    commitNode(repo, 0, 0);
    commitNode(repo, 1, 1);
    const nodeA = [...model.nodes.keys()][0]!;
    const nodeB = [...model.nodes.keys()][1]!;

    const next = model.toSnapshot();
    next.nodes = [
      { ...next.nodes[0]!, coords: { x: 42, z: 7 } },
      { id: "node-c", coords: { x: 2, z: 2 } },
    ];

    const emitted: RepositoryEvent[] = [];
    repo.onChange((event) => emitted.push(event));
    repo.restore(next);

    expect(model.nodes.size).toBe(2);
    expect(model.nodes.get(nodeA)!.pos).toEqual({ x: 42, z: 7 });
    expect(model.nodes.has(nodeB)).toBe(false);
    expect(model.nodes.has("node-c")).toBe(true);
    expect(emitted).toEqual([{ type: "reset" }]);
  });

  it("emits reset even when restoring an identical snapshot", () => {
    const model = new Model();
    const repo = new ModelRepository(model);
    commitNode(repo, 0, 0);

    const emitted: RepositoryEvent[] = [];
    repo.onChange((event) => emitted.push(event));

    repo.restore(repo.toSnapshot());

    expect(emitted).toEqual([{ type: "reset" }]);
    expect(model.nodes.size).toBe(1);
    expect(repo.undoStack.length).toBe(0);
  });

  it("keeps model and history untouched when the snapshot is invalid", () => {
    const model = new Model();
    const repo = new ModelRepository(model);
    commitNode(repo, 0, 0);
    const before = model.toSnapshot();

    const emitted: RepositoryEvent[] = [];
    repo.onChange((event) => emitted.push(event));

    expect(() => repo.restore({ format: "nope", version: 1 })).toThrow();

    expect(model.toSnapshot()).toEqual(before);
    expect(repo.undoStack.length).toBe(1);
    expect(emitted).toEqual([]);
  });
});
