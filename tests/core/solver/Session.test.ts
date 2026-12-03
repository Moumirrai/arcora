import { describe, it, expect } from "vitest";
import * as math from "mathjs";
import { Session } from "@arcora/core/solver/Session";

// Real Euler-Bernoulli beam 6x6, L=1, E=1, A=1, I=1 (row-major).
const K_BEAM = new Float64Array([
  1, 0, 0, -1, 0, 0, 0, 12, 6, 0, -12, 6, 0, 6, 4, 0, -6, 2, -1, 0, 0, 1, 0, 0,
  0, -12, -6, 0, 12, -6, 0, 6, 2, 0, -6, 4,
]);

function cantileverSession(): Session {
  const s = new Session();
  s.configure({ nRed: 3, nElem: 1, nFull: 6, nX: 3, nXC: 0 });
  s.dofs.set([0, 1, 2, 3, 4, 5]);
  s.kePacked.set(K_BEAM);
  // fixed: ordinals 0,1,2 (empty X rows)
  s.xDofs.set([0, 1, 2]);
  s.xOffsets.set([0, 0, 0, 0]);
  s.freeIndex.set([-1, -1, -1, 0, 1, 2]);
  s.uKnown.set([0, 0, 0, 0, 0, 0]);
  s.build();
  return s;
}

describe("Session", () => {
  it("solves a cantilever tip load (u = F L^3 / 3EI)", () => {
    const s = cantileverSession();
    try {
      s.setRhs(new Float64Array([0, 0, 0, 0, 1, 0]));
      s.solve();
      const u = s.uFull;
      expect(u[4]).toBeCloseTo(1 / 3, 10);
      expect(u[5]).toBeCloseTo(0.5, 10);
      expect(u[0]).toBe(0);
    } finally {
      s.destroy();
    }
  });

  it("propagates dependent dof into u_full (rigid link)", () => {
    const s = new Session();
    s.configure({ nRed: 3, nElem: 1, nFull: 9, nX: 6, nXC: 3 });
    s.dofs.set([0, 1, 2, 3, 4, 5]);
    s.kePacked.set(K_BEAM);
    // fixed: 0,1,2. dependent: 6,7,8 -> masters 0,1,2 (coeff 1)
    s.xDofs.set([6, 7, 8, 0, 1, 2]);
    s.xOffsets.set([0, 1, 2, 3, 3, 3, 3]);
    s.xMasters.set([0, 1, 2]);
    s.xCoeffs.set([1, 1, 1]);
    s.freeIndex.set([-1, -1, -1, 0, 1, 2, -1, -1, -1]);
    s.uKnown.set(new Float64Array(9));
    s.build();
    try {
      s.setRhs(new Float64Array([0, 0, 0, 0, 1, 0, 0, 0, 0]));
      s.solve();
      const u = s.uFull;
      expect(u[4]).toBeCloseTo(1 / 3, 10);
      expect(u[6]).toBeCloseTo(u[3]!, 12);
      expect(u[7]).toBeCloseTo(u[4]!, 12);
      expect(u[8]).toBeCloseTo(u[5]!, 12);
    } finally {
      s.destroy();
    }
  });

  it("updateElements reuses structure (value change)", () => {
    const s = cantileverSession();
    try {
      s.setRhs(new Float64Array([0, 0, 0, 0, 1, 0]));
      s.solve();
      expect(s.uFull[4]).toBeCloseTo(1 / 3, 10);

      // Double stiffness: uB_y -> 1/6
      const ke = s.kePacked;
      for (let i = 0; i < 36; i++) ke[i] = K_BEAM[i]! * 2;
      s.updateElements([0]);
      s.setRhs(new Float64Array([0, 0, 0, 0, 1, 0]));
      s.solve();
      expect(s.uFull[4]).toBeCloseTo(1 / 6, 10);
    } finally {
      s.destroy();
    }
  });

  it("throws on singular model", () => {
    const s = new Session();
    s.configure({ nRed: 3, nElem: 0, nFull: 3, nX: 0, nXC: 0 });
    s.freeIndex.set([0, 1, 2]);
    s.uKnown.set([0, 0, 0]);
    try {
      expect(() => s.build()).toThrow(/Unstable model/);
    } finally {
      s.destroy();
    }
  });

  // randomized banded SPD cross-validation against mathjs

  /** Deterministic PRNG so a failure here always reproduces. */
  function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  /** Dense reference solve: mathjs LU with no shared code paths. */
  function denseSolve(A: number[][], rhs: Float64Array): number[] {
    const x = math.lusolve(A, Array.from(rhs)) as unknown as
      | number[]
      | number[][];
    return Array.isArray(x[0])
      ? (x as number[][]).map((r) => r[0]!)
      : (x as number[]);
  }

  function expectClose(a: number, b: number): void {
    const diff = Math.abs(a - b);
    const scale = Math.max(1, Math.abs(a), Math.abs(b));
    expect(diff).toBeLessThanOrEqual(1e-8 + 1e-7 * scale);
  }

  /**
   * `n` free dofs, `n - 5` overlapping 6x6 blocks: element e covers dofs
   * e..e+5, assembling a banded matrix. Every block is `B^T B + 6 I`, so it
   * is SPD; the assembled sum is SPD and needs no boundary conditions.
   */
  function randomBandedSession(n: number): {
    s: Session;
    dense: number[][];
    blockAt: (e: number) => number[][];
  } {
    const rand = mulberry32(0x9e3779b9);
    const nElem = n - 5;
    const dofs = new Int32Array(nElem * 6);
    const ke = new Float64Array(nElem * 36);
    const blocks: number[][][] = [];
    const dense: number[][] = Array.from({ length: n }, () =>
      Array<number>(n).fill(0)
    );

    for (let e = 0; e < nElem; e++) {
      const B = Array.from({ length: 6 }, () =>
        Array.from({ length: 6 }, () => rand() * 2 - 1)
      );
      const A: number[][] = Array.from({ length: 6 }, () => Array(6).fill(0));
      for (let i = 0; i < 6; i++) {
        for (let j = 0; j < 6; j++) {
          let v = 0;
          for (let k = 0; k < 6; k++) v += B[k]![i]! * B[k]![j]!;
          A[i]![j] = v + (i === j ? 6 : 0);
        }
      }
      blocks.push(A);
      for (let i = 0; i < 6; i++) {
        dofs[e * 6 + i] = e + i;
        for (let j = 0; j < 6; j++) {
          ke[e * 36 + i * 6 + j] = A[i]![j]!;
          dense[e + i]![e + j]! += A[i]![j]!;
        }
      }
    }

    const s = new Session();
    s.configure({ nRed: n, nElem, nFull: n, nX: 0, nXC: 0 });
    s.dofs.set(dofs);
    s.kePacked.set(ke);
    s.freeIndex.set(Int32Array.from({ length: n }, (_, i) => i));
    s.uKnown.set(new Float64Array(n));
    s.xOffsets.set([0]);
    s.build();
    return { s, dense, blockAt: (e) => blocks[e]! };
  }

  it("matches mathjs lusolve on randomized banded SPD systems (multiple rhs)", () => {
    const N = 30;
    const { s, dense } = randomBandedSession(N);
    try {
      for (let r = 0; r < 6; r++) {
        const rhs = new Float64Array(N);
        for (let i = 0; i < N; i++) {
          rhs[i] =
            Math.sin((i + 1) * (r + 1) * 0.123) + Math.cos((i + 3) * 0.37);
        }
        s.setRhs(rhs);
        s.solve();
        const xRef = denseSolve(dense, rhs);
        for (let i = 0; i < N; i++) {
          expectClose(s.uRed[i]!, xRef[i]!);
        }
      }
    } finally {
      s.destroy();
    }
  });

  it("delta path: updateElements matches mathjs after a stiffness change", () => {
    const N = 30;
    const { s, dense, blockAt } = randomBandedSession(N);
    try {
      // Solve once so a factorization exists to update.
      s.setRhs(new Float64Array(N).fill(1));
      s.solve();

      // Double one element's block: 2A is still SPD and every delta lands in
      // an existing slot, so the scatter path must handle it without a
      // pattern rebuild.
      const slot = 7;
      const A = blockAt(slot);
      const ke = s.kePacked;
      for (let i = 0; i < 6; i++) {
        for (let j = 0; j < 6; j++) {
          ke[slot * 36 + i * 6 + j] = ke[slot * 36 + i * 6 + j]! * 2;
          dense[slot + i]![slot + j]! += A[i]![j]!;
        }
      }
      s.updateElements([slot]);
      s.factorNumeric();

      const rhs = new Float64Array(N);
      for (let i = 0; i < N; i++) rhs[i] = Math.sin(i * 0.456) + 1.5;
      s.setRhs(rhs);
      s.solve();
      const xRef = denseSolve(dense, rhs);
      for (let i = 0; i < N; i++) {
        expectClose(s.uRed[i]!, xRef[i]!);
      }
    } finally {
      s.destroy();
    }
  });
});
