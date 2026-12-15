import { describe, expect, it } from 'vitest';
import { leaderTable } from '../src/game/hud/leaders';
import { ChatBridge, JOIN_COOLDOWN } from '../src/game/twitch';
import { Creatures } from '../src/sim/creatures';
import { vec3 } from '../src/sim/math';
import { PROTO } from '../src/net/protocol';
import { RoomCore } from '../src/net/room-core';
import { RoomClient } from '../src/net/room-client';

describe('obrazovka žebříčků (M7 část 3)', () => {
  it('denní výzva: pořadí, jméno, čas, pokusy', () => {
    const t = leaderTable('daily', [{ nick: 'A', time: 83.25, tries: 3 }, { nick: 'B', time: 90, tries: 1 }]);
    expect(t).toHaveLength(3);
    expect(t[1]).toEqual(['1', 'A', '1:23.3', '3']);
    expect(t[2][0]).toBe('2');
  });

  it('módy: vlajky jen v Obléhání a CTF', () => {
    const row = { nick: 'A', pts: 120, games: 4, caps: 2 };
    expect(leaderTable('ctf', [row])[1]).toEqual(['1', 'A', '120', '4', '2']);
    expect(leaderTable('siege', [row])[0]).toHaveLength(5);
    expect(leaderTable('fight', [row])[1]).toEqual(['1', 'A', '120', '4']);
    expect(leaderTable('defense', [])).toHaveLength(1);
  });
});

describe('!join na Twitchi', () => {
  const mk = () => {
    const chat = new ChatBridge({ creatures: new Creatures(() => false, 42), player: () => vec3(), protectCenter: vec3(), notify: () => {} });
    let joins = 0;
    chat.onJoin(() => { joins++; });
    return { chat, n: () => joins };
  };

  it('efekt join z chatbridge otevře místnost, víc diváků naráz = jedna pozvánka', () => {
    const { chat, n } = mk();
    chat.process({ events: [
      { seq: 1, type: 'effect', action: 'join', ttl: 0 },
      { seq: 2, type: 'effect', action: 'join', ttl: 0 },
      { seq: 3, type: 'effect', action: 'fog' },
    ] }, 100);
    expect(n()).toBe(1);
    chat.process({ events: [{ seq: 4, type: 'effect', params: { effect: 'join' } }] }, 100 + JOIN_COOLDOWN);
    expect(n()).toBe(2);
  });

  it('/chatoff vypne i !join', () => {
    const { chat, n } = mk();
    chat.setEnabled(false);
    chat.process({ events: [{ seq: 1, type: 'effect', action: 'join' }] }, 0);
    expect(n()).toBe(0);
  });

  it('místnost: zprávou open se zveřejní (a přežije hibernaci), klient ji pošle i po novém připojení', () => {
    const room = new RoomCore({ send: () => {}, close: () => {} }, () => 0);
    const a = room.open();
    room.message(a, JSON.stringify({ t: 'hello', proto: PROTO, name: 'Streamer', seed: 1 }));
    expect(room.pub).toBe(false);
    room.message(a, JSON.stringify({ t: 'open' }));
    expect(room.pub).toBe(true);
    expect(room.attachment(a)!.pub).toBe(true);

    const out: string[] = [];
    const c = new RoomClient({ send: (d) => out.push(String(d)) }, 'S', () => 0, 1);
    c.openRoom();
    expect(out).toEqual([]); // ještě nejsme v místnosti
    const c2 = new RoomClient({ send: (d) => out.push(String(d)) }, 'S', () => 0, 1);
    c2.adopt(c);
    c2.receive(JSON.stringify({ t: 'welcome', id: 1, proto: PROTO, seed: 1, epoch: 1, edits: 0, players: [] }));
    expect(out.some((d) => JSON.parse(d).t === 'open')).toBe(true);
  });
});
