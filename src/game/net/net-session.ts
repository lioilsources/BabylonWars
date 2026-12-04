// Hra v místnosti: WebSocket ↔ RoomClient ↔ Match. Hráči z místnosti jsou
// v Matchi jako vzdálené lodě; jejich pozici a natočení nastavuje frame()
// z interpolace (RoomClient.sample). Spadlé spojení se znovu připojí
// a dožene log úprav světa.
import { FLAG_BOOST, FLAG_DEAD, MODES, newNetState } from '../../net/codec';
import type { EditOp } from '../../net/edits';
import { parseRoomCode, roomCode } from '../../net/protocol';
import { RoomClient } from '../../net/room-client';
import type { Match } from '../../sim/match';
import { quat, vec3 } from '../../sim/math';

export type NetStatus = 'off' | 'connecting' | 'online' | 'retry' | 'failed';

export interface NetHost {
  match: Match;
  seed: number;
  say(key: NetMsg, ...args: (string | number)[]): void;
  /** místnost má jiný svět: načti hru znovu s jejím seedem */
  reloadWithSeed(seed: number, code: string): void;
  /** cizí úpravy světa (po pořadí z místnosti) */
  applyEdits(ops: EditOp[]): void;
  /** místnost má jiný log: zahoď vlastní úpravy světa */
  resetEdits(): void;
}

/** kolik cizích úprav vykopat za snímek (dohánění logu nezamrzne hru) */
const EDITS_PER_FRAME = 200;

export type NetMsg = 'joining' | 'online' | 'joined' | 'left' | 'lost' | 'retry' | 'failed' | 'proto' | 'full' | 'off';

const RETRIES = [1000, 2000, 4000, 8000, 15000];

export class NetSession {
  status: NetStatus = 'off';
  code = '';
  client: RoomClient | null = null;
  private ws: WebSocket | null = null;
  private shipOf = new Map<number, number>();
  private retry = 0;
  private retryTimer = 0;
  private state = newNetState();
  private pos = vec3();
  private att = quat();

  constructor(private url: string, private name: string, private host: NetHost) {}

  get configured(): boolean { return this.url !== ''; }

  /** Kód z adresy/konzole, nebo nový; vrací použitý kód (null = neplatný) */
  join(raw?: string): string | null {
    const code = raw === undefined ? roomCode(Math.random) : parseRoomCode(raw);
    if (!code) return null;
    this.leave(false);
    this.code = code;
    this.retry = 0;
    this.open();
    return code;
  }

  leave(announce = true): void {
    clearTimeout(this.retryTimer);
    const ws = this.ws;
    this.ws = null;
    if (ws) { ws.onclose = null; ws.onmessage = null; ws.onerror = null; try { ws.close(1000, 'leave'); } catch { /* už zavřené */ } }
    this.dropPeers();
    this.client = null;
    if (announce && this.status !== 'off') this.host.say('off');
    this.status = 'off';
    this.code = '';
  }

  private open(): void {
    this.status = this.retry ? 'retry' : 'connecting';
    if (!this.retry) this.host.say('joining', this.code);
    const ws = new WebSocket(`${this.url}/room/${this.code}`);
    ws.binaryType = 'arraybuffer';
    const client = new RoomClient({ send: (d) => { if (ws.readyState === WebSocket.OPEN) ws.send(d); } }, this.name, () => performance.now(), this.host.seed);
    // po výpadku: log a nepotvrzené úpravy jedou dál
    if (this.client) client.adopt(this.client);
    this.ws = ws;
    this.client = client;
    ws.onopen = () => client.opened();
    ws.onmessage = (e) => client.receive(e.data as string | ArrayBuffer);
    ws.onclose = () => this.closed();
    ws.onerror = () => { /* onclose přijde vzápětí */ };
  }

  /**
   * Úprava světa, kterou chce hra vykopat. Mimo místnost vždy smí; v místnosti
   * jde do logu a false znamená plný log (terén ztvrdl, nekopej).
   */
  edit(op: EditOp): boolean {
    return this.client ? this.client.edit(op) : true;
  }

  private closed(): void {
    this.dropPeers();
    this.ws = null;
    if (this.status === 'failed' || this.status === 'off') return;
    if (this.retry >= RETRIES.length) { this.status = 'failed'; this.host.say('failed'); return; }
    if (this.status === 'online') this.host.say('lost');
    this.status = 'retry';
    this.retryTimer = window.setTimeout(() => this.open(), RETRIES[this.retry++]);
  }

  private dropPeers(): void {
    for (const shipId of this.shipOf.values()) this.host.match.remove(shipId);
    this.shipOf.clear();
  }

  /** Jednou za snímek obrazovky, po ticích simulace */
  frame(): void {
    const c = this.client;
    if (!c) return;
    for (const e of c.events) {
      if (e.type === 'welcome') {
        if (e.seed !== this.host.seed) { this.host.reloadWithSeed(e.seed, this.code); return; }
        this.status = 'online';
        this.retry = 0;
        this.host.say('online', this.code, c.peers.size + 1);
      } else if (e.type === 'reset') {
        this.host.resetEdits();
      } else if (e.type === 'joined') {
        const ship = this.host.match.addRemote(e.name);
        if (ship) this.shipOf.set(e.id, ship.id);
        if (this.status === 'online') this.host.say('joined', e.name);
      } else if (e.type === 'left') {
        const shipId = this.shipOf.get(e.id);
        const name = shipId !== undefined ? this.host.match.ships.get(shipId)?.name ?? '' : '';
        if (shipId !== undefined) this.host.match.remove(shipId);
        this.shipOf.delete(e.id);
        this.host.say('left', name);
      } else if (e.type === 'error') {
        // místnost nás odmítla: znovu se nepřipojuj
        this.status = 'failed';
        this.host.say(e.code === 'proto' ? 'proto' : e.code === 'full' ? 'full' : 'failed');
      }
    }
    c.events.length = 0;
    if (c.incoming.length) this.host.applyEdits(c.incoming.splice(0, EDITS_PER_FRAME));

    const me = this.host.match.local;
    const s = me.ship, st = this.state;
    st.pos.x = s.pos.x; st.pos.y = s.pos.y; st.pos.z = s.pos.z;
    st.vel.x = s.vel.x; st.vel.y = s.vel.y; st.vel.z = s.vel.z;
    st.att.x = s.att.x; st.att.y = s.att.y; st.att.z = s.att.z; st.att.w = s.att.w;
    st.mode = Math.max(0, MODES.indexOf(s.mode));
    st.flags = (me.dead ? FLAG_DEAD : 0) | (s.boostTime > 0 ? FLAG_BOOST : 0);
    st.hp = s.hp;
    c.update(st);

    for (const [peerId, shipId] of this.shipOf) {
      const ship = this.host.match.ships.get(shipId);
      if (!ship || !c.sample(peerId, this.pos, this.att)) continue;
      const rs = ship.sim.ship, last = c.peers.get(peerId)?.track.last;
      rs.pos.x = this.pos.x; rs.pos.y = this.pos.y; rs.pos.z = this.pos.z;
      rs.att.x = this.att.x; rs.att.y = this.att.y; rs.att.z = this.att.z; rs.att.w = this.att.w;
      if (last) {
        rs.vel.x = last.vel.x; rs.vel.y = last.vel.y; rs.vel.z = last.vel.z;
        rs.mode = MODES[last.mode];
        rs.hp = last.hp;
        ship.sim.dead = (last.flags & FLAG_DEAD) !== 0;
      }
    }
  }

  /** Řádek do přehledu výkonu */
  get summary(): string {
    const c = this.client;
    if (this.status === 'off' || !c) return '';
    const rtt = Number.isFinite(c.clock.rtt) ? `${c.clock.rtt.toFixed(0)} ms` : '—';
    return `room ${this.code} · ${this.status} · ${c.peers.size + 1} hráčů · rtt ${rtt} · zpoždění ${c.delay.toFixed(0)} ms`
      + ` · úpravy ${c.seq}${c.pending ? ` (+${c.pending})` : ''}${c.full ? ' plno' : ''}`
      + ` · ↑${(c.stats.sentBytes / 1024).toFixed(0)} ↓${(c.stats.recvBytes / 1024).toFixed(0)} kB`;
  }
}
