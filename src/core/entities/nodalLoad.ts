import type { Model } from "../model";
import type { WithOptional } from "../types";

export interface NodalLoadData {
  id: string;
  nodeID: string;
  loadCaseID: string;
  Fx: number; //force in global x direction
  Fz: number; //force in global z direction (positive downward)
  My: number; //moment about global y axis (positive counterclockwise)
}

export type NodalLoadDataPartial = WithOptional<NodalLoadData, "id">;

export class NodalLoad {
  public readonly id: string;
  public readonly nodeID: string;
  public readonly loadCaseID: string;

  #Fx: number;
  #Fz: number;
  #My: number;

  #model: Model;
  #dirty = false;

  constructor(model: Model, data: NodalLoadDataPartial) {
    this.#model = model;
    this.id = data.id ?? crypto.randomUUID();
    this.nodeID = data.nodeID;
    this.loadCaseID = data.loadCaseID;
    this.#Fx = data.Fx;
    this.#Fz = data.Fz;
    this.#My = data.My;
  }

  get Fx(): number {
    return this.#Fx;
  }

  set Fx(value: number) {
    this.#Fx = value;
    this.#dirty = true;
    this.#model.dirty = true;
  }

  get Fz(): number {
    return this.#Fz;
  }

  set Fz(value: number) {
    this.#Fz = value;
    this.#dirty = true;
    this.#model.dirty = true;
  }

  get My(): number {
    return this.#My;
  }

  set My(value: number) {
    this.#My = value;
    this.#dirty = true;
    this.#model.dirty = true;
  }

  get dirty(): boolean {
    return this.#dirty;
  }

  cleanDirty(): void {
    this.#dirty = false;
  }

  toData(): NodalLoadData {
    return {
      id: this.id,
      nodeID: this.nodeID,
      loadCaseID: this.loadCaseID,
      Fx: this.#Fx,
      Fz: this.#Fz,
      My: this.#My,
    };
  }
}
