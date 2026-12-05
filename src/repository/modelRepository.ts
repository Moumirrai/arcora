import type { Model } from "../core/model";
import type { Transaction } from "./Transaction";
import { createTransactionChanges, type RepositoryEvent } from "./changes";
import type { ModelSnapshot } from "../core/modelSnapshot";

export type RepositoryEventListener = (event: RepositoryEvent) => void;

export class ModelRepository {
  #undoStack: Transaction[] = [];
  #redoStack: Transaction[] = [];
  #listeners: Set<RepositoryEventListener> = new Set();
  #model: Model;
  #maxUndoHistory: number = 100;

  constructor(model: Model, undoHistory?: number) {
    this.#model = model;
    this.#maxUndoHistory = undoHistory ?? 100;
  }

  public onChange(listener: RepositoryEventListener): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  get undoStack(): Transaction[] {
    return [...this.#undoStack];
  }

  get redoStack(): Transaction[] {
    return [...this.#redoStack];
  }

  private emit(event: RepositoryEvent): void {
    for (const listener of this.#listeners) {
      listener(event);
    }
  }

  public apply(transaction: Transaction): void {
    const changes = createTransactionChanges();
    const success = transaction.do(this.#model, changes);

    // TODO: propagate error to caller instead of silently logging
    if (!success) {
      console.error("transaction apply failed");
      return;
    }

    this.emit({ type: "change", changes });
  }

  public commit(transaction: Transaction): void {
    const changes = createTransactionChanges();
    const success = transaction.do(this.#model, changes);

    if (!success) {
      console.error("transaction do failed");
      // TODO: propagate error to caller instead of silently logging
      return;
    }

    this.#undoStack.push(transaction);
    if (this.#undoStack.length > this.#maxUndoHistory) this.#undoStack.shift();
    this.#redoStack = [];

    this.emit({ type: "change", changes });
  }

  public undo(count: number = 1): void {
    if (count <= 0) {
      console.error("Invalid undo count");
      return;
    }

    if (this.#undoStack.length < count) {
      console.error("Undo stack out of bounds");
      return;
    }

    for (let i = 0; i < count; i++) {
      const transaction = this.#undoStack.pop()!;
      const changes = createTransactionChanges();
      const success = transaction.undo(this.#model, changes);

      if (!success) {
        console.error("transaction undo failed");
        return;
      }

      this.#redoStack.push(transaction);
      this.emit({ type: "change", changes });
    }
  }

  public redo(count: number = 1): void {
    if (count <= 0) {
      console.error("Invalid redo count");
      return;
    }

    if (this.#redoStack.length < count) {
      console.error("Redo stack out of bounds");
      return;
    }

    for (let i = 0; i < count; i++) {
      const transaction = this.#redoStack.pop()!;
      const changes = createTransactionChanges();
      const success = transaction.do(this.#model, changes);

      if (!success) {
        console.error("transaction redo (do) failed");
        return;
      }

      this.#undoStack.push(transaction);
      if (this.#undoStack.length > this.#maxUndoHistory) {
        this.#undoStack.shift();
      }

      this.emit({ type: "change", changes });
    }
  }

  /** Serializable object snapshot of the model */
  public toSnapshot(): ModelSnapshot {
    return this.#model.toSnapshot();
  }

  /** Restores a snapshot, clears history, and emits `reset` */
  public restore(value: unknown): void {
    this.#model.restore(value);
    this.#undoStack = [];
    this.#redoStack = [];
    this.emit({ type: "reset" });
  }
}
