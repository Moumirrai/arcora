import { loadWasm } from "./loader.ts";

const wasm = await loadWasm();

const exports = wasm.instance.exports as {
  memory: WebAssembly.Memory;

  session_create: () => number;
  session_destroy: (handle: number) => boolean;
  session_configure: (
    handle: number,
    n_red: number,
    n_elem: number,
    n_full: number,
    n_x: number,
    n_xc: number
  ) => boolean;
  session_build: (handle: number) => boolean;
  /** 1 = ok, 0 = failed, -1 = topology changed (host must rebuildPattern). */
  session_update_elements: (handle: number, count: number) => number;
  session_set_rhs: (handle: number) => boolean;
  session_factor_numeric: (handle: number) => boolean;
  session_solve: (handle: number) => boolean;
  session_dofs_ptr: (handle: number) => number;
  session_ke_packed_ptr: (handle: number) => number;
  session_x_dofs_ptr: (handle: number) => number;
  session_x_offsets_ptr: (handle: number) => number;
  session_x_masters_ptr: (handle: number) => number;
  session_x_coeffs_ptr: (handle: number) => number;
  session_free_index_ptr: (handle: number) => number;
  session_u_known_ptr: (handle: number) => number;
  session_b_red_ptr: (handle: number) => number;
  session_u_red_ptr: (handle: number) => number;
  session_u_full_ptr: (handle: number) => number;
  session_f_full_ptr: (handle: number) => number;
  session_dirty_slots_ptr: (handle: number) => number;
};

export const memory = exports.memory;

export const sessionCreate = exports.session_create;
export const sessionDestroy = exports.session_destroy;
export const sessionConfigure = exports.session_configure;
export const sessionBuild = exports.session_build;
export const sessionUpdateElements = exports.session_update_elements;
export const sessionSetRhs = exports.session_set_rhs;
export const sessionFactorNumeric = exports.session_factor_numeric;
export const sessionSolve = exports.session_solve;
export const sessionDofsPtr = exports.session_dofs_ptr;
export const sessionKePackedPtr = exports.session_ke_packed_ptr;
export const sessionXDofsPtr = exports.session_x_dofs_ptr;
export const sessionXOffsetsPtr = exports.session_x_offsets_ptr;
export const sessionXMastersPtr = exports.session_x_masters_ptr;
export const sessionXCoeffsPtr = exports.session_x_coeffs_ptr;
export const sessionFreeIndexPtr = exports.session_free_index_ptr;
export const sessionUKnownPtr = exports.session_u_known_ptr;
export const sessionBRedPtr = exports.session_b_red_ptr;
export const sessionURedPtr = exports.session_u_red_ptr;
export const sessionUFullPtr = exports.session_u_full_ptr;
export const sessionFFullPtr = exports.session_f_full_ptr;
export const sessionDirtySlotsPtr = exports.session_dirty_slots_ptr;
