import type { IOperation } from "../IOperation";
import { Node, type NodeData } from "../../core/entities/node";
import type { Model } from "@arcora/core/model";
import {
  changeKey,
  recordAdded,
  recordChanged,
  recordRemoved,
  type TransactionChanges,
} from "../changes";
import { RemoveElementOperation } from "./elementDelete";
import { RemoveBoundaryConditionOperation } from "./boundaryConditionDelete";
import { RemoveLoadOperation } from "./loadDelete";
import { NodalLoad } from "../../core/entities/nodalLoad";
import type { BCData } from "../../core/entities/boundaryCondition";

export class RemoveNodeOperation implements IOperation {
  #nodeData?: NodeData;
  #elementOps: RemoveElementOperation[] = [];
  #boundaryConditionOp?: RemoveBoundaryConditionOperation;
  #loadOps: RemoveLoadOperation[] = [];
  #bcRepairs: { bcNodeId: string; before: BCData }[] = [];
  #skipped = false;

  constructor(public readonly id: string) {}

  /**
   * Drop `MasterDof` references to this node from other nodes' BCs. The axis
   * entry survives even with an empty `masters` array, where it acts as a
   * fixed constraint at `constant ?? 0`; removing it would free the DOF and
   * can leave the assembled system singular.
   */
  #detachMasterRefs(model: Model, changes: TransactionChanges): void {
    this.#bcRepairs = [];

    for (const [bcNodeId, bc] of model.boundaryConditions) {
      if (!bc.dependent) continue;

      let mutated = false;
      // Dof is a numeric enum, so Object.keys returns string keys.
      const next = { ...bc.dependent } as NonNullable<BCData["dependent"]>;
      for (const axis of Object.keys(
        next
      ) as unknown as (keyof typeof next)[]) {
        const dep = next[axis]!;
        const masters = dep.masters.filter((m) => m.nodeId !== this.id);
        if (masters.length === dep.masters.length) continue;
        next[axis] = { ...dep, masters };
        mutated = true;
      }
      if (!mutated) continue;

      this.#bcRepairs.push({ bcNodeId, before: structuredClone(bc) });
      const repaired: BCData = { nodeId: bc.nodeId, rotation: bc.rotation };
      if (bc.dirichlet) repaired.dirichlet = structuredClone(bc.dirichlet);
      if (bc.spring) repaired.spring = structuredClone(bc.spring);
      repaired.dependent = next;
      model.boundaryConditions.set(bcNodeId, repaired);
      recordChanged(changes, "boundaryCondition", bcNodeId);
    }
  }

  #restoreMasterRefs(model: Model, changes: TransactionChanges): void {
    for (const { bcNodeId, before } of this.#bcRepairs) {
      model.boundaryConditions.set(bcNodeId, structuredClone(before));
      recordChanged(changes, "boundaryCondition", bcNodeId);
    }
    this.#bcRepairs = [];
  }

  do(model: Model, changes: TransactionChanges): void | Error {
    if (this.#nodeData) {
      for (const elOp of this.#elementOps) {
        const err = elOp.do(model, changes);
        if (err) return err;
      }
      if (this.#boundaryConditionOp) {
        const err = this.#boundaryConditionOp.do(model, changes);
        if (err) return err;
      }
      this.#detachMasterRefs(model, changes);
      for (const loadOp of this.#loadOps) {
        const err = loadOp.do(model, changes);
        if (err) return err;
      }
      model.nodes.delete(this.id);
      recordRemoved(changes, "node", this.id);
      return;
    }

    const node = model.nodes.get(this.id);
    if (!node) {
      if (changes.removed.has(changeKey("node", this.id))) {
        this.#skipped = true;
        return;
      }
      return new Error(`RemoveNodeOperation: Node "${this.id}" does not exist`);
    }

    this.#nodeData = node.toData();

    for (const [elId, element] of model.elements) {
      if (element.nodeIDs[0] === this.id || element.nodeIDs[1] === this.id) {
        const elOp = new RemoveElementOperation(elId);
        const err = elOp.do(model, changes);
        if (err) return err;
        this.#elementOps.push(elOp);
      }
    }

    if (model.boundaryConditions.has(this.id)) {
      const bcOp = new RemoveBoundaryConditionOperation(this.id);
      const err = bcOp.do(model, changes);
      if (err) return err;
      this.#boundaryConditionOp = bcOp;
    }

    this.#detachMasterRefs(model, changes);

    for (const [loadId, load] of model.loads) {
      if (load instanceof NodalLoad && load.nodeID === this.id) {
        const loadOp = new RemoveLoadOperation(loadId);
        const err = loadOp.do(model, changes);
        if (err) return err;
        this.#loadOps.push(loadOp);
      }
    }

    model.nodes.delete(this.id);
    recordRemoved(changes, "node", this.id);
    return;
  }

  undo(model: Model, changes: TransactionChanges): void | Error {
    if (!this.#nodeData) {
      if (this.#skipped) {
        return;
      }
      return new Error(
        `RemoveNodeOperation: No record of node "${this.id}" to undo`
      );
    }

    model.nodes.set(this.id, new Node(model, this.#nodeData));
    recordAdded(changes, "node", this.id);

    if (this.#boundaryConditionOp) {
      const err = this.#boundaryConditionOp.undo(model, changes);
      if (err) return err;
    }

    this.#restoreMasterRefs(model, changes);

    for (let i = this.#elementOps.length - 1; i >= 0; i--) {
      const err = this.#elementOps[i]!.undo(model, changes);
      if (err) return err;
    }

    for (let i = this.#loadOps.length - 1; i >= 0; i--) {
      const err = this.#loadOps[i]!.undo(model, changes);
      if (err) return err;
    }
    return;
  }
}
