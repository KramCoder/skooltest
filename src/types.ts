// Core data model. All lengths are in inches. The plan uses a y-down
// coordinate system (like the screen and SVG); DXF export flips y.

export interface Vec2 {
  x: number;
  y: number;
}

export type RoomType =
  | 'living'
  | 'family'
  | 'kitchen'
  | 'dining'
  | 'bedroom'
  | 'bathroom'
  | 'closet'
  | 'hallway'
  | 'laundry'
  | 'utility'
  | 'garage'
  | 'office'
  | 'stairs'
  | 'porch'
  | 'other';

export interface Room {
  id: string;
  name: string;
  type: RoomType;
  points: Vec2[];
}

/** A free-standing wall not derived from a room edge. */
export interface Wall {
  id: string;
  a: Vec2;
  b: Vec2;
  thickness: number;
}

export type OpeningKind = 'door' | 'double-door' | 'sliding-door' | 'garage-door' | 'window' | 'opening';

export interface Opening {
  id: string;
  kind: OpeningKind;
  /** Center point, snapped onto a wall line. */
  x: number;
  y: number;
  /** Direction of the wall line, radians. */
  angle: number;
  width: number;
  height: number;
  /** Height of the bottom of the opening above the floor. */
  sill: number;
  /** Door swing side (+1 / -1 relative to the wall normal). */
  swing: 1 | -1;
  /** Hinge end (+1 / -1 along the wall direction). */
  hinge: 1 | -1;
}

export type DeviceKind =
  // electrical
  | 'outlet'
  | 'outlet-gfci'
  | 'outlet-240'
  | 'switch'
  | 'switch-3way'
  | 'light-ceiling'
  | 'light-recessed'
  | 'light-wall'
  | 'fan'
  | 'exhaust-fan'
  | 'smoke'
  | 'panel'
  // mechanical
  | 'condenser'
  | 'air-handler'
  | 'supply'
  | 'return'
  | 'thermostat';

export interface Device {
  id: string;
  kind: DeviceKind;
  x: number;
  y: number;
  /** For wall devices: direction the device faces (into the room), radians. */
  angle: number;
  circuitId?: string;
  /** Switch -> controlled fixture ids. */
  controls?: string[];
  label?: string;
  /** Overrides the catalog load (VA). */
  watts?: number;
  /** Overrides the catalog mounting height (in). */
  mountHeight?: number;
  /** Supply/return airflow (CFM), set by HVAC sizing. */
  cfm?: number;
}

export type DuctKind = 'supply' | 'return';

export interface Duct {
  id: string;
  kind: DuctKind;
  points: Vec2[];
  diameter: number;
}

export interface Level {
  id: string;
  name: string;
  /** Finished floor elevation. */
  elevation: number;
  /** Floor-to-ceiling height. */
  wallHeight: number;
  rooms: Room[];
  walls: Wall[];
  openings: Opening[];
  devices: Device[];
  ducts: Duct[];
}

export interface Circuit {
  id: string;
  name: string;
  breaker: number;
  voltage: 120 | 240;
  protection: 'none' | 'afci' | 'gfci' | 'dual';
  color: string;
}

export interface ProjectInfo {
  name: string;
  address: string;
  client: string;
  designer: string;
  date: string;
  climateFactor: number; // BTU/sq ft baseline used by the HVAC estimate
}

export interface Settings {
  exteriorWall: number;
  interiorWall: number;
  gridSize: number;
  snap: number;
}

export interface Project {
  version: 1;
  info: ProjectInfo;
  settings: Settings;
  levels: Level[];
  circuits: Circuit[];
}

export type Layer = 'architecture' | 'electrical' | 'wiring' | 'hvac' | 'dimensions';

export type EntityType = 'room' | 'wall' | 'opening' | 'device' | 'duct';

export interface Selection {
  type: EntityType;
  id: string;
  /** For rooms/ducts: a selected vertex index. */
  vertex?: number;
}
