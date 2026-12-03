import type { IOperation } from "../IOperation";
import type { Model } from "../../core/model";
import { recordChanged, type TransactionChanges } from "../changes";
import type { BCData } from "../../core/entities/boundaryCondition";

export class UpdateBoundaryConditionOperation implements IOperation {
  #oldData?: BCData;
  #newData: BCData;
  public readonly id: string;

  constructor(newData: BCData) {
    this.id = newData.nodeId;
    this.#newData = structuredClone(newData);
  }

  private applyData(
    model: Model,
    data: BCData,
    changes: TransactionChanges
  ): void | Error {
    if (!model.nodes.has(this.id)) {
      return new Error(
        `UpdateBoundaryConditionOperation: Node "${this.id}" does not exist`
      );
    }

    const copy: BCData = { nodeId: this.id, rotation: data.rotation };
    if (data.dirichlet) copy.dirichlet = structuredClone(data.dirichlet);
    if (data.spring) copy.spring = structuredClone(data.spring);
    if (data.dependent) copy.dependent = structuredClone(data.dependent);

    model.boundaryConditions.set(this.id, copy);
    recordChanged(changes, "boundaryCondition", this.id);
    return;
  }

  do(model: Model, changes: TransactionChanges): void | Error {
    const existing = model.boundaryConditions.get(this.id);
    if (!existing) {
      return new Error(
        `UpdateBoundaryConditionOperation: Node "${this.id}" has no boundary condition`
      );
    }
    this.#oldData = structuredClone(existing);
    return this.applyData(model, this.#newData, changes);
  }

  undo(model: Model, changes: TransactionChanges): void | Error {
    if (!this.#oldData) {
      return new Error(
        `UpdateBoundaryConditionOperation: No record of boundary condition for node "${this.id}" to undo`
      );
    }
    return this.applyData(model, this.#oldData, changes);
  }
}
