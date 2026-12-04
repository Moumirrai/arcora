import type { Model } from "../model";
import type { WithOptional } from "../types";
import {
  ElementLoad,
  type ElementLoadData,
  type InternalForceContribution,
} from "./elementLoad";

export interface PointLoadOnSpanData extends ElementLoadData {
  position: number; //normalized position along element (0..1), 0 = node 1
  Fx: number; //force in local x (axial)
  Fz: number; //force in local z (transverse)
  My: number; //concentrated couple about local y
}

export type PointLoadOnSpanDataPartial = WithOptional<
  PointLoadOnSpanData,
  "id"
>;

export class PointLoadOnSpan extends ElementLoad {
  #position: number;
  #Fx: number;
  #Fz: number;
  #My: number;

  constructor(model: Model, data: PointLoadOnSpanDataPartial) {
    super(model, data);
    this.#position = data.position;
    this.#Fx = data.Fx;
    this.#Fz = data.Fz;
    this.#My = data.My;
  }

  get position(): number {
    return this.#position;
  }

  set position(value: number) {
    this.#position = value;
    this.markDirty();
  }

  get Fx(): number {
    return this.#Fx;
  }

  set Fx(value: number) {
    this.#Fx = value;
    this.markDirty();
  }

  get Fz(): number {
    return this.#Fz;
  }

  set Fz(value: number) {
    this.#Fz = value;
    this.markDirty();
  }

  get My(): number {
    return this.#My;
  }

  set My(value: number) {
    this.#My = value;
    this.markDirty();
  }

  private getLocalEquivalentNodalForces(): Float64Array {
    const L = this.element.length;
    const a = this.#position * L;
    const r = this.#position;
    const f = new Float64Array(6);

    f[0] = this.#Fx * (1 - r);
    f[3] = this.#Fx * r;

    const b = L - a;
    f[1] = (this.#Fz * b * b * (L + 2 * a)) / L ** 3;
    f[4] = (this.#Fz * a * a * (3 * L - 2 * a)) / L ** 3;
    f[2] = (-this.#Fz * a * b * b) / L ** 2;
    f[5] = (this.#Fz * a * a * b) / L ** 2;

    f[1] += (this.#My * (6 * a * b)) / L ** 3;
    f[2] += this.#My * (1 - 4 * r + 3 * r ** 2);
    f[4] += (this.#My * (-6 * a * b)) / L ** 3;
    f[5] += this.#My * (-2 * r + 3 * r ** 2);

    return f;
  }

  getEquivalentNodalForces(): Float64Array {
    const f = this.getLocalEquivalentNodalForces();
    return this.element.condenseLocalForces(f);
  }

  getInternalForceContribution(x: number): InternalForceContribution {
    const L = this.element.length;
    const a = this.#position * L;
    const atOrPast = x >= a ? 1 : 0;

    const f = this.element.condenseLocalForces(
      this.getLocalEquivalentNodalForces()
    );
    const N1e = f[0]!;
    const V1e = f[1]!;
    const M1e = f[2]!;

    return {
      N: N1e - this.#Fx * atOrPast,
      V: V1e - this.#Fz * atOrPast,
      M: M1e - V1e * x + this.#Fz * (x - a) * atOrPast - this.#My * atOrPast,
    };
  }

  override toData(): PointLoadOnSpanData {
    return {
      ...super.toData(),
      position: this.#position,
      Fx: this.#Fx,
      Fz: this.#Fz,
      My: this.#My,
    };
  }
}
