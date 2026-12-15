// Vstupní bod hry: svět (stream chunků + impostory), simulace lodi v pevném
// kroku, kamera s nakloněným horizontem a interpolací mezi ticky, obloha,
// světlomet, zvuk, HUD, mapa a nastavení.
import { Engine } from '@babylonjs/core/Engines/engine';
import { Scene } from '@babylonjs/core/scene';
import { HemisphericLight } from '@babylonjs/core/Lights/hemisphericLight';
import { Color3, Color4 } from '@babylonjs/core/Maths/math.color';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { SceneInstrumentation } from '@babylonjs/core/Instrumentation/sceneInstrumentation';
import { SetMissingSideEffectWarningsEnabled } from '@babylonjs/core/Misc/devTools';

import { parseSeed } from '../gen/lcg';
import { frameSpawn, islandForCell, nearestIsland, nearestIslandOfBiome, spawnPosNear } from '../gen/islands';
import { TICK_DT } from '../sim/constants';
import { Creatures, SPECIES, SPECIES_NAMES, type Species } from '../sim/creatures';
import { cameraAttitude, headingAngle, type ShipMode } from '../sim/flight';
import { tangent, formatTime } from '../sim/race';
import { WEAPON, type WeaponKind } from '../sim/weapons';
import { aimBuild, BUILD, buildRule, inSight, type BuildAim } from '../sim/build';
import { isArmor } from '../voxel/armor';
import { CLASSES } from '../sim/classes';
import { arenaSpawn } from '../sim/arena';
import { emptyInput } from '../sim/input';
import { qaxis, qcopy, qslerp, quat, vec3, type Quat, type Vec3 } from '../sim/math';
import { Sim } from '../sim/sim';
import { KILL_POINTS, Match } from '../sim/match';
import type { WorldQuery } from '../sim/world-query';
import { VoxelWorld } from '../voxel/world';
import type { CarveResult } from '../voxel/carve';
import { alongOp, applyOp, capsuleOp, degradeOp, EDIT_Q, isOrdered, OP_DECAY, plateOp, repairOp, type EditOp } from '../net/edits';
import { newSweep, sweepSphere } from '../voxel/sweep';
import { newHit, raycast } from '../voxel/raycast';
import { NODES } from '../voxel/registry';
import { AudioSys, impactMaterial, type LoopSound } from './audio';
import { CameraRig } from './camera-rig';
import { ChunkRenderer } from './chunk-renderer';
import { Console, runCommand, type CommandContext } from './commands';
import { findShot, startCapture } from './capture/capture';
import { CreaturesView } from './entities/creatures-view';
import { createFighter } from './entities/fighter';
import { ShipsView, TEAM_COLOR } from './entities/ships-view';
import { FortifyView } from './entities/fortify-view';
import { NetSession } from './net/net-session';
import { Debris } from './fx/debris';
import { Effects } from './fx/effects';
import { Particles } from './fx/particles';
import type { Blip } from './hud/radar';
import { Hud } from './hud/hud';
import { WorldMap } from './hud/map';
import { SettingsPanel } from './hud/settings-panel';
import { setLang, t, type I18nKey } from './i18n';
import { Impostors } from './impostors';
import { GamepadInput } from './input/gamepad';
import { PAD, PAD_GYRO_HOLD, PAD_TAPS, viewOnPress, viewOnRelease } from './input/gamepad-map';
import { GyroInput } from './input/gyro';
import { InputManager } from './input/input-manager';
import { KeyboardMouse } from './input/keyboard-mouse';
import { TouchInput } from './input/touch';
import { isTouch, loadSettings, saveSettings, TUNING, type Quality, type Settings } from './settings';
import { FOG_COLOR, SKY_BASE, Sky } from './sky';
import { createVoxelMaterials } from './voxel.material';
import { isNativeApp, nativePlatform, registerServiceWorker } from './pwa';
import { OutdatedBanner } from './hud/outdated';
import { APPS_LIVE, PUBLIC_URL, mobilePlatform, openInAppUrl, roomFromUrl } from './app-links';
import { InvitePanel } from './hud/invite';
import { FightHud } from './hud/fight';
import { identity, lobbyInfo, quickCode } from './net/lobby';
import { NET, PROTO, type FlagGame } from '../net/protocol';
import type { LobbyInfo } from '../net/lobby-core';
import { ChatBridge } from './twitch';
import { DailyRun, dailyFromUrl, dailyUrl } from './daily';
import { LeadersPanel } from './hud/leaders';
import { JoinBanner } from './hud/join-banner';
import './hud/hud.css';

const BASE = import.meta.env.BASE_URL;
// ve vývoji varuj, když chybí import side effectu (jinak jsou to tiché stuby)
if (import.meta.env.DEV) SetMissingSideEffectWarningsEnabled(true);

// nová verze: na úvodní obrazovce rovnou načti, ve hře jen nabídni (nepřerušuj let)
registerServiceWorker(BASE, () => {
  const start = document.getElementById('start');
  if (!start || !start.classList.contains('hidden')) { location.reload(); return; }
  const b = document.createElement('button');
  b.id = 'update';
  b.textContent = t('update.ready');
  b.addEventListener('click', () => location.reload());
  document.getElementById('hud')?.append(b);
});

async function boot(): Promise<void> {
  const settings = loadSettings();
  setLang(settings.lang);
  const canvas = document.getElementById('game') as HTMLCanvasElement;
  const engine = new Engine(canvas, !isTouch, {
    stencil: false, preserveDrawingBuffer: false, powerPreference: 'high-performance',
  }, true);
  if (engine.webGLVersion < 2) {
    document.getElementById('error')!.textContent = t('webgl2');
    return;
  }

  const params = new URLSearchParams(location.search);
  const seed = parseSeed(params.get('seed') ?? '42');
  // režim natáčení (plán 04): ?capture&shot=<jméno>&hud=pad|touch|off&lang=cs
  const shot = params.has('capture') ? findShot(params.get('shot')) : null;
  const hudMode = params.get('hud') ?? 'pad';
  // ovladač při natáčení není připojený: HUD ovladače se drží natvrdo
  const capPad = shot !== null && hudMode === 'pad';
  if (shot) {
    const l = params.get('lang');
    if (l === 'cs' || l === 'en') { settings.lang = l; setLang(l); }
    settings.quality = 'high';
    settings.music = false;
    settings.stats = false;
  }

  const scene = new Scene(engine);
  scene.clearColor = new Color4(SKY_BASE.r, SKY_BASE.g, SKY_BASE.b, 1);
  scene.skipPointerMovePicking = true;
  const light = new HemisphericLight('sun', new Vector3(0.3, 1, 0.2), scene);
  light.intensity = 0.9;
  const instr = new SceneInstrumentation(scene);

  const rig = new CameraRig(scene);
  rig.setView(settings.view);
  rig.setZoom(2 ** settings.zoom);
  const sky = new Sky(scene);

  const [mats, manifest] = await Promise.all([
    createVoxelMaterials(scene, BASE, FOG_COLOR),
    fetch(`${BASE}assets/manifest.json`).then((r) => r.json() as Promise<Record<string, string[]>>).catch(() => ({} as Record<string, string[]>)),
  ]);
  const world = new VoxelWorld(seed);
  const q0 = TUNING.quality[settings.quality];
  const chunks = new ChunkRenderer(scene, mats.passes, world, { r0: q0.r0, maxLod: q0.maxLod, uploadsPerFrame: q0.uploads });
  const impostors = new Impostors(scene, seed, FOG_COLOR);
  let fogD = 0;
  const applyQuality = (ql: Quality): void => {
    const tq = TUNING.quality[ql];
    chunks.configure({ r0: tq.r0, maxLod: tq.maxLod, uploadsPerFrame: tq.uploads });
    engine.setHardwareScalingLevel(1 / Math.min(devicePixelRatio || 1, tq.scaleCap));
    const range = TUNING.impostorRange[ql];
    // mlha podle dohledu impostorů: na jeho konci ≈ 92 % barvy oblohy
    const fog = 1.6 / range;
    fogD = fog;
    mats.setFog(fog);
    mats.setCut(chunks.viewDistance);
    impostors.configure(range, TUNING.impostorSegments[ql], TUNING.impostorRings, chunks.viewDistance, fog);
    rig.camera.maxZ = range + 600;
    sky.setRadius(range * 1.5);
  };
  applyQuality(settings.quality);
  // natáčení: plné rozlišení displeje (jinak strop kvality)
  if (shot) engine.setHardwareScalingLevel(1 / (devicePixelRatio || 1));

  const audio = new AudioSys(BASE, manifest.sounds ?? [], { music: settings.musicVolume, sfx: settings.sfxVolume });
  audio.musicOn = settings.music;

  const [fighter, creaturesView] = await Promise.all([createFighter(scene, BASE), CreaturesView.create(scene, BASE)]);
  // zajíc: stíhačka obarvená do zlata (rabbit.lua ^[multiply:#ffd75e, glow 12)
  const rabbit = fighter.clone('rabbit');
  {
    const m = (fighter.material as StandardMaterial).clone('rabbitMat');
    m.diffuseColor = Color3.FromHexString('#ffd75e');
    m.emissiveTexture = m.diffuseTexture;
    m.emissiveColor = Color3.FromHexString('#ffd75e').scale(0.85);
    rabbit.material = m;
    rabbit.isVisible = false;
  }
  // duch denní výzvy: průhledná modrá stíhačka nejlepší jízdy dne
  const ghostShip = fighter.clone('ghost');
  {
    const m = (fighter.material as StandardMaterial).clone('ghostMat');
    m.diffuseColor = Color3.FromHexString('#8fd3ff');
    m.emissiveColor = Color3.FromHexString('#8fd3ff').scale(0.6);
    m.alpha = 0.35;
    ghostShip.material = m;
    ghostShip.isVisible = false;
  }
  const ghostPos = vec3(), ghostAtt = quat();
  const particles = new Particles(scene);
  const effects = new Effects(particles);
  const debris = new Debris(scene, mats.avg, effects, world.isSolid);
  const creatures = new Creatures(world.isSolid, seed);
  /** pozice cizích hráčů pro správce monster (bez alokace za tik) */
  const others: { x: number; y: number; z: number }[] = [];
  const homeSpawn = frameSpawn(islandForCell(0, 0, seed)!);
  const chat = new ChatBridge({
    creatures,
    player: () => (sim.dead ? null : sim.ship.pos),
    protectCenter: vec3(homeSpawn.x, homeSpawn.y, homeSpawn.z),
    notify: (m) => konsole.say(m),
  });

  // Svět pro simulaci: editace → načtené bity → generátor
  const sw = newSweep();
  const query: WorldQuery = {
    isSolid: world.isSolid,
    sweep: (fx, fy, fz, tx, ty, tz, r) => sweepSphere(world.isSolid, fx, fy, fz, tx, ty, tz, r, 0.5, sw),
    spawnNear: (x, z) => spawnPosNear(x, z, seed),
  };
  const home = islandForCell(0, 0, seed)!;
  const sim = new Sim(query, frameSpawn(home), settings.mode, settings.control, seed);
  // víc lodí (boti, později síť); místní Sim tiká uvnitř beze změny
  const match = new Match(query, sim);

  const prevPos: Vec3 = vec3(); const prevAtt: Quat = quat();
  const snapPrev = (): void => { const p = sim.ship.pos; prevPos.x = p.x; prevPos.y = p.y; prevPos.z = p.z; qcopy(prevAtt, sim.ship.att); };
  snapPrev();

  // HUD, mapa, nastavení, vstupy
  const hudRoot = document.getElementById('hud')!;
  if (isTouch) hudRoot.classList.add('touch');
  const hud = new Hud(hudRoot, seed);
  const shipsView = new ShipsView(fighter, hudRoot, match);
  const fortify = new FortifyView(scene, (team) => TEAM_COLOR[team]);
  const map = new WorldMap(hudRoot, seed);
  const input = new InputManager();
  const gamepad = new GamepadInput(settings);
  // míření gyroskopem (plán 03): jen při hře ovladačem
  const gyro = new GyroInput(input, settings);
  const gyroOn = (): boolean => settings.gyroAim && gyro.granted;
  // 6DoF nemá „nahoru“: kamera vždy s plným náklonem lodi
  const tilt = (): number => (sim.ship.mode === 'sub' ? settings.subTilt : sim.ship.mode === 'space' ? 1 : settings.horizonTilt);

  const statsEl = document.getElementById('stats')!;
  const save = (): void => saveSettings(settings);
  const setMode = (m: ShipMode, announce = true): void => {
    settings.mode = m;
    net.setRole(m);
    save();
    // Přestřelka: role = režim lodi, za letu se nemění — platí od příštího návratu
    const cls = CLASSES[m], role = t('fight.role', t(`fight.role.${m}`), cls.hull, cls.speed);
    if (net.fightLive && !sim.dead) {
      hud.flash(t('fight.next', t(`fight.role.${m}`)), '#ffffff');
      konsole.say(role);
      return;
    }
    if (m !== sim.ship.mode) sim.setMode(m);
    if (announce) {
      hud.flash(t(`mode.${m}`), '#ffffff');
      konsole.say(net.fight ? role : t(gamepad.active ? `mode.${m}HelpPad` : `mode.${m}Help`));
    }
  };
  const MODES: ShipMode[] = ['sub', 'fighter', 'space'];
  const toggleMode = (): void => setMode(MODES[(MODES.indexOf(settings.mode) + 1) % MODES.length]);
  const cycleWeapon = (): void => {
    const w = sim.weapons.cycle();
    hud.flash(t(`weapon.${w}`), w === 'drill' ? '#ff9a3c' : w === 'build' || w === 'tower' ? '#9fd8ff' : '#ffffff');
  };
  // nástroje podle role (M6): v zápase o vlajku stavitel staví, ženista vrtá,
  // běžec má jen kanón; mimo zápas vrták všichni a ponorka bez sítě i stavěč
  const TOOLS: Record<string, readonly WeaponKind[]> = {
    sub: ['gun', 'build', 'tower'], space: ['gun', 'drill'], fighter: ['gun'], free: ['gun', 'drill'], solo: ['gun', 'drill', 'build'],
  };
  const toolsFor = (): readonly WeaponKind[] =>
    net.fight?.game ? TOOLS[sim.ship.mode] : !net.client && sim.ship.mode === 'sub' ? TOOLS.solo : TOOLS.free;
  const toggleView = (): void => { settings.view = settings.view === 'nose' ? 'chase' : 'nose'; rig.setView(settings.view); save(); };
  // v Přestřelce o návratu rozhoduje místnost (vlny), domů se nelétá
  const respawnHome = (): void => { if (net.fight) return; sim.respawn(frameSpawn(home)); snapPrev(); chunks.dirty = true; };
  const teleport = (x: number, y: number, z: number, yaw?: number): void => {
    sim.respawn({ x, y, z, yaw: yaw ?? sim.ship.heading });
    snapPrev(); chunks.dirty = true;
  };

  const onChange = (key: keyof Settings): void => {
    switch (key) {
      case 'lang': setLang(settings.lang); panel.render(); startText(); renderSays(); break;
      case 'mode': setMode(settings.mode, false); break;
      case 'control': sim.setControl(settings.control); break;
      case 'view': rig.setView(settings.view); break;
      case 'zoom': rig.setZoom(2 ** settings.zoom); break;
      case 'quality': applyQuality(settings.quality); break;
      case 'music': audio.setMusic(settings.music); break;
      case 'musicVolume': case 'sfxVolume': audio.setVolumes(settings.musicVolume, settings.sfxVolume); break;
      case 'stats': statsEl.textContent = ''; break;
      case 'gyroAim': if (settings.gyroAim) enableGyro(true); else gyro.disable(); break;
      default: break;
    }
    save();
  };
  const panel = new SettingsPanel(hudRoot, settings, onChange);
  panel.gyro = gyro.supported;
  // iOS chce souhlas z gesta: volá se z přepínače, startu nebo ťuknutí
  let gyroTold = false;
  function enableGyro(announce: boolean): void {
    void gyro.enable().then((ok) => {
      if (ok) { if (announce) konsole.say(t('help.gyro')); return; }
      if (gyro.needsTap && !gyroTold) { gyroTold = true; konsole.say(t('gyro.tap')); }
      else if (!gyro.needsTap || announce) konsole.say(t('gyro.denied'));
    });
  }
  const toggleSetting = (key: 'music' | 'headlight' | 'radar', on?: boolean): boolean => {
    settings[key] = on ?? !settings[key];
    onChange(key);
    return settings[key];
  };

  // rychlé přepínače z klávesnice (totéž co v panelu nastavení)
  const cycle = <K extends 'control' | 'subTilt' | 'horizonTilt' | 'quality'>(key: K, vals: Settings[K][]): void => {
    const i = vals.indexOf(settings[key]);
    settings[key] = vals[(i + 1) % vals.length];
    onChange(key);
    konsole.say(`${key}: ${String(settings[key])}`);
  };

  // /gp: živý výpis ovladače uprostřed obrazovky (jako /gp v Luanti)
  const gpEl = document.createElement('pre');
  gpEl.id = 'gp';
  gpEl.className = 'hidden';
  hudRoot.append(gpEl);
  const toggleGp = (): void => { gpEl.classList.toggle('hidden'); };

  const cmdCtx: CommandContext = {
    seed, teleport, pos: () => sim.ship.pos, say: (m) => konsole.say(m),
    setMode: (m) => setMode(m),
    toggle: toggleSetting,
    toggleMap: () => map.toggle(),
    setLang: (l) => { settings.lang = l; onChange('lang'); },
    startRace: () => {
      if (sim.race && !sim.race.finished) return false;
      // v místnosti: závod pro všechny (start rozešle místnost)
      if (net.requestRace(sim.raceHere())) return true;
      sim.startRace();
      settings.mode = sim.ship.mode; save();
      return true;
    },
    stopRace: () => { daily.running = false; return sim.stopRace(); },
    daily: () => startDaily(),
    leaders: () => openLeaders(),
    species: SPECIES_NAMES,
    addBots: (n, ally) => {
      const near = nearestIsland(sim.ship.pos.x, sim.ship.pos.z, seed)?.isl ?? home;
      let added = 0;
      for (let i = 0; i < n && match.addBot(near, ally ? 1 : 2); i++) added++;
      return added;
    },
    clearBots: () => match.clearBots(),
    room: (arg) => {
      if (!net.configured) { konsole.say(t('net.none')); return; }
      if (arg?.toLowerCase() === 'off') { net.leave(); setRoomParam(null); return; }
      if (arg === undefined && net.status !== 'off') { konsole.say(t('net.status', net.code, net.status) + ' ' + roomLink(net.code)); return; }
      const code = net.join(arg);
      if (!code) { konsole.say(t('net.badCode')); return; }
      setRoomParam(code);
    },
    fight: (bots) => startMatch('fight', bots),
    siege: (bots) => startMatch('siege', bots),
    ctf: (bots) => startMatch('ctf', bots),
    defense: (bots) => startMatch('defense', bots),
    rematch: () => net.rematch(),
    drop: () => net.dropFlag(),
    setBridge: (url) => {
      if (url !== null) { settings.bridgeUrl = url; save(); chat.connect(url); }
      return chat.active ? t('chat.status', settings.bridgeUrl, chat.status) : t('chat.none');
    },
    setChat: (on) => chat.setEnabled(on),
    toggleGp,
    spawnMonster: (name) => {
      if (!(name in SPECIES)) return false;
      const s = sim.ship, f = vec3();
      qaxis(f, s.att, 2);
      return creatures.spawn(name as Species, s.pos.x + f.x * 30, s.pos.y + 5, s.pos.z + f.z * 30) !== null;
    },
  };
  const konsole: Console = new Console(hudRoot, cmdCtx);

  // chatbridge: ?bridge=URL v adrese má přednost a uloží se
  const bridgeParam = params.get('bridge');
  if (bridgeParam !== null) { settings.bridgeUrl = bridgeParam; save(); }
  if (settings.bridgeUrl) chat.connect(settings.bridgeUrl);

  // Místnosti (plán 01, M1): ?room=KÓD v adrese nebo /room. Server místností
  // z buildu (VITE_ROOMS_URL), na zkoušku ?rooms=wss://… v adrese.
  const ROOMS_URL = (params.get('rooms') ?? (import.meta.env.VITE_ROOMS_URL as string | undefined) ?? '').replace(/\/$/, '');
  if (!settings.pilotName) { settings.pilotName = `Pilot ${10 + Math.floor(Math.random() * 90)}`; save(); }
  // Odkaz do místnosti: na webu adresa hry; v aplikaci z obchodu webová
  // verze (capacitor://… by kamarádovi nefungovalo), PUBLIC_URL v app-links.ts
  const roomLink = (code: string): string => {
    const u = new URL(isNativeApp() ? PUBLIC_URL : location.href);
    u.search = '';
    u.hash = '';
    u.searchParams.set('room', code);
    const custom = params.get('rooms');
    if (custom) u.searchParams.set('rooms', custom);
    return u.toString();
  };
  const setRoomParam = (code: string | null): void => {
    const u = new URL(location.href);
    if (code) u.searchParams.set('room', code); else u.searchParams.delete('room');
    history.replaceState(null, '', u);
  };
  // jiná verze protokolu (M8): obchodní build → odkaz do obchodu, web → načíst znovu
  const platform = nativePlatform();
  const outdated = new OutdatedBanner(hudRoot, platform);
  const net = new NetSession(ROOMS_URL, settings.pilotName, {
    match, seed,
    say: (key, ...args) => konsole.say(t(`net.${key}`, ...(key === 'online' ? [...args, roomLink(net.code)] : args))),
    versionMismatch: (serverProto) => outdated.show(serverProto),
    reloadWithSeed: (s, code) => {
      const u = new URL(location.href);
      u.searchParams.set('seed', String(s));
      u.searchParams.set('room', code);
      location.replace(u);
    },
    applyEdits: (ops) => {
      const dirty = new Set<string>();
      for (const op of ops) {
        const res = applyOp(world.exact, op);
        if (!res.batch.length) continue;
        for (const k of world.setNodes(res.batch)) dirty.add(k);
        // cizí díra naživo (ne dohánění logu): sutina a zvuk, když je slyšet
        const x = op.pts[0] / EDIT_Q, y = op.pts[1] / EDIT_Q, z = op.pts[2] / EDIT_Q;
        const g = ops.length <= 4 && op.kind !== OP_DECAY ? hearGain(x, y, z, 250) : 0;
        if (g > 0) {
          debris.spawn(res.removed, x, y, z, 3 + Math.floor(op.r / EDIT_Q * 2));
          audio.play(`dw_impact_${removedMaterial(res.removed)}`, g);
        }
      }
      if (dirty.size) chunks.invalidate(dirty);
    },
    resetEdits: () => chunks.invalidate(world.edits.clear()),
    mobs: () => creatures.list.map((c) => ({
      id: c.id, species: SPECIES_NAMES.indexOf(c.species), pos: c.pos, yaw: c.yaw, pitch: c.pitch, roll: c.roll,
    })),
    syncMobs: (list) => creatures.syncRemote(list),
    managerChanged: () => creatures.clear(),
    startRace: (st, slot) => {
      // startovní čára: střídavě vlevo a vpravo od trati po 12 m
      const l = Math.hypot(st.hx, st.hz) || 1, hx = st.hx / l, hz = st.hz / l;
      const side = (slot % 2 ? 1 : -1) * Math.ceil(slot / 2) * 12;
      teleport(st.x + hz * side, st.y, st.z - hx * side, Math.atan2(hx, hz));
      sim.startRaceAt(st, st.hx, st.hz, st.salt);
      settings.mode = sim.ship.mode; save();
    },
    said: (name, k, own) => {
      const text = t(`say.${k}` as I18nKey);
      hud.flash(`${name}: ${text}`, own ? '#FFD75E' : '#8FD3FF');
      if (!own) audio.play('dw_impact_crystal', 0.35);
    },
    marked: (id, name, x, y, z) => placeMark(id, name, x, y, z),
    fightSpawn: (team, slot, protect) => {
      // zvolená role (režim lodi) platí od spawnu; trup podle ní dá respawn
      if (sim.ship.mode !== settings.mode) sim.setMode(settings.mode);
      const arena = net.fight?.game?.arena ?? net.fight?.def?.arena;
      if (arena) {
        // Obléhání, CTF a Obrana ostrova: u vlastního ostrova arény, odvrácená strana
        const sp = arenaSpawn(arena.isl[team - 1], arena.isl[2 - team], slot);
        teleport(sp.x, sp.y, sp.z, sp.yaw);
      } else {
        // týmy proti sobě na opačných stranách domovského ostrova, v řadě po 15 m
        const sp = frameSpawn(home, home.x + (team === 1 ? -1000 : 1000), home.z);
        const side = (slot % 2 ? 1 : -1) * Math.ceil(slot / 2) * 15;
        teleport(sp.x, sp.y, sp.z + side, sp.yaw);
      }
      sim.ship.iframes = protect;
    },
    feed: (k, pos) => {
      fightHud.feed(k);
      if (pos) { effects.fireBurst(pos.x, pos.y, pos.z); audio.play('dw_impact_crash', hearGain(pos.x, pos.y, pos.z, 400)); }
      if (k.mine) sim.award(`KILL! ${k.victim}`, KILL_POINTS, 10);
    },
    hitConfirmed: () => { hitT = 0.12; audio.play('dw_impact_crash', 0.25, 0.2); },
    fightOver: (score, rows, game, win, best, def) => fightHud.over(score, rows, game, win, best, def),
    mobDown: (id, by, mine) => {
      // Obrana ostrova: sestřelené monstrum vybuchne (zmizí s dalším snímkem z místnosti)
      const c = creatures.list.find((q) => q.id === id);
      if (c) { effects.fireBurst(c.pos.x, c.pos.y, c.pos.z); audio.play('dw_impact_crash', hearGain(c.pos.x, c.pos.y, c.pos.z, 400)); }
      if (by) fightHud.feed({ by, byTeam: 1, victim: t('def.monster'), victimTeam: 2, mine, me: false });
      if (mine) { hitT = 0.12; sim.award(`KILL! ${t('def.monster')}`, KILL_POINTS / 2, 6); }
    },
    vote: (n, need) => fightHud.vote(n, need),
    flagEvent: (k, name, team, me, flag) => {
      // CTF: soupeř sebral naši vlajku → jiná hláška (je co honit)
      const mine = net.fight?.game?.mode === 'ctf' && flag !== 0 && flag === net.fighter?.team;
      const text = k === 'take' ? t(mine ? 'ctf.ownTake' : 'siege.take', name) : k === 'drop' ? t('siege.drop', name) : k === 'pass' ? t('siege.pass', name)
        : k === 'return' ? (name ? t('siege.returnBy', name) : t('siege.return')) : k === 'cap' ? t('siege.cap', name)
          : k === 'ot' ? t('ctf.otStart') : k === 'tower' ? t('tower.up', name) : k === 'towerDown' ? t('tower.down', name)
            : k === 'breach' ? t('fort.breach', name) : k === 'wave' ? t('def.waveGo', net.fight?.def?.wave ?? 0)
              : k === 'cleared' ? t('def.cleared', net.fight?.def?.wave ?? 0) : k === 'coreDown' ? t('def.coreDown') : t('siege.round2');
      fightHud.note(text, team);
      hud.flash(me && k === 'take' ? t('siege.carry') : text, me ? '#FFD75E' : TEAM_COLOR[team]);
      audio.play(k === 'cap' || k === 'take' ? 'dw_impact_crystal' : 'dw_impact_crash', 0.5);
      if (me && k === 'cap') sim.award('FLAG!', 100, 25);
    },
  });
  const fightHud = new FightHud(hudRoot, net);
  /** Zápas s boty místnosti; bez místnosti založí soukromou (hra proti botům i sám) */
  const startMatch = (mode: 'fight' | 'siege' | 'ctf' | 'defense', bots = true): void => {
    const code = net.start(mode, bots);
    if (code) setRoomParam(code);
  };
  // identita pro výsledky v D1: jednou od serveru, pak z localStorage
  if (net.configured) void identity(ROOMS_URL).then((id) => { net.ident = id; });

  // Denní výzva (M7 část 3): ?daily=den ve světě dne; jinak ji /daily načte
  const daily = new DailyRun({
    roomsUrl: net.configured ? ROOMS_URL : '',
    ident: () => net.ident,
    nick: () => settings.pilotName,
    say: (m) => konsole.say(m),
    flash: (m, c) => hud.flash(m, c),
    begin: (spec) => {
      net.leave(false);
      setRoomParam(null);
      sim.stopRace();
      teleport(spec.x, spec.y, spec.z, Math.atan2(spec.hx, spec.hz));
      sim.startRaceAt(spec, spec.hx, spec.hz, spec.salt);
      settings.mode = sim.ship.mode; save();
    },
  }, dailyFromUrl(params, seed, Date.now()));
  const startDaily = (): void => {
    if (!daily.start(Date.now())) location.assign(dailyUrl(location.href, Date.now()));
  };
  net.setRole(settings.mode);
  /** tlačítko a d-pad →: bez zápasu ho založí, při zápasu ukáže tabulku */
  const fightButton = (): void => { if (net.fight) fightHud.toggleBoard(); else startMatch('fight'); };
  document.getElementById('b-fight')!.classList.toggle('hidden', !net.configured);
  document.getElementById('b-siege')!.classList.toggle('hidden', !net.configured);
  document.getElementById('b-ctf')!.classList.toggle('hidden', !net.configured);
  document.getElementById('b-defense')!.classList.toggle('hidden', !net.configured);
  const dropBtn = document.getElementById('b-drop')!;
  // Obléhání a CTF: vlajky a cíl jako značky (vzdálenost) a body na radaru
  const flagEl = document.createElement('div'), ownEl = document.createElement('div'), goalEl = document.createElement('div');
  flagEl.className = 'marker flag'; ownEl.className = 'marker flag own'; goalEl.className = 'marker goal';
  hudRoot.append(flagEl, ownEl, goalEl);
  const flagAt = vec3();

  // Značky (M3): jedna na hráče, svítí MARK_TTL_MS; ukazuje jméno a vzdálenost
  interface Mark { x: number; y: number; z: number; name: string; until: number; el: HTMLElement }
  const marks = new Map<number, Mark>();
  const placeMark = (id: number, name: string, x: number, y: number, z: number): void => {
    let m = marks.get(id);
    if (!m) {
      const el = document.createElement('div');
      el.className = 'marker mark';
      hudRoot.append(el);
      m = { x, y, z, name, until: 0, el };
      marks.set(id, m);
    }
    Object.assign(m, { x, y, z, name, until: performance.now() + NET.MARK_TTL_MS });
    hud.flash(id === net.client?.id ? t('mark.own') : t('mark.from', name), '#5EE0FF');
  };
  const markHit = newHit();
  /** Značka tam, kam míří zaměřovač: první skála do 800 m, jinak 300 m před lodí */
  const markAim = (): void => {
    const s = sim.ship, a = s.aim;
    const h = raycast(world.isSolid, s.pos.x, s.pos.y, s.pos.z, a.x, a.y, a.z, 800, markHit);
    if (h.hit) net.mark(h.x, h.y + 1, h.z);
    else net.mark(s.pos.x + a.x * 300, s.pos.y + a.y * 300, s.pos.z + a.z * 300);
  };

  // Rychlé povely (M3): lišta s 6 povely, H ji otevře, 1–6 nebo klepnutí vybere
  const saysEl = document.getElementById('says')!;
  const renderSays = (): void => {
    saysEl.replaceChildren();
    for (let k = 0; k < NET.SAYS; k++) {
      const b = document.createElement('button');
      const n = document.createElement('b');
      n.textContent = String(k + 1);
      b.append(n, t(`say.${k}` as I18nKey));
      b.addEventListener('click', (e) => { e.stopPropagation(); net.say(k); saysEl.classList.add('hidden'); });
      saysEl.append(b);
    }
  };
  renderSays();
  const toggleSays = (): void => { saysEl.classList.toggle('hidden'); };
  // ovladač: D-pad ←/→ vybírá povel, A odešle, B zavře
  let saySel = 0;
  const saysOpen = (): boolean => !saysEl.classList.contains('hidden');
  const markSay = (): void => { saysEl.querySelectorAll('button').forEach((b, i) => b.classList.toggle('sel', i === saySel)); };
  const openSays = (): void => { saySel = 0; saysEl.classList.remove('hidden'); markSay(); };
  document.getElementById('b-says')!.classList.toggle('hidden', !net.configured);
  // vyřazen pro nečinnost: první známka života připojí znovu
  const wakeNet = (): void => net.wake();
  for (const ev of ['pointerdown', 'keydown'] as const) addEventListener(ev, wakeNet);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') wakeNet(); });
  const roomParam = params.get('room');
  if (roomParam !== null && net.configured && !net.join(roomParam)) konsole.say(t('net.badCode'));
  addEventListener('pagehide', () => net.leave(false));

  // Esc uvolní pointer lock → otevři nastavení (menu; svět běží dál)
  let ownUnlock = false;
  const withUnlock = (fn: () => void) => (): void => { ownUnlock = true; fn(); setTimeout(() => { ownUnlock = false; }, 100); };
  const openPanel = withUnlock(() => panel.open());
  const openConsole = withUnlock(() => konsole.open());

  // Pozvánka (M3): bez místnosti založí novou (soukromou, mimo seznam her)
  const invite = new InvitePanel(hudRoot, () => { net.leave(); setRoomParam(null); });
  const openInvite = withUnlock(() => {
    if (net.status === 'off' || !net.code) { const c = net.join(); if (c) setRoomParam(c); }
    if (net.code) invite.open(net.code, roomLink(net.code), (net.client?.peers.size ?? 0) + 1);
  });
  document.getElementById('b-invite')!.classList.toggle('hidden', !net.configured);

  // Žebříčky (M7 část 3): z úvodní obrazovky, menu a /top
  const leaders = new LeadersPanel(hudRoot, ROOMS_URL);
  const openLeaders = withUnlock(() => {
    if (net.configured) leaders.open(); else konsole.say(t('top.down'));
  });
  document.getElementById('b-leaders')!.classList.toggle('hidden', !net.configured);
  // Twitch !join (chatbridge effect „join“): místnost pro diváky a kód s QR na obrazovce
  const joinBanner = new JoinBanner(hudRoot);
  chat.onJoin(() => {
    const code = net.openToViewers();
    if (!code) { konsole.say(t('join.none')); return; }
    setRoomParam(code);
    joinBanner.show(code, roomLink(code));
    konsole.say(t('join.say', code));
  });

  document.addEventListener('pointerlockchange', () => {
    if (!document.pointerLockElement && !ownUnlock && document.hasFocus() && !konsole.isOpen && !invite.isOpen && !leaders.isOpen) panel.open();
  });

  // Úvodní obrazovka: zmizí prvním gestem (zároveň odemkne zvuk). S místnostmi
  // nabídne „Hrát spolu“, živá čísla a otevřené hry (lobby, M3); přes odkaz
  // (?room=) jde rovnou do místnosti a lobby se neptá.
  const start = document.getElementById('start')!;
  const lobbyEl = document.getElementById('lobby')!;
  const openApp = document.getElementById('b-openapp') as HTMLAnchorElement;
  const together = document.getElementById('b-together') as HTMLButtonElement;
  const startText = (): void => {
    document.getElementById('start-go')!.textContent = t(gamepad.active ? 'start.pad' : isTouch ? 'start.tap' : 'start.click');
  };
  startText();
  let lobbyTimer = 0;
  const onGesture = (e: Event): void => {
    const el = e.target as Node;
    if (!lobbyEl.contains(el) && !leaders.el.contains(el) && !outdated.el.contains(el) && !openApp.contains(el)) hideStart();
  };
  const hideStart = (): void => {
    start.classList.add('hidden');
    if (settings.gyroAim && !gyro.granted) enableGyro(false);
    void keepAwake();
    clearTimeout(lobbyTimer);
    for (const ev of ['pointerdown', 'keydown'] as const) removeEventListener(ev, onGesture);
    // stránka výzvy dne (?daily=): jízda začne prvním gestem
    if (daily.spec && !daily.running && !sim.race) startDaily();
  };
  for (const ev of ['pointerdown', 'keydown'] as const) addEventListener(ev, onGesture);
  const enterRoom = (code: string, pub: boolean): void => {
    hideStart();
    if (net.join(code, pub)) setRoomParam(code);
  };
  let lobbyWarned = false;
  const renderLobby = (info: LobbyInfo | null): void => {
    const stats = document.getElementById('lobby-stats')!, games = document.getElementById('lobby-games')!;
    games.replaceChildren();
    // jiná verze protokolu: do veřejných her by se stejně nepřipojil
    const old = info !== null && info.proto !== PROTO;
    together.disabled = old;
    // hláška jednou (lobby se ptá každých 15 s, zavřená se nemá vracet)
    if (old && !lobbyWarned) { lobbyWarned = true; outdated.show(info.proto); }
    if (!info || old) { stats.textContent = t(!info ? 'lobby.down' : info.proto > PROTO ? 'lobby.old' : 'ver.server'); return; }
    stats.textContent = info.online ? t('lobby.stats', info.online, info.games.length) : t('lobby.empty');
    for (const g of info.games) {
      const b = document.createElement('button');
      b.textContent = t('lobby.game', g.code, g.players);
      b.title = t('lobby.join');
      b.addEventListener('click', () => enterRoom(g.code, true));
      games.append(b);
    }
  };
  const pollLobby = async (): Promise<void> => {
    if (start.classList.contains('hidden')) return;
    if (document.visibilityState === 'visible') {
      const info = await lobbyInfo(ROOMS_URL);
      if (!start.classList.contains('hidden')) renderLobby(info);
    }
    if (!start.classList.contains('hidden')) lobbyTimer = window.setTimeout(() => { void pollLobby(); }, NET.LOBBY_POLL_MS);
  };
  if (net.configured && roomParam === null) {
    lobbyEl.classList.remove('hidden');
    void pollLobby();
  }
  document.getElementById('b-solo')!.addEventListener('click', hideStart);
  document.getElementById('b-leaders-lobby')!.addEventListener('click', () => leaders.open());
  document.getElementById('b-daily')!.addEventListener('click', () => { hideStart(); if (!daily.running) startDaily(); });
  together.addEventListener('click', () => {
    together.disabled = true;
    void quickCode(ROOMS_URL).then((code) => {
      if (code) { enterRoom(code, true); return; }
      // lobby nedostupné: vlastní místnost a pozvánka odkazem
      hideStart();
      openInvite();
    });
  });

  // Odkazy do aplikace (M8): nainstalovanou hru otevře doggiowars://room/KÓD
  // (Capacitor App plugin: při spuštění odkazem i za běhu). Na webu v mobilu
  // s ?room= tlačítko „Otevřít v aplikaci“, až budou appky v obchodech.
  const joinFromLink = (url: string | undefined): void => {
    const code = roomFromUrl(url);
    if (!code || !net.configured || (net.code === code && net.status !== 'off' && net.status !== 'failed')) return;
    enterRoom(code, false);
  };
  if (isNativeApp()) {
    void import('@capacitor/app').then(({ App }) => {
      void App.addListener('appUrlOpen', (e) => joinFromLink(e.url));
      void App.getLaunchUrl().then((r) => joinFromLink(r?.url)).catch(() => {});
    });
  } else if (APPS_LIVE && roomParam !== null) {
    const href = openInAppUrl(roomParam.toUpperCase(), mobilePlatform(navigator.userAgent, navigator.maxTouchPoints));
    if (href) { openApp.href = href; openApp.classList.remove('hidden'); }
  }

  const onKey = (code: string): void => {
    if (panel.isOpen || invite.isOpen || leaders.isOpen) return;
    const digit = /^Digit([1-9])$/.exec(code);
    if (digit && !saysEl.classList.contains('hidden') && Number(digit[1]) <= NET.SAYS) {
      net.say(Number(digit[1]) - 1);
      saysEl.classList.add('hidden');
      return;
    }
    if (code === 'Tab') fightHud.toggleBoard();
    else if (code === 'KeyG') markAim();
    else if (code === 'KeyH') toggleSays();
    else if (code === 'KeyV') toggleView();
    else if (code === 'KeyM') toggleMode();
    else if (code === 'KeyX') net.dropFlag();
    else if (code === 'KeyZ') map.toggle();
    else if (code === 'Wheel') cycleWeapon();
    else if ((code === 'Digit1' && sim.weapons.weapon !== 'gun') || (code === 'Digit2' && sim.weapons.weapon !== (sim.weapons.tools[1] ?? 'gun'))) cycleWeapon();
    else if (code === 'KeyL') konsole.say(t(toggleSetting('headlight') ? 'headlight.on' : 'headlight.off'));
    else if (code === 'KeyR') respawnHome();
    else if (code === 'KeyC') cycle('control', ['free', 'direct', 'stick', 'classic']);
    else if (code === 'KeyT') cycle(sim.ship.mode === 'sub' ? 'subTilt' : 'horizonTilt', [1, 0.5, 0.3, 0]);
    else if (code === 'KeyO') cycle('quality', ['low', 'medium', 'high']);
    else if (code === 'Escape') panel.toggle();
    else if (code === 'Slash' || code === 'NumpadDivide') openConsole();
  };
  input.devices.push(new KeyboardMouse(canvas, input, settings, onKey));
  // Ovladač (plán 02): kontexty v pořadí start → panely → povely → mapa/tabulka → let
  gamepad.captured = () => panel.isOpen || invite.isOpen || konsole.isOpen;
  gamepad.maskA = saysOpen;
  gamepad.onPress = (i) => {
    net.wake();
    const a = PAD_TAPS[i];
    if (!start.classList.contains('hidden')) {
      audio.unlock();
      if (i === PAD.Y && !lobbyEl.classList.contains('hidden') && !together.disabled) together.click();
      else hideStart();
      return;
    }
    if (!a) return;
    if (panel.isOpen) { if (a === 'back' || a === 'settings') panel.close(); return; }
    if (invite.isOpen) { if (a === 'back') invite.close(); return; }
    if (konsole.isOpen) { if (a === 'back') konsole.close(); return; }
    if (saysOpen()) {
      if (a === 'says' || a === 'fight') { saySel = (saySel + (a === 'says' ? NET.SAYS - 1 : 1)) % NET.SAYS; markSay(); return; }
      if (a === 'confirm') { net.say(saySel); saysEl.classList.add('hidden'); return; }
      if (a === 'back') { saysEl.classList.add('hidden'); return; }
    }
    if (a === 'back') {
      if (map.open) map.toggle(); else if (fightHud.isBoardOpen) fightHud.toggleBoard();
      return;
    }
    if (a === 'weapon') cycleWeapon();
    else if (a === 'headlight') konsole.say(t(toggleSetting('headlight') ? 'headlight.on' : 'headlight.off'));
    else if (a === 'view') { if (viewOnPress(gyroOn())) toggleView(); }
    else if (a === 'mode') toggleMode();
    else if (a === 'mark') markAim();
    else if (a === 'says') openSays();
    else if (a === 'fight') fightButton();
    else if (a === 'map') map.toggle();
    else if (a === 'settings') openPanel();
  };
  // R3 při zapnutém gyru: držení gyro zastaví, ťuknutí přepne pohled až při puštění
  gamepad.onRelease = (i, ms) => {
    if (i !== PAD_GYRO_HOLD || !start.classList.contains('hidden') || gamepad.captured()) return;
    if (viewOnRelease(gyroOn(), ms)) toggleView();
  };
  gyro.live = () => settings.gyroAim && gamepad.active && !gamepad.captured()
    && start.classList.contains('hidden') && !gamepad.held(PAD_GYRO_HOLD);
  addEventListener('pointerdown', () => { if (settings.gyroAim && gyro.needsTap) enableGyro(true); });
  let padHelped = false;
  gamepad.onBusy = () => {
    net.wake();
    if (!hudRoot.classList.contains('pad')) { hudRoot.classList.add('pad'); startText(); }
    if (!padHelped && start.classList.contains('hidden')) {
      padHelped = true;
      konsole.say(`${t('help.pad')}\n${t('help.pad2')}${settings.gyroAim ? `\n${t('help.gyro')}` : ''}`);
    }
  };
  // dotyk nebo klávesa vrátí ovládání na obrazovku (klávesa ne hned po
  // ovladači: Android WebView může z tlačítek posílat i klávesy)
  const padOff = (): void => {
    if (!hudRoot.classList.contains('pad')) return;
    gamepad.active = false;
    hudRoot.classList.remove('pad');
    startText();
  };
  addEventListener('pointerdown', padOff, { capture: true });
  addEventListener('keydown', () => { if (performance.now() - gamepad.lastBusy > 500) padOff(); }, { capture: true });
  input.devices.push(gamepad, gyro);
  const touch = isTouch ? new TouchInput(hudRoot, input, () => cycleWeapon()) : null;
  if (touch) input.devices.push(touch);
  for (const [id, fn] of [['b-console', openConsole], ['b-mode', toggleMode], ['b-weapon', cycleWeapon], ['b-map', () => map.toggle()],
    ['b-settings', openPanel], ['b-respawn', respawnHome], ['b-invite', openInvite], ['b-leaders', openLeaders], ['b-says', toggleSays], ['b-fight', fightButton],
    ['b-siege', () => { if (net.fight) fightHud.toggleBoard(); else startMatch('siege'); }],
    ['b-ctf', () => { if (net.fight) fightHud.toggleBoard(); else startMatch('ctf'); }], ['b-drop', () => net.dropFlag()],
    ['b-defense', () => { if (net.fight) fightHud.toggleBoard(); else startMatch('defense'); }]] as const) {
    const b = document.getElementById(id)!;
    b.addEventListener('click', (e) => { e.stopPropagation(); b.blur(); fn(); });
  }

  // Ničení terénu (weapons.lua): tunel ve směru střely, kráter při zničení
  const removedMaterial = (removed: number[]): string => {
    const count = new Map<string, number>();
    let best = 'stone', bestN = 0;
    for (let i = 3; i < removed.length; i += 4) {
      const m = impactMaterial(NODES[removed[i]].name);
      const n = (count.get(m) ?? 0) + 1;
      count.set(m, n);
      if (n > bestN) { best = m; bestN = n; }
    }
    return best;
  };
  const hearGain = (x: number, y: number, z: number, max: number): number => {
    const p = rig.camera.globalPosition;
    return Math.max(0, 1 - Math.hypot(x - p.x, y - p.y, z - p.z) / max);
  };
  // Úpravy světa: kvantovaná operace, vykopaná z přesného pohledu na svět
  // (net/edits.ts) — v místnosti jde do logu, ostatní ji vykopou stejně
  const NO_CARVE: CarveResult = { batch: [], removed: [] };
  const dig = (op: EditOp): CarveResult => {
    if (!net.edit(op)) return NO_CARVE; // log místnosti je plný: terén ztvrdl
    if (isOrdered(op.kind) && net.client) return NO_CARVE; // pancíř: až v pořadí logu (applyEdits)
    const res = applyOp(world.exact, op);
    if (res.batch.length) chunks.invalidate(world.setNodes(res.batch));
    return res;
  };
  const boreTunnel = (x: number, y: number, z: number, dx: number, dy: number, dz: number, R: number, L: number): void => {
    // pancíř: kanón jen jiskří, vrták sníží úroveň nodů kolem zásahu
    if (isArmor(world.nodeAt(x + dx * 0.3, y + dy * 0.3, z + dz * 0.3))) {
      effects.fireBurst(x, y, z);
      if (R >= WEAPON.DRILL_RADIUS) {
        const res = dig(degradeOp(x + dx * 0.5, y + dy * 0.5, z + dz * 0.5, BUILD.DEGRADE_R));
        if (res.removed.length) debris.spawn(res.removed, x, y, z, 4);
      }
      audio.play('dw_impact_crystal', 0.6 * hearGain(x, y, z, 250), 0.3);
      return;
    }
    const B = WEAPON.TUNNEL_BACKSET;
    const res = dig(capsuleOp(x - dx * B, y - dy * B, z - dz * B, x + dx * L, y + dy * L, z + dz * L, R));
    debris.spawn(res.removed, x, y, z, 3 + Math.floor(R * 2), { x: dx, y: dy, z: dz });
    effects.fireBurst(x, y, z);
    if (res.removed.length) audio.play(`dw_impact_${removedMaterial(res.removed)}`, hearGain(x, y, z, 250));
  };
  // Stavěč: plát nebo oprava tam, kam míří nos; pravidla jako v místnosti (hláška)
  let denyAt = -Infinity;
  const deny = (k: string): void => {
    const now = performance.now();
    if (now - denyAt < 1200) return;
    denyAt = now;
    hud.flash(t(`build.${k}` as I18nKey), '#ff8a7a');
  };
  /** Proč stavět nejde (klíč hlášky), nebo null; aim = kam stavěč míří */
  const buildCheck = (aim: BuildAim | null, x: number, y: number, z: number, tower: boolean): string | null => {
    const g = net.fight?.game, me = net.fighter, w = sim.weapons;
    if (g?.ot) return 'ot';
    if (!aim || (aim.kind === 'plate' && Math.hypot(aim.x - x, aim.y - y, aim.z - z) < 3)) return 'none';
    if (tower) {
      if (aim.kind !== 'plate' || !g || !me) return 'none';
      if (g.towers[me.team - 1]) return 'towerUp';
      if (w.plates < BUILD.TOWER_COST) return 'empty';
    } else if (w.plates < (aim.kind === 'plate' ? 1 : BUILD.REPAIR_COST)) return 'empty';
    return aim.kind === 'plate' && g && me ? buildRule(g.arena, me.team, aim.x, aim.y, aim.z) : null;
  };
  const build = (x: number, y: number, z: number, dx: number, dy: number, dz: number, tower: boolean): void => {
    const w = sim.weapons;
    const aim = aimBuild(world.exact.nodeAt, x, y, z, dx, dy, dz);
    const no = buildCheck(aim, x, y, z, tower);
    if (no) { deny(no); return; }
    if (tower) {
      // pata věže v buňce nad terénem; místnost ji potvrdí událostí 'tower'
      net.tower(aim!.x, aim!.y, aim!.z);
      w.plates -= BUILD.TOWER_COST;
      return;
    }
    if (!aim) return;
    const cost = aim.kind === 'plate' ? 1 : BUILD.REPAIR_COST;
    const op = aim.kind === 'plate' ? plateOp(aim.x, aim.y, aim.z, aim.axis) : repairOp(aim.x, aim.y, aim.z, BUILD.REPAIR_R);
    // oprava bez poškozeného pancíře nic nestojí
    if (aim.kind === 'repair' && !applyOp(world.exact, op).batch.length) return;
    if (!net.edit(op)) return;
    w.plates -= cost;
    if (!net.client) { const res = applyOp(world.exact, op); if (res.batch.length) chunks.invalidate(world.setNodes(res.batch)); }
    audio.play('dw_impact_crystal', 0.5, 0.15);
  };
  const explodeVoxels = (x: number, y: number, z: number, r: number): void => {
    const res = dig(capsuleOp(x, y, z, x, y, z, r));
    debris.spawn(res.removed, x, y, z, 3 + Math.floor(r * 2));
    effects.fireBurst(x, y, z);
  };

  // Zvuky monster: smyčka u nejbližších tvorů v doslechu
  const creatureLoops = new Map<number, LoopSound>();
  const MAX_LOOPS = 6;
  const updateCreatureSounds = (): void => {
    const p = rig.camera.globalPosition;
    const near = creatures.list
      .map((c) => ({ c, d: Math.hypot(c.pos.x - p.x, c.pos.y - p.y, c.pos.z - p.z) }))
      .filter((e) => e.d < e.c.def.hear)
      .sort((a, b) => a.d - b.d).slice(0, MAX_LOOPS);
    const keep = new Set(near.map((e) => e.c.id));
    for (const [id, l] of creatureLoops) if (!keep.has(id)) { l.stop(); creatureLoops.delete(id); }
    for (const { c } of near) {
      let l = creatureLoops.get(c.id);
      if (!l) {
        const nl = audio.loop(`dw_creature_${c.species}`, 0.8, c.def.hear);
        if (!nl) continue;
        creatureLoops.set(c.id, l = nl);
      }
      l.setPos(c.pos.x, c.pos.y, c.pos.z);
    }
  };

  const blips: Blip[] = [];
  /** Radar na dohled (M6): bod je do SIGHT_R od živé lodi mého týmu, nebo do TOWER_R od naší věže */
  const mates: Vec3[] = [];
  const seen = (p: { x: number; y: number; z: number }, g: FlagGame, team: number): boolean => {
    mates.length = 0;
    for (const sh of match.ships.values()) if (sh.team === team && !sh.sim.dead) mates.push(sh.sim.ship.pos);
    return inSight(p, mates, g.towers[team - 1]);
  };
  const collectBlips = (): Blip[] => {
    blips.length = 0;
    for (const c of creatures.list) {
      if (c.species === 'whale') blips.push({ x: c.pos.x, z: c.pos.z, color: '#cfe8f8', size: 10 });
      else blips.push({ x: c.pos.x, z: c.pos.z, color: '#ff6a50', size: 7 });
    }
    if (sim.race) blips.push({ x: sim.race.rabbit.pos.x, z: sim.race.rabbit.pos.z, color: '#ffd75e', size: 9 });
    for (const m of marks.values()) blips.push({ x: m.x, z: m.z, color: '#5ee0ff', size: 8 });
    for (const fl of net.fight?.game?.flags ?? []) if (net.flagPos(fl, flagAt)) blips.push({ x: flagAt.x, z: flagAt.z, color: TEAM_COLOR[fl.team], size: 12 });
    const core = net.fight?.def?.core;
    if (core) blips.push({ x: core.x, z: core.z, color: TEAM_COLOR[1], size: 13 });
    const g = net.fight?.game, mine = match.localShip.team;
    // věže: vlastní vždy, cizí jen na dohled
    for (const [i, tw] of (g?.towers ?? []).entries()) if (tw && (i + 1 === mine || seen(tw, g!, mine))) blips.push({ x: tw.x, z: tw.z, color: TEAM_COLOR[(i + 1) as 1 | 2], size: 11 });
    for (const sh of match.ships.values()) {
      if (sh.id === match.localId || sh.sim.dead) continue;
      // zápas o vlajku: soupeř jen na dohled týmu nebo radarové věže
      if (g && sh.team !== mine && !seen(sh.sim.ship.pos, g, mine)) continue;
      blips.push({ x: sh.sim.ship.pos.x, z: sh.sim.ship.pos.z, color: TEAM_COLOR[sh.team], size: 8 });
    }
    return blips;
  };

  const aimEl = document.getElementById('aim')!;
  const noseEl = document.getElementById('nose')!;
  const frame = emptyInput();
  let acc = 0;
  const rPos = vec3(), rAtt = quat(), camAtt = quat(), tmp = vec3(), ghostDir = vec3();
  const wv = new Vector3();
  let statT = 0, frames = 0, worstMs = 0, fxT = 0, ringT = 0, hitT = 0;
  const shipRespawned = new Set<number>();
  const toScreen = (x: number, y: number, z: number): { x: number; y: number } | null => {
    const cp = rig.camera.globalPosition, fwd = rig.camera.getDirection(Vector3.Forward(scene.useRightHandedSystem));
    if ((x - cp.x) * fwd.x + (y - cp.y) * fwd.y + (z - cp.z) * fwd.z <= 0) return null;
    wv.set(x, y, z);
    const p = Vector3.TransformCoordinates(wv, scene.getTransformMatrix());
    return { x: ((p.x + 1) / 2) * canvas.clientWidth, y: ((1 - p.y) / 2) * canvas.clientHeight };
  };

  const renderFrame = (): void => {
    // natáčení: přesně jeden tick na snímek, bez interpolace
    const dt = shot ? TICK_DT : Math.min(engine.getDeltaTime() / 1000, 0.25);
    if (shot) acc = 0;
    acc += dt;
    let ticks = Math.floor(acc / TICK_DT);
    if (ticks > 5) { ticks = 5; acc = ticks * TICK_DT; }
    input.poll();
    sim.weapons.setTools(toolsFor());
    for (let k = 0; k < ticks; k++) {
      snapPrev();
      shipsView.snap();
      input.frameTicks(frame, k, ticks, TICK_DT);
      match.tick(frame, tilt(), TICK_DT);
      if (sim.race) daily.sample(sim.race.time, sim.ship.pos);
      // monstra počítá správce (nebo hra mimo místnost); ostatní kreslí jeho
      if (net.localMonsters) {
        others.length = 0;
        for (const m of match.ships.values()) if (m.remote) others.push(m.sim.ship.pos);
        creatures.step(TICK_DT, sim.ship.pos, others);
      } else creatures.stepRemote(TICK_DT);
      for (const sh of match.ships.values()) for (const b of sh.sim.weapons.bullets) if (b.alive) effects.tracer(b.x, b.y, b.z);
      fxT += TICK_DT;
      if (sim.race && fxT >= 0.1) {
        const r = sim.race.rabbit.pos;
        effects.trail(r.x, r.y, r.z);
        ringT -= fxT;
        if (ringT <= 0 && !sim.race.finished && sim.race.cpHit < sim.race.cpIndices.length) {
          ringT = 2;
          const idx = sim.race.cpIndices[sim.race.cpHit], cp = sim.race.route.points[idx];
          const n = sim.race.route.points.length, seg = Math.min(idx, n - 2);
          const tg = tangent(sim.race.route, seg, idx <= seg ? 0 : 1);
          effects.ring(cp.x, cp.y, cp.z, tg.x, tg.y, tg.z);
        }
      }
      if (fxT >= 0.1) fxT = 0;
    }
    chat.update(dt, performance.now() / 1000);
    for (const f of creatures.fx) effects.creature(f.fx, f.x, f.y, f.z);
    creatures.fx.length = 0;
    acc -= ticks * TICK_DT;
    let respawned = false;
    for (const e of sim.events) {
      if (e.type === 'flash') hud.flash(e.text, e.color);
      else if (e.type === 'explode') { explodeVoxels(e.x, e.y, e.z, e.r); audio.play('dw_impact_crash', 1); }
      else if (e.type === 'shot') { audio.play('dw_shot', 0.5, 0.05); effects.muzzle(e.x, e.y, e.z); }
      else if (e.type === 'impact') boreTunnel(e.x, e.y, e.z, e.dx, e.dy, e.dz, e.r, e.len);
      else if (e.type === 'build') build(e.x, e.y, e.z, e.dx, e.dy, e.dz, e.tower);
      else if (e.type === 'carve') dig(alongOp(e.pts, e.r));
      else if (e.type === 'race_end') {
        if (daily.running) void daily.ended(e.ok, e.time, e.cp, e.cpTotal);
        else if (e.ok) net.raceResult(e.time, e.cp, e.cpTotal);
        konsole.say(e.ok ? t('race.finished', formatTime(e.time), e.cp, e.cpTotal, e.score) : t('race.failed'));
      }
      else if (e.type === 'crash') audio.play('dw_impact_crash', Math.min(1, 0.4 + e.damage / 40));
      else if (e.type === 'respawned') respawned = true;
      else if (e.type === 'hurt') net.hurt(e.damage);
    }
    sim.events.length = 0;
    if (respawned) { snapPrev(); chunks.dirty = true; }
    // ostatní lodě: jen to, co je vidět a slyšet (hlášky a závod patří místní lodi)
    shipRespawned.clear();
    for (const m of match.events) {
      if (m.type === 'ship') {
        const e = m.e;
        // střely hráčů ze sítě jen pro oko: díry od nich přijdou logem úprav
        if (e.type === 'impact' && match.ships.get(m.id)?.remote) { effects.fireBurst(e.x, e.y, e.z); continue; }
        if (e.type === 'explode') { explodeVoxels(e.x, e.y, e.z, e.r); audio.play('dw_impact_crash', hearGain(e.x, e.y, e.z, 400)); }
        else if (e.type === 'shot') { audio.play('dw_shot', 0.5 * hearGain(e.x, e.y, e.z, 300), 0.05); effects.muzzle(e.x, e.y, e.z); }
        else if (e.type === 'impact') boreTunnel(e.x, e.y, e.z, e.dx, e.dy, e.dz, e.r, e.len);
        else if (e.type === 'crash') { const q = match.ships.get(m.id)?.sim.ship.pos; if (q) audio.play('dw_impact_crash', 0.6 * hearGain(q.x, q.y, q.z, 300)); }
        else if (e.type === 'respawned') shipRespawned.add(m.id);
      } else if (m.type === 'hit') {
        effects.muzzle(m.x, m.y, m.z);
        // hráč ze sítě: zásah rozhodne místnost (potvrzení → hitConfirmed)
        if (m.remote) { if (m.by === match.localId) net.hit(m.target, m.drill); }
        else if (m.by === match.localId) { hitT = 0.12; audio.play('dw_impact_crash', 0.25, 0.2); }
      } else if (m.type === 'kill') {
        const by = match.ships.get(m.by), tg = match.ships.get(m.target);
        if (by && tg) konsole.say(t('bot.kill', by.name, tg.name));
      }
    }
    match.events.length = 0;

    // interpolace mezi dvěma posledními stavy simulace
    const alpha = acc / TICK_DT, s = sim.ship;
    rPos.x = prevPos.x + (s.pos.x - prevPos.x) * alpha;
    rPos.y = prevPos.y + (s.pos.y - prevPos.y) * alpha;
    rPos.z = prevPos.z + (s.pos.z - prevPos.z) * alpha;
    qslerp(rAtt, prevAtt, s.att, alpha);
    cameraAttitude(camAtt, rAtt, tilt());
    rig.update(rPos, camAtt, settings.view, dt);

    fighter.position.set(rPos.x, rPos.y, rPos.z);
    fighter.rotationQuaternion!.set(rAtt.x, rAtt.y, rAtt.z, rAtt.w);
    fighter.isVisible = settings.view === 'chase' && !sim.dead;
    const race = sim.race;
    rabbit.isVisible = race !== null;
    if (race) {
      const r = race.rabbit;
      rabbit.position.set(r.pos.x, r.pos.y, r.pos.z);
      rabbit.rotationQuaternion!.set(r.att.x, r.att.y, r.att.z, r.att.w);
    }
    ghostShip.isVisible = race !== null && daily.ghostPose(race.time, ghostPos, ghostAtt);
    if (ghostShip.isVisible) {
      ghostShip.position.set(ghostPos.x, ghostPos.y, ghostPos.z);
      ghostShip.rotationQuaternion!.set(ghostAtt.x, ghostAtt.y, ghostAtt.z, ghostAtt.w);
    }
    creaturesView.update(creatures.list);
    net.frame();
    fightHud.update();
    shipsView.update(alpha, rig.camera.globalPosition, toScreen, shipRespawned);

    qaxis(tmp, rAtt, 2);
    mats.setHeadlight(settings.headlight && !sim.dead, rPos.x + tmp.x * 2, rPos.y + tmp.y * 2, rPos.z + tmp.z * 2, tmp.x, tmp.y, tmp.z);

    chunks.update(rPos.x, rPos.y, rPos.z);
    const eye = rig.camera.globalPosition;
    impostors.update(eye);
    sky.update(dt, eye);
    debris.update(dt);
    particles.update(dt, rig.camera, fogD);
    {
      const f = rig.camera.getDirection(Vector3.Forward()), u = rig.camera.upVector;
      audio.setListener(eye.x, eye.y, eye.z, f.x, f.y, f.z, u.x, u.y, u.z);
    }
    updateCreatureSounds();
    audio.update(dt, rPos.x, rPos.z, seed);
    scene.render();

    // zaměřovač podle zbraně: vrták = oranžový kruh, oblouk ukazuje nádrž
    const drill = sim.weapons.weapon === 'drill';
    aimEl.classList.toggle('drill', drill);
    hitT = Math.max(0, hitT - dt);
    aimEl.classList.toggle('hit', hitT > 0);
    touch?.setWeapon(drill);
    touch?.setRollVisible(s.mode !== 'sub' || settings.control === 'direct');
    if (drill) aimEl.style.setProperty('--charge', sim.weapons.drill.toFixed(2));
    project(s.aim, aimEl);
    project(tmp, noseEl);
    {
      // opevnění: věže, náhled stavby, zásahy cizí věže vlastními střelami
      const g = net.fight?.game, w = sim.weapons;
      fortify.setTowers(g?.towers ?? null);
      fortify.update(dt);
      const building = (w.weapon === 'build' || w.weapon === 'tower') && !sim.dead;
      if (building) {
        const n = qaxis(ghostDir, s.att, 2);
        const aim = aimBuild(world.exact.nodeAt, s.pos.x, s.pos.y, s.pos.z, n.x, n.y, n.z);
        fortify.ghost(aim, w.weapon === 'tower', !buildCheck(aim, s.pos.x, s.pos.y, s.pos.z, w.weapon === 'tower'));
      } else fortify.ghost(null, false, false);
      const enemy = g ? g.towers[2 - match.localShip.team] : null;
      if (enemy) {
        const cy = enemy.y - 0.5 + BUILD.TOWER_HEIGHT / 2;
        for (const b of w.bullets) {
          if (!b.alive || Math.hypot(b.x - enemy.x, (b.y - cy) / 2, b.z - enemy.z) > BUILD.TOWER_HIT_R) continue;
          b.alive = false;
          effects.fireBurst(b.x, b.y, b.z);
          net.towerHit((3 - match.localShip.team) as 1 | 2, b.drill);
          hitT = 0.12;
        }
      }
      // Obrana ostrova: vlastní střely proti monstrům (hlava a články); zásah rozhodne místnost
      if (net.fight?.def && creatures.list.length) {
        for (const b of w.bullets) {
          if (!b.alive) continue;
          // úsečka, kterou kulka uletěla za snímek
          const ax = b.x - b.vx * dt, ay = b.y - b.vy * dt, az = b.z - b.vz * dt, dx = b.x - ax, dy = b.y - ay, dz = b.z - az, dd = dx * dx + dy * dy + dz * dz;
          const near = (p: Vec3, r: number): boolean => {
            let k = dd > 0 ? ((p.x - ax) * dx + (p.y - ay) * dy + (p.z - az) * dz) / dd : 0;
            k = k < 0 ? 0 : k > 1 ? 1 : k;
            return Math.hypot(ax + dx * k - p.x, ay + dy * k - p.y, az + dz * k - p.z) <= r;
          };
          const c = creatures.list.find((q) => near(q.pos, q.def.headSize * 0.7 + WEAPON.HIT_RADIUS * 0.5) || q.segs.some((sg) => near(sg.pos, sg.sx * 0.6 + 0.5)));
          if (!c) continue;
          b.alive = false;
          effects.fireBurst(b.x, b.y, b.z);
          net.mobHit(c.id, b.drill);
        }
      }
    }
    const bl = collectBlips();
    hud.update(sim, settings, bl, gamepad.active || capPad);
    if (!gpEl.classList.contains('hidden')) gpEl.textContent = `${gamepad.debug()}\n${gyro.debug(gamepad.held(PAD_GYRO_HOLD))}`;
    map.draw(s.pos.x, s.pos.z, headingAngle(s.att), bl);
    if (race && !race.finished) projectPoint(race.nextCheckpoint, hud.raceWp, true);
    else hud.raceWp.style.display = 'none';
    const nowMs = performance.now();
    for (const [id, m] of marks) {
      if (nowMs > m.until) { m.el.remove(); marks.delete(id); continue; }
      projectPoint(m, m.el, true, m.name);
    }
    {
      const g = net.fight?.game, me = net.fighter, carrying = net.carrying, cid = net.client?.id;
      // soupeřova vlajka (Obléhání: i ta bráněná), pokud ji nenesu já
      const enemy = g?.flags.find((f) => g.mode === 'siege' || f.team !== me?.team);
      if (enemy && !(enemy.s === 1 && enemy.by === cid) && net.flagPos(enemy, flagAt)) projectPoint(flagAt, flagEl, true, t('siege.flag'));
      else flagEl.style.display = 'none';
      // CTF: naše vlajka, když není doma (honit nosiče, vrátit ji)
      const own = g?.mode === 'ctf' ? g.flags.find((f) => f.team === me?.team) : undefined;
      if (own && own.s !== 0 && net.flagPos(own, flagAt)) projectPoint(flagAt, ownEl, true, t('ctf.own'));
      else ownEl.style.display = 'none';
      // cíl: vlastní tyč, když útočíme (Obléhání) nebo nesu vlajku (CTF)
      const def = net.fight?.def;
      if (def) projectPoint(def.core, goalEl, true, `${t('def.core')} ${Math.ceil(def.hp / def.max * 100)} %`);
      else if (g && me && (g.mode === 'siege' ? me.team !== g.def : carrying)) projectPoint(g.arena.spot[me.team - 1], goalEl, true, t('siege.goal'));
      else goalEl.style.display = 'none';
      dropBtn.classList.toggle('hidden', !carrying);
    }

    frames++;
    worstMs = Math.max(worstMs, engine.getDeltaTime());
    statT += dt;
    if (statT >= 0.5) {
      if (settings.stats) {
        statsEl.textContent =
          `${(frames / statT).toFixed(0)} FPS · max ${worstMs.toFixed(0)} ms · ${instr.drawCallsCounter.current} DC\n`
          + `${((chunks.stats.quads * 2 + impostors.triangles) / 1000).toFixed(0)}k tri · ${chunks.stats.meshes} meshů · ${impostors.count} impostorů`
          + ` · fronta ${chunks.stats.queued}+${chunks.stats.running} · job ${chunks.stats.jobMs.toFixed(1)} ms\n`
          + `${creatures.count} tvorů · ${shipsView.count} lodí · ${particles.count} částic · ${debris.count} sutin · ${world.edits.size} editací\n`
          + `${engine.getRenderWidth()}×${engine.getRenderHeight()} · ${settings.quality} · ${audio.format}${gamepad.connected ? ` · ${gamepad.id.slice(0, 24)}` : ''}`
          + (net.summary ? `\n${net.summary}` : '');
      }
      statT = 0; frames = 0; worstMs = 0; chunks.stats.uploadMs = 0;
    }
  };
  if (shot) {
    hudRoot.classList.add('capture');
    if (hudMode === 'off') hudRoot.classList.add('capture-off');
    if (capPad) hudRoot.classList.add('pad');
    hideStart();
    startCapture(shot, {
      input, dt: TICK_DT, frame: renderFrame,
      run: (line) => runCommand(line, cmdCtx),
      tap: (k) => {
        if (k === 'weapon') cycleWeapon();
        else if (k === 'view') toggleView();
        else if (k === 'mode') toggleMode();
        else toggleSetting('headlight');
      },
      settle: () => { chunks.update(rPos.x, rPos.y, rPos.z); return chunks.busy; },
      render: () => scene.render(),
      ship: () => sim.ship,
      solid: world.isSolid,
      prey: (kind) => {
        let best: Vec3 | null = null, bd = Infinity;
        const p = sim.ship.pos;
        const take = (q: Vec3): void => {
          const d = (q.x - p.x) ** 2 + (q.y - p.y) ** 2 + (q.z - p.z) ** 2;
          if (d < bd) { bd = d; best = q; }
        };
        if (kind === 'bot') {
          // místo kousek za botem: záběr „sedím mu na ocase“
          for (const m of match.ships.values()) {
            if (m.id === match.localId || m.sim.dead) continue;
            const q = m.sim.ship.pos, f = qaxis(vec3(), m.sim.ship.att, 2);
            take(vec3(q.x - f.x * 22, q.y - f.y * 22 + 3, q.z - f.z * 22));
          }
        }
        else for (const c of creatures.list) if (c.species.startsWith(kind)) take(c.pos);
        return best;
      },
      islandOf: (b) => nearestIslandOfBiome(sim.ship.pos.x, sim.ship.pos.z, b, seed)?.isl ?? null,
    });
  } else engine.runRenderLoop(renderFrame);

  function project(dir: Vec3, elm: HTMLElement): void {
    const cam = rig.camera;
    const cp = cam.globalPosition;
    wv.set(rPos.x + dir.x * 200, rPos.y + dir.y * 200, rPos.z + dir.z * 200);
    const fwd = cam.getDirection(Vector3.Forward(scene.useRightHandedSystem));
    if ((wv.x - cp.x) * fwd.x + (wv.y - cp.y) * fwd.y + (wv.z - cp.z) * fwd.z <= 0) { elm.style.display = 'none'; return; }
    const p = Vector3.TransformCoordinates(wv, scene.getTransformMatrix());
    elm.style.display = '';
    elm.style.transform = `translate(${((p.x + 1) / 2) * canvas.clientWidth}px, ${((1 - p.y) / 2) * canvas.clientHeight}px)`;
  }

  function projectPoint(pt: Vec3, elm: HTMLElement, withDist: boolean, label = ''): void {
    const cam = rig.camera, cp = cam.globalPosition;
    const fwd = cam.getDirection(Vector3.Forward(scene.useRightHandedSystem));
    if ((pt.x - cp.x) * fwd.x + (pt.y - cp.y) * fwd.y + (pt.z - cp.z) * fwd.z <= 0) { elm.style.display = 'none'; return; }
    wv.set(pt.x, pt.y, pt.z);
    const p = Vector3.TransformCoordinates(wv, scene.getTransformMatrix());
    elm.style.display = '';
    elm.style.transform = `translate(${((p.x + 1) / 2) * canvas.clientWidth}px, ${((1 - p.y) / 2) * canvas.clientHeight}px)`;
    if (withDist) {
      const m = `${Math.round(Math.hypot(pt.x - rPos.x, pt.y - rPos.y, pt.z - rPos.z))} m`;
      const d = label ? `${label} · ${m}` : m;
      let sp = elm.firstElementChild as HTMLElement | null;
      if (!sp) { sp = document.createElement('span'); elm.append(sp); }
      if (sp.textContent !== d) sp.textContent = d;
    }
  }

  // displej nezhasíná ani při hře jen ovladačem (zámek při skrytí karty padá)
  async function keepAwake(): Promise<void> {
    try { await (navigator as Navigator & { wakeLock?: { request(t: 'screen'): Promise<unknown> } }).wakeLock?.request('screen'); }
    catch { /* nepodporováno nebo zamítnuto */ }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && start.classList.contains('hidden')) void keepAwake();
  });

  addEventListener('resize', () => engine.resize());
  (window as unknown as { bw: unknown }).bw = { engine, scene, sim, match, net, chunks, impostors, settings, input, instr, world, audio, map, panel, creatures, particles, debris, chat };
}

boot().catch((e) => {
  console.error(e);
  document.getElementById('error')!.textContent = String(e);
});
