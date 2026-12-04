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
import type { SolveResult } from "@arcora/core/solver/Solver";
import { Dof } from "@arcora/core/types";

interface Fixture {
  model: Model;
  materialID: string;
  crossectionID: string;
  loadCaseID: string;
  E: number;
  I: number;
}

function fixture(): Fixture {
  const model = new Model();
  const E = 200e9;
  const material = new Material(model, {
    E,
    G: 80e9,
    alpha: 0,
    density: 0,
  });
  model.materials.set(material.id, material);
  const xs = new Crossection(model, {
    area: 0.1,
    height: 0.5,
    Iy: 1e-4,
    Iz: 1e-4,
  });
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
    E,
    I: xs.Iy,
  };
}

function addNode(fx: Fixture, x: number, z: number): string {
  const n = new Node(fx.model, { coords: { x, z } });
  fx.model.nodes.set(n.id, n);
  return n.id;
}

function addElement(
  fx: Fixture,
  a: string,
  b: string,
  hinge?: { hingeNodeA?: boolean; hingeNodeB?: boolean }
): string {
  const el = new Element(fx.model, {
    nodeIDs: [a, b],
    materialID: fx.materialID,
    crossectionID: fx.crossectionID,
    ...hinge,
  });
  fx.model.elements.set(el.id, el);
  return el.id;
}

function addLoad(
  fx: Fixture,
  nodeId: string,
  forces: { Fx?: number; Fz?: number; My?: number }
): void {
  const load = new NodalLoad(fx.model, {
    nodeID: nodeId,
    loadCaseID: fx.loadCaseID,
    Fx: forces.Fx ?? 0,
    Fz: forces.Fz ?? 0,
    My: forces.My ?? 0,
  });
  fx.model.loads.set(load.id, load);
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

describe("Solver (bridge)", () => {
  it("cantilever: tip deflection matches F L^3 / 3EI", () => {
    const fx = fixture();
    const a = addNode(fx, 0, 0);
    const b = addNode(fx, 3, 0);
    addElement(fx, a, b);
    fixNode(fx, a, [Dof.Ux, Dof.Uz, Dof.Ry]);
    addLoad(fx, b, { Fz: 1000 });

    const solver = new Solver(fx.model);
    const res = solver.solve(fx.loadCaseID);

    const v = res.displacements[solver.dofIndex!.indexlOf(b, Dof.Uz)]!;
    const L = 3;
    const expectV = (1000 * L ** 3) / (3 * fx.E * fx.I);
    expect(v).toBeCloseTo(expectV, 8);
    // right-hand rule: downward tip load rotates the tip clockwise = negative Ry
    expect(
      res.displacements[solver.dofIndex!.indexlOf(b, Dof.Ry)]!
    ).toBeCloseTo((-1000 * L ** 2) / (2 * fx.E * fx.I), 8);
    // reactions balance the applied load
    expect(
      res.reactions[solver.dofIndex!.indexlOf(a, Dof.Uz)]! +
        res.reactions[solver.dofIndex!.indexlOf(b, Dof.Uz)]! +
        1000
    ).toBeCloseTo(0, 6);
  });

  it("simply supported beam: midspan deflection matches F L^3 / 48EI", () => {
    const fx = fixture();
    const a = addNode(fx, 0, 0);
    const m = addNode(fx, 5, 0);
    const b = addNode(fx, 10, 0);
    addElement(fx, a, m);
    addElement(fx, m, b);
    fixNode(fx, a, [Dof.Ux, Dof.Uz]);
    fixNode(fx, b, [Dof.Uz]);
    addLoad(fx, m, { Fz: 2000 });

    const solver = new Solver(fx.model);
    const res = solver.solve(fx.loadCaseID);
    const v = res.displacements[solver.dofIndex!.indexlOf(m, Dof.Uz)]!;
    const L = 10;
    const expectV = (2000 * L ** 3) / (48 * fx.E * fx.I);
    expect(v).toBeCloseTo(expectV, 6);
    // reactions: +2000 is downward (+z), so each support pushes up with -1000
    const ra = res.reactions[solver.dofIndex!.indexlOf(a, Dof.Uz)]!;
    const rb = res.reactions[solver.dofIndex!.indexlOf(b, Dof.Uz)]!;
    expect(ra).toBeCloseTo(-1000, 4);
    expect(rb).toBeCloseTo(-1000, 4);
  });

  it("hinge: moment release on one member at a joint (stable)", () => {
    const fx = fixture();
    const a = addNode(fx, 0, 0);
    const b = addNode(fx, 4, 0);
    const c = addNode(fx, 8, 0);
    addElement(fx, a, b);
    addElement(fx, b, c);
    fixNode(fx, a, [Dof.Ux, Dof.Uz, Dof.Ry]);
    fixNode(fx, c, [Dof.Ux, Dof.Uz, Dof.Ry]);
    addLoad(fx, b, { Fz: 800 });

    // Continuous joint: moment flows through B (M_AB@B != 0).
    const solver = new Solver(fx.model);
    const rc = solver.solve(fx.loadCaseID);
    const mBcontinuous = rc.elementForces[0]!.local[5]!;
    expect(Math.abs(mBcontinuous)).toBeGreaterThan(0);

    const rc2 = solver.solve(fx.loadCaseID);
    const mB = rc2.elementForces[0]!.local[5]!;
    expect(Math.abs(mB)).toBeGreaterThan(0);
    expect(rc2.nRed).toBe(3);
    expect(rc2.patternVersion).toBe(1);

    // Toggling the hinge is a value change: same column count, same pattern.
    const bcEl = [...fx.model.elements.values()][1]!;
    (bcEl as Element).hingeStart = true;
    const rh = solver.solve(fx.loadCaseID);
    expect(rh.patternVersion).toBe(1);
    expect(rh.nRed).toBe(3);
    expect(rh.elementForces[1]!.local[2]).toBeCloseTo(0, 5);

    // The continuous joint is stiffer: hinged model deflects more.
    const vC = rc2.displacements[solver.dofIndex!.indexlOf(b, Dof.Uz)]!;
    const vH = rh.displacements[solver.dofIndex!.indexlOf(b, Dof.Uz)]!;
    expect(Math.abs(vH)).toBeGreaterThan(Math.abs(vC));
  });

  it("loads-only path: changing the load reuses the factorization", () => {
    const fx = fixture();
    const a = addNode(fx, 0, 0);
    const b = addNode(fx, 3, 0);
    addElement(fx, a, b);
    fixNode(fx, a, [Dof.Ux, Dof.Uz, Dof.Ry]);
    addLoad(fx, b, { Fz: 1000 });

    const solver = new Solver(fx.model);
    const r1 = solver.solve(fx.loadCaseID);
    expect(r1.patternVersion).toBe(1);

    const v1 = r1.displacements[solver.dofIndex!.indexlOf(b, Dof.Uz)]!;
    const load = [...fx.model.loads.values()][0]!;
    (load as NodalLoad).Fz = 2000;
    const r2 = solver.solve(fx.loadCaseID);
    expect(r2.patternVersion).toBe(1); // no pattern rebuild
    const v2 = r2.displacements[solver.dofIndex!.indexlOf(b, Dof.Uz)]!;
    expect(v2).toBeCloseTo(2 * v1, 10);
  });

  it("value path: material change does not rebuild the pattern", () => {
    const fx = fixture();
    const a = addNode(fx, 0, 0);
    const b = addNode(fx, 3, 0);
    addElement(fx, a, b);
    fixNode(fx, a, [Dof.Ux, Dof.Uz, Dof.Ry]);
    addLoad(fx, b, { Fz: 1000 });

    const solver = new Solver(fx.model);
    const r1 = solver.solve(fx.loadCaseID);
    const v1 = r1.displacements[solver.dofIndex!.indexlOf(b, Dof.Uz)]!;
    expect(r1.patternVersion).toBe(1);

    const material = [...fx.model.materials.values()][0]!;
    (material as Material).E = fx.E / 2;
    const r2 = solver.solve(fx.loadCaseID);
    expect(r2.patternVersion).toBe(1); // value change only
    const v2 = r2.displacements[solver.dofIndex!.indexlOf(b, Dof.Uz)]!;
    expect(v2).toBeCloseTo(2 * v1, 10);
  });

  it("node drag: moving a node updates connected elements without rebuild", () => {
    const fx = fixture();
    const a = addNode(fx, 0, 0);
    const b = addNode(fx, 3, 0);
    addElement(fx, a, b);
    fixNode(fx, a, [Dof.Ux, Dof.Uz, Dof.Ry]);
    addLoad(fx, b, { Fz: 1000 });

    const solver = new Solver(fx.model);
    solver.solve(fx.loadCaseID); // warm up the pattern before the drag
    const nodeB = fx.model.nodes.get(b)!;
    nodeB.pos = { x: 6, z: 0 }; // drag node B
    const r2 = solver.solve(fx.loadCaseID);
    expect(r2.patternVersion).toBe(1);
    const v2 = r2.displacements[solver.dofIndex!.indexlOf(b, Dof.Uz)]!;
    const L = 6;
    expect(v2).toBeCloseTo((1000 * L ** 3) / (3 * fx.E * fx.I), 8);
  });

  it("node drag: tilting an axis-aligned column falls back to a full rebuild", () => {
    // A vertical column has exact zeros in its global Ke; tilting it makes
    // them nonzero, which only a full pattern rebuild can absorb.
    const fx = fixture();
    const a = addNode(fx, 0, 0);
    const b = addNode(fx, 0, 3); // vertical column
    addElement(fx, a, b);
    fixNode(fx, a, [Dof.Ux, Dof.Uz, Dof.Ry]);
    addLoad(fx, b, { Fx: 1000 });

    const solver = new Solver(fx.model);
    const r1 = solver.solve(fx.loadCaseID);
    expect(r1.patternVersion).toBe(1);

    const nodeB = fx.model.nodes.get(b)!;
    nodeB.pos = { x: 0.001, z: 3 }; // tiny tilt off the vertical axis
    expect(() => solver.solve(fx.loadCaseID)).not.toThrow();
    const r2 = solver.solve(fx.loadCaseID);
    expect(r2.patternVersion).toBeGreaterThan(r1.patternVersion);

    // near-vertical cantilever still deflects ~F L^3 / 3EI
    const v2 = r2.displacements[solver.dofIndex!.indexlOf(b, Dof.Ux)]!;
    const L = 3;
    expect(v2).toBeCloseTo((1000 * L ** 3) / (3 * fx.E * fx.I), 3);
  });

  it("pattern path: adding a node + element bumps patternVersion", () => {
    const fx = fixture();
    const a = addNode(fx, 0, 0);
    const b = addNode(fx, 3, 0);
    addElement(fx, a, b);
    fixNode(fx, a, [Dof.Ux, Dof.Uz, Dof.Ry]);
    addLoad(fx, b, { Fz: 1000 });

    const solver = new Solver(fx.model);
    const r1 = solver.solve(fx.loadCaseID);
    expect(r1.patternVersion).toBe(1);

    const c = addNode(fx, 6, 0); // new node -> pattern rebuild
    addElement(fx, b, c);
    const r2 = solver.solve(fx.loadCaseID);
    expect(r2.patternVersion).toBe(2);
  });

  it("releasing a support constraint rebuilds the pattern", () => {
    const fx = fixture();
    const a = addNode(fx, 0, 0);
    const b = addNode(fx, 6, 0);
    addElement(fx, a, b);
    // Fully fixed A + roller B: propped cantilever (stable).
    fixNode(fx, a, [Dof.Ux, Dof.Uz, Dof.Ry]);
    fixNode(fx, b, [Dof.Uz]);
    addLoad(fx, b, { Fz: 1000 });

    const solver = new Solver(fx.model);
    const r1 = solver.solve(fx.loadCaseID);
    expect(r1.patternVersion).toBe(1);
    expect(r1.nRed).toBe(2); // B.Ux, B.Ry

    // Release A's rotation -> A becomes a pin, nRed grows to 3.
    fx.model.boundaryConditions.set(a, {
      nodeId: a,
      rotation: 0,
      dirichlet: { [Dof.Ux]: 0, [Dof.Uz]: 0 },
    });
    const r2 = solver.solve(fx.loadCaseID);
    expect(r2.patternVersion).toBe(2);
    expect(r2.nRed).toBe(3);
  });

  it("portal frame with diagonal matches numpy reference", () => {
    const fx = fixture();
    // Node insertion order must match the reference: A, B, C, D.
    const a = addNode(fx, 0, 0);
    const b = addNode(fx, 0, 6);
    const c = addNode(fx, 6, 6);
    const d = addNode(fx, 6, 0);
    addElement(fx, a, b); // column
    addElement(fx, b, c); // beam
    addElement(fx, c, d); // column
    addElement(fx, b, d); // diagonal
    fixNode(fx, a, [Dof.Ux, Dof.Uz, Dof.Ry]);
    fixNode(fx, d, [Dof.Ux, Dof.Uz, Dof.Ry]);
    addLoad(fx, b, { Fx: 5000 });

    const solver = new Solver(fx.model);
    const res = solver.solve(fx.loadCaseID);
    const u = res.displacements;
    const i = solver.dofIndex!;

    expect(u[i.indexlOf(b, Dof.Ux)]).toBeCloseTo(5.733933065546e-6, 9);
    expect(u[i.indexlOf(b, Dof.Uz)]).toBeCloseTo(1.498339429777e-6, 9);
    expect(u[i.indexlOf(b, Dof.Ry)]).toBeCloseTo(7.728414659709e-7, 9);
    expect(u[i.indexlOf(c, Dof.Ux)]).toBeCloseTo(5.732732951227e-6, 9);
    expect(u[i.indexlOf(c, Dof.Ry)]).toBeCloseTo(7.107966640951e-7, 9);
    expect(u[i.indexlOf(c, Dof.Uz)]).toBeCloseTo(-9.838636989073e-10, 9);

    // Global equilibrium: sum of reactions = -applied load.
    let sumFx = 0;
    let sumFy = 0;
    for (let k = 0; k < res.reactions.length; k += 3) {
      sumFx += res.reactions[k]!;
      sumFy += res.reactions[k + 1]!;
    }
    expect(sumFx).toBeCloseTo(-5000, 4);
    expect(sumFy).toBeCloseTo(0, 4);
  });

  it("simply supported beam under uniform load: v = 5wL^4/(384EI)", () => {
    const fx = fixture();
    const a = addNode(fx, 0, 0);
    const m = addNode(fx, 5, 0);
    const b = addNode(fx, 10, 0);
    const el1 = addElement(fx, a, m);
    const el2 = addElement(fx, m, b);
    fixNode(fx, a, [Dof.Ux, Dof.Uz]);
    fixNode(fx, b, [Dof.Uz]);
    const q = -5000; // upward (negative qz: +z points down)
    for (const elId of [el1, el2]) {
      const load = new UniformLoad(fx.model, {
        elementID: elId,
        loadCaseID: fx.loadCaseID,
        qx: 0,
        qz: q,
      });
      fx.model.loads.set(load.id, load);
    }

    const solver = new Solver(fx.model);
    const res = solver.solve(fx.loadCaseID);
    const v = res.displacements[solver.dofIndex!.indexlOf(m, Dof.Uz)]!;
    const L = 10;
    const expectV = (5 * Math.abs(q) * L ** 4) / (384 * fx.E * fx.I);
    expect(v).toBeCloseTo(-expectV, 5);

    // Midspan moment = wL^2/8 (from either element end).
    const mLeft = res.elementForces.find((f) => f.elementId === el1)!;
    expect(Math.abs(mLeft.local[5]!)).toBeCloseTo(
      (Math.abs(q) * L ** 2) / 8,
      2
    );

    // Reactions: wL/2 each (load upward -> reactions downward, +wL/2 in +z).
    const ra = res.reactions[solver.dofIndex!.indexlOf(a, Dof.Uz)]!;
    const rb = res.reactions[solver.dofIndex!.indexlOf(b, Dof.Uz)]!;
    expect(ra).toBeCloseTo((Math.abs(q) * L) / 2, 3);
    expect(rb).toBeCloseTo((Math.abs(q) * L) / 2, 3);
  });

  it("dependent MPC: rigid link propagates into u_full", () => {
    const fx = fixture();
    const a = addNode(fx, 0, 0);
    const b = addNode(fx, 3, 0);
    const c = addNode(fx, 6, 0); // slave, no element
    addElement(fx, a, b);
    fixNode(fx, a, [Dof.Ux, Dof.Uz, Dof.Ry]);
    addLoad(fx, b, { Fz: 1000 });
    // Rigid link: uC = uB (all three axes).
    fx.model.boundaryConditions.set(c, {
      nodeId: c,
      rotation: 0,
      dependent: {
        [Dof.Ux]: { masters: [{ nodeId: b, dof: Dof.Ux, coefficient: 1 }] },
        [Dof.Uz]: { masters: [{ nodeId: b, dof: Dof.Uz, coefficient: 1 }] },
        [Dof.Ry]: { masters: [{ nodeId: b, dof: Dof.Ry, coefficient: 1 }] },
      },
    });

    const solver = new Solver(fx.model);
    const res = solver.solve(fx.loadCaseID);
    const i = solver.dofIndex!;
    expect(res.nRed).toBe(3); // only B is free
    for (const axis of [Dof.Ux, Dof.Uz, Dof.Ry]) {
      expect(res.displacements[i.indexlOf(c, axis)]).toBeCloseTo(
        res.displacements[i.indexlOf(b, axis)]!,
        12
      );
    }
    // B still deflects as the cantilever tip.
    expect(res.displacements[i.indexlOf(b, Dof.Uz)]!).toBeCloseTo(
      (1000 * 3 ** 3) / (3 * fx.E * fx.I),
      8
    );
  });
});

describe("Solver (solve event)", () => {
  function solvedCantilever() {
    const fx = fixture();
    const a = addNode(fx, 0, 0);
    const b = addNode(fx, 3, 0);
    addElement(fx, a, b);
    fixNode(fx, a, [Dof.Ux, Dof.Uz, Dof.Ry]);
    addLoad(fx, b, { Fz: 1000 });
    return { fx, b };
  }

  it("emits the new result after each solve", () => {
    const { fx } = solvedCantilever();
    const solver = new Solver(fx.model);
    const seen: (SolveResult | null)[] = [];
    solver.onSolve((res) => seen.push(res));

    const r1 = solver.solve(fx.loadCaseID);
    expect(seen).toEqual([r1]);
    const r2 = solver.solve(fx.loadCaseID);
    expect(seen).toEqual([r1, r2]);
  });

  it("clear emits null and drops the active result", () => {
    const { fx, b } = solvedCantilever();
    const solver = new Solver(fx.model);
    solver.solve(fx.loadCaseID);

    let latest: SolveResult | null = solver.lastResult;
    solver.onSolve((res) => {
      latest = res;
    });
    solver.clear();

    expect(latest).toBeNull();
    expect(solver.lastResult).toBeNull();
    expect(solver.displacementOf(b, Dof.Uz)).toBeNull();
  });

  it("unsubscribing stops delivery", () => {
    const { fx } = solvedCantilever();
    const solver = new Solver(fx.model);
    const seen: (SolveResult | null)[] = [];
    const unsub = solver.onSolve((res) => seen.push(res));
    unsub();

    solver.solve(fx.loadCaseID);
    solver.clear();
    expect(seen).toEqual([]);
  });

  it("a listener may unsubscribe itself mid-emit", () => {
    const { fx } = solvedCantilever();
    const solver = new Solver(fx.model);
    const seen: (SolveResult | null)[] = [];
    const unsub = solver.onSolve((res) => {
      seen.push(res);
      unsub();
    });

    const r1 = solver.solve(fx.loadCaseID);
    solver.solve(fx.loadCaseID);
    expect(seen).toEqual([r1]);
  });
});
