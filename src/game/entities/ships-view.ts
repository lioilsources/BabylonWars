// Ostatní lodě v Matchi (boti, později hráči ze sítě): mesh stíhačky
// obarvený podle týmu, interpolace mezi ticky a jmenovka s trupem nad lodí.
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import type { Match, Team } from '../../sim/match';
import { qcopy, qslerp, quat, vec3, type Quat, type Vec3 } from '../../sim/math';

/** barva týmu: 0 = každý proti každému, 1 = můj tým, 2 = soupeř */
export const TEAM_COLOR: Record<Team, string> = { 0: '#ffb84a', 1: '#6ac8ff', 2: '#ff6a5a' };
const TAG_RANGE = 700;

interface View {
  mesh: Mesh; tag: HTMLElement; name: HTMLElement; hp: HTMLElement;
  prevPos: Vec3; prevAtt: Quat; rPos: Vec3; rAtt: Quat;
  team: Team; lastHp: number;
}

export type ToScreen = (x: number, y: number, z: number) => { x: number; y: number } | null;

export class ShipsView {
  private views = new Map<number, View>();
  private mats = new Map<Team, StandardMaterial>();

  constructor(private fighter: Mesh, private hud: HTMLElement, private match: Match) {}

  private material(team: Team): StandardMaterial {
    let m = this.mats.get(team);
    if (!m) {
      m = (this.fighter.material as StandardMaterial).clone(`ship-team${team}`);
      m.diffuseColor = Color3.FromHexString(TEAM_COLOR[team]);
      this.mats.set(team, m);
    }
    return m;
  }

  /** Před každým tickem: současný stav → předchozí (interpolace) */
  snap(): void {
    for (const [id, v] of this.views) {
      const s = this.match.ships.get(id)?.sim.ship;
      if (!s) continue;
      v.prevPos.x = s.pos.x; v.prevPos.y = s.pos.y; v.prevPos.z = s.pos.z;
      qcopy(v.prevAtt, s.att);
    }
  }

  /** Po ticích: pozice meshů a jmenovek; respawn = bez interpolace */
  update(alpha: number, eye: Vec3, toScreen: ToScreen, respawned: ReadonlySet<number>): void {
    for (const [id, v] of this.views) if (!this.match.ships.has(id)) this.drop(id, v);
    for (const ship of this.match.ships.values()) {
      if (ship.id === this.match.localId) continue;
      const s = ship.sim.ship;
      let v = this.views.get(ship.id);
      if (!v) v = this.add(ship.id, ship.team);
      if (v.team !== ship.team) { v.team = ship.team; v.mesh.material = this.material(ship.team); v.tag.style.color = TEAM_COLOR[ship.team]; }
      // hráč ze sítě: pozici už vyhladila interpolace NetSession, tady nic navíc
      if (ship.remote || respawned.has(ship.id)) { v.prevPos.x = s.pos.x; v.prevPos.y = s.pos.y; v.prevPos.z = s.pos.z; qcopy(v.prevAtt, s.att); }
      const p = v.rPos;
      p.x = v.prevPos.x + (s.pos.x - v.prevPos.x) * alpha;
      p.y = v.prevPos.y + (s.pos.y - v.prevPos.y) * alpha;
      p.z = v.prevPos.z + (s.pos.z - v.prevPos.z) * alpha;
      qslerp(v.rAtt, v.prevAtt, s.att, alpha);
      const dead = ship.sim.dead;
      v.mesh.isVisible = !dead;
      v.mesh.position.set(p.x, p.y, p.z);
      v.mesh.rotationQuaternion!.set(v.rAtt.x, v.rAtt.y, v.rAtt.z, v.rAtt.w);

      const d = Math.hypot(p.x - eye.x, p.y - eye.y, p.z - eye.z);
      const sp = dead || d > TAG_RANGE ? null : toScreen(p.x, p.y + 3, p.z);
      if (!sp) { v.tag.style.display = 'none'; continue; }
      v.tag.style.display = '';
      v.tag.style.transform = `translate(${sp.x.toFixed(1)}px, ${sp.y.toFixed(1)}px)`;
      v.tag.style.opacity = (1 - 0.6 * d / TAG_RANGE).toFixed(2);
      if (v.name.textContent !== ship.name) v.name.textContent = ship.name;
      if (v.lastHp !== s.hp) { v.lastHp = s.hp; v.hp.style.width = `${Math.max(0, s.hp)}%`; }
    }
  }

  private add(id: number, team: Team): View {
    const mesh = this.fighter.clone(`ship-${id}`);
    mesh.material = this.material(team);
    mesh.isVisible = true;
    const tag = document.createElement('div');
    tag.className = 'nametag';
    tag.style.color = TEAM_COLOR[team];
    const name = document.createElement('span');
    const bar = document.createElement('i'), hp = document.createElement('b');
    bar.append(hp);
    tag.append(name, bar);
    this.hud.append(tag);
    const s = this.match.ships.get(id)!.sim.ship;
    const v: View = { mesh, tag, name, hp, prevPos: vec3(s.pos.x, s.pos.y, s.pos.z), prevAtt: qcopy(quat(), s.att), rPos: vec3(), rAtt: quat(), team, lastHp: -1 };
    this.views.set(id, v);
    return v;
  }

  private drop(id: number, v: View): void {
    v.mesh.dispose();
    v.tag.remove();
    this.views.delete(id);
  }

  get count(): number { return this.views.size; }
}
