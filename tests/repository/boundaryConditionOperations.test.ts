import { describe, it, expect } from "vitest";
import { Model } from "@arcora/core/model";
import { ModelRepository } from "@arcora/repository/modelRepository";
import { Transaction } from "@arcora/repository/Transaction";
import { changeKey } from "@arcora/repository/changes";
import { AddNodeOperation } from "@arcora/repository/operations/nodeCreate";
import { AddBoundaryConditionOperation } from "@arcora/repository/operations/boundaryConditionCreate";
import { UpdateBoundaryConditionOperation } from "@arcora/repository/operations/boundaryConditionUpdate";
import { RemoveBoundaryConditionOperation } from "@arcora/repository/operations/boundaryConditionDelete";
import type { BCData } from "@arcora/core/entities/boundaryCondition";
import { Dof } from "@arcora/core/types";

function addNode(repo: ModelRepository): AddNodeOperation {
  const op = new AddNodeOperation({ x: 0, z: 0, name: "A" });
  const txn = new Transaction("Add node");
  txn.addCommand(op);
  repo.commit(txn);
  return op;
}

describe("AddBoundaryConditionOperation", () => {
  it("adds a boundary condition, undo removes, redo restores", () => {
    const model = new Model();
    const repo = new ModelRepository(model);
    const node = addNode(repo);

    const op = new AddBoundaryConditionOperation({
      nodeId: node.id,
      dirichlet: { [Dof.Ux]: 0, [Dof.Uz]: 0, [Dof.Ry]: 0 },
    });
    const txn = new Transaction("Add BC");
    txn.addCommand(op);
    repo.commit(txn);

    expect(model.boundaryConditions.size).toBe(1);
    expect(model.boundaryConditions.get(node.id)?.dirichlet).toEqual({
      [Dof.Ux]: 0,
      [Dof.Uz]: 0,
      [Dof.Ry]: 0,
    });
    expect(model.boundaryConditions.get(node.id)?.rotation).toBe(0);

    repo.undo();
    expect(model.boundaryConditions.size).toBe(0);

    repo.redo();
    expect(model.boundaryConditions.size).toBe(1);
  });

  it("emits boundaryCondition change on commit", () => {
    const model = new Model();
    const repo = new ModelRepository(model);
    const node = addNode(repo);

    const emitted: { added: Map<string, { kind: string; id: string }> }[] = [];
    repo.onChange((event) => {
      if (event.type === "change") emitted.push(event.changes);
    });

    const op = new AddBoundaryConditionOperation({
      nodeId: node.id,
      spring: { [Dof.Uz]: { stiffness: 1e6 } },
    });
    const txn = new Transaction("Add BC");
    txn.addCommand(op);
    repo.commit(txn);

    expect(emitted).toHaveLength(1);
    expect(
      emitted[0]!.added.get(changeKey("boundaryCondition", node.id))
    ).toEqual({
      kind: "boundaryCondition",
      id: node.id,
    });
  });

  it("returns Error when node does not exist", () => {
    const model = new Model();
    const repo = new ModelRepository(model);
    let emitted = false;
    repo.onChange(() => (emitted = true));

    const txn = new Transaction("Add BC");
    txn.addCommand(
      new AddBoundaryConditionOperation({
        nodeId: "missing",
        dirichlet: { [Dof.Ux]: 0 },
      })
    );
    repo.commit(txn);

    expect(emitted).toBe(false);
    expect(model.boundaryConditions.size).toBe(0);
  });

  it("returns Error when node already has a boundary condition", () => {
    const model = new Model();
    const repo = new ModelRepository(model);
    const node = addNode(repo);

    const first = new AddBoundaryConditionOperation({
      nodeId: node.id,
      dirichlet: { [Dof.Ux]: 0 },
    });
    const firstTxn = new Transaction("Add BC");
    firstTxn.addCommand(first);
    repo.commit(firstTxn);

    const txn = new Transaction("Add duplicate BC");
    txn.addCommand(
      new AddBoundaryConditionOperation({
        nodeId: node.id,
        dirichlet: { [Dof.Uz]: 0 },
      })
    );
    repo.commit(txn);

    expect(model.boundaryConditions.size).toBe(1);
    expect(model.boundaryConditions.get(node.id)?.dirichlet).toEqual({
      [Dof.Ux]: 0,
    });
  });
});

describe("UpdateBoundaryConditionOperation", () => {
  it("updates a boundary condition, undo restores original", () => {
    const model = new Model();
    const repo = new ModelRepository(model);
    const node = addNode(repo);

    const addOp = new AddBoundaryConditionOperation({
      nodeId: node.id,
      dirichlet: { [Dof.Ux]: 0 },
    });
    const addTxn = new Transaction("Add BC");
    addTxn.addCommand(addOp);
    repo.commit(addTxn);

    const newData: BCData = {
      nodeId: node.id,
      rotation: 15,
      dirichlet: { [Dof.Ux]: 0, [Dof.Uz]: 0 },
      spring: { [Dof.Ry]: { stiffness: 500 } },
    };
    const updateOp = new UpdateBoundaryConditionOperation(newData);
    const updateTxn = new Transaction("Update BC");
    updateTxn.addCommand(updateOp);
    repo.commit(updateTxn);

    expect(model.boundaryConditions.get(node.id)).toEqual({
      nodeId: node.id,
      rotation: 15,
      dirichlet: { [Dof.Ux]: 0, [Dof.Uz]: 0 },
      spring: { [Dof.Ry]: { stiffness: 500 } },
    });

    repo.undo();
    expect(model.boundaryConditions.get(node.id)).toEqual({
      nodeId: node.id,
      rotation: 0,
      dirichlet: { [Dof.Ux]: 0 },
    });

    repo.redo();
    expect(model.boundaryConditions.get(node.id)?.rotation).toBe(15);
  });

  it("returns Error when no boundary condition exists", () => {
    const model = new Model();
    const repo = new ModelRepository(model);
    const node = addNode(repo);
    let emitted = false;
    repo.onChange(() => (emitted = true));

    const txn = new Transaction("Update missing BC");
    txn.addCommand(
      new UpdateBoundaryConditionOperation({
        nodeId: node.id,
        rotation: 0,
        dirichlet: { [Dof.Ux]: 0 },
      })
    );
    repo.commit(txn);

    expect(emitted).toBe(false);
    expect(model.boundaryConditions.size).toBe(0);
  });
});

describe("RemoveBoundaryConditionOperation", () => {
  it("removes a boundary condition, undo restores, redo removes", () => {
    const model = new Model();
    const repo = new ModelRepository(model);
    const node = addNode(repo);

    const addOp = new AddBoundaryConditionOperation({
      nodeId: node.id,
      dirichlet: { [Dof.Ux]: 0, [Dof.Uz]: 0 },
    });
    const addTxn = new Transaction("Add BC");
    addTxn.addCommand(addOp);
    repo.commit(addTxn);
    expect(model.boundaryConditions.size).toBe(1);

    const delTxn = new Transaction("Remove BC");
    delTxn.addCommand(new RemoveBoundaryConditionOperation(node.id));
    repo.commit(delTxn);
    expect(model.boundaryConditions.size).toBe(0);

    repo.undo();
    expect(model.boundaryConditions.size).toBe(1);
    expect(model.boundaryConditions.get(node.id)?.dirichlet).toEqual({
      [Dof.Ux]: 0,
      [Dof.Uz]: 0,
    });

    repo.redo();
    expect(model.boundaryConditions.size).toBe(0);
  });

  it("returns Error when no boundary condition exists", () => {
    const model = new Model();
    const repo = new ModelRepository(model);
    const node = addNode(repo);
    let emitted = false;
    repo.onChange(() => (emitted = true));

    const txn = new Transaction("Remove missing BC");
    txn.addCommand(new RemoveBoundaryConditionOperation(node.id));
    repo.commit(txn);

    expect(emitted).toBe(false);
  });
});
