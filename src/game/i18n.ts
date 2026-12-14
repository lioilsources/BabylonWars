// Překlady cs/en. Angličtina je zdrojový jazyk (jako v Luanti), čeština
// odpovídá dw_core.cs.tr. Klíče jsou krátké identifikátory, @1… parametry.
export type Lang = 'cs' | 'en';

const en = {
  'mode.sub': 'SUBMARINE', 'mode.fighter': 'FIGHTER',
  'mode.subHelp': 'SUBMARINE: WASD move, mouse heading, Space/Shift up/down. Tricks and boost are off.',
  'mode.fighterHelp': 'FIGHTER: W/S throttle, mouse aims, A/D bank, Q/E roll.',
  'mode.space': '6DoF FIGHTER',
  'mode.spaceHelp': '6DoF FIGHTER: W/S forward/back, A/D strafe, Space/Shift up/down, mouse pitch/yaw, Q/E roll.',
  'hud.modeKey': 'M switches', 'weapon.gun': 'CANNON', 'weapon.drill': 'DRILL',
  'update.ready': 'New version — tap to reload',
  'headlight.on': 'Headlight on.', 'headlight.off': 'Headlight off.',
  'music.on': 'Music on.', 'music.off': 'Music off.',
  'radar.on': 'Radar ON.', 'radar.off': 'Radar OFF.',
  'hud.score': 'SCORE', 'hud.bank': 'BANK',
  'start.title': 'DoggioWars', 'start.click': 'Click to fly', 'start.tap': 'Tap to fly',
  'help.keys': 'Mouse aims · W/S throttle · A/D bank (sub, 6DoF: strafe) · Space/Shift up/down · Q/E roll · F / right button boost · LMB fire · wheel / 1 / 2 cannon / drill',
  'help.keys2': 'M sub/fighter/6DoF · Z map · L headlight · V view · C controls · T horizon · O quality · R home · G marker · H quick chat · Tab score · Esc settings · / commands',
  'menu.settings': 'Settings', 'menu.map': 'Map', 'menu.mode': 'Mode', 'menu.weapon': 'Weapon', 'menu.respawn': 'Home', 'menu.console': '/',
  'set.title': 'Settings', 'set.close': 'Back to game',
  'about.title': 'About & licences',
  'about.text': 'DoggioWars © 2026 lioilsources. Code MIT, textures, model and sounds CC BY-SA 4.0 (original work; music and sound effects AI-generated with ACE-Step 1.5 and MOSS-SoundEffect). Engine Babylon.js (Apache-2.0), app shell Capacitor (MIT).',
  'about.source': 'Source code', 'about.privacy': 'Privacy',
  'set.lang': 'Language', 'set.mode': 'Craft', 'set.control': 'Controls',
  'set.horizonTilt': 'Horizon tilt (fighter)', 'set.subTilt': 'Horizon tilt (sub)',
  'set.view': 'View', 'set.zoom': 'Zoom (field of view)', 'set.quality': 'Quality', 'set.mouseSens': 'Mouse sensitivity', 'set.invertY': 'Invert Y',
  'set.music': 'Music', 'set.musicVolume': 'Music volume', 'set.sfxVolume': 'Effects volume',
  'set.headlight': 'Headlight', 'set.radar': 'Radar', 'set.attitude': 'Attitude indicator', 'set.stats': 'Performance stats',
  'opt.sub': 'submarine', 'opt.fighter': 'fighter', 'opt.space': '6DoF fighter', 'opt.free': 'free (6DoF)', 'opt.direct': 'direct', 'opt.stick': 'mouse joystick', 'opt.classic': 'classic (Luanti)',
  'opt.nose': 'cockpit', 'opt.chase': 'chase', 'opt.low': 'low', 'opt.medium': 'medium', 'opt.high': 'high',
  'webgl2': 'This game needs WebGL2.',
  'cmd.unknown': 'Unknown command: /@1. Try /help',
  'cmd.biomes': 'Biomes: @1', 'cmd.noIsland': 'No “@1” island nearby.',
  'cmd.gotoUsage': 'Usage: /goto x y z', 'cmd.modeUsage': 'Usage: /mode sub | fighter | space', 'cmd.seed': 'Seed: @1',
  'cmd.island': '/island <biome> — fly to the nearest island of a biome',
  'cmd.goto': '/goto <x> <y> <z>', 'cmd.mode': '/mode [sub|fighter|space] — submarine / fighter / 6DoF fighter',
  'cmd.seedHelp': '/seed — world seed (another world: ?seed=… in the address)',
  'cmd.music': '/music [on|off] — island music', 'cmd.headlight': '/headlight [on|off] — the fighter’s headlight',
  'cmd.radar': '/radar — toggle the island radar', 'cmd.map': '/map — fullscreen world map', 'cmd.lang': '/lang cs|en',
  'cmd.race': '/race [stop] — greyhound race: chase the golden hare!',
  'race.started': 'Race started — follow the hare!', 'race.cancelled': 'Race cancelled.', 'race.none': 'No race is running.',
  'race.running': 'A race is already running — end it with /race stop.',
  'race.finished': 'Race finished in @1! Checkpoints @2/@3, score @4.', 'race.failed': 'Race failed — fighter destroyed.',
  'race.info': 'HARE @1 m  ·  CP @2/@3',
  'cmd.monster': '/monster <species> — spawn a monster nearby', 'cmd.monsters': 'Species: @1',
  'cmd.bot': '/bot [1–8] [ally] | off — target ships circling the nearest island',
  'cmd.room': '/room [code] | off — fly together: new room, join one, or leave',
  'net.none': 'Multiplayer is not available in this build (no room server).',
  'net.joining': 'Connecting to room @1…', 'net.online': 'Room @1 · pilots: @2 · link: @3',
  'net.joined': 'Pilot @1 joined', 'net.left': 'Pilot @1 left', 'net.lost': 'Connection lost, reconnecting…',
  'net.retry': 'Reconnecting…', 'net.failed': 'Could not connect to the room.', 'net.proto': 'Someone in the room has a different version. Update the game.',
  'net.full': 'The room is full (8 pilots).', 'net.off': 'You left the room.', 'net.badCode': 'Room code is 5 characters, e.g. /room K7MPX',
  'net.status': 'Room @1 (@2). /room off leaves.',
  'net.race': '@1 starts a race in @2 s — everyone to the start line!', 'net.raceGo': 'GO! Follow the golden hare.',
  'net.result': '@1 finished in @2 (place @3)',
  'lobby.solo': 'Fly solo', 'lobby.together': 'Play together', 'lobby.stats': 'Online @1 · open games: @2',
  'lobby.empty': 'Nobody online now — Play together opens a game others will join.',
  'lobby.down': 'Lobby unavailable — invite friends with a link (Invite).', 'lobby.old': 'A new version is out — reload the game.',
  'lobby.game': '@1 · @2/8', 'lobby.join': 'Join',
  'inv.title': 'Invite a friend', 'inv.text': 'Pilots in the room: @1. Scan the QR code or send the link.',
  'inv.share': 'Share', 'inv.shareText': 'Fly with me in DoggioWars, room @1', 'inv.copy': 'Copy link', 'inv.copied': 'Copied ✓',
  'inv.leave': 'Leave room', 'inv.close': 'Close', 'menu.invite': 'Invite',
  'say.0': 'Come to me!', 'say.1': 'Help!', 'say.2': 'Attack!', 'say.3': 'On my way', 'say.4': 'Thanks!', 'say.5': 'Nice!',
  'menu.says': 'Chat', 'net.idle': 'Removed from the room for inactivity. Move to rejoin.', 'net.notInRoom': 'You are not in a room (Invite or Play together).',
  'mark.own': 'Marker placed', 'mark.from': '@1 placed a marker',
  'menu.fight': 'Skirmish', 'cmd.fight': '/fight — team skirmish for the whole room (10 min, most kills wins)',
  'net.fight': 'Skirmish starts in @1 s — you are on team @2 (1 blue, 2 red)!', 'net.fightJoin': 'Skirmish in progress — you joined team @2 (1 blue, 2 red).',
  'net.fightGo': 'FIGHT! Shoot down the other team.', 'net.fightBusy': 'A skirmish is already running (Tab = scoreboard).',
  'fight.title': 'Skirmish', 'fight.in': 'starts in @1 s', 'fight.back': 'Back in @1 s', 'fight.crashed': 'crashed',
  'fight.blue': 'BLUE', 'fight.red': 'RED', 'fight.won': 'Victory!', 'fight.lost': 'Defeat', 'fight.draw': 'Draw',
  'fight.pilot': 'Pilot', 'fight.kills': 'Kills', 'fight.deaths': 'Deaths',
  'fight.role': '@1: hull @2, speed @3', 'fight.next': 'Next life: @1',
  'fight.role.sub': 'BUILDER', 'fight.role.space': 'ENGINEER', 'fight.role.fighter': 'RUNNER',
  'bot.added': 'Bots added: @1 (red, shoot them down)', 'bot.addedAlly': 'Allied bots added: @1 (blue)',
  'bot.full': 'No room: at most 8 bots', 'bot.cleared': 'Bots removed: @1', 'bot.kill': '@1 shot down @2',
  'cmd.bridge': '/bridge <url>|off — Twitch chat via the chatbridge service', 'cmd.chatoff': '/chatoff — stop chat actions and clear what chat spawned',
  'cmd.chaton': '/chaton — resume chat actions',
  'chat.off': 'Chat actions OFF, world cleared.', 'chat.on': 'Chat actions ON.',
  'chat.status': 'chatbridge: @1 (@2)', 'chat.none': 'chatbridge off. Usage: /bridge <url>',
  'hud.modePad': 'D-pad ↑ switches', 'start.pad': 'Press A to fly',
  'mode.subHelpPad': 'SUBMARINE: left stick move, right stick heading, L1/L2 up/down, R2 fire.',
  'mode.fighterHelpPad': 'FIGHTER: left stick throttle and bank, right stick aims, L1/L2 nose up/down, R1 + right stick roll, A / L3 boost.',
  'mode.spaceHelpPad': '6DoF FIGHTER: left stick forward/strafe, L1/L2 up/down, right stick pitch/yaw, R1 + right stick roll, A / L3 boost.',
  'help.pad': 'Controller: left stick move · right stick look · L1 / L2 up / down · R1 + right stick roll · R2 fire · A / L3 boost · Y weapon · X headlight · R3 view',
  'help.pad2': 'D-pad ↑ mode · ↓ marker · ← quick chat · → skirmish · ⋯ map · ≡ settings · B back',
  'set.padSens': 'Stick sensitivity', 'cmd.gp': '/gp — controller diagnostics (axes and buttons live)',
  'set.gyroAim': 'Gyro aiming (controller)', 'set.gyroSens': 'Gyro sensitivity',
  'gyro.tap': 'Tap the screen to allow the gyroscope.', 'gyro.denied': 'Gyroscope not available or not allowed.',
  'help.gyro': 'Gyro: tilt the phone to aim (like taking a photo) · hold R3 = gyro pauses, re-centre your hands',
};

type Key = keyof typeof en;

const cs: Record<Key, string> = {
  'mode.sub': 'PONORKA', 'mode.fighter': 'STÍHAČKA',
  'mode.subHelp': 'PONORKA: WASD pohyb, myš kurz, Space/Shift nahoru/dolů. Triky a boost vypnuty.',
  'mode.fighterHelp': 'STÍHAČKA: W/S plyn, myš míří, A/D náklon, Q/E výkrut.',
  'mode.space': 'STÍHAČKA 6DoF',
  'mode.spaceHelp': 'STÍHAČKA 6DoF: W/S vpřed/vzad, A/D úkrok, Space/Shift nahoru/dolů, myš sklon/kurz, Q/E výkrut.',
  'hud.modeKey': 'M přepne', 'weapon.gun': 'KANÓN', 'weapon.drill': 'VRTÁK',
  'update.ready': 'Nová verze — ťukni pro obnovení',
  'headlight.on': 'Světlomet zapnut.', 'headlight.off': 'Světlomet vypnut.',
  'music.on': 'Hudba zapnuta.', 'music.off': 'Hudba vypnuta.',
  'radar.on': 'Radar ZAP.', 'radar.off': 'Radar VYP.',
  'hud.score': 'SKÓRE', 'hud.bank': 'NÁKLON',
  'start.title': 'DoggioWars', 'start.click': 'Klikni a leť', 'start.tap': 'Ťukni a leť',
  'help.keys': 'Myš míří · W/S plyn · A/D náklon (ponorka a 6DoF úkrok) · Space/Shift nahoru/dolů · Q/E výkrut · F / pravé tl. boost · levé tl. střelba · kolečko / 1 / 2 kanón / vrták',
  'help.keys2': 'M ponorka/stíhačka/6DoF · Z mapa · L světlomet · V pohled · C řízení · T horizont · O kvalita · R domů · G značka · H povely · Tab skóre · Esc nastavení · / příkazy',
  'menu.settings': 'Nastavení', 'menu.map': 'Mapa', 'menu.mode': 'Režim', 'menu.weapon': 'Zbraň', 'menu.respawn': 'Domů', 'menu.console': '/',
  'set.title': 'Nastavení', 'set.close': 'Zpět do hry',
  'about.title': 'O hře a licence',
  'about.text': 'DoggioWars © 2026 lioilsources. Kód MIT, textury, model a zvuky CC BY-SA 4.0 (vlastní tvorba; hudba a efekty generované AI: ACE-Step 1.5 a MOSS-SoundEffect). Engine Babylon.js (Apache-2.0), obálka aplikace Capacitor (MIT).',
  'about.source': 'Zdrojový kód', 'about.privacy': 'Soukromí',
  'set.lang': 'Jazyk', 'set.mode': 'Stroj', 'set.control': 'Řízení',
  'set.horizonTilt': 'Náklon horizontu (stíhačka)', 'set.subTilt': 'Náklon horizontu (ponorka)',
  'set.view': 'Pohled', 'set.zoom': 'Zoom (zorné pole)', 'set.quality': 'Kvalita', 'set.mouseSens': 'Citlivost myši', 'set.invertY': 'Obrátit osu Y',
  'set.music': 'Hudba', 'set.musicVolume': 'Hlasitost hudby', 'set.sfxVolume': 'Hlasitost efektů',
  'set.headlight': 'Světlomet', 'set.radar': 'Radar', 'set.attitude': 'Vodováha', 'set.stats': 'Výkon (FPS)',
  'opt.sub': 'ponorka', 'opt.fighter': 'stíhačka', 'opt.space': 'stíhačka 6DoF', 'opt.free': 'volné (6DoF)', 'opt.direct': 'přímé', 'opt.stick': 'myš jako joystick', 'opt.classic': 'klasické (Luanti)',
  'opt.nose': 'z kokpitu', 'opt.chase': 'zezadu', 'opt.low': 'nízká', 'opt.medium': 'střední', 'opt.high': 'vysoká',
  'webgl2': 'Tahle hra potřebuje WebGL2.',
  'cmd.unknown': 'Neznámý příkaz: /@1. Zkus /help',
  'cmd.biomes': 'Biomy: @1', 'cmd.noIsland': 'Žádný ostrov „@1“ v okolí.',
  'cmd.gotoUsage': 'Použití: /goto x y z', 'cmd.modeUsage': 'Použití: /mode sub | fighter | space', 'cmd.seed': 'Seed: @1',
  'cmd.island': '/island <biom> — přílet k nejbližšímu ostrovu biomu',
  'cmd.goto': '/goto <x> <y> <z>', 'cmd.mode': '/mode [sub|fighter|space] — ponorka / stíhačka / stíhačka 6DoF',
  'cmd.seedHelp': '/seed — seed světa (jiný svět: ?seed=… v adrese)',
  'cmd.music': '/music [on|off] — hudba ostrovů', 'cmd.headlight': '/headlight [on|off] — světlomet stíhačky',
  'cmd.radar': '/radar — zapne/vypne radar ostrovů', 'cmd.map': '/map — celoobrazovková mapa', 'cmd.lang': '/lang cs|en',
  'cmd.race': '/race [stop] — chrtí závod: leť za zlatým zajícem!',
  'race.started': 'Závod začal — následuj zajíce!', 'race.cancelled': 'Závod zrušen.', 'race.none': 'Žádný závod neběží.',
  'race.running': 'Závod už běží — ukonči ho přes /race stop.',
  'race.finished': 'Závod dokončen za @1! Checkpointy @2/@3, skóre @4.', 'race.failed': 'Závod nedokončen — stíhačka zničena.',
  'race.info': 'ZAJÍC @1 m  ·  CP @2/@3',
  'cmd.monster': '/monster <druh> — spawne monstrum poblíž', 'cmd.monsters': 'Druhy: @1',
  'cmd.bot': '/bot [1–8] [ally] | off — cvičné lodě kroužící kolem nejbližšího ostrova',
  'cmd.room': '/room [kód] | off — létání spolu: nová místnost, připojení, odchod',
  'net.none': 'Hra pro víc hráčů není v tomto sestavení dostupná (chybí server místností).',
  'net.joining': 'Připojuji se do místnosti @1…', 'net.online': 'Místnost @1 · pilotů: @2 · odkaz: @3',
  'net.joined': 'Přiletěl pilot @1', 'net.left': 'Pilot @1 odletěl', 'net.lost': 'Spojení spadlo, připojuji znovu…',
  'net.retry': 'Připojuji znovu…', 'net.failed': 'Do místnosti se nepodařilo připojit.', 'net.proto': 'Někdo v místnosti má jinou verzi. Aktualizuj hru.',
  'net.full': 'Místnost je plná (8 pilotů).', 'net.off': 'Místnost opuštěna.', 'net.badCode': 'Kód místnosti má 5 znaků, např. /room K7MPX',
  'net.status': 'Místnost @1 (@2). /room off ji opustí.',
  'net.race': '@1 startuje závod za @2 s — všichni na start!', 'net.raceGo': 'START! Leť za zlatým zajícem.',
  'net.result': '@1 dojel za @2 (@3. místo)',
  'lobby.solo': 'Letět sám', 'lobby.together': 'Hrát spolu', 'lobby.stats': 'Online @1 · otevřené hry: @2',
  'lobby.empty': 'Teď nikdo nehraje — „Hrát spolu“ založí hru, ke které se ostatní přidají.',
  'lobby.down': 'Lobby je nedostupné — pozvi kamarády odkazem (Pozvat).', 'lobby.old': 'Vyšla nová verze — načti hru znovu.',
  'lobby.game': '@1 · @2/8', 'lobby.join': 'Přidat se',
  'inv.title': 'Pozvi kamaráda', 'inv.text': 'Pilotů v místnosti: @1. Naskenuj QR kód nebo pošli odkaz.',
  'inv.share': 'Sdílet', 'inv.shareText': 'Leť se mnou v DoggioWars, místnost @1', 'inv.copy': 'Kopírovat odkaz', 'inv.copied': 'Zkopírováno ✓',
  'inv.leave': 'Opustit místnost', 'inv.close': 'Zavřít', 'menu.invite': 'Pozvat',
  'say.0': 'Ke mně!', 'say.1': 'Pomoc!', 'say.2': 'Útok!', 'say.3': 'Letím tam', 'say.4': 'Díky!', 'say.5': 'Super!',
  'menu.says': 'Povely', 'net.idle': 'Vyřazen z místnosti pro nečinnost. Pohni se a připojíš se znovu.', 'net.notInRoom': 'Nejsi v místnosti (Pozvat nebo Hrát spolu).',
  'mark.own': 'Značka umístěna', 'mark.from': '@1 umístil značku',
  'menu.fight': 'Přestřelka', 'cmd.fight': '/fight — týmová přestřelka pro celou místnost (10 min, vyhrává víc sestřelů)',
  'net.fight': 'Přestřelka začne za @1 s — jsi v týmu @2 (1 modří, 2 červení)!', 'net.fightJoin': 'Běží přestřelka — přidal ses k týmu @2 (1 modří, 2 červení).',
  'net.fightGo': 'BOJ! Sestřel druhý tým.', 'net.fightBusy': 'Přestřelka už běží (Tab = tabulka skóre).',
  'fight.title': 'Přestřelka', 'fight.in': 'začne za @1 s', 'fight.back': 'Návrat za @1 s', 'fight.crashed': 'havaroval',
  'fight.blue': 'MODŘÍ', 'fight.red': 'ČERVENÍ', 'fight.won': 'Vítězství!', 'fight.lost': 'Prohra', 'fight.draw': 'Remíza',
  'fight.pilot': 'Pilot', 'fight.kills': 'Sestřely', 'fight.deaths': 'Smrti',
  'fight.role': '@1: trup @2, rychlost @3', 'fight.next': 'Po návratu: @1',
  'fight.role.sub': 'STAVITEL', 'fight.role.space': 'ŽENISTA', 'fight.role.fighter': 'BĚŽEC',
  'bot.added': 'Přidáno botů: @1 (červení, sestřel je)', 'bot.addedAlly': 'Přidáno spojeneckých botů: @1 (modří)',
  'bot.full': 'Plno: nejvýš 8 botů', 'bot.cleared': 'Odebráno botů: @1', 'bot.kill': '@1 sestřelil @2',
  'cmd.bridge': '/bridge <url>|off — Twitch chat přes službu chatbridge', 'cmd.chatoff': '/chatoff — vypnout akce z chatu a uklidit, co chat přivolal',
  'cmd.chaton': '/chaton — zapnout akce z chatu',
  'chat.off': 'Akce z chatu VYP, svět uklizen.', 'chat.on': 'Akce z chatu ZAP.',
  'chat.status': 'chatbridge: @1 (@2)', 'chat.none': 'chatbridge vypnutý. Použití: /bridge <url>',
  'hud.modePad': 'D-pad ↑ přepne', 'start.pad': 'Stiskni A a leť',
  'mode.subHelpPad': 'PONORKA: levá páčka pohyb, pravá páčka kurz, L1/L2 nahoru/dolů, R2 střelba.',
  'mode.fighterHelpPad': 'STÍHAČKA: levá páčka plyn a náklon, pravá páčka míří, L1/L2 nos nahoru/dolů, R1 + pravá páčka výkrut, A / L3 boost.',
  'mode.spaceHelpPad': 'STÍHAČKA 6DoF: levá páčka vpřed/úkrok, L1/L2 nahoru/dolů, pravá páčka sklon/kurz, R1 + pravá páčka výkrut, A / L3 boost.',
  'help.pad': 'Ovladač: levá páčka pohyb · pravá páčka pohled · L1 / L2 nahoru / dolů · R1 + pravá páčka výkrut · R2 střelba · A / L3 boost · Y zbraň · X světlomet · R3 pohled',
  'help.pad2': 'D-pad ↑ režim · ↓ značka · ← povely · → přestřelka · ⋯ mapa · ≡ nastavení · B zpět',
  'set.padSens': 'Citlivost páčky', 'cmd.gp': '/gp — diagnostika ovladače (osy a tlačítka živě)',
  'set.gyroAim': 'Míření gyroskopem (ovladač)', 'set.gyroSens': 'Citlivost gyra',
  'gyro.tap': 'Ťukni na obraz a povol gyroskop.', 'gyro.denied': 'Gyroskop není dostupný nebo není povolený.',
  'help.gyro': 'Gyro: natočením telefonu míříš (jako když fotíš) · držet R3 = gyro stojí, srovnej ruce',
};

const DICT: Record<Lang, Record<Key, string>> = { en, cs };
let lang: Lang = 'en';

export const defaultLang = (): Lang =>
  (typeof navigator !== 'undefined' && navigator.language?.toLowerCase().startsWith('cs') ? 'cs' : 'en');

export function setLang(l: Lang): void {
  lang = l;
  if (typeof document !== 'undefined') {
    document.documentElement.lang = l;
    for (const el of document.querySelectorAll<HTMLElement>('[data-i18n]')) el.textContent = t(el.dataset.i18n as Key);
  }
}

export const getLang = (): Lang => lang;

export function t(key: Key, ...args: (string | number)[]): string {
  let s = DICT[lang][key] ?? en[key] ?? key;
  args.forEach((a, i) => { s = s.replace(`@${i + 1}`, String(a)); });
  return s;
}

/** Hlášky simulace jsou anglicky (jako v Luanti); tady je přeložíme */
const FLASH_CS: Record<string, string> = {
  'BARREL ROLL!': 'VÝKRUT!', 'LOOPING!': 'LOOPING!', 'IMMELMANN!': 'IMMELMANN!',
  'BOOST!': 'BOOST!', 'DESTROYED! Respawn…': 'Stíhačka zničena! Respawn…',
  // race.lua / rabbit.lua (dw_core.cs.tr)
  'SLALOM! Stay on the hare': 'SLALOM! Drž se zajíce',
  'HARE: BARREL ROLL! (double-tap A/D)': 'ZAJÍC: BARREL ROLL! (dvojité A/D)',
  'HARD TURN! S+A/D = airbrake drift': 'OSTRÁ ZATÁČKA! S+A/D = airbrake drift',
  'TUNNEL! Slow down (S) and fly clean': 'TUNEL! Zpomal (S) a leť přesně',
  'CLIMB + DIVE! Shift down for extra speed': 'STOUPÁNÍ + STŘEMHLAV! Shift dolů = rychlost navíc',
  'RACE! Follow the golden hare!': 'ZÁVOD! Následuj zlatého zajíce!',
  'HARE WAITING — catch up!': 'ZAJÍC ČEKÁ — dohoň ho!',
  'HARE AT THE FINISH — fly to it!': 'ZAJÍC V CÍLI — doleť k němu!',
  'RACE FAILED': 'ZÁVOD NEDOKONČEN',
};
const FLASH_CS_RE: [RegExp, string][] = [[/^FINISH — (.*)\s+\|\s+SCORE (\d+)$/, 'CÍL — $1  |  SKÓRE $2']];
export function tFlash(text: string): string {
  if (lang !== 'cs') return text;
  for (const [re, rep] of FLASH_CS_RE) if (re.test(text)) return text.replace(re, rep);
  const m = /^(.*?)(\s*[×x]\d+)?$/.exec(text);
  const head = m?.[1] ?? text;
  return (FLASH_CS[head] ?? head) + (m?.[2] ?? '');
}

export type { Key as I18nKey };
