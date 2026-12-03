import type { IOperation } from "../IOperation";
import type { Model } from "../../core/model";
import {
  changeKey,
  recordAdded,
  recordRemoved,
  type TransactionChanges,
} from "../changes";
import type { BCData } from "../../core/entities/boundaryCondition";

export class RemoveBoundaryConditionOperation implements IOperation {
  #data?: BCData;
  #skipped = false;

  constructor(public readonly id: string) {}

  do(model: Model, changes: TransactionChanges): void | Error {
    if (this.#data) {
      model.boundaryConditions.delete(this.id);
      recordRemoved(changes, "boundaryCondition", this.id);
      return;
    }

    const data = model.boundaryConditions.get(this.id);
    if (!data) {
      if (changes.removed.has(changeKey("boundaryCondition", this.id))) {
        this.#skipped = true;
        return;
      }
      return new Error(
        `RemoveBoundaryConditionOperation: Node "${this.id}" has no boundary condition`
      );
    }

    this.#data = structuredClone(data);
    model.boundaryConditions.delete(this.id);
    recordRemoved(changes, "boundaryCondition", this.id);
    return;
  }

  undo(model: Model, changes: TransactionChanges): void | Error {
    if (!this.#data) {
      if (this.#skipped) {
        return;
      }
      return new Error(
        `RemoveBoundaryConditionOperation: No record of boundary condition for node "${this.id}" to undo`
      );
    }

    model.boundaryConditions.set(this.id, structuredClone(this.#data));
    recordAdded(changes, "boundaryCondition", this.id);
    return;
  }
}
