import type { IOperation } from "../IOperation";
import type { Model } from "../../core/model";
import {
  recordAdded,
  recordRemoved,
  type TransactionChanges,
} from "../changes";
import type {
  BCData,
  DependentDofData,
  SpringDofData,
} from "../../core/entities/boundaryCondition";
import type { Dof } from "../../core/types";

type AddBoundaryConditionOptions = {
  nodeId: string;
  rotation?: number;
  dirichlet?: Partial<Record<Dof, number>>;
  spring?: Partial<Record<Dof, SpringDofData>>;
  dependent?: Partial<Record<Dof, DependentDofData>>;
};

export class AddBoundaryConditionOperation implements IOperation {
  public readonly id: string;
  #createdData?: BCData;

  constructor(private opts: AddBoundaryConditionOptions) {
    this.id = opts.nodeId;
  }

  do(model: Model, changes: TransactionChanges): void | Error {
    if (this.#createdData) {
      model.boundaryConditions.set(this.id, this.#createdData);
      recordAdded(changes, "boundaryCondition", this.id);
      return;
    }

    if (!model.nodes.has(this.id)) {
      return new Error(
        `AddBoundaryConditionOperation: Node "${this.id}" does not exist`
      );
    }
    if (model.boundaryConditions.has(this.id)) {
      return new Error(
        `AddBoundaryConditionOperation: Node "${this.id}" already has a boundary condition`
      );
    }

    const data: BCData = {
      nodeId: this.id,
      rotation: this.opts.rotation ?? 0,
    };
    if (this.opts.dirichlet)
      data.dirichlet = structuredClone(this.opts.dirichlet);
    if (this.opts.spring) data.spring = structuredClone(this.opts.spring);
    if (this.opts.dependent)
      data.dependent = structuredClone(this.opts.dependent);

    model.boundaryConditions.set(this.id, data);
    this.#createdData = data;
    recordAdded(changes, "boundaryCondition", this.id);
    return;
  }

  undo(model: Model, changes: TransactionChanges): void | Error {
    if (this.#createdData && model.boundaryConditions.has(this.id)) {
      model.boundaryConditions.delete(this.id);
      recordRemoved(changes, "boundaryCondition", this.id);
      return;
    }
    return new Error(
      `AddBoundaryConditionOperation: No boundary condition was created previously for node "${this.id}". Nothing to undo.`
    );
  }
}
