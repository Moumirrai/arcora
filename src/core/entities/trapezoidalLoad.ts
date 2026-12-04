import type { Model } from "../model";
import type { WithOptional } from "../types";
import {
  ElementLoad,
  type ElementLoadData,
  type InternalForceContribution,
} from "./elementLoad";

export interface TrapezoidalLoadData extends ElementLoadData {
  q1x: number; //axial load at node 1
  q1z: number; //transverse load at node 1
  q2x: number; //axial load at node 2
  q2z: number; //transverse load at node 2
}

export type TrapezoidalLoadDataPartial = WithOptional<
  TrapezoidalLoadData,
  "id"
>;

export class TrapezoidalLoad extends ElementLoad {
  #q1x: number;
  #q1z: number;
  #q2x: number;
  #q2z: number;

  constructor(model: Model, data: TrapezoidalLoadDataPartial) {
    super(model, data);
    this.#q1x = data.q1x;
    this.#q1z = data.q1z;
    this.#q2x = data.q2x;
    this.#q2z = data.q2z;
  }

  get q1x(): number {
    return this.#q1x;
  }

  set q1x(value: number) {
    this.#q1x = value;
    this.markDirty();
  }

  get q1z(): number {
    return this.#q1z;
  }

  set q1z(value: number) {
    this.#q1z = value;
    this.markDirty();
  }

  get q2x(): number {
    return this.#q2x;
  }

  set q2x(value: number) {
    this.#q2x = value;
    this.markDirty();
  }

  get q2z(): number {
    return this.#q2z;
  }

  set q2z(value: number) {
    this.#q2z = value;
    this.markDirty();
  }

  getEquivalentNodalForces(): Float64Array {
    const L = this.element.length;
    const dqx = this.#q2x - this.#q1x;
    const dqz = this.#q2z - this.#q1z;
    const f = new Float64Array([
      (this.#q1x * L) / 2 + (dqx * L) / 6,
      (this.#q1z * L) / 2 + (dqz * L * 3) / 20,
      -((this.#q1z * L * L) / 12 + (dqz * L * L) / 30),
      (this.#q1x * L) / 2 + (dqx * L) / 3,
      (this.#q1z * L) / 2 + (dqz * L * 7) / 20,
      (this.#q1z * L * L) / 12 + (dqz * L * L) / 20,
    ]);
    return this.element.condenseLocalForces(f);
  }

  getInternalForceContribution(x: number): InternalForceContribution {
    const L = this.element.length;
    const dqx = this.#q2x - this.#q1x;
    const dqz = this.#q2z - this.#q1z;

    const f = this.element.condenseLocalForces(
      new Float64Array([
        (this.#q1x * L) / 2 + (dqx * L) / 6,
        (this.#q1z * L) / 2 + (dqz * L * 3) / 20,
        -((this.#q1z * L * L) / 12 + (dqz * L * L) / 30),
        (this.#q1x * L) / 2 + (dqx * L) / 3,
        (this.#q1z * L) / 2 + (dqz * L * 7) / 20,
        (this.#q1z * L * L) / 12 + (dqz * L * L) / 20,
      ])
    );
    const N1e = f[0]!;
    const V1e = f[1]!;
    const M1e = f[2]!;

    const axialInt = this.#q1x * x + (dqx * x * x) / (2 * L);
    const shearInt = this.#q1z * x + (dqz * x * x) / (2 * L);
    const momentInt = (this.#q1z * x * x) / 2 + (dqz * x * x * x) / (6 * L);

    return {
      N: N1e - axialInt,
      V: V1e - shearInt,
      M: M1e - V1e * x + momentInt,
    };
  }

  override toData(): TrapezoidalLoadData {
    return {
      ...super.toData(),
      q1x: this.#q1x,
      q1z: this.#q1z,
      q2x: this.#q2x,
      q2z: this.#q2z,
    };
  }
}
