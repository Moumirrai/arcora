export type Vec2PlaneMutable = { x: number; z: number }; //global: x horizontal, z down

export type Vec2Plane = Readonly<Vec2PlaneMutable>;

export type DisplacementMutable = { ux?: number; uz?: number; ry?: number };

export type Displacement = Readonly<DisplacementMutable>;

/**
 * 2D DOF in x-z plane:
 * Ux = translation along x, Uz = translation along z (down),
 * Ry = rotation about y counterclockwise
 */
export enum Dof {
  Ux = 0,
  Uz = 1,
  Ry = 2,
}

export type WithOptional<T, K extends keyof T> = Omit<T, K> &
  Partial<Pick<T, K>>;
