import type { Model } from "../model";
import type { WithOptional } from "../types";
import {
  ElementLoad,
  type ElementLoadData,
  type InternalForceContribution,
} from "./elementLoad";

export interface UniformLoadData extends ElementLoadData {
  qx: number; //distributed axial load in local x (force / length)
  qz: number; //distributed transverse load in local z (force / length)
}

export type UniformLoadDataPartial = WithOptional<UniformLoadData, "id">;

export class UniformLoad extends ElementLoad {
  #qx: number;
  #qz: number;

  constructor(model: Model, data: UniformLoadDataPartial) {
    super(model, data);
    this.#qx = data.qx;
    this.#qz = data.qz;
  }

  get qx(): number {
    return this.#qx;
  }

  set qx(value: number) {
    this.#qx = value;
    this.markDirty();
  }

  get qz(): number {
    return this.#qz;
  }

  set qz(value: number) {
    this.#qz = value;
    this.markDirty();
  }

  getEquivalentNodalForces(): Float64Array {
    const L = this.element.length;
    const f = new Float64Array([
      (this.#qx * L) / 2,
      (this.#qz * L) / 2,
      (-this.#qz * L * L) / 12,
      (this.#qx * L) / 2,
      (this.#qz * L) / 2,
      (this.#qz * L * L) / 12,
    ]);
    return this.element.condenseLocalForces(f);
  }

  getInternalForceContribution(x: number): InternalForceContribution {
    const L = this.element.length;
    const f = this.element.condenseLocalForces(
      new Float64Array([
        (this.#qx * L) / 2,
        (this.#qz * L) / 2,
        (-this.#qz * L * L) / 12,
        (this.#qx * L) / 2,
        (this.#qz * L) / 2,
        (this.#qz * L * L) / 12,
      ])
    );
    const N1e = f[0]!;
    const V1e = f[1]!;
    const M1e = f[2]!;
    return {
      N: N1e - this.#qx * x,
      V: V1e - this.#qz * x,
      M: M1e - V1e * x + (this.#qz * x * x) / 2,
    };
  }

  override toData(): UniformLoadData {
    return { ...super.toData(), qx: this.#qx, qz: this.#qz };
  }
}
