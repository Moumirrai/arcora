import { describe, it, expect } from "vitest";
import { Model } from "@arcora/core/model";
import { Node } from "@arcora/core/entities/node";
import { Element } from "@arcora/core/entities/element";
import { Material } from "@arcora/core/entities/material";
import { Crossection } from "@arcora/core/entities/crossection";
import { NodalLoad } from "@arcora/core/entities/nodalLoad";
import { UniformLoad } from "@arcora/core/entities/uniformLoad";
import { LoadCase, LoadCaseType } from "@arcora/core/entities/loadCase";
import { Solver } from "@arcora/core/solver/Solver";
import { Dof } from "@arcora/core/types";

/**
 * Cantilever with a tip load and a span load. Expected N/V/M along the span
 * come from the closed-form free-body-cut solution; the FEM side combines
 * the recovered member-end force with the load's own building blocks:
 *
 *   fe    = load.getEquivalentNodalForces()      (local[0..2] slice)
 *   c(x)  = load.getInternalForceContribution(x)
 *
 *   N(x) = -(N1 + fe.N) + c(x).N
 *   V(x) = -(V1 + fe.V) + c(x).V
 *   M(x) = (-M1 + fe.M) - (V1 + fe.V) * x - c(x).M
 *
 * GEOMETRY, TIP_LOAD and SPAN_LOAD below define the problem; every
 * assertion is derived from them, so they can be changed freely.
 */

// geometry: any two distinct points
const GEOMETRY = {
  ax: 0,
  az: 0,
  bx: 4,
  bz: 3, // non-horizontal on purpose: proves the test isn't axis-aligned-only
};

// tip load: any Fx/Fz/My combination
const TIP_LOAD = { Fx: 500, Fz: -2000, My: 800 };

// span load (local coords): qx/qz, zero allowed
const SPAN_LOAD = { qx: 150, qz: -600 };

// material / section
const SECTION = { area: 0.02, height: 0.5, Iy: 6e-5, Iz: 6e-5 };
const MATERIAL = { E: 210e9, G: 81e9, alpha: 0, density: 0 };

const N_SAMPLES = 9; // discretization points along the span, incl. both ends

interface Fixture {
  model: Model;
  materialID: string;
  crossectionID: string;
  loadCaseID: string;
}

function fixture(): Fixture {
  const model = new Model();
  const material = new Material(model, MATERIAL);
  model.materials.set(material.id, material);
  const xs = new Crossection(model, SECTION);
  model.crossections.set(xs.id, xs);
  const lc = new LoadCase(model, {
    name: "LC1",
    type: LoadCaseType.Live,
    selfWeight: false,
  });
  model.loadCases.set(lc.id, lc);
  return {
    model,
    materialID: material.id,
    crossectionID: xs.id,
    loadCaseID: lc.id,
  };
}

function addNode(fx: Fixture, x: number, z: number): string {
  const n = new Node(fx.model, { coords: { x, z } });
  fx.model.nodes.set(n.id, n);
  return n.id;
}

function fixNode(fx: Fixture, nodeId: string, axes: number[]): void {
  fx.model.boundaryConditions.set(nodeId, {
    nodeId,
    rotation: 0,
    dirichlet: Object.fromEntries(axes.map((a) => [a, 0])) as Record<
      Dof,
      number
    >,
  });
}

/** Tolerance that scales with the magnitude of the expected value. */
function expectClose(actual: number, expected: number, relTol = 1e-6): void {
  const tol = relTol * Math.max(1, Math.abs(expected));
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(tol);
}

describe("Solver (bridge): cantilever internal force diagram", () => {
  it("N/V/M along the span match the closed-form free-body-cut solution", () => {
    const { ax, az, bx, bz } = GEOMETRY;
    const dx = bx - ax;
    const dz = bz - az;
    const L = Math.hypot(dx, dz);
    const c = dx / L; // cos(theta), element local-x direction in global coords
    const s = dz / L;

    const fx = fixture();
    const a = addNode(fx, ax, az);
    const b = addNode(fx, bx, bz);
    const el = new Element(fx.model, {
      nodeIDs: [a, b],
      materialID: fx.materialID,
      crossectionID: fx.crossectionID,
    });
    fx.model.elements.set(el.id, el);
    fixNode(fx, a, [Dof.Ux, Dof.Uz, Dof.Ry]); // fully fixed root -> cantilever

    const tipLoad = new NodalLoad(fx.model, {
      nodeID: b,
      loadCaseID: fx.loadCaseID,
      ...TIP_LOAD,
    });
    fx.model.loads.set(tipLoad.id, tipLoad);

    const spanLoad = new UniformLoad(fx.model, {
      elementID: el.id,
      loadCaseID: fx.loadCaseID,
      ...SPAN_LOAD,
    });
    fx.model.loads.set(spanLoad.id, spanLoad);

    const solver = new Solver(fx.model);
    const res = solver.solve(fx.loadCaseID);

    // Rotate the global tip load into the element's local axes.
    const { Fx, Fz, My } = TIP_LOAD;
    const FxLocal = c * Fx + s * Fz;
    const FzLocal = -s * Fx + c * Fz;
    const MyLocal = My;
    const { qx, qz } = SPAN_LOAD;

    // Solver's recovered member-end force at node 1 (local coords).
    const local = res.elementForces[0]!.local;
    const N1 = local[0]!;
    const V1 = local[1]!;
    const M1 = local[2]!;

    // The span load's own contribution, straight from the load object -
    // this is what keeps the recovery generic to whatever ElementLoad(s)
    // are attached, instead of hand-rolling a qx/qz-specific formula.
    const fe = spanLoad.getEquivalentNodalForces();
    const feN = fe[0]!;
    const feV = fe[1]!;
    const feM = fe[2]!;

    for (let i = 0; i < N_SAMPLES; i++) {
      const t = i / (N_SAMPLES - 1);
      const x = t * L;

      // FEM: member-end force + this load's own internal contribution.
      const contribution = spanLoad.getInternalForceContribution(x);
      const N = -(N1 + feN) + contribution.N;
      const V = -(V1 + feV) + contribution.V;
      const M = -M1 + feM - (V1 + feV) * x - contribution.M;

      // closed form: tip load + span load remaining outboard of the cut;
      // moments about +y (right-hand rule): a +z force at lever d gives -d*Fz
      const remaining = L - x;
      const expectedN = FxLocal + qx * remaining;
      const expectedV = FzLocal + qz * remaining;
      const expectedM =
        -FzLocal * remaining + MyLocal - (qz * remaining * remaining) / 2;

      expectClose(N, expectedN);
      expectClose(V, expectedV);
      expectClose(M, expectedM);
    }

    // at the free tip the section force is exactly the applied tip load
    const tipContribution = spanLoad.getInternalForceContribution(L);
    const NTip = -(N1 + feN) + tipContribution.N;
    const VTip = -(V1 + feV) + tipContribution.V;
    const MTip = -M1 + feM - (V1 + feV) * L - tipContribution.M;
    expectClose(NTip, FxLocal);
    expectClose(VTip, FzLocal);
    expectClose(MTip, MyLocal);

    // reactions (#recoverReactions) must agree with the member-end force
    // rotated back to global (#recoverElementForces)
    const i = solver.dofIndex!;
    const Rx = res.reactions[i.indexlOf(a, Dof.Ux)]!;
    const Ry = res.reactions[i.indexlOf(a, Dof.Uz)]!;
    const Rm = res.reactions[i.indexlOf(a, Dof.Ry)]!;
    expectClose(Rx, c * N1 - s * V1);
    expectClose(Ry, s * N1 + c * V1);
    expectClose(Rm, M1);
  });
});
