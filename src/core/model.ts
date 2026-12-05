import { Node } from "./entities/node";
import { Element } from "./entities/element";
import { Material } from "./entities/material";
import { Crossection } from "./entities/crossection";
import { ElementsMap } from "./entities/element";
import { LoadCase } from "./entities/loadCase";
import { createLoad, loadToData } from "./entities/loadData";
import type { Load } from "./entities/load";
import type { BCData } from "./entities/boundaryCondition";
import {
  MODEL_SNAPSHOT_FORMAT,
  MODEL_SNAPSHOT_VERSION,
  type ModelSnapshot,
} from "./modelSnapshot";

export class Model {
  public readonly nodes: Map<string, Node> = new Map();
  public readonly elements: ElementsMap = new ElementsMap(this);
  public readonly materials: Map<string, Material> = new Map();
  public readonly crossections: Map<string, Crossection> = new Map();

  public readonly boundaryConditions: Map<string, BCData> = new Map();

  public readonly loadCases: Map<string, LoadCase> = new Map();
  public readonly loads: Map<string, Load> = new Map();

  public dirty = false;

  public setNodes(nodes: Map<string, Node>): void {
    this.nodes.clear();
    for (const [id, node] of nodes) {
      this.nodes.set(id, node);
    }
  }

  public setElements(elements: Map<string, Element>): void {
    this.elements.clear();
    for (const [id, element] of elements) {
      this.elements.set(id, element);
    }
  }

  public cleanDirty(): void {
    for (const node of this.nodes.values()) node.cleanDirty();
    for (const element of this.elements.values()) element.cleanDirty();
    for (const material of this.materials.values()) material.cleanDirty();
    for (const crossection of this.crossections.values())
      crossection.cleanDirty();
    for (const loadCase of this.loadCases.values()) loadCase.cleanDirty();
    for (const load of this.loads.values()) load.cleanDirty();
    this.dirty = false;
  }

  /** Serializable object of the model's domain data. */
  public toSnapshot(): ModelSnapshot {
    return structuredClone<ModelSnapshot>({
      format: MODEL_SNAPSHOT_FORMAT,
      version: MODEL_SNAPSHOT_VERSION,
      nodes: [...this.nodes.values()].map((node) => node.toData()),
      materials: [...this.materials.values()].map((material) =>
        material.toData()
      ),
      crossections: [...this.crossections.values()].map((section) =>
        section.toData()
      ),
      loadCases: [...this.loadCases.values()].map((loadCase) =>
        loadCase.toData()
      ),
      elements: [...this.elements.values()].map((element) => element.toData()),
      loads: [...this.loads.values()].map((load) => loadToData(load)),
      boundaryConditions: [...this.boundaryConditions.values()],
    });
  }

  /** Replaces contents from a snapshot */
  public restore(value: unknown): void {
    const snapshot = structuredClone(value) as ModelSnapshot;

    if (
      !snapshot ||
      snapshot.format !== MODEL_SNAPSHOT_FORMAT ||
      snapshot.version !== MODEL_SNAPSHOT_VERSION
    ) {
      throw new Error(
        `Unsupported model snapshot (expected ${MODEL_SNAPSHOT_FORMAT} v${MODEL_SNAPSHOT_VERSION})`
      );
    }

    const backup = this.toSnapshot();
    try {
      this.#rebuild(snapshot);
    } catch (error) {
      this.#rebuild(backup);
      throw error;
    }
    this.dirty = false;
  }

  /** Creates a new model from a snapshot value. */
  public static fromSnapshot(value: unknown): Model {
    const model = new Model();
    model.restore(value);
    return model;
  }

  #rebuild(snapshot: ModelSnapshot): void {
    this.loads.clear();
    this.boundaryConditions.clear();
    this.elements.clear();
    this.loadCases.clear();
    this.crossections.clear();
    this.materials.clear();
    this.nodes.clear();

    for (const data of snapshot.nodes)
      this.nodes.set(data.id, new Node(this, data));
    for (const data of snapshot.materials)
      this.materials.set(data.id, new Material(this, data));
    for (const data of snapshot.crossections)
      this.crossections.set(data.id, new Crossection(this, data));
    for (const data of snapshot.loadCases)
      this.loadCases.set(data.id, new LoadCase(this, data));
    for (const data of snapshot.elements)
      this.elements.set(data.id, new Element(this, data));
    for (const data of snapshot.loads)
      this.loads.set(data.id, createLoad(this, data));
    for (const data of snapshot.boundaryConditions)
      this.boundaryConditions.set(data.nodeId, data);
  }
}
