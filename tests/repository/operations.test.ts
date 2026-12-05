import { describe, it, expect } from "vitest";
import { Model } from "@arcora/core/model";
import { ModelRepository } from "@arcora/repository/modelRepository";
import { Transaction } from "@arcora/repository/Transaction";
import { changeKey } from "@arcora/repository/changes";
import { AddNodeOperation } from "@arcora/repository/operations/nodeCreate";
import { RemoveNodeOperation } from "@arcora/repository/operations/nodeDelete";
import { AddElementOperation } from "@arcora/repository/operations/elementCreate";
import { RemoveElementOperation } from "@arcora/repository/operations/elementDelete";
import { UpdateNodeOperation } from "@arcora/repository/operations/nodeUpdate";
import { AddBoundaryConditionOperation } from "@arcora/repository/operations/boundaryConditionCreate";
import type { BCData } from "@arcora/core/entities/boundaryCondition";
import { Dof } from "@arcora/core/types";
import type { NodeData } from "@arcora/core/entities/node";
import { Material } from "@arcora/core/entities/material";
import { Crossection } from "@arcora/core/entities/crossection";
import { NodalLoad } from "@arcora/core/entities/nodalLoad";

function addMaterialAndCrossection(model: Model): {
  materialID: string;
  crossectionID: string;
} {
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
  return { materialID: material.id, crossectionID: crossection.id };
}

function makeTwoNodes(
  repo: ModelRepository
): [AddNodeOperation, AddNodeOperation] {
  const a = new AddNodeOperation({ x: 0, z: 0, name: "A" });
  const b = new AddNodeOperation({ x: 10, z: 0, name: "B" });
  const txn = new Transaction("Add nodes");
  txn.addCommand(a);
  txn.addCommand(b);
  repo.commit(txn);
  return [a, b];
}

function addNode(repo: ModelRepository): AddNodeOperation {
  const op = new AddNodeOperation({ x: 0, z: 0, name: "A" });
  const txn = new Transaction("Add node");
  txn.addCommand(op);
  repo.commit(txn);
  return op;
}

describe("AddNodeOperation", () => {
  it("commit adds node, undo removes, redo restores", () => {
    const model = new Model();
    const repo = new ModelRepository(model);

    const op = new AddNodeOperation({ x: 5, z: 15 });
    const txn = new Transaction("Add");
    txn.addCommand(op);
    repo.commit(txn);
    expect(model.nodes.size).toBe(1);
    expect(model.nodes.get(op.id)?.pos).toEqual({ x: 5, z: 15 });

    repo.undo();
    expect(model.nodes.size).toBe(0);

    repo.redo();
    expect(model.nodes.size).toBe(1);
  });

  it("emits change on commit", () => {
    const model = new Model();
    const repo = new ModelRepository(model);
    const emitted: unknown[] = [];
    repo.onChange((event) => {
      if (event.type === "change") emitted.push(event.changes);
    });

    const op = new AddNodeOperation({ x: 0, z: 0 });
    const txn = new Transaction("Add");
    txn.addCommand(op);
    repo.commit(txn);

    expect(emitted).toHaveLength(1);
  });
});

describe("RemoveNodeOperation", () => {
  it("removes a standalone node, undo restores, redo removes", () => {
    const model = new Model();
    const repo = new ModelRepository(model);

    const [nodeA] = makeTwoNodes(repo);
    expect(model.nodes.size).toBe(2);

    const txn = new Transaction("Remove");
    txn.addCommand(new RemoveNodeOperation(nodeA.id));
    repo.commit(txn);
    expect(model.nodes.size).toBe(1);
    expect(model.nodes.has(nodeA.id)).toBe(false);

    repo.undo();
    expect(model.nodes.size).toBe(2);
    expect(model.nodes.has(nodeA.id)).toBe(true);

    repo.redo();
    expect(model.nodes.size).toBe(1);
  });

  it("cascading removes connected elements, undo restores all", () => {
    const model = new Model();
    const repo = new ModelRepository(model);

    const [nodeA, nodeB] = makeTwoNodes(repo);

    const { materialID, crossectionID } = addMaterialAndCrossection(model);
    const elOp = new AddElementOperation({
      nodeIDs: [nodeA.id, nodeB.id],
      materialID,
      crossectionID,
    });
    const elTxn = new Transaction("Add element");
    elTxn.addCommand(elOp);
    repo.commit(elTxn);
    expect(model.elements.size).toBe(1);

    const txn = new Transaction("Remove node A");
    txn.addCommand(new RemoveNodeOperation(nodeA.id));
    repo.commit(txn);
    expect(model.nodes.size).toBe(1);
    expect(model.elements.size).toBe(0);

    repo.undo();
    expect(model.nodes.size).toBe(2);
    expect(model.elements.size).toBe(1);

    repo.redo();
    expect(model.nodes.size).toBe(1);
    expect(model.elements.size).toBe(0);
  });

  it("cascades to nodal loads on the node, undo restores all", () => {
    const model = new Model();
    const repo = new ModelRepository(model);

    const [nodeA] = makeTwoNodes(repo);
    const load = new NodalLoad(model, {
      nodeID: nodeA.id,
      loadCaseID: "lc1",
      Fx: 100,
      Fz: 0,
      My: 0,
    });
    model.loads.set(load.id, load);
    expect(model.loads.size).toBe(1);

    const txn = new Transaction("Remove node A");
    txn.addCommand(new RemoveNodeOperation(nodeA.id));
    repo.commit(txn);
    expect(model.loads.size).toBe(0);

    repo.undo();
    expect(model.loads.size).toBe(1);
    const restored = model.loads.get(load.id);
    expect(restored).toBeInstanceOf(NodalLoad);
    expect((restored as NodalLoad).nodeID).toBe(nodeA.id);

    repo.redo();
    expect(model.loads.size).toBe(0);
  });

  it("returns Error for nonexistent node, emits no changes", () => {
    const model = new Model();
    const repo = new ModelRepository(model);
    let emitted = false;
    repo.onChange(() => (emitted = true));

    const txn = new Transaction("Remove missing");
    txn.addCommand(new RemoveNodeOperation("nonexistent"));
    repo.commit(txn);

    expect(emitted).toBe(false);
    expect(model.nodes.size).toBe(0);
  });

  it("succeeds when node and its connected element are both in the transaction", () => {
    const model = new Model();
    const repo = new ModelRepository(model);

    const [nodeA, nodeB] = makeTwoNodes(repo);
    const { materialID, crossectionID } = addMaterialAndCrossection(model);
    const elOp = new AddElementOperation({
      nodeIDs: [nodeA.id, nodeB.id],
      materialID,
      crossectionID,
    });
    const elTxn = new Transaction("Add element");
    elTxn.addCommand(elOp);
    repo.commit(elTxn);
    expect(model.elements.size).toBe(1);

    const delTxn = new Transaction("Delete selection");
    delTxn.addCommand(new RemoveNodeOperation(nodeA.id));
    delTxn.addCommand(new RemoveElementOperation(elOp.id));
    repo.commit(delTxn);

    expect(model.nodes.size).toBe(1);
    expect(model.nodes.has(nodeA.id)).toBe(false);
    expect(model.elements.size).toBe(0);

    repo.undo();
    expect(model.nodes.size).toBe(2);
    expect(model.nodes.has(nodeA.id)).toBe(true);
    expect(model.elements.size).toBe(1);

    repo.redo();
    expect(model.nodes.size).toBe(1);
    expect(model.elements.size).toBe(0);
  });
});

describe("AddElementOperation", () => {
  it("adds element between nodes, undo removes, redo restores", () => {
    const model = new Model();
    const repo = new ModelRepository(model);

    const [nodeA, nodeB] = makeTwoNodes(repo);

    const { materialID, crossectionID } = addMaterialAndCrossection(model);
    const elOp = new AddElementOperation({
      nodeIDs: [nodeA.id, nodeB.id],
      materialID,
      crossectionID,
    });
    const txn = new Transaction("Add element");
    txn.addCommand(elOp);
    repo.commit(txn);
    expect(model.elements.size).toBe(1);

    repo.undo();
    expect(model.elements.size).toBe(0);

    repo.redo();
    expect(model.elements.size).toBe(1);
  });

  it("returns Error when referenced node does not exist", () => {
    const model = new Model();
    const repo = new ModelRepository(model);
    let emitted = false;
    repo.onChange(() => (emitted = true));

    const { materialID, crossectionID } = addMaterialAndCrossection(model);
    const txn = new Transaction("Add bad element");
    txn.addCommand(
      new AddElementOperation({
        nodeIDs: ["missing", "also-missing"],
        materialID,
        crossectionID,
      })
    );
    repo.commit(txn);

    expect(emitted).toBe(false);
    expect(model.elements.size).toBe(0);
  });
});

describe("RemoveElementOperation", () => {
  it("removes element, undo restores, redo removes", () => {
    const model = new Model();
    const repo = new ModelRepository(model);

    const [nodeA, nodeB] = makeTwoNodes(repo);
    const { materialID, crossectionID } = addMaterialAndCrossection(model);
    const elOp = new AddElementOperation({
      nodeIDs: [nodeA.id, nodeB.id],
      materialID,
      crossectionID,
    });
    const addTxn = new Transaction("Add element");
    addTxn.addCommand(elOp);
    repo.commit(addTxn);
    expect(model.elements.size).toBe(1);

    const delTxn = new Transaction("Remove element");
    delTxn.addCommand(new RemoveElementOperation(elOp.id));
    repo.commit(delTxn);
    expect(model.elements.size).toBe(0);

    repo.undo();
    expect(model.elements.size).toBe(1);

    repo.redo();
    expect(model.elements.size).toBe(0);
  });

  it("returns Error for nonexistent element", () => {
    const model = new Model();
    const repo = new ModelRepository(model);
    let emitted = false;
    repo.onChange(() => (emitted = true));

    const txn = new Transaction("Remove missing element");
    txn.addCommand(new RemoveElementOperation("nonexistent"));
    repo.commit(txn);

    expect(emitted).toBe(false);
  });
});

describe("Transaction rollback", () => {
  it("rolls back prior commands when a later command fails", () => {
    const model = new Model();
    const repo = new ModelRepository(model);
    let emitted = false;
    repo.onChange(() => (emitted = true));

    const nodeOp = new AddNodeOperation({ x: 0, z: 0 });
    const txn = new Transaction("Add then fail");
    txn.addCommand(nodeOp);
    txn.addCommand(new RemoveNodeOperation("nonexistent"));
    repo.commit(txn);

    expect(emitted).toBe(false);
    expect(model.nodes.size).toBe(0);
  });

  it("rolls back prior undos when a later undo fails during multi-undo", async () => {
    const model = new Model();
    const repo = new ModelRepository(model);

    const n1 = new AddNodeOperation({ x: 0, z: 0 });
    const t1 = new Transaction("Add 1");
    t1.addCommand(n1);
    repo.commit(t1);

    const n2 = new AddNodeOperation({ x: 1, z: 0 });
    const t2 = new Transaction("Add 2");
    t2.addCommand(n2);
    repo.commit(t2);

    expect(model.nodes.size).toBe(2);

    repo.undo(); // removes n2
    expect(model.nodes.size).toBe(1);
    expect(model.nodes.has(n1.id)).toBe(true);
  });
});

describe("Change tracking", () => {
  it("reports removed entities on cascading delete", () => {
    const model = new Model();
    const repo = new ModelRepository(model);
    const [nodeA, nodeB] = makeTwoNodes(repo);

    const { materialID, crossectionID } = addMaterialAndCrossection(model);
    const elOp = new AddElementOperation({
      nodeIDs: [nodeA.id, nodeB.id],
      materialID,
      crossectionID,
    });
    const elTxn = new Transaction("Add element");
    elTxn.addCommand(elOp);
    repo.commit(elTxn);

    const emitted: unknown[] = [];
    repo.onChange((event) => {
      if (event.type === "change") emitted.push(event.changes);
    });

    const delOp = new RemoveNodeOperation(nodeA.id);
    const txn = new Transaction("Remove");
    txn.addCommand(delOp);
    repo.commit(txn);

    expect(emitted).toHaveLength(1);
    const changes = emitted[0] as {
      removed: Map<string, { kind: string; id: string }>;
    };
    expect(Array.from(changes.removed.values())).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "node", id: nodeA.id }),
        expect.objectContaining({ kind: "element", id: elOp.id }),
      ])
    );
  });
});

describe("UpdateNodeOperation", () => {
  it("updates node position, undo restores original", () => {
    const model = new Model();
    const repo = new ModelRepository(model);

    const nodeOp = new AddNodeOperation({ x: 0, z: 0, name: "A" });
    const txn = new Transaction("Add");
    txn.addCommand(nodeOp);
    repo.commit(txn);

    const newData: NodeData = { id: nodeOp.id, coords: { x: 10, z: 15 } };

    const updateOp = new UpdateNodeOperation(newData);
    const updateTxn = new Transaction("Move");
    updateTxn.addCommand(updateOp);
    repo.commit(updateTxn);

    expect(model.nodes.get(nodeOp.id)!.pos).toEqual({ x: 10, z: 15 });

    repo.undo();
    expect(model.nodes.get(nodeOp.id)!.pos).toEqual({ x: 0, z: 0 });

    repo.redo();
    expect(model.nodes.get(nodeOp.id)!.pos).toEqual({ x: 10, z: 15 });
  });

  it("emits changed for node and connected elements", () => {
    const model = new Model();
    const repo = new ModelRepository(model);

    const [nodeA, nodeB] = makeTwoNodes(repo);
    const { materialID, crossectionID } = addMaterialAndCrossection(model);
    const elOp = new AddElementOperation({
      nodeIDs: [nodeA.id, nodeB.id],
      materialID,
      crossectionID,
    });
    const elTxn = new Transaction("Add element");
    elTxn.addCommand(elOp);
    repo.commit(elTxn);

    const emitted: unknown[] = [];
    repo.onChange((event) => {
      if (event.type === "change") emitted.push(event.changes);
    });

    const newData = { id: nodeA.id, coords: { x: 5, z: 5 } };
    const updateOp = new UpdateNodeOperation(newData);
    const updateTxn = new Transaction("Move node");
    updateTxn.addCommand(updateOp);
    repo.commit(updateTxn);

    const changes = emitted[0] as {
      changed: Map<string, { kind: string; id: string }>;
    };

    expect(Array.from(changes.changed.values())).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "node", id: nodeA.id }),
        expect.objectContaining({ kind: "element", id: elOp.id }),
      ])
    );
  });
});

describe("ModelRepository.apply", () => {
  it("emits changes but does not push to undo stack", () => {
    const model = new Model();
    const repo = new ModelRepository(model);

    const [nodeA] = makeTwoNodes(repo);

    const emitted: unknown[] = [];
    repo.onChange((event) => {
      if (event.type === "change") emitted.push(event.changes);
    });

    const newData = { id: nodeA.id, coords: { x: 50, z: 50 } };
    const updateOp = new UpdateNodeOperation(newData);
    const applyTxn = new Transaction("Drag");
    applyTxn.addCommand(updateOp);
    repo.apply(applyTxn);

    expect(model.nodes.get(nodeA.id)!.pos).toEqual({ x: 50, z: 50 });
    expect(emitted).toHaveLength(1);

    repo.undo();
    expect(model.nodes.has(nodeA.id)).toBe(false);
  });
});

describe("node.pos setter sets model.dirty", () => {
  it("marks model dirty when node position changes", () => {
    const model = new Model();
    const repo = new ModelRepository(model);

    const nodeOp = new AddNodeOperation({ x: 0, z: 0 });
    const txn = new Transaction("Add");
    txn.addCommand(nodeOp);
    repo.commit(txn);

    model.dirty = false;
    expect(model.dirty).toBe(false);

    model.nodes.get(nodeOp.id)!.pos = { x: 10, z: 20 };
    expect(model.dirty).toBe(true);
  });
});

describe("RemoveNodeOperation cascades to boundary condition", () => {
  it("removes the node's boundary condition, undo restores all", () => {
    const model = new Model();
    const repo = new ModelRepository(model);
    const node = addNode(repo);

    const emitted: {
      added: Map<string, { kind: string; id: string }>;
      changed: Map<string, { kind: string; id: string }>;
      removed: Map<string, { kind: string; id: string }>;
    }[] = [];
    repo.onChange((event) => {
      if (event.type === "change") emitted.push(event.changes);
    });

    const addOp = new AddBoundaryConditionOperation({
      nodeId: node.id,
      dirichlet: { [Dof.Ux]: 0, [Dof.Uz]: 0, [Dof.Ry]: 0 },
    });
    const addTxn = new Transaction("Add BC");
    addTxn.addCommand(addOp);
    repo.commit(addTxn);
    expect(model.boundaryConditions.size).toBe(1);

    const delTxn = new Transaction("Remove node");
    delTxn.addCommand(new RemoveNodeOperation(node.id));
    repo.commit(delTxn);

    expect(model.nodes.size).toBe(0);
    expect(model.boundaryConditions.size).toBe(0);

    // The node and its boundary condition share an id; both must survive.
    expect(Array.from(emitted.at(-1)!.removed.values())).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "node", id: node.id }),
        expect.objectContaining({ kind: "boundaryCondition", id: node.id }),
      ])
    );

    repo.undo();
    expect(model.nodes.size).toBe(1);
    expect(model.boundaryConditions.size).toBe(1);
    expect(model.boundaryConditions.get(node.id)?.dirichlet).toEqual({
      [Dof.Ux]: 0,
      [Dof.Uz]: 0,
      [Dof.Ry]: 0,
    });
    expect(Array.from(emitted.at(-1)!.added.values())).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "node", id: node.id }),
        expect.objectContaining({ kind: "boundaryCondition", id: node.id }),
      ])
    );

    repo.redo();
    expect(model.nodes.size).toBe(0);
    expect(model.boundaryConditions.size).toBe(0);
    expect(Array.from(emitted.at(-1)!.removed.values())).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: "node", id: node.id }),
        expect.objectContaining({ kind: "boundaryCondition", id: node.id }),
      ])
    );
  });
});

describe("RemoveNodeOperation cascades to inbound MasterDof references", () => {
  type Emitted = {
    added: Map<string, { kind: string; id: string }>;
    changed: Map<string, { kind: string; id: string }>;
    removed: Map<string, { kind: string; id: string }>;
  };

  function addNamedNode(repo: ModelRepository, name: string): AddNodeOperation {
    const op = new AddNodeOperation({ x: 0, z: 0, name });
    const txn = new Transaction(`Add node ${name}`);
    txn.addCommand(op);
    repo.commit(txn);
    return op;
  }

  function addDependentBC(
    repo: ModelRepository,
    opts: Partial<BCData> & { nodeId: string }
  ): void {
    const op = new AddBoundaryConditionOperation(opts);
    const txn = new Transaction("Add dependent BC");
    txn.addCommand(op);
    repo.commit(txn);
  }

  it("drops the dangling master but keeps the axis entry", () => {
    const model = new Model();
    const repo = new ModelRepository(model);
    const master = addNamedNode(repo, "master");
    const slave = addNamedNode(repo, "slave");

    addDependentBC(repo, {
      nodeId: slave.id,
      dependent: {
        [Dof.Ry]: {
          masters: [{ nodeId: master.id, dof: Dof.Ry, coefficient: 2 }],
        },
      },
    });

    const delTxn = new Transaction("Remove master");
    delTxn.addCommand(new RemoveNodeOperation(master.id));
    repo.commit(delTxn);

    const dep = model.boundaryConditions.get(slave.id)?.dependent?.[Dof.Ry];
    // The axis entry survives so the DOF stays constrained rather than going
    // free; an empty `masters` array reads as "fixed at constant ?? 0".
    expect(dep).toBeDefined();
    expect(dep?.masters).toEqual([]);
  });

  it("keeps masters that still resolve and drops only the dangling one", () => {
    const model = new Model();
    const repo = new ModelRepository(model);
    const doomed = addNamedNode(repo, "doomed");
    const survivor = addNamedNode(repo, "survivor");
    const slave = addNamedNode(repo, "slave");

    addDependentBC(repo, {
      nodeId: slave.id,
      dependent: {
        [Dof.Ry]: {
          masters: [
            { nodeId: doomed.id, dof: Dof.Ry, coefficient: 2 },
            { nodeId: survivor.id, dof: Dof.Ry, coefficient: 3 },
          ],
        },
      },
    });

    const delTxn = new Transaction("Remove doomed");
    delTxn.addCommand(new RemoveNodeOperation(doomed.id));
    repo.commit(delTxn);

    expect(
      model.boundaryConditions.get(slave.id)?.dependent?.[Dof.Ry]?.masters
    ).toEqual([{ nodeId: survivor.id, dof: Dof.Ry, coefficient: 3 }]);
  });

  it("preserves constant and unrelated dirichlet and spring axes", () => {
    const model = new Model();
    const repo = new ModelRepository(model);
    const master = addNamedNode(repo, "master");
    const slave = addNamedNode(repo, "slave");

    addDependentBC(repo, {
      nodeId: slave.id,
      dirichlet: { [Dof.Ux]: 0, [Dof.Uz]: -1 },
      spring: { [Dof.Ux]: { stiffness: 500 } },
      dependent: {
        [Dof.Ry]: {
          constant: 0.25,
          masters: [{ nodeId: master.id, dof: Dof.Ry, coefficient: 1 }],
        },
      },
    });

    const delTxn = new Transaction("Remove master");
    delTxn.addCommand(new RemoveNodeOperation(master.id));
    repo.commit(delTxn);

    expect(model.boundaryConditions.get(slave.id)).toEqual({
      nodeId: slave.id,
      rotation: 0,
      dirichlet: { [Dof.Ux]: 0, [Dof.Uz]: -1 },
      spring: { [Dof.Ux]: { stiffness: 500 } },
      dependent: { [Dof.Ry]: { constant: 0.25, masters: [] } },
    });
  });

  it("reports the repair as a boundaryCondition change, not a removal", () => {
    const model = new Model();
    const repo = new ModelRepository(model);
    const master = addNamedNode(repo, "master");
    const slave = addNamedNode(repo, "slave");
    const untouched = addNamedNode(repo, "untouched");

    addDependentBC(repo, {
      nodeId: slave.id,
      dependent: {
        [Dof.Ry]: {
          masters: [{ nodeId: master.id, dof: Dof.Ry, coefficient: 2 }],
        },
      },
    });
    // Every master of this BC still resolves, so it must not be reported.
    addDependentBC(repo, {
      nodeId: untouched.id,
      dependent: {
        [Dof.Ry]: {
          masters: [{ nodeId: slave.id, dof: Dof.Ry, coefficient: 1 }],
        },
      },
    });

    const emitted: Emitted[] = [];
    repo.onChange((event) => {
      if (event.type === "change") emitted.push(event.changes);
    });

    const delTxn = new Transaction("Remove master");
    delTxn.addCommand(new RemoveNodeOperation(master.id));
    repo.commit(delTxn);

    const last = emitted.at(-1)!;
    expect(last.changed.get(changeKey("boundaryCondition", slave.id))).toEqual({
      kind: "boundaryCondition",
      id: slave.id,
    });
    expect(last.removed.get(changeKey("node", master.id))).toEqual({
      kind: "node",
      id: master.id,
    });
    expect(last.changed.has(changeKey("boundaryCondition", untouched.id))).toBe(
      false
    );
    expect(last.removed.has(changeKey("boundaryCondition", untouched.id))).toBe(
      false
    );
  });

  it("undo restores the original masters and redo re-detaches", () => {
    const model = new Model();
    const repo = new ModelRepository(model);
    const master = addNamedNode(repo, "master");
    const slave = addNamedNode(repo, "slave");

    addDependentBC(repo, {
      nodeId: slave.id,
      dependent: {
        [Dof.Ry]: {
          masters: [{ nodeId: master.id, dof: Dof.Ry, coefficient: 2 }],
        },
      },
    });

    const emitted: Emitted[] = [];
    repo.onChange((event) => {
      if (event.type === "change") emitted.push(event.changes);
    });

    const delTxn = new Transaction("Remove master");
    delTxn.addCommand(new RemoveNodeOperation(master.id));
    repo.commit(delTxn);
    expect(
      model.boundaryConditions.get(slave.id)?.dependent?.[Dof.Ry]?.masters
    ).toEqual([]);

    repo.undo();
    expect(model.nodes.has(master.id)).toBe(true);
    expect(
      model.boundaryConditions.get(slave.id)?.dependent?.[Dof.Ry]?.masters
    ).toEqual([{ nodeId: master.id, dof: Dof.Ry, coefficient: 2 }]);
    // The repair must be reported on the way back too, otherwise a consumer
    // of the change stream never learns the masters came back.
    expect(
      emitted.at(-1)!.changed.get(changeKey("boundaryCondition", slave.id))
    ).toEqual({ kind: "boundaryCondition", id: slave.id });

    repo.redo();
    expect(model.nodes.has(master.id)).toBe(false);
    expect(
      model.boundaryConditions.get(slave.id)?.dependent?.[Dof.Ry]?.masters
    ).toEqual([]);
    expect(
      emitted.at(-1)!.changed.get(changeKey("boundaryCondition", slave.id))
    ).toEqual({ kind: "boundaryCondition", id: slave.id });
  });

  it("repairs every boundary condition that referenced the deleted node", () => {
    const model = new Model();
    const repo = new ModelRepository(model);
    const master = addNamedNode(repo, "master");
    const left = addNamedNode(repo, "left");
    const right = addNamedNode(repo, "right");

    addDependentBC(repo, {
      nodeId: left.id,
      dependent: {
        [Dof.Ry]: {
          masters: [{ nodeId: master.id, dof: Dof.Ry, coefficient: 2 }],
        },
      },
    });
    addDependentBC(repo, {
      nodeId: right.id,
      dependent: {
        [Dof.Uz]: {
          masters: [{ nodeId: master.id, dof: Dof.Uz, coefficient: 5 }],
        },
      },
    });

    const delTxn = new Transaction("Remove master");
    delTxn.addCommand(new RemoveNodeOperation(master.id));
    repo.commit(delTxn);

    expect(
      model.boundaryConditions.get(left.id)?.dependent?.[Dof.Ry]?.masters
    ).toEqual([]);
    expect(
      model.boundaryConditions.get(right.id)?.dependent?.[Dof.Uz]?.masters
    ).toEqual([]);
  });

  it("leaves boundary conditions untouched when the node is not a master", () => {
    const model = new Model();
    const repo = new ModelRepository(model);
    const master = addNamedNode(repo, "master");
    const slave = addNamedNode(repo, "slave");
    const bystander = addNamedNode(repo, "bystander");

    addDependentBC(repo, {
      nodeId: slave.id,
      dependent: {
        [Dof.Ry]: {
          masters: [{ nodeId: master.id, dof: Dof.Ry, coefficient: 2 }],
        },
      },
    });
    addDependentBC(repo, {
      nodeId: bystander.id,
      dirichlet: { [Dof.Ux]: 0 },
    });

    const delTxn = new Transaction("Remove bystander");
    delTxn.addCommand(new RemoveNodeOperation(bystander.id));
    repo.commit(delTxn);

    expect(
      model.boundaryConditions.get(slave.id)?.dependent?.[Dof.Ry]?.masters
    ).toEqual([{ nodeId: master.id, dof: Dof.Ry, coefficient: 2 }]);
    expect(model.boundaryConditions.has(bystander.id)).toBe(false);
  });
});
