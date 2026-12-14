// Třídy lodí pro týmové módy (Přestřelka …): role = režim lodi, volí se při spawnu.
// Jediný zdroj trupu a rychlostí rolí; místnost z něj bere trup (src/net/room-core.ts).
// Mimo týmový zápas platí původní hodnoty (trup 100, 6DoF 40, boost všude kromě ponorky).

import { C } from './constants';
import type { ShipMode } from './flight';

export interface ShipClass {
  /** trup (životy) */
  hull: number;
  /** cestovní rychlost vpřed (m/s) */
  speed: number;
  /** smí boostovat */
  boost: boolean;
  /** cestovní rychlost s vlajkou (nosič nikdy neboostuje) */
  carry: number;
}

export const CLASSES: Record<ShipMode, ShipClass> = {
  sub: { hull: 160, speed: C.SUB_SPEED, boost: false, carry: 15 },     // stavitel
  space: { hull: 100, speed: 30, boost: false, carry: 22 },            // ženista (úkrok a vis z flight.SPACE)
  fighter: { hull: 70, speed: C.SPEED_MAX, boost: true, carry: C.SPEED_MAX },   // běžec (15–40, boost 60)
};

/** trup mimo týmový zápas */
export const BASE_HULL = 100;
