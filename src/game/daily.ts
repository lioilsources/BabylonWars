// Denní výzva ve hře (plán 01, M7 část 3): svět a trať dne (src/net/daily.ts),
// záznam vlastní jízdy jako ducha, přehrání nejlepšího ducha dne jako
// průhledné lodi a odeslání výsledku do D1 (POST /daily). Výzva je sólo:
// místnost se opustí. Svět dne = jiný seed, proto start přes nové načtení
// stránky s ?seed=&daily= (stejně jako místnost s cizím seedem).
import { DAILY, dailySpec, dayKey, type DailySpec } from '../net/daily';
import { GhostRecorder, decodeGhost, fromB64, ghostAt, toB64 } from '../sim/ghost';
import { attFromEuler } from '../sim/flight';
import { formatTime } from '../sim/race';
import { vec3, type Quat, type Vec3 } from '../sim/math';
import { dailyGhost, postDaily, type Ident } from './net/lobby';
import { t } from './i18n';

export interface DailyHost {
  /** server místností ('' = bez serveru: výzva jde, jen bez žebříčku a ducha) */
  roomsUrl: string;
  ident(): Ident | null;
  nick(): string;
  say(msg: string): void;
  flash(msg: string, color: string): void;
  /** opustit místnost, teleport na start a závod dne */
  begin(spec: DailySpec): void;
}

/** Výzva dne pro tuto stránku: ?daily=den a seed světa dne (jinak null) */
export function dailyFromUrl(params: URLSearchParams, seed: number, now: number): DailySpec | null {
  const day = params.get('daily');
  if (!day || (day !== dayKey(now) && day !== dayKey(now - DAILY.GRACE_MS))) return null;
  const spec = dailySpec(day);
  return spec.seed === seed ? spec : null;
}

/** Adresa výzvy dne (svět dne, bez místnosti) */
export function dailyUrl(href: string, now: number): string {
  const day = dayKey(now), u = new URL(href);
  u.searchParams.set('seed', String(dailySpec(day).seed));
  u.searchParams.set('daily', day);
  u.searchParams.delete('room');
  return u.toString();
}

export class DailyRun {
  /** běží jízda výzvy (od startu do cíle nebo pádu) */
  running = false;
  private rec: GhostRecorder | null = null;
  private ghost: Float32Array | null = null;
  private ghostNick = '';
  private a = vec3();
  private b = vec3();

  constructor(private host: DailyHost, readonly spec: DailySpec | null) {}

  /** Nová jízda; false = tahle stránka nemá svět dne (volající načte dailyUrl) */
  start(now: number): boolean {
    if (!this.spec || this.spec.day !== dayKey(now)) return false;
    this.host.begin(this.spec);
    this.running = true;
    this.rec = new GhostRecorder();
    this.host.say(t('daily.go', this.spec.day));
    if (!this.ghost && this.host.roomsUrl) void this.loadGhost(this.spec.day);
    return true;
  }

  private async loadGhost(day: string): Promise<void> {
    const g = await dailyGhost(this.host.roomsUrl, day);
    const pts = g ? decodeGhost(fromB64(g.ghost) ?? new Uint8Array(0)) : null;
    if (!g || !pts?.length) return;
    this.ghost = pts;
    this.ghostNick = g.nick;
    this.host.say(t('daily.ghost', g.nick, formatTime(g.time)));
  }

  /** Každý tik simulace: vzorek ducha z času závodu */
  sample(raceTime: number, pos: Vec3): void {
    if (this.running && this.rec) this.rec.sample(raceTime, pos);
  }

  /** Konec závodu (race_end): ok = dojel do cíle */
  async ended(ok: boolean, time: number, cp: number, cpTotal: number): Promise<void> {
    if (!this.running || !this.spec) return;
    this.running = false;
    const rec = this.rec;
    this.rec = null;
    if (!ok) { this.host.say(t('daily.failed')); return; }
    const id = this.host.ident();
    if (!this.host.roomsUrl || !id) { this.host.say(t('daily.offline', formatTime(time))); return; }
    const r = await postDaily(this.host.roomsUrl, {
      pid: id.pid, tok: id.tok, nick: this.host.nick(), day: this.spec.day, time, cp, cpTotal,
      ...(rec?.count ? { ghost: toB64(rec.encode()) } : {}),
    });
    if (!r) { this.host.say(t('daily.down', formatTime(time))); return; }
    if (!r.ok) { this.host.say(t(r.err === 'limit' ? 'daily.limit' : 'daily.rejected')); return; }
    const msg = t(r.improved ? 'daily.best' : 'daily.notBest', formatTime(time), formatTime(r.best), r.rank);
    this.host.say(msg);
    this.host.flash(msg, '#66FF88');
    // nový nejlepší čas dne: příště závodí s novým duchem
    if (r.improved && r.rank === 1) this.ghost = null;
  }

  /** Jméno ducha (popisek) */
  get ghostName(): string { return this.ghostNick; }

  /** Poloha a natočení ducha v čase závodu; false = ducha nekreslit */
  ghostPose(raceTime: number, pos: Vec3, att: Quat): boolean {
    if (!this.running || !this.ghost) return false;
    ghostAt(this.ghost, raceTime, pos);
    ghostAt(this.ghost, raceTime - 0.1, this.a);
    ghostAt(this.ghost, raceTime + 0.1, this.b);
    const dx = this.b.x - this.a.x, dy = this.b.y - this.a.y, dz = this.b.z - this.a.z, hl = Math.hypot(dx, dz);
    if (hl > 0.01) attFromEuler(att, Math.atan2(dx, dz), Math.atan2(dy, hl), 0);
    return true;
  }
}
