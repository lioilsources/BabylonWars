// Opevnění ve scéně (M6): radarové věže týmů (stožár s otáčivou anténou)
// a náhled plátu stavěče (průhledný kvádr, zelený = smí, červený = nesmí).
import { CreateBox } from '@babylonjs/core/Meshes/Builders/boxBuilder';
import { CreateCylinder } from '@babylonjs/core/Meshes/Builders/cylinderBuilder';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Color3 } from '@babylonjs/core/Maths/math.color';
import type { Mesh } from '@babylonjs/core/Meshes/mesh';
import type { Scene } from '@babylonjs/core/scene';
import type { TowerInfo } from '../../net/protocol';
import { BUILD, type BuildAim } from '../../sim/build';

interface TowerMesh { mast: Mesh; dish: Mesh; key: string }

export class FortifyView {
  private towers: (TowerMesh | null)[] = [null, null];
  private ghostMesh: Mesh;
  private okMat: StandardMaterial;
  private noMat: StandardMaterial;
  private spin = 0;

  constructor(private scene: Scene, private teamColor: (team: 1 | 2) => string) {
    const mat = (name: string, c: string): StandardMaterial => {
      const m = new StandardMaterial(name, scene);
      m.diffuseColor = Color3.FromHexString(c);
      m.emissiveColor = Color3.FromHexString(c).scale(0.5);
      m.alpha = 0.35;
      m.specularColor = Color3.Black();
      m.backFaceCulling = false;
      return m;
    };
    this.okMat = mat('ghost-ok', '#7dff9a');
    this.noMat = mat('ghost-no', '#ff6a5a');
    this.ghostMesh = CreateBox('build-ghost', { size: 1 }, scene);
    this.ghostMesh.isPickable = false;
    this.ghostMesh.isVisible = false;
  }

  /** Věže podle stavu zápasu (null = žádný zápas o vlajku) */
  setTowers(list: readonly (TowerInfo | null)[] | null): void {
    for (const i of [0, 1]) {
      const t = list?.[i] ?? null, cur = this.towers[i];
      const key = t ? `${t.x},${t.y},${t.z}` : '';
      if (cur && cur.key === key) continue;
      if (cur) { cur.mast.dispose(); cur.dish.dispose(); this.towers[i] = null; }
      if (t) this.towers[i] = this.make(i + 1 as 1 | 2, t, key);
    }
  }

  private make(team: 1 | 2, t: TowerInfo, key: string): TowerMesh {
    const m = new StandardMaterial(`tower${team}`, this.scene);
    const c = Color3.FromHexString(this.teamColor(team));
    m.diffuseColor = c;
    m.emissiveColor = c.scale(0.35);
    m.specularColor = Color3.Black();
    const H = BUILD.TOWER_HEIGHT;
    const mast = CreateCylinder(`tower-mast${team}`, { height: H, diameterTop: 0.6, diameterBottom: 1.6, tessellation: 8 }, this.scene);
    mast.position.set(t.x, t.y - 0.5 + H / 2, t.z);
    mast.material = m;
    const dish = CreateBox(`tower-dish${team}`, { width: 4, height: 1.6, depth: 0.3 }, this.scene);
    dish.position.set(t.x, t.y - 0.5 + H, t.z);
    dish.material = m;
    for (const x of [mast, dish]) x.isPickable = false;
    return { mast, dish, key };
  }

  /** Náhled plátu nebo věže; null = schovat */
  ghost(aim: BuildAim | null, tower: boolean, ok: boolean): void {
    const g = this.ghostMesh;
    if (!aim || aim.kind !== 'plate') { g.isVisible = false; return; }
    g.isVisible = true;
    g.material = ok ? this.okMat : this.noMat;
    if (tower) {
      g.scaling.set(1.6, BUILD.TOWER_HEIGHT, 1.6);
      g.position.set(aim.x, aim.y - 0.5 + BUILD.TOWER_HEIGHT / 2, aim.z);
      return;
    }
    // plát 3×3×1 kolmo na osu, o kousek větší (ať nebliká s terénem)
    const s = 3.04, t = 1.04;
    g.scaling.set(aim.axis === 0 ? t : s, aim.axis === 1 ? t : s, aim.axis === 2 ? t : s);
    g.position.set(aim.x, aim.y, aim.z);
  }

  update(dt: number): void {
    this.spin += dt * 1.5;
    for (const t of this.towers) if (t) t.dish.rotation.y = this.spin;
  }
}
