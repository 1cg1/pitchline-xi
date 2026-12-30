import type { ClubData, ClubRosterPlayer, KitColors, PlayerStats, Role } from '../types/game';

const SKIN_TONES = ['#f5cfa5', '#e4b287', '#d19868', '#a96e43', '#7f4d2d', '#58351f'];
const HAIR_COLORS = ['#1c1917', '#292524', '#44403c', '#5c3c24', '#854d0e', '#b45309', '#d6b472'];

function makeStats(
  role: Role,
  tierBoost: number,
  seed: number,
): PlayerStats {
  const jitter = (offset: number) => ((seed * 7 + offset * 13) % 7) - 3;
  const clamp = (v: number) => Math.max(58, Math.min(96, Math.round(v)));

  switch (role) {
    case 'GK':
      return {
        pace: clamp(64 + tierBoost + jitter(1)),
        passing: clamp(72 + tierBoost + jitter(2)),
        shooting: clamp(55 + jitter(3)),
        dribbling: clamp(62 + jitter(4)),
        defending: clamp(68 + tierBoost + jitter(5)),
        reflexes: clamp(83 + tierBoost + jitter(6)),
      };
    case 'CB':
      return {
        pace: clamp(72 + tierBoost + jitter(1)),
        passing: clamp(74 + tierBoost + jitter(2)),
        shooting: clamp(60 + tierBoost + jitter(3)),
        dribbling: clamp(68 + tierBoost + jitter(4)),
        defending: clamp(84 + tierBoost + jitter(5)),
        reflexes: 55,
      };
    case 'LB':
    case 'RB':
    case 'LWB':
    case 'RWB':
      return {
        pace: clamp(84 + tierBoost + jitter(1)),
        passing: clamp(78 + tierBoost + jitter(2)),
        shooting: clamp(66 + tierBoost + jitter(3)),
        dribbling: clamp(78 + tierBoost + jitter(4)),
        defending: clamp(78 + tierBoost + jitter(5)),
        reflexes: 52,
      };
    case 'CDM':
      return {
        pace: clamp(74 + tierBoost + jitter(1)),
        passing: clamp(83 + tierBoost + jitter(2)),
        shooting: clamp(72 + tierBoost + jitter(3)),
        dribbling: clamp(78 + tierBoost + jitter(4)),
        defending: clamp(82 + tierBoost + jitter(5)),
        reflexes: 52,
      };
    case 'CM':
    case 'CAM':
      return {
        pace: clamp(79 + tierBoost + jitter(1)),
        passing: clamp(86 + tierBoost + jitter(2)),
        shooting: clamp(78 + tierBoost + jitter(3)),
        dribbling: clamp(84 + tierBoost + jitter(4)),
        defending: clamp(72 + tierBoost + jitter(5)),
        reflexes: 50,
      };
    case 'LW':
    case 'RW':
    case 'LM':
    case 'RM':
      return {
        pace: clamp(87 + tierBoost + jitter(1)),
        passing: clamp(81 + tierBoost + jitter(2)),
        shooting: clamp(81 + tierBoost + jitter(3)),
        dribbling: clamp(86 + tierBoost + jitter(4)),
        defending: clamp(62 + tierBoost + jitter(5)),
        reflexes: 48,
      };
    case 'ST':
      return {
        pace: clamp(85 + tierBoost + jitter(1)),
        passing: clamp(77 + tierBoost + jitter(2)),
        shooting: clamp(88 + tierBoost + jitter(3)),
        dribbling: clamp(83 + tierBoost + jitter(4)),
        defending: clamp(58 + tierBoost + jitter(5)),
        reflexes: 48,
      };
  }
}

function buildRoster(
  entries: Array<[number, string, Role]>,
  tierBoost: number,
  clubSeed: number,
): ClubRosterPlayer[] {
  return entries.map(([number, name, role], idx) => ({
    number,
    name,
    role,
    skinTone: SKIN_TONES[(clubSeed * 3 + idx * 5) % SKIN_TONES.length],
    hairColor: HAIR_COLORS[(clubSeed * 2 + idx * 3) % HAIR_COLORS.length],
    stats: makeStats(role, tierBoost, clubSeed * 17 + idx),
  }));
}

export const CLUBS: ClubData[] = [
  {
    id: 'albion-azure',
    name: 'Albion Azure',
    shortCode: 'ALB',
    city: 'Portmouth',
    kits: {
      primary: '#0ea5e9',
      secondary: '#e0f2fe',
      shorts: '#0f172a',
      socks: '#0284c7',
      gkPrimary: '#facc15',
      gkSecondary: '#1e293b',
      numberColor: '#ffffff',
      pattern: 'solid',
    },
    awayKit: {
      primary: '#f8fafc',
      secondary: '#0ea5e9',
      shorts: '#0284c7',
      socks: '#f8fafc',
      gkPrimary: '#22c55e',
      gkSecondary: '#0f172a',
      numberColor: '#0f172a',
      pattern: 'sash',
    },
    roster: buildRoster(
      [
        [1, 'L. Harper', 'GK'],
        [2, 'T. Bennett', 'RB'],
        [3, 'M. Silva', 'LB'],
        [4, 'J. Kovac', 'CB'],
        [5, 'D. Okafor', 'CB'],
        [6, 'R. Morales', 'CDM'],
        [7, 'K. Lindqvist', 'RW'],
        [8, 'E. Bernard', 'CM'],
        [9, 'S. Vance', 'ST'],
        [10, 'N. Hayashi', 'CAM'],
        [11, 'A. Diallo', 'LW'],
      ],
      4,
      1,
    ),
  },
  {
    id: 'crimson-athletic',
    name: 'Crimson Athletic',
    shortCode: 'CRM',
    city: 'Redbridge',
    kits: {
      primary: '#dc2626',
      secondary: '#ffffff',
      shorts: '#f8fafc',
      socks: '#b91c1c',
      gkPrimary: '#10b981',
      gkSecondary: '#064e3b',
      numberColor: '#ffffff',
      pattern: 'stripes',
    },
    awayKit: {
      primary: '#111827',
      secondary: '#ef4444',
      shorts: '#111827',
      socks: '#ef4444',
      gkPrimary: '#fbbf24',
      gkSecondary: '#111827',
      numberColor: '#ffffff',
      pattern: 'sash',
    },
    roster: buildRoster(
      [
        [1, 'M. Novak', 'GK'],
        [2, 'H. Torres', 'RB'],
        [3, 'C. Gallagher', 'LB'],
        [4, 'P. Lindner', 'CB'],
        [5, 'O. Boateng', 'CB'],
        [6, 'G. Conti', 'CDM'],
        [7, 'F. Mendes', 'RW'],
        [8, 'I. Petrov', 'CM'],
        [9, 'B. Sterling', 'ST'],
        [10, 'L. Ruiz', 'CAM'],
        [11, 'Y. Tanaka', 'LW'],
      ],
      3,
      2,
    ),
  },
  {
    id: 'auric-city',
    name: 'Auric City',
    shortCode: 'AUR',
    city: 'Solis',
    kits: {
      primary: '#f59e0b',
      secondary: '#1e1b4b',
      shorts: '#1e1b4b',
      socks: '#f59e0b',
      gkPrimary: '#ec4899',
      gkSecondary: '#1e1b4b',
      numberColor: '#1e1b4b',
      pattern: 'hoops',
    },
    awayKit: {
      primary: '#1e1b4b',
      secondary: '#fbbf24',
      shorts: '#312e81',
      socks: '#1e1b4b',
      gkPrimary: '#38bdf8',
      gkSecondary: '#0f172a',
      numberColor: '#fbbf24',
      pattern: 'solid',
    },
    roster: buildRoster(
      [
        [1, 'R. Costa', 'GK'],
        [2, 'S. Moreau', 'RB'],
        [3, 'K. Mensah', 'LB'],
        [4, 'V. Orlov', 'CB'],
        [5, 'E. Santoro', 'CB'],
        [6, 'T. Brandt', 'CDM'],
        [7, 'J. Alcaraz', 'RW'],
        [8, 'P. Nkosi', 'CM'],
        [9, 'D. Ibrahim', 'ST'],
        [10, 'M. Vermeer', 'CAM'],
        [11, 'R. Fujimoto', 'LW'],
      ],
      4,
      3,
    ),
  },
  {
    id: 'emerald-rovers',
    name: 'Emerald Rovers',
    shortCode: 'EMR',
    city: 'Belfield',
    kits: {
      primary: '#059669',
      secondary: '#ecfdf5',
      shorts: '#f8fafc',
      socks: '#047857',
      gkPrimary: '#f97316',
      gkSecondary: '#1f2937',
      numberColor: '#ffffff',
      pattern: 'hoops',
    },
    awayKit: {
      primary: '#1f2937',
      secondary: '#34d399',
      shorts: '#111827',
      socks: '#34d399',
      gkPrimary: '#eab308',
      gkSecondary: '#1f2937',
      numberColor: '#ffffff',
      pattern: 'sash',
    },
    roster: buildRoster(
      [
        [1, 'C. Byrne', 'GK'],
        [2, 'N. Reid', 'RB'],
        [3, 'A. Doyle', 'LB'],
        [4, 'S. Lind', 'CB'],
        [5, 'K. Koulibaly', 'CB'],
        [6, 'J. McCarthy', 'CDM'],
        [7, 'T. Osei', 'RW'],
        [8, 'M. Pellegrini', 'CM'],
        [9, 'R. Keane', 'ST'],
        [10, 'D. Ortiz', 'CAM'],
        [11, 'L. Kamara', 'LW'],
      ],
      2,
      4,
    ),
  },
  {
    id: 'royal-violet',
    name: 'Royal Violet',
    shortCode: 'RVL',
    city: 'Valmont',
    kits: {
      primary: '#7c3aed',
      secondary: '#f5f3ff',
      shorts: '#f8fafc',
      socks: '#6d28d9',
      gkPrimary: '#06b6d4',
      gkSecondary: '#0f172a',
      numberColor: '#ffffff',
      pattern: 'halves',
    },
    awayKit: {
      primary: '#fef3c7',
      secondary: '#6d28d9',
      shorts: '#4c1d95',
      socks: '#fef3c7',
      gkPrimary: '#f43f5e',
      gkSecondary: '#0f172a',
      numberColor: '#4c1d95',
      pattern: 'solid',
    },
    roster: buildRoster(
      [
        [1, 'A. Dupont', 'GK'],
        [2, 'M. Pereira', 'RB'],
        [3, 'J. Alaba', 'LB'],
        [4, 'L. De Vries', 'CB'],
        [5, 'F. Bamba', 'CB'],
        [6, 'S. Ricci', 'CDM'],
        [7, 'E. Chukwu', 'RW'],
        [8, 'H. Sorensen', 'CM'],
        [9, 'C. Navarro', 'ST'],
        [10, 'T. Laurent', 'CAM'],
        [11, 'K. Park', 'LW'],
      ],
      3,
      5,
    ),
  },
  {
    id: 'obsidian-united',
    name: 'Obsidian United',
    shortCode: 'OBS',
    city: 'Ironhaven',
    kits: {
      primary: '#1e293b',
      secondary: '#e2e8f0',
      shorts: '#0f172a',
      socks: '#334155',
      gkPrimary: '#f43f5e',
      gkSecondary: '#0f172a',
      numberColor: '#f8fafc',
      pattern: 'stripes',
    },
    awayKit: {
      primary: '#e11d48',
      secondary: '#0f172a',
      shorts: '#0f172a',
      socks: '#e11d48',
      gkPrimary: '#facc15',
      gkSecondary: '#0f172a',
      numberColor: '#ffffff',
      pattern: 'halves',
    },
    roster: buildRoster(
      [
        [1, 'J. Richter', 'GK'],
        [2, 'K. Walker', 'RB'],
        [3, 'D. Grimaldo', 'LB'],
        [4, 'M. Skriniar', 'CB'],
        [5, 'A. Rudiger', 'CB'],
        [6, 'L. Tonali', 'CDM'],
        [7, 'S. Gnabry', 'RW'],
        [8, 'B. Fernandes', 'CM'],
        [9, 'E. Haaland', 'ST'],
        [10, 'M. Musiala', 'CAM'],
        [11, 'R. Leao', 'LW'],
      ],
      5,
      6,
    ),
  },
];

export function getClubById(id: string): ClubData {
  return CLUBS.find((c) => c.id === id) ?? CLUBS[0];
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  const n = parseInt(clean, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function colorDist(a: string, b: string): number {
  const [r1, g1, b1] = hexToRgb(a);
  const [r2, g2, b2] = hexToRgb(b);
  return Math.hypot(r1 - r2, g1 - g2, b1 - b2);
}

/** Pick away kit colors that won't clash with the home kit. */
export function getAwayKitColors(homeClub: ClubData, awayClub: ClubData): KitColors {
  if (homeClub.id === awayClub.id) {
    return awayClub.awayKit;
  }
  const clash = colorDist(homeClub.kits.primary, awayClub.kits.primary) < 115;
  return clash ? awayClub.awayKit : awayClub.kits;
}
