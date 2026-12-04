// Odhad posunu hodin místnosti vůči místním (ping/pong). Bere vzorek
// s nejkratší odezvou z posledních WINDOW — ten má nejmenší chybu.
// Prvních WARMUP pingů (rychlé, po připojení) nastaví posun skokem — první
// ping na studenou místnost trvá i sekundy. Potom se nový odhad nepoužije
// skokem (cizí lodě by poskočily): čas místnosti ho dohání nejvýš o SLEW
// (5 % rychlosti), jen velká změna (> SNAP_MS, jiná síť) skočí.
const WINDOW = 8;
const WARMUP = 5;
const SLEW = 0.05;
const SNAP_MS = 150;

export class Clock {
  /** posun, který se právě používá: čas místnosti − místní čas (ms) */
  offset = 0;
  /** nejlepší odhad z pingů, ke kterému `offset` míří */
  target = 0;
  rtt = Infinity;
  synced = false;
  private samples: { off: number; rtt: number }[] = [];
  private lastLocal = 0;
  /** kolikrát posun skočil (ne plynule) — zpoždění kreslení se pak měří znovu */
  jumped = 0;

  /** sent/recv = místní čas odeslání pingu a příjmu pongu, room = čas místnosti v pongu */
  sample(sent: number, room: number, recv: number): void {
    const rtt = Math.max(0, recv - sent);
    this.samples.push({ off: room + rtt / 2 - recv, rtt });
    if (this.samples.length > WINDOW) this.samples.shift();
    let best = this.samples[0];
    for (const s of this.samples) if (s.rtt < best.rtt) best = s;
    this.target = best.off; this.rtt = best.rtt;
    if (this.samples.length <= WARMUP || Math.abs(this.target - this.offset) > SNAP_MS) { this.offset = this.target; this.lastLocal = recv; this.jumped++; }
    this.synced = true;
  }

  /** Čas místnosti pro místní čas (volej s neklesajícím `local`) */
  /** počet pingů v okně (odhad je spolehlivý až od několika) */
  get count(): number { return this.samples.length; }

  toRoom(local: number): number {
    const step = Math.max(0, local - this.lastLocal) * SLEW;
    this.lastLocal = Math.max(this.lastLocal, local);
    const d = this.target - this.offset;
    this.offset += Math.abs(d) <= step ? d : Math.sign(d) * step;
    return local + this.offset;
  }
}
