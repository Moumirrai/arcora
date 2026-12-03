const std = @import("std");
const builtin = @import("builtin");

comptime {
    _ = @import("session_solver.zig");
}

// libc allocator polyfills for freestanding wasm

comptime {
    if (builtin.target.cpu.arch == .wasm32) {
        _ = @import("c_allocator.zig");
    }
}
