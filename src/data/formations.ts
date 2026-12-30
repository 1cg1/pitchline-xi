import type { FormationId, Vec2 } from '../types/game';

/**
 * Normalized formation coordinates:
 * fx ∈ [-1, 1]: -1 = own goal line, 0 = halfway line, +1 = opponent goal line
 * fz ∈ [-1, 1]: -1 = left touchline (from team POV), +1 = right touchline
 *
 * Slot indices match the 11-player roster:
 * 0: GK, 1: RB, 2: LB, 3: CB, 4: CB, 5: CDM, 6: RW, 7: CM, 8: ST, 9: CAM, 10: LW
 */
export interface FormationShape {
  id: FormationId;
  label: string;
  attacking: Array<{ fx: number; fz: number }>;
  defending: Array<{ fx: number; fz: number }>;
  kickoff: Array<{ fx: number; fz: number }>;
}

export const FORMATIONS: Record<FormationId, FormationShape> = {
  '4-3-3': {
    id: '4-3-3',
    label: '4-3-3',
    attacking: [
      { fx: -0.94, fz: 0.0 },
      { fx: -0.34, fz: 0.72 },
      { fx: -0.34, fz: -0.72 },
      { fx: -0.44, fz: 0.25 },
      { fx: -0.44, fz: -0.25 },
      { fx: -0.06, fz: 0.0 },
      { fx: 0.56, fz: 0.68 },
      { fx: 0.14, fz: 0.34 },
      { fx: 0.68, fz: 0.0 },
      { fx: 0.22, fz: -0.34 },
      { fx: 0.56, fz: -0.68 },
    ],
    defending: [
      { fx: -0.95, fz: 0.0 },
      { fx: -0.58, fz: 0.58 },
      { fx: -0.58, fz: -0.58 },
      { fx: -0.63, fz: 0.2 },
      { fx: -0.63, fz: -0.2 },
      { fx: -0.32, fz: 0.0 },
      { fx: 0.08, fz: 0.58 },
      { fx: -0.24, fz: 0.32 },
      { fx: 0.22, fz: 0.0 },
      { fx: -0.24, fz: -0.32 },
      { fx: 0.08, fz: -0.58 },
    ],
    kickoff: [
      { fx: -0.93, fz: 0.0 },
      { fx: -0.46, fz: 0.62 },
      { fx: -0.46, fz: -0.62 },
      { fx: -0.52, fz: 0.22 },
      { fx: -0.52, fz: -0.22 },
      { fx: -0.25, fz: 0.0 },
      { fx: -0.06, fz: 0.62 },
      { fx: -0.18, fz: 0.32 },
      { fx: -0.02, fz: 0.0 },
      { fx: -0.18, fz: -0.32 },
      { fx: -0.06, fz: -0.62 },
    ],
  },
  '4-4-2': {
    id: '4-4-2',
    label: '4-4-2',
    attacking: [
      { fx: -0.94, fz: 0.0 },
      { fx: -0.38, fz: 0.72 },
      { fx: -0.38, fz: -0.72 },
      { fx: -0.48, fz: 0.24 },
      { fx: -0.48, fz: -0.24 },
      { fx: -0.02, fz: -0.22 },
      { fx: 0.32, fz: 0.74 },
      { fx: 0.06, fz: 0.22 },
      { fx: 0.66, fz: 0.2 },
      { fx: 0.62, fz: -0.2 },
      { fx: 0.32, fz: -0.74 },
    ],
    defending: [
      { fx: -0.95, fz: 0.0 },
      { fx: -0.60, fz: 0.56 },
      { fx: -0.60, fz: -0.56 },
      { fx: -0.64, fz: 0.19 },
      { fx: -0.64, fz: -0.19 },
      { fx: -0.30, fz: -0.18 },
      { fx: -0.24, fz: 0.56 },
      { fx: -0.30, fz: 0.18 },
      { fx: 0.14, fz: 0.18 },
      { fx: 0.14, fz: -0.18 },
      { fx: -0.24, fz: -0.56 },
    ],
    kickoff: [
      { fx: -0.93, fz: 0.0 },
      { fx: -0.48, fz: 0.60 },
      { fx: -0.48, fz: -0.60 },
      { fx: -0.54, fz: 0.22 },
      { fx: -0.54, fz: -0.22 },
      { fx: -0.22, fz: -0.18 },
      { fx: -0.12, fz: 0.62 },
      { fx: -0.22, fz: 0.18 },
      { fx: -0.02, fz: 0.04 },
      { fx: -0.08, fz: -0.24 },
      { fx: -0.12, fz: -0.62 },
    ],
  },
  '3-5-2': {
    id: '3-5-2',
    label: '3-5-2',
    attacking: [
      { fx: -0.94, fz: 0.0 },
      { fx: -0.44, fz: 0.36 },
      { fx: -0.44, fz: -0.36 },
      { fx: -0.50, fz: 0.0 },
      { fx: 0.26, fz: -0.78 },
      { fx: -0.08, fz: 0.0 },
      { fx: 0.26, fz: 0.78 },
      { fx: 0.18, fz: 0.34 },
      { fx: 0.68, fz: 0.22 },
      { fx: 0.20, fz: -0.34 },
      { fx: 0.66, fz: -0.22 },
    ],
    defending: [
      { fx: -0.95, fz: 0.0 },
      { fx: -0.62, fz: 0.34 },
      { fx: -0.62, fz: -0.34 },
      { fx: -0.65, fz: 0.0 },
      { fx: -0.42, fz: -0.64 },
      { fx: -0.36, fz: 0.0 },
      { fx: -0.42, fz: 0.64 },
      { fx: -0.26, fz: 0.30 },
      { fx: 0.16, fz: 0.18 },
      { fx: -0.26, fz: -0.30 },
      { fx: 0.16, fz: -0.18 },
    ],
    kickoff: [
      { fx: -0.93, fz: 0.0 },
      { fx: -0.50, fz: 0.34 },
      { fx: -0.50, fz: -0.34 },
      { fx: -0.55, fz: 0.0 },
      { fx: -0.20, fz: -0.66 },
      { fx: -0.28, fz: 0.0 },
      { fx: -0.20, fz: 0.66 },
      { fx: -0.16, fz: 0.30 },
      { fx: -0.02, fz: 0.05 },
      { fx: -0.16, fz: -0.30 },
      { fx: -0.08, fz: -0.24 },
    ],
  },
  '4-2-3-1': {
    id: '4-2-3-1',
    label: '4-2-3-1',
    attacking: [
      { fx: -0.94, fz: 0.0 },
      { fx: -0.36, fz: 0.72 },
      { fx: -0.36, fz: -0.72 },
      { fx: -0.46, fz: 0.24 },
      { fx: -0.46, fz: -0.24 },
      { fx: -0.14, fz: -0.24 },
      { fx: 0.44, fz: 0.66 },
      { fx: -0.12, fz: 0.24 },
      { fx: 0.70, fz: 0.0 },
      { fx: 0.34, fz: 0.0 },
      { fx: 0.44, fz: -0.66 },
    ],
    defending: [
      { fx: -0.95, fz: 0.0 },
      { fx: -0.60, fz: 0.56 },
      { fx: -0.60, fz: -0.56 },
      { fx: -0.64, fz: 0.20 },
      { fx: -0.64, fz: -0.20 },
      { fx: -0.36, fz: -0.22 },
      { fx: -0.04, fz: 0.56 },
      { fx: -0.36, fz: 0.22 },
      { fx: 0.22, fz: 0.0 },
      { fx: -0.08, fz: 0.0 },
      { fx: -0.04, fz: -0.56 },
    ],
    kickoff: [
      { fx: -0.93, fz: 0.0 },
      { fx: -0.46, fz: 0.62 },
      { fx: -0.46, fz: -0.62 },
      { fx: -0.52, fz: 0.22 },
      { fx: -0.52, fz: -0.22 },
      { fx: -0.28, fz: -0.22 },
      { fx: -0.08, fz: 0.60 },
      { fx: -0.28, fz: 0.22 },
      { fx: -0.02, fz: 0.0 },
      { fx: -0.12, fz: 0.0 },
      { fx: -0.08, fz: -0.60 },
    ],
  },
};

export const FORMATION_IDS: FormationId[] = ['4-3-3', '4-4-2', '3-5-2', '4-2-3-1'];

/** Convert normalized formation coordinate to world pitch coordinate. */
export function normToWorld(
  fx: number,
  fz: number,
  attackDir: 1 | -1,
  halfLength: number,
  halfWidth: number,
): Vec2 {
  // When attacking +X (attackDir=1), team's own goal is at -halfLength and left touchline is -Z
  // When attacking -X (attackDir=-1), mirror both axes so player's left/right stay authentic
  return {
    x: fx * halfLength * attackDir,
    z: fz * halfWidth * attackDir,
  };
}
