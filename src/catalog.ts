import type { DeviceKind, OpeningKind, RoomType } from './types';

export type Mount = 'wall' | 'ceiling' | 'floor' | 'exterior';

export interface DeviceSpec {
  kind: DeviceKind;
  name: string;
  layer: 'electrical' | 'hvac';
  mount: Mount;
  /** Default height above finished floor (in) for wall devices. */
  height: number;
  /** Default load in VA. */
  watts: number;
  isLight?: boolean;
  isReceptacle?: boolean;
  isSwitch?: boolean;
}

export const DEVICES: Record<DeviceKind, DeviceSpec> = {
  outlet: { kind: 'outlet', name: 'Duplex receptacle', layer: 'electrical', mount: 'wall', height: 16, watts: 180, isReceptacle: true },
  'outlet-gfci': { kind: 'outlet-gfci', name: 'GFCI receptacle', layer: 'electrical', mount: 'wall', height: 42, watts: 180, isReceptacle: true },
  'outlet-240': { kind: 'outlet-240', name: '240V receptacle', layer: 'electrical', mount: 'wall', height: 18, watts: 5000, isReceptacle: true },
  switch: { kind: 'switch', name: 'Single-pole switch', layer: 'electrical', mount: 'wall', height: 48, watts: 0, isSwitch: true },
  'switch-3way': { kind: 'switch-3way', name: '3-way switch', layer: 'electrical', mount: 'wall', height: 48, watts: 0, isSwitch: true },
  'light-ceiling': { kind: 'light-ceiling', name: 'Ceiling light', layer: 'electrical', mount: 'ceiling', height: 0, watts: 60, isLight: true },
  'light-recessed': { kind: 'light-recessed', name: 'Recessed light', layer: 'electrical', mount: 'ceiling', height: 0, watts: 15, isLight: true },
  'light-wall': { kind: 'light-wall', name: 'Wall sconce', layer: 'electrical', mount: 'wall', height: 72, watts: 40, isLight: true },
  fan: { kind: 'fan', name: 'Ceiling fan / light', layer: 'electrical', mount: 'ceiling', height: 0, watts: 100, isLight: true },
  'exhaust-fan': { kind: 'exhaust-fan', name: 'Exhaust fan', layer: 'electrical', mount: 'ceiling', height: 0, watts: 50, isLight: true },
  smoke: { kind: 'smoke', name: 'Smoke / CO detector', layer: 'electrical', mount: 'ceiling', height: 0, watts: 5 },
  panel: { kind: 'panel', name: 'Electrical panel', layer: 'electrical', mount: 'wall', height: 60, watts: 0 },
  condenser: { kind: 'condenser', name: 'Condenser (outdoor unit)', layer: 'hvac', mount: 'exterior', height: 0, watts: 3600 },
  'air-handler': { kind: 'air-handler', name: 'Air handler / furnace', layer: 'hvac', mount: 'floor', height: 0, watts: 1200 },
  supply: { kind: 'supply', name: 'Supply register', layer: 'hvac', mount: 'ceiling', height: 0, watts: 0 },
  return: { kind: 'return', name: 'Return grille', layer: 'hvac', mount: 'wall', height: 12, watts: 0 },
  thermostat: { kind: 'thermostat', name: 'Thermostat', layer: 'hvac', mount: 'wall', height: 60, watts: 0 },
};

export interface OpeningSpec {
  kind: OpeningKind;
  name: string;
  width: number;
  height: number;
  sill: number;
}

export const OPENINGS: Record<OpeningKind, OpeningSpec> = {
  door: { kind: 'door', name: 'Door', width: 32, height: 80, sill: 0 },
  'double-door': { kind: 'double-door', name: 'Double door', width: 60, height: 80, sill: 0 },
  'sliding-door': { kind: 'sliding-door', name: 'Sliding door', width: 72, height: 80, sill: 0 },
  'garage-door': { kind: 'garage-door', name: 'Garage door', width: 192, height: 84, sill: 0 },
  window: { kind: 'window', name: 'Window', width: 36, height: 48, sill: 36 },
  opening: { kind: 'opening', name: 'Cased opening', width: 48, height: 84, sill: 0 },
};

export interface RoomSpec {
  name: string;
  color: string;
  habitable: boolean;
  /** HVAC internal gain allowance, BTU/h. */
  gain: number;
}

export const ROOM_TYPES: Record<RoomType, RoomSpec> = {
  living: { name: 'Living Room', color: '#f3e6c8', habitable: true, gain: 1200 },
  family: { name: 'Family Room', color: '#f3e6c8', habitable: true, gain: 1200 },
  kitchen: { name: 'Kitchen', color: '#f6d9c2', habitable: true, gain: 1800 },
  dining: { name: 'Dining', color: '#efe0cf', habitable: true, gain: 600 },
  bedroom: { name: 'Bedroom', color: '#dbe6f2', habitable: true, gain: 600 },
  bathroom: { name: 'Bathroom', color: '#d4ece9', habitable: false, gain: 200 },
  closet: { name: 'Closet', color: '#e7e3ee', habitable: false, gain: 0 },
  hallway: { name: 'Hall', color: '#ece9e2', habitable: false, gain: 0 },
  laundry: { name: 'Laundry', color: '#dcebd8', habitable: false, gain: 600 },
  utility: { name: 'Mechanical', color: '#e1e1e1', habitable: false, gain: 0 },
  garage: { name: 'Garage', color: '#e4e2dc', habitable: false, gain: 0 },
  office: { name: 'Office', color: '#e3e9d6', habitable: true, gain: 800 },
  stairs: { name: 'Stairs', color: '#e9dfd3', habitable: false, gain: 0 },
  porch: { name: 'Porch', color: '#eef0e6', habitable: false, gain: 0 },
  other: { name: 'Room', color: '#eeeeee', habitable: true, gain: 300 },
};

/** Room types that get conditioned air. */
export const CONDITIONED: RoomType[] = [
  'living',
  'family',
  'kitchen',
  'dining',
  'bedroom',
  'bathroom',
  'hallway',
  'laundry',
  'office',
  'other',
];

/** Room types where every 120V receptacle must be GFCI protected (NEC 210.8). */
export const GFCI_ROOMS: RoomType[] = ['kitchen', 'bathroom', 'laundry', 'garage', 'porch', 'utility'];

export const CIRCUIT_COLORS = [
  '#e6194b',
  '#3cb44b',
  '#4363d8',
  '#f58231',
  '#911eb4',
  '#42d4f4',
  '#f032e6',
  '#9a6324',
  '#469990',
  '#800000',
  '#808000',
  '#000075',
  '#bfef45',
  '#dcbeff',
];
