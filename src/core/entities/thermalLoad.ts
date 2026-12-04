import type { Model } from "../model";
import type { WithOptional } from "../types";
import {
  ElementLoad,
  type ElementLoadData,
  type InternalForceContribution,
} from "./elementLoad";

export interface ThermalLoadData extends ElementLoadData {
  deltaTtop: number; //temperature change of the top face (local -z side)
  deltaTbottom: number; //temperature change of the bottom face (local +z side)
}

export type ThermalLoadDataPartial = WithOptional<ThermalLoadData, "id">;

export class ThermalLoad extends ElementLoad {
  #deltaTtop: number;
  #deltaTbottom: number;

  constructor(model: Model, data: ThermalLoadDataPartial) {
    super(model, data);
    this.#deltaTtop = data.deltaTtop;
    this.#deltaTbottom = data.deltaTbottom;
  }

  get deltaTtop(): number {
    return this.#deltaTtop;
  }

  set deltaTtop(value: number) {
    this.#deltaTtop = value;
    this.markDirty();
  }

  get deltaTbottom(): number {
    return this.#deltaTbottom;
  }

  set deltaTbottom(value: number) {
    this.#deltaTbottom = value;
    this.markDirty();
  }

  #fixedEndComponents(): { fAxial: number; fMoment: number } {
    const E = this.material.E;
    const alpha = this.material.alpha;
    const A = this.crossection.area;
    const Iy = this.crossection.Iy;
    const h = this.crossection.height;

    const dT0 = (this.#deltaTtop + this.#deltaTbottom) / 2;
    const dT1 = this.#deltaTbottom - this.#deltaTtop;

    return {
      fAxial: E * A * alpha * dT0,
      fMoment: ((E * Iy * alpha) / h) * dT1,
    };
  }

  getEquivalentNodalForces(): Float64Array {
    const { fAxial, fMoment } = this.#fixedEndComponents();

    const f = new Float64Array([-fAxial, 0, -fMoment, fAxial, 0, fMoment]);
    return this.element.condenseLocalForces(f);
  }

  getInternalForceContribution(x: number): InternalForceContribution {
    const { fAxial, fMoment } = this.#fixedEndComponents();

    const f = this.element.condenseLocalForces(
      new Float64Array([-fAxial, 0, -fMoment, fAxial, 0, fMoment])
    );
    return {
      N: f[0]!,
      V: f[1]!,
      M: f[2]! - f[1]! * x,
    };
  }

  override toData(): ThermalLoadData {
    return {
      ...super.toData(),
      deltaTtop: this.#deltaTtop,
      deltaTbottom: this.#deltaTbottom,
    };
  }
}
