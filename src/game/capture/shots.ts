// Záběry pro obchody a sítě (plán 04 §2). Čas v sekundách od začátku záběru,
// předehra (warmup) běží bez snímků. Příkazy jsou řádky konzole bez lomítka.
import type { Shot } from './script';

const BIOMES = ['verdant', 'glacial', 'volcanic', 'atoll', 'mycelial', 'barren',
  'jungle', 'desert', 'crystal', 'ashen', 'savanna', 'swamp'] as const;

/** krátký průlet kolem ostrova daného biomu (přehlídka, střihy v rytmu) */
const biome = (b: string): Shot => ({
  name: `biome-${b}`,
  dur: 3,
  warmup: 1.5,
  keys: [
    { t: -1.5, cmd: ['mode fighter', `island ${b}`], hold: { thrust: 0.6 } },
    { t: 0, hold: { strafe: 0.35, yaw: 0.12 } },
  ],
});

export const SHOTS: Shot[] = [
  {
    name: 'test',
    dur: 4,
    warmup: 2,
    keys: [
      { t: -2, cmd: ['mode fighter', 'island volcanic'], hold: { thrust: 1 } },
      { t: 1, hold: { yaw: 0.3 } },
      { t: 3, hold: { yaw: 0 } },
    ],
  },
  // A: stíhačka podél útesu, za ostrov a dál (náklon horizontu)
  {
    name: 'fighter',
    dur: 8,
    warmup: 1,
    keys: [
      { t: -1, cmd: ['mode fighter', 'island verdant'], hold: { thrust: 1, to: [1.35, 0.6, -0.3] } },
      { t: 2.5, hold: { to: [0.9, 0.8, 1.5], boost: true } },
      { t: 5, hold: { to: [-1.0, 1.3, 2.8], boost: false } },
    ],
  },
  // B: 6DoF, výkrut o 360° a průlet pod ostrovem hlavou dolů
  {
    name: 'space',
    dur: 9,
    warmup: 1,
    keys: [
      { t: -1, cmd: ['mode space', 'island atoll'], hold: { thrust: 0.8, to: [0.3, -2.5, -0.4] } },
      { t: 1, hold: { roll: 1 } },
      { t: 4, hold: { roll: 0 } },
      { t: 4.5, hold: { to: [0, -2.5, 2.6] } },
    ],
  },
  // C: ponorka, světlomet, vrták do skály
  {
    name: 'drill',
    dur: 10,
    warmup: 3,
    keys: [
      { t: -3, cmd: ['mode sub', 'island volcanic'], tap: ['weapon'], hold: { thrust: 1, to: [0, 0.3, 0] } },
      { t: 1, hold: { fire: true } },
    ],
  },
  // E: monstra u ostrova
  {
    name: 'monsters',
    dur: 8,
    warmup: 3,
    keys: [
      { t: -3, cmd: ['mode fighter', 'island volcanic'], hold: { thrust: 0.4, to: [1.5, 1.3, 0] } },
      { t: -1, cmd: ['monster dragon_fire', 'monster dragon_electric'], hold: { chase: 'dragon', thrust: 0 } },
    ],
  },
  {
    name: 'whale',
    dur: 8,
    warmup: 3,
    keys: [
      { t: -3, cmd: ['mode fighter', 'island atoll'], hold: { thrust: 0.4, to: [-1.5, 1.3, 0] } },
      { t: -1, cmd: ['monster whale', 'monster jelly_glow', 'monster jelly'], hold: { chase: 'whale', thrust: 0.6 } },
    ],
  },
  // F: přestřelka s boty kolem ostrova
  {
    name: 'dogfight',
    dur: 10,
    warmup: 4,
    keys: [
      { t: -4, cmd: ['mode fighter', 'island desert', 'bot 3'], hold: { thrust: 0.8, to: [1.5, 1.5, 0] } },
      { t: -3, hold: { chase: 'bot', thrust: 1 } },
      { t: 0, hold: { fire: true } },
    ],
  },
  ...BIOMES.map(biome),
];
