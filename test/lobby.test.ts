import { describe, expect, it } from 'vitest';
import { LobbyCore } from '../src/net/lobby-core';
import { NET, PROTO, parseRoomCode } from '../src/net/protocol';
import { RoomCore } from '../src/net/room-core';
import { Rng } from '../src/gen/features';

const lobby = (): { l: LobbyCore; at: (ms: number) => void } => {
  let now = 1000;
  const r = new Rng(3);
  return { l: new LobbyCore(() => now, () => r.next()), at: (ms) => { now = ms; } };
};

describe('lobby (M3)', () => {
  it('dva cizí lidé, kteří kliknou „Hrát spolu“ zároveň, skončí v jedné místnosti', () => {
    const { l } = lobby();
    const a = l.quick();
    expect(parseRoomCode(a)).toBe(a);
    expect(l.quick()).toBe(a);
    // dokud nedorazí, nepočítají se jako online
    expect(l.info()).toEqual({ proto: PROTO, online: 0, games: [] });
    l.report(a, 2, true);
    expect(l.info().games).toEqual([{ code: a, players: 2 }]);
  });

  it('vybere nejplnější veřejnou hru s volným místem; soukromé a plné ne', () => {
    const { l } = lobby();
    l.report('AAAAA', 2, true);
    l.report('BBBBB', 5, true);
    l.report('CCCCC', 7, false);           // soukromá (pozvánka odkazem)
    l.report('DDDDD', NET.MAX_PLAYERS, true); // plná
    expect(l.quick()).toBe('BBBBB');
    expect(l.quick()).toBe('BBBBB');
    expect(l.quick()).toBe('BBBBB');       // 5 + 3 čekající = plno
    expect(l.quick()).toBe('AAAAA');
    const info = l.info();
    expect(info.online).toBe(2 + 5 + 7 + 8);
    expect(info.games.map((g) => g.code)).toEqual(['BBBBB', 'AAAAA']);
  });

  it('mlčící místnost zmizí, rezervace vyprší, prázdná místnost hned', () => {
    const { l, at } = lobby();
    l.report('AAAAA', 3, true);
    const b = l.quick();
    expect(b).toBe('AAAAA');
    l.report('BBBBB', 1, true);
    l.report('BBBBB', 0, true);
    expect(l.info().games.map((g) => g.code)).toEqual(['AAAAA']);
    at(1000 + NET.LOBBY_TTL_MS + 1);
    expect(l.info().online).toBe(0);
    // nová rezervace bez hráčů vyprší po LOBBY_HOLD_MS a kód se uvolní
    const c = l.quick();
    at(1000 + NET.LOBBY_TTL_MS + NET.LOBBY_HOLD_MS + 2);
    expect(l.quick()).not.toBe(c);
  });

  it('místnost je veřejná, jen když první hráč přišel přes „Hrát spolu“', () => {
    const room = (): RoomCore => new RoomCore({ send: () => {}, close: () => {} }, () => 0);
    const hello = (pub?: boolean): string => JSON.stringify({ t: 'hello', proto: PROTO, name: 'A', seed: 1, ...(pub ? { pub } : {}) });
    const r1 = room();
    r1.message(r1.open(), hello(true));
    r1.message(r1.open(), hello());       // kamarád přes odkaz ji nezneveřejní
    expect(r1.pub).toBe(true);
    const r2 = room();
    r2.message(r2.open(), hello());
    r2.message(r2.open(), hello(true));
    expect(r2.pub).toBe(false);
    // přežije hibernaci objektu (přes attachment spojení)
    const r3 = room();
    r3.restore([r1.attachment(1)!]);
    expect(r3.pub).toBe(true);
  });
});
