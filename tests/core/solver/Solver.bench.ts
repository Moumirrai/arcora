import { describe, bench } from "vitest";
import { Model } from "@arcora/core/model";
import { Node } from "@arcora/core/entities/node";
import { Element } from "@arcora/core/entities/element";
import { Material } from "@arcora/core/entities/material";
import { Crossection } from "@arcora/core/entities/crossection";
import { NodalLoad } from "@arcora/core/entities/nodalLoad";
import { LoadCase, LoadCaseType } from "@arcora/core/entities/loadCase";
import { Solver } from "@arcora/core/solver/Solver";
import { Dof } from "@arcora/core/types";

// Realistic 2D steel frame: BAYS x STOREYS grid, fixed base, wind + gravity.
const BAYS = 4;
const STOREYS = 2000;
const BAY_L = 6; // m
const STOREY_H = 3.5; // m

interface Frame {
  model: Model;
  loadCaseID: string;
  material: Material;
  windLoads: NodalLoad[];
  roofLoads: NodalLoad[];
}

function buildFrame(): Frame {
  const model = new Model();
  const material = new Material(model, {
    E: 210e9,
    G: 81e9,
    alpha: 1.2e-5,
    density: 7850,
  });
  model.materials.set(material.id, material);
  const xs = new Crossection(model, {
    area: 0.02,
    height: 0.5,
    Iy: 8.33e-5,
    Iz: 8.33e-5,
  });
  model.crossections.set(xs.id, xs);
  const lc = new LoadCase(model, {
    name: "Wind+Dead",
    type: LoadCaseType.Live,
    selfWeight: false,
  });
  model.loadCases.set(lc.id, lc);

  const rows: string[][] = [];
  for (let j = 0; j <= STOREYS; j++) {
    const row: string[] = [];
    for (let i = 0; i <= BAYS; i++) {
      const n = new Node(model, { coords: { x: i * BAY_L, z: j * STOREY_H } });
      model.nodes.set(n.id, n);
      row.push(n.id);
    }
    rows.push(row);
  }

  for (let j = 0; j < STOREYS; j++) {
    for (let i = 0; i <= BAYS; i++) {
      const el = new Element(model, {
        nodeIDs: [rows[j]![i]!, rows[j + 1]![i]!], // column
        materialID: material.id,
        crossectionID: xs.id,
      });
      model.elements.set(el.id, el);
    }
  }
  for (let j = 1; j <= STOREYS; j++) {
    for (let i = 0; i < BAYS; i++) {
      const el = new Element(model, {
        nodeIDs: [rows[j]![i]!, rows[j]![i + 1]!], // beam
        materialID: material.id,
        crossectionID: xs.id,
      });
      model.elements.set(el.id, el);
    }
  }

  // Fixed base.
  for (let i = 0; i <= BAYS; i++) {
    model.boundaryConditions.set(rows[0]![i]!, {
      nodeId: rows[0]![i]!,
      rotation: 0,
      dirichlet: { [Dof.Ux]: 0, [Dof.Uz]: 0, [Dof.Ry]: 0 },
    });
  }

  // Wind: horizontal load at the windward columns of each storey.
  const windLoads: NodalLoad[] = [];
  for (let j = 1; j <= STOREYS; j++) {
    const id = rows[j]![0]!;
    const load = new NodalLoad(model, {
      nodeID: id,
      loadCaseID: lc.id,
      Fx: 25000,
      Fz: 0,
      My: 0,
    });
    model.loads.set(load.id, load);
    windLoads.push(load);
  }
  // Gravity: vertical load on the roof nodes (+z is down).
  const roofLoads: NodalLoad[] = [];
  for (let i = 0; i <= BAYS; i++) {
    const load = new NodalLoad(model, {
      nodeID: rows[STOREYS]![i]!,
      loadCaseID: lc.id,
      Fx: 0,
      Fz: 120000,
      My: 0,
    });
    model.loads.set(load.id, load);
    roofLoads.push(load);
  }

  return { model, loadCaseID: lc.id, material, windLoads, roofLoads };
}

const frame = buildFrame();
const nDof = frame.model.nodes.size * 3;
const solver = new Solver(frame.model);

// Warm up (first solve does the initial rebuild; also loads WASM).
solver.solve(frame.loadCaseID);
const nRed = solver.lastResult!.nRed;

let tick = 0;

describe(`Solver frame ${BAYS + 1}x${STOREYS + 1} nodes, ${frame.model.elements.size} elems, ${nDof} dof, nRed=${nRed}`, () => {
  bench(
    "SLOW: rebuildPattern (new CSC + cs_schol + cs_chol + solve)",
    () => {
      const fresh = new Solver(frame.model);
      try {
        fresh.solve(frame.loadCaseID);
      } finally {
        fresh.destroy();
      }
    },
    { time: 500 }
  );

  bench(
    "FAST: loadsOnly (setRhs + triangular solve, reuse factor)",
    () => {
      // Change a wind load magnitude - touches only the RHS, never K.
      frame.windLoads[0]!.Fx = 20000 + tick++ * 100;
      solver.solve(frame.loadCaseID);
    },
    { time: 500 }
  );

  bench(
    "FAST: updateValues all elems (delta scatter + numeric refactor)",
    () => {
      frame.material.E = 210e9 + tick++ * 1e6;
      solver.solve(frame.loadCaseID);
    },
    { time: 500 }
  );

  bench(
    "FAST: incremental node drag (2 dirty elems)",
    () => {
      const n = frame.model.nodes.get(frame.roofLoads[BAYS]!.nodeID)!;
      n.pos = { x: BAYS * BAY_L + (tick++ % 3) * 0.001, z: STOREYS * STOREY_H };
      solver.solve(frame.loadCaseID);
    },
    { time: 500 }
  );

  bench(
    "NAIVE: full rebuild per node drag (old SparseSolver style)",
    () => {
      const n = frame.model.nodes.get(frame.roofLoads[BAYS]!.nodeID)!;
      n.pos = { x: BAYS * BAY_L + (tick++ % 3) * 0.001, z: STOREYS * STOREY_H };
      const fresh = new Solver(frame.model);
      try {
        fresh.solve(frame.loadCaseID);
      } finally {
        fresh.destroy();
      }
    },
    { time: 500 }
  );
});
