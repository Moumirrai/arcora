import type { NodeData } from "./entities/node";
import type { ElementData } from "./entities/element";
import type { MaterialData } from "./entities/material";
import type { CrossectionData } from "./entities/crossection";
import type { LoadCaseData } from "./entities/loadCase";
import type { LoadData } from "./entities/loadData";
import type { BCData } from "./entities/boundaryCondition";

export const MODEL_SNAPSHOT_FORMAT = "arcora.model";
export const MODEL_SNAPSHOT_VERSION = 1;

export interface ModelSnapshot {
  format: typeof MODEL_SNAPSHOT_FORMAT;
  version: typeof MODEL_SNAPSHOT_VERSION;
  nodes: NodeData[];
  materials: MaterialData[];
  crossections: CrossectionData[];
  loadCases: LoadCaseData[];
  elements: ElementData[];
  loads: LoadData[];
  boundaryConditions: BCData[];
}
