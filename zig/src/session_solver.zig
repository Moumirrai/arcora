//! Session-based sparse solver for Arcora.

const std = @import("std");
const builtin = @import("builtin");
const csparse = @import("interop/csparse.zig");

const base_allocator = if (builtin.target.cpu.arch == .wasm32)
    std.heap.wasm_allocator
else
    std.heap.page_allocator;

pub const max_sessions = 128;

pub const SolverError = error{
    SessionNotFound,
    NotBuilt,
    IndexOutOfBounds,
    SymbolicAnalysisFailed,
    CholeskyFailed,
    OutOfMemory,
    TopologyChangedRebuildRequired,
};

/// Kinematic contribution entry: maps a local element DOF to a global reduced DOF.
pub const Contrib = struct {
    col: u32,
    weight: f64,
};

/// Precomputed scatter op for a Ke entry.
pub const ElemOp = struct {
    weight: f64,
    slot: u32,
    ke_idx: u8,
};

pub const Session = struct {
    arena: std.heap.ArenaAllocator,

    n_red: u32 = 0,
    n_elem: u32 = 0,
    n_full: u32 = 0,
    n_x: u32 = 0,
    n_xc: u32 = 0,

    // TS-managed buffers
    dofs: []i32 = &.{},
    ke_packed: []f64 = &.{},
    ke_old: []f64 = &.{},
    x_dofs: []i32 = &.{},
    x_offsets: []i32 = &.{},
    x_masters: []i32 = &.{},
    x_coeffs: []f64 = &.{},
    free_index: []i32 = &.{},
    u_known: []f64 = &.{},

    // Derived analysis buffers
    x_lookup: []i32 = &.{},
    contrib_offsets: []u32 = &.{},
    contribs: []Contrib = &.{},
    ops_offsets: []u32 = &.{},
    ops: []ElemOp = &.{},
    has_op: []u64 = &.{},

    // Solve buffers
    b_red: []f64 = &.{},
    u_red: []f64 = &.{},
    u_full: []f64 = &.{},
    f_full: []f64 = &.{},
    dirty_slots: []i32 = &.{},
    workspace: []f64 = &.{},

    // CSparse handles
    K_red: ?*csparse.cs = null,
    S: ?*csparse.css = null,
    N: ?*csparse.csn = null,

    built: bool = false,
    numeric_dirty: bool = true,

    pub fn init() !*Session {
        const s = try base_allocator.create(Session);
        errdefer base_allocator.destroy(s);
        s.* = .{ .arena = std.heap.ArenaAllocator.init(base_allocator) };
        return s;
    }

    pub fn deinit(self: *Session) void {
        self.freeCSparse();
        self.arena.deinit();
        base_allocator.destroy(self);
    }

    inline fn elemDofs(self: *const Session, e: usize) *const [6]i32 {
        return self.dofs[e * 6 ..][0..6];
    }

    inline fn elemKe(self: *const Session, e: usize) *const [6][6]f64 {
        const start = e * 36;
        return @ptrCast(self.ke_packed[start..][0..36].ptr);
    }

    inline fn elemKeOldSlice(self: *Session, e: usize) *[36]f64 {
        return self.ke_old[e * 36 ..][0..36];
    }

    inline fn elemKePackedSlice(self: *const Session, e: usize) *const [36]f64 {
        return self.ke_packed[e * 36 ..][0..36];
    }

    pub fn configure(
        self: *Session,
        n_red: u32,
        n_elem: u32,
        n_full: u32,
        n_x: u32,
        n_xc: u32,
    ) !void {
        self.freeCSparse();
        _ = self.arena.reset(.retain_capacity);
        const alloc = self.arena.allocator();

        self.built = false;
        self.numeric_dirty = true;
        self.n_red = n_red;
        self.n_elem = n_elem;
        self.n_full = n_full;
        self.n_x = n_x;
        self.n_xc = n_xc;

        // Clear every slice first so a failed alloc can't leave a field
        // describing the previous configuration's shape.
        self.dofs = &.{};
        self.ke_packed = &.{};
        self.ke_old = &.{};
        self.x_dofs = &.{};
        self.x_offsets = &.{};
        self.x_masters = &.{};
        self.x_coeffs = &.{};
        self.free_index = &.{};
        self.u_known = &.{};
        self.x_lookup = &.{};
        self.contrib_offsets = &.{};
        self.contribs = &.{};
        self.ops_offsets = &.{};
        self.ops = &.{};
        self.has_op = &.{};
        self.b_red = &.{};
        self.u_red = &.{};
        self.u_full = &.{};
        self.f_full = &.{};
        self.dirty_slots = &.{};
        self.workspace = &.{};

        self.dofs = try alloc.alloc(i32, @as(usize, n_elem) * 6);
        self.ke_packed = try alloc.alloc(f64, @as(usize, n_elem) * 36);
        self.ke_old = try alloc.alloc(f64, @as(usize, n_elem) * 36);
        self.x_dofs = try alloc.alloc(i32, n_x);
        self.x_offsets = try alloc.alloc(i32, @as(usize, n_x) + 1);
        self.x_masters = try alloc.alloc(i32, n_xc);
        self.x_coeffs = try alloc.alloc(f64, n_xc);
        self.free_index = try alloc.alloc(i32, n_full);
        self.u_known = try alloc.alloc(f64, n_full);
        self.x_lookup = try alloc.alloc(i32, n_full);

        self.b_red = try alloc.alloc(f64, n_red);
        self.u_red = try alloc.alloc(f64, n_red);
        self.u_full = try alloc.alloc(f64, n_full);
        self.f_full = try alloc.alloc(f64, n_full);
        self.dirty_slots = try alloc.alloc(i32, n_elem);
        self.workspace = try alloc.alloc(f64, n_red);

        @memset(self.x_lookup, -1);
        @memset(self.b_red, 0.0);
        @memset(self.u_red, 0.0);
        @memset(self.u_full, 0.0);
        @memset(self.f_full, 0.0);
    }

    pub fn build(self: *Session) !void {
        if (self.built) return;

        @memset(self.x_lookup, -1);
        for (self.x_dofs, 0..) |dof_idx, r| {
            if (dof_idx >= 0 and @as(usize, @intCast(dof_idx)) < self.n_full) {
                self.x_lookup[@intCast(dof_idx)] = @intCast(r);
            }
        }

        // x_offsets is used as raw indices into x_masters/x_coeffs, so
        // validate it before slicing.
        if (self.n_x > 0) {
            if (self.x_offsets[0] != 0) return error.IndexOutOfBounds;
            var prev: i32 = 0;
            for (self.x_offsets[1 .. @as(usize, self.n_x) + 1]) |off| {
                if (off < prev or off > @as(i32, @intCast(self.n_xc))) {
                    return error.IndexOutOfBounds;
                }
                prev = off;
            }
        }

        if (self.n_red == 0) {
            @memcpy(self.ke_old, self.ke_packed);
            self.freeCSparse();
            self.numeric_dirty = false;
            self.built = true;
            return;
        }

        // sizing pass
        var contrib_total: usize = 0;
        var max_ops_total: usize = 0;
        for (0..self.n_elem) |e| {
            var rowm: usize = 0;
            for (self.elemDofs(e)) |dof| {
                const len = self.contribLen(dof);
                rowm += len;
                contrib_total += len;
            }
            max_ops_total += rowm * rowm;
        }

        const alloc = self.arena.allocator();
        self.contrib_offsets = try alloc.alloc(u32, @as(usize, self.n_elem) * 6 + 1);
        self.contribs = try alloc.alloc(Contrib, contrib_total);
        self.ops_offsets = try alloc.alloc(u32, @as(usize, self.n_elem) + 1);
        self.ops = try alloc.alloc(ElemOp, max_ops_total);

        // kinematic contributions
        var cq: usize = 0;
        for (0..self.n_elem) |e| {
            for (self.elemDofs(e), 0..) |dof, i| {
                self.contrib_offsets[e * 6 + i] = @intCast(cq);
                cq += self.writeContrib(cq, dof);
            }
        }
        self.contrib_offsets[self.n_elem * 6] = @intCast(cq);

        // Assemble the triplet matrix. Ke entries that are exactly zero here
        // are treated as structural zeros: no matrix entry, no update op. A
        // term that flips from zero to nonzero later needs a rebuild instead.
        const T = try csparse.spalloc(@intCast(self.n_red), @intCast(self.n_red), @intCast(max_ops_total), 1, 1);
        defer csparse.spfree(T);

        for (0..self.n_elem) |e| {
            const Ke = self.elemKe(e);
            for (0..6) |i| {
                const i_start = self.contrib_offsets[e * 6 + i];
                const i_end = self.contrib_offsets[e * 6 + i + 1];
                for (0..6) |k| {
                    const val = Ke[i][k];
                    if (val == 0.0) continue;

                    const k_start = self.contrib_offsets[e * 6 + k];
                    const k_end = self.contrib_offsets[e * 6 + k + 1];

                    for (self.contribs[i_start..i_end]) |ci_entry| {
                        for (self.contribs[k_start..k_end]) |ck_entry| {
                            const w = ci_entry.weight * ck_entry.weight;
                            try csparse.entry(T, @intCast(ci_entry.col), @intCast(ck_entry.col), val * w);
                        }
                    }
                }
            }
        }

        // compress to CSC and dedup
        const K = try csparse.compress(T);
        errdefer csparse.spfree(K);
        csparse.dupl(K) catch return error.OutOfMemory;

        // Resolve CSC slots into scatter ops, mirroring the zero-skip above.
        self.has_op = try alloc.alloc(u64, self.n_elem);
        @memset(self.has_op, 0);

        var oq: usize = 0;
        for (0..self.n_elem) |e| {
            self.ops_offsets[e] = @intCast(oq);
            const Ke = self.elemKe(e);
            for (0..6) |i| {
                const i_start = self.contrib_offsets[e * 6 + i];
                const i_end = self.contrib_offsets[e * 6 + i + 1];
                for (0..6) |k| {
                    if (Ke[i][k] == 0.0) continue;

                    const k_start = self.contrib_offsets[e * 6 + k];
                    const k_end = self.contrib_offsets[e * 6 + k + 1];
                    const ke_idx: u8 = @intCast(i * 6 + k);

                    for (self.contribs[i_start..i_end]) |ci_entry| {
                        for (self.contribs[k_start..k_end]) |ck_entry| {
                            const w = ci_entry.weight * ck_entry.weight;
                            const slot = findSlot(K, @intCast(ci_entry.col), @intCast(ck_entry.col)) orelse
                                return error.SymbolicAnalysisFailed;
                            self.ops[oq] = .{
                                .slot = slot,
                                .ke_idx = ke_idx,
                                .weight = w,
                            };
                            oq += 1;
                        }
                    }
                    self.has_op[e] |= @as(u64, 1) << @intCast(ke_idx);
                }
            }
        }
        self.ops_offsets[self.n_elem] = @intCast(oq);

        // Cholesky factorization
        const S = csparse.schol(1, K) catch return error.SymbolicAnalysisFailed;
        errdefer csparse.sfree(S);
        const N = csparse.chol(K, S) catch return error.CholeskyFailed;

        self.freeCSparse();
        self.K_red = K;
        self.S = S;
        self.N = N;
        @memcpy(self.ke_old, self.ke_packed);
        self.numeric_dirty = false;
        self.built = true;
    }

    /// Scatters ke_packed deltas into K_red without reassembly.
    pub fn updateElements(self: *Session, count: u32) !void {
        if (!self.built) return error.NotBuilt;
        const K = self.K_red orelse return error.NotBuilt;
        if (count > self.dirty_slots.len) return error.IndexOutOfBounds;

        const slots = self.dirty_slots[0..count];
        for (slots) |e_raw| {
            if (e_raw < 0 or @as(u32, @intCast(e_raw)) >= self.n_elem) {
                return error.IndexOutOfBounds;
            }
        }

        // Pass 1: reject deltas on entries with no op (structural zeros).
        for (slots) |e_raw| {
            const e: usize = @intCast(e_raw);
            const kp = self.elemKePackedSlice(e);
            const ko = self.elemKeOldSlice(e);
            const mask = self.has_op[e];
            for (kp, ko, 0..) |p, o, idx| {
                if (p - o != 0.0 and (mask & (@as(u64, 1) << @intCast(idx))) == 0) {
                    return error.TopologyChangedRebuildRequired;
                }
            }
        }

        // Pass 2: apply.
        for (slots) |e_raw| {
            const e: usize = @intCast(e_raw);
            const kp = self.elemKePackedSlice(e);
            const ko = self.elemKeOldSlice(e);

            var deltas: [36]f64 = undefined;
            var any_changed = false;
            for (kp, ko, 0..) |p, o, i| {
                const d = p - o;
                deltas[i] = d;
                if (d != 0.0) any_changed = true;
            }
            if (!any_changed) continue;

            const q_start = self.ops_offsets[e];
            const q_end = self.ops_offsets[e + 1];

            for (self.ops[q_start..q_end]) |op| {
                const d = deltas[op.ke_idx];
                if (d == 0.0) continue;
                K.x[op.slot] += d * op.weight;
            }
            @memcpy(ko, kp);
        }
        self.numeric_dirty = true;
    }

    /// Assembles b_red from prescribed displacements and nodal loads.
    pub fn setRhs(self: *Session) !void {
        if (!self.built) return error.NotBuilt;
        if (self.n_red == 0) return;

        @memset(self.b_red, 0.0);

        // skip the element loop when nothing is prescribed
        var has_prescribed = false;
        for (self.u_known) |uk| {
            if (uk != 0.0) {
                has_prescribed = true;
                break;
            }
        }

        if (has_prescribed) {
            for (0..self.n_elem) |e| {
                const edofs = self.elemDofs(e);
                var u_elem: [6]f64 = .{ 0, 0, 0, 0, 0, 0 };
                var has_known = false;

                for (edofs, 0..) |dof, k| {
                    if (dof >= 0 and @as(usize, @intCast(dof)) < self.n_full) {
                        const uk = self.u_known[@intCast(dof)];
                        u_elem[k] = uk;
                        if (uk != 0.0) has_known = true;
                    }
                }
                if (!has_known) continue;

                const Ke = self.elemKe(e);
                for (0..6) |i| {
                    var acc: f64 = 0.0;
                    inline for (0..6) |k| {
                        acc += Ke[i][k] * u_elem[k];
                    }
                    const r = -acc;
                    if (r == 0.0) continue;

                    const q_start = self.contrib_offsets[e * 6 + i];
                    const q_end = self.contrib_offsets[e * 6 + i + 1];
                    for (self.contribs[q_start..q_end]) |c| {
                        if (c.col < self.n_red) {
                            self.b_red[c.col] += c.weight * r;
                        }
                    }
                }
            }
        }

        // Apply external nodal loads
        for (self.f_full, 0..) |v, ord| {
            if (v == 0.0) continue;
            const fi = self.free_index[ord];
            if (fi >= 0) {
                if (@as(u32, @intCast(fi)) < self.n_red) {
                    self.b_red[@intCast(fi)] += v;
                }
            } else {
                const xr = self.x_lookup[ord];
                if (xr < 0) continue;
                const xr_u: usize = @intCast(xr);
                const t0: usize = @intCast(self.x_offsets[xr_u]);
                const t1: usize = @intCast(self.x_offsets[xr_u + 1]);
                for (self.x_masters[t0..t1], self.x_coeffs[t0..t1]) |m, coeff| {
                    if (m >= 0 and @as(u32, @intCast(m)) < self.n_red) {
                        self.b_red[@intCast(m)] += coeff * v;
                    }
                }
            }
        }
    }

    pub fn factorNumeric(self: *Session) !void {
        if (self.n_red == 0) return;
        if (!self.numeric_dirty) return;

        const K = self.K_red orelse return error.NotBuilt;
        const S = self.S orelse return error.NotBuilt;

        if (self.N) |old| {
            csparse.nfree(old);
            self.N = null;
        }
        self.N = csparse.chol(K, S) catch return error.CholeskyFailed;
        self.numeric_dirty = false;
    }

    pub fn solve(self: *Session) !void {
        if (!self.built) return error.NotBuilt;
        if (self.n_red == 0) {
            @memcpy(self.u_full, self.u_known);
            return;
        }

        try self.factorNumeric();

        const S = self.S orelse return error.NotBuilt;
        const N = self.N orelse return error.NotBuilt;
        const n: i32 = @intCast(self.n_red);
        const w = self.workspace;

        csparse.ipvec(S.pinv, self.b_red.ptr, w.ptr, n);
        try csparse.lsolve(N.L, w.ptr);
        try csparse.ltsolve(N.L, w.ptr);
        csparse.pvec(S.pinv, w.ptr, self.u_red.ptr, n);

        for (0..self.n_full) |ord| {
            const fi = self.free_index[ord];
            if (fi >= 0) {
                self.u_full[ord] = self.u_red[@intCast(fi)];
            } else {
                var acc = self.u_known[ord];
                const xr = self.x_lookup[ord];
                if (xr >= 0) {
                    const xr_u: usize = @intCast(xr);
                    const t0: usize = @intCast(self.x_offsets[xr_u]);
                    const t1: usize = @intCast(self.x_offsets[xr_u + 1]);
                    for (self.x_masters[t0..t1], self.x_coeffs[t0..t1]) |m, coeff| {
                        if (m >= 0 and @as(u32, @intCast(m)) < self.n_red) {
                            acc += coeff * self.u_red[@intCast(m)];
                        }
                    }
                }
                self.u_full[ord] = acc;
            }
        }
    }

    fn freeCSparse(self: *Session) void {
        if (self.N) |N| {
            csparse.nfree(N);
            self.N = null;
        }
        if (self.S) |S| {
            csparse.sfree(S);
            self.S = null;
        }
        if (self.K_red) |K| {
            csparse.spfree(K);
            self.K_red = null;
        }
    }

    fn contribLen(self: *const Session, ord: i32) usize {
        if (ord < 0) return 0;
        const o: usize = @intCast(ord);
        if (o >= self.n_full) return 0;
        if (self.free_index[o] >= 0) return 1;

        const xr = self.x_lookup[o];
        if (xr < 0) return 0;
        const xr_u: usize = @intCast(xr);
        return @intCast(self.x_offsets[xr_u + 1] - self.x_offsets[xr_u]);
    }

    fn writeContrib(self: *Session, start: usize, ord: i32) usize {
        if (ord < 0) return 0;
        const o: usize = @intCast(ord);
        if (o >= self.n_full) return 0;

        const fi = self.free_index[o];
        if (fi >= 0) {
            if (@as(u32, @intCast(fi)) < self.n_red) {
                self.contribs[start] = .{ .col = @intCast(fi), .weight = 1.0 };
                return 1;
            }
            return 0;
        }

        const xr = self.x_lookup[o];
        if (xr < 0) return 0;
        const xr_u: usize = @intCast(xr);
        const t0: usize = @intCast(self.x_offsets[xr_u]);
        const t1: usize = @intCast(self.x_offsets[xr_u + 1]);

        var written: usize = 0;
        for (self.x_masters[t0..t1], self.x_coeffs[t0..t1]) |m, c| {
            if (m >= 0 and @as(u32, @intCast(m)) < self.n_red) {
                self.contribs[start + written] = .{ .col = @intCast(m), .weight = c };
                written += 1;
            }
        }
        return written;
    }

    fn findSlot(K: *csparse.cs, ci: i32, ck: i32) ?u32 {
        if (ck < 0) return null;
        const col: usize = @intCast(ck);
        const start: usize = @intCast(K.p[col]);
        const end: usize = @intCast(K.p[col + 1]);

        for (K.i[start..end], start..) |row, p| {
            if (row == ci) return @intCast(p);
        }
        return null;
    }
};

// Session registry and wasm/TS exports

var sessions: [max_sessions]?*Session = @splat(null);

fn getSession(handle: i32) ?*Session {
    if (handle < 0 or handle >= max_sessions) return null;
    return sessions[@intCast(handle)];
}

fn exportPtr(handle: i32, comptime field: []const u8) usize {
    const s = getSession(handle) orelse return 0;
    const slice = @field(s, field);
    if (slice.len == 0) return 0;
    return @intFromPtr(slice.ptr);
}

export fn session_create() i32 {
    for (sessions, 0..) |slot, i| {
        if (slot == null) {
            const s = Session.init() catch return -1;
            sessions[i] = s;
            return @intCast(i);
        }
    }
    return -1;
}

export fn session_destroy(handle: i32) bool {
    const s = getSession(handle) orelse return false;
    s.deinit();
    sessions[@intCast(handle)] = null;
    return true;
}

export fn session_configure(handle: i32, n_red: u32, n_elem: u32, n_full: u32, n_x: u32, n_xc: u32) bool {
    const s = getSession(handle) orelse return false;
    s.configure(n_red, n_elem, n_full, n_x, n_xc) catch return false;
    return true;
}

export fn session_build(handle: i32) bool {
    const s = getSession(handle) orelse return false;
    s.build() catch return false;
    return true;
}

// 1 = ok, 0 = failed, -1 = topology changed (host must rebuild)
const UpdateElementsStatus = enum(i32) {
    ok = 1,
    failed = 0,
    topology_changed = -1,
};

export fn session_update_elements(handle: i32, count: u32) i32 {
    const s = getSession(handle) orelse return @backingInt(UpdateElementsStatus.failed);
    s.updateElements(count) catch |err| {
        if (err == error.TopologyChangedRebuildRequired) {
            return @backingInt(UpdateElementsStatus.topology_changed);
        }
        return @backingInt(UpdateElementsStatus.failed);
    };
    return @backingInt(UpdateElementsStatus.ok);
}

export fn session_set_rhs(handle: i32) bool {
    const s = getSession(handle) orelse return false;
    s.setRhs() catch return false;
    return true;
}

export fn session_factor_numeric(handle: i32) bool {
    const s = getSession(handle) orelse return false;
    s.factorNumeric() catch return false;
    return true;
}

export fn session_solve(handle: i32) bool {
    const s = getSession(handle) orelse return false;
    s.solve() catch return false;
    return true;
}

// zero-copy accessors
export fn session_dofs_ptr(h: i32) usize {
    return exportPtr(h, "dofs");
}
export fn session_ke_packed_ptr(h: i32) usize {
    return exportPtr(h, "ke_packed");
}
export fn session_x_dofs_ptr(h: i32) usize {
    return exportPtr(h, "x_dofs");
}
export fn session_x_offsets_ptr(h: i32) usize {
    return exportPtr(h, "x_offsets");
}
export fn session_x_masters_ptr(h: i32) usize {
    return exportPtr(h, "x_masters");
}
export fn session_x_coeffs_ptr(h: i32) usize {
    return exportPtr(h, "x_coeffs");
}
export fn session_free_index_ptr(h: i32) usize {
    return exportPtr(h, "free_index");
}
export fn session_u_known_ptr(h: i32) usize {
    return exportPtr(h, "u_known");
}
export fn session_b_red_ptr(h: i32) usize {
    return exportPtr(h, "b_red");
}
export fn session_u_red_ptr(h: i32) usize {
    return exportPtr(h, "u_red");
}
export fn session_u_full_ptr(h: i32) usize {
    return exportPtr(h, "u_full");
}
export fn session_f_full_ptr(h: i32) usize {
    return exportPtr(h, "f_full");
}
export fn session_dirty_slots_ptr(h: i32) usize {
    return exportPtr(h, "dirty_slots");
}

// Tests

const testing = std.testing;

const K_BEAM = [36]f64{
    1,  0,   0,  -1, 0,   0,
    0,  12,  6,  0,  -12, 6,
    0,  6,   4,  0,  -6,  2,
    -1, 0,   0,  1,  0,   0,
    0,  -12, -6, 0,  12,  -6,
    0,  6,   2,  0,  -6,  4,
};

fn setupCantilever() !struct { handle: i32 } {
    const h = session_create();
    try testing.expect(h >= 0);

    try testing.expect(session_configure(h, 3, 1, 6, 3, 0));

    const dofs: [*]i32 = @ptrFromInt(session_dofs_ptr(h));
    const ke: [*]f64 = @ptrFromInt(session_ke_packed_ptr(h));
    const x_dofs: [*]i32 = @ptrFromInt(session_x_dofs_ptr(h));
    const x_offsets: [*]i32 = @ptrFromInt(session_x_offsets_ptr(h));
    const free_index: [*]i32 = @ptrFromInt(session_free_index_ptr(h));
    const u_known: [*]f64 = @ptrFromInt(session_u_known_ptr(h));

    for (0..6) |i| dofs[i] = @intCast(i);
    @memcpy(ke[0..36], &K_BEAM);

    x_dofs[0] = 0;
    x_dofs[1] = 1;
    x_dofs[2] = 2;
    x_offsets[0] = 0;
    x_offsets[1] = 0;
    x_offsets[2] = 0;
    x_offsets[3] = 0;

    free_index[0] = -1;
    free_index[1] = -1;
    free_index[2] = -1;
    free_index[3] = 0;
    free_index[4] = 1;
    free_index[5] = 2;
    for (0..6) |i| u_known[i] = 0.0;

    try testing.expect(session_build(h));
    return .{ .handle = h };
}

test "session: cantilever tip load" {
    const ctx = try setupCantilever();
    defer _ = session_destroy(ctx.handle);

    const f_full: [*]f64 = @ptrFromInt(session_f_full_ptr(ctx.handle));
    f_full[0] = 0.0;
    f_full[1] = 0.0;
    f_full[2] = 0.0;
    f_full[3] = 0.0;
    f_full[4] = 1.0;
    f_full[5] = 0.0;

    try testing.expect(session_set_rhs(ctx.handle));
    try testing.expect(session_solve(ctx.handle));

    const u_full: [*]const f64 = @ptrFromInt(session_u_full_ptr(ctx.handle));
    try testing.expectApproxEqAbs(1.0 / 3.0, u_full[4], 1e-9);
    try testing.expectApproxEqAbs(0.5, u_full[5], 1e-9);
}

test "session: dependent dof (rigid link) recovery" {
    const h = session_create();
    try testing.expect(h >= 0);
    defer _ = session_destroy(h);

    try testing.expect(session_configure(h, 3, 1, 9, 6, 3));

    const dofs: [*]i32 = @ptrFromInt(session_dofs_ptr(h));
    const ke: [*]f64 = @ptrFromInt(session_ke_packed_ptr(h));
    const x_dofs: [*]i32 = @ptrFromInt(session_x_dofs_ptr(h));
    const x_offsets: [*]i32 = @ptrFromInt(session_x_offsets_ptr(h));
    const x_masters: [*]i32 = @ptrFromInt(session_x_masters_ptr(h));
    const x_coeffs: [*]f64 = @ptrFromInt(session_x_coeffs_ptr(h));
    const free_index: [*]i32 = @ptrFromInt(session_free_index_ptr(h));
    const u_known: [*]f64 = @ptrFromInt(session_u_known_ptr(h));

    for (0..6) |i| dofs[i] = @intCast(i);
    @memcpy(ke[0..36], &K_BEAM);

    x_dofs[0] = 6;
    x_dofs[1] = 7;
    x_dofs[2] = 8;
    x_dofs[3] = 0;
    x_dofs[4] = 1;
    x_dofs[5] = 2;
    x_offsets[0] = 0;
    x_offsets[1] = 1;
    x_offsets[2] = 2;
    x_offsets[3] = 3;
    x_offsets[4] = 3;
    x_offsets[5] = 3;
    x_offsets[6] = 3;
    x_masters[0] = 0;
    x_masters[1] = 1;
    x_masters[2] = 2;
    x_coeffs[0] = 1.0;
    x_coeffs[1] = 1.0;
    x_coeffs[2] = 1.0;

    for (0..3) |i| free_index[i] = -1;
    free_index[3] = 0;
    free_index[4] = 1;
    free_index[5] = 2;
    for (0..3) |i| free_index[6 + i] = -1;
    for (0..9) |i| u_known[i] = 0.0;

    try testing.expect(session_build(h));

    const f = [_]f64{ 0, 0, 0, 0, 1.0, 0, 0, 0, 0 };
    const f_full: [*]f64 = @ptrFromInt(session_f_full_ptr(h));
    @memcpy(f_full[0..9], &f);

    try testing.expect(session_set_rhs(h));
    try testing.expect(session_solve(h));

    const u_full: [*]const f64 = @ptrFromInt(session_u_full_ptr(h));
    try testing.expectApproxEqAbs(u_full[3], u_full[6], 1e-12);
    try testing.expectApproxEqAbs(u_full[4], u_full[7], 1e-12);
    try testing.expectApproxEqAbs(u_full[5], u_full[8], 1e-12);
    try testing.expectApproxEqAbs(1.0 / 3.0, u_full[4], 1e-9);
}

test "session: update elements (value change reuses structure)" {
    const ctx = try setupCantilever();
    defer _ = session_destroy(ctx.handle);

    const f = [_]f64{ 0, 0, 0, 0, 1.0, 0 };
    const f_full: [*]f64 = @ptrFromInt(session_f_full_ptr(ctx.handle));
    @memcpy(f_full[0..6], &f);
    try testing.expect(session_set_rhs(ctx.handle));
    try testing.expect(session_solve(ctx.handle));

    var u_full: [*]const f64 = @ptrFromInt(session_u_full_ptr(ctx.handle));
    try testing.expectApproxEqAbs(1.0 / 3.0, u_full[4], 1e-9);

    // Double element stiffness: uB_y -> 1/6
    const ke: [*]f64 = @ptrFromInt(session_ke_packed_ptr(ctx.handle));
    for (0..36) |i| ke[i] = K_BEAM[i] * 2.0;

    const slots: [*]i32 = @ptrFromInt(session_dirty_slots_ptr(ctx.handle));
    slots[0] = 0;
    try testing.expectEqual(@as(i32, 1), session_update_elements(ctx.handle, 1));
    try testing.expect(session_set_rhs(ctx.handle));
    try testing.expect(session_solve(ctx.handle));

    u_full = @ptrFromInt(session_u_full_ptr(ctx.handle));
    try testing.expectApproxEqAbs(1.0 / 6.0, u_full[4], 1e-9);
}

test "session: updateElements rejects a structural-zero-to-nonzero transition" {
    const ctx = try setupCantilever();
    defer _ = session_destroy(ctx.handle);

    // Ke[0][1] is a structural zero in K_BEAM and has no scatter op.
    const ke: [*]f64 = @ptrFromInt(session_ke_packed_ptr(ctx.handle));
    ke[0 * 6 + 1] = 5.0;

    const slots: [*]i32 = @ptrFromInt(session_dirty_slots_ptr(ctx.handle));
    slots[0] = 0;

    const s = getSession(ctx.handle).?;
    try testing.expectError(error.TopologyChangedRebuildRequired, s.updateElements(1));
}

test "session: singular model fails solve" {
    const h = session_create();
    try testing.expect(h >= 0);
    defer _ = session_destroy(h);

    try testing.expect(session_configure(h, 3, 0, 3, 0, 0));
    const free_index: [*]i32 = @ptrFromInt(session_free_index_ptr(h));
    const u_known: [*]f64 = @ptrFromInt(session_u_known_ptr(h));
    free_index[0] = 0;
    free_index[1] = 1;
    free_index[2] = 2;
    for (0..3) |i| u_known[i] = 0.0;

    try testing.expect(!session_build(h));
}
