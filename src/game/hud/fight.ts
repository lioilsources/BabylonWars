// HUD Přestřelky (M4), Obléhání a CTF (M5): skóre týmů a čas nahoře, přehled
// sestřelů a vlajky vlevo, tabulka skóre s body (Tab, tlačítko, sama na konci
// zápasu i s nejlepším stavitelem, ženistou a běžcem). Obrana ostrova (M7):
// vlna, trup jádra a zbývající monstra nahoře, na konci odražené vlny.
import { MODES } from '../../net/codec';
import { NET, type DefenseInfo, type FlagGame } from '../../net/protocol';
import { TEAM_COLOR } from '../entities/ships-view';
import type { BoardRow, FeedLine, NetSession } from '../net/net-session';
import { t } from '../i18n';

const FEED_MS = 6000;
const END_BOARD_MS = 20_000;

const mmss = (ms: number): string => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export class FightHud {
  private bar: HTMLElement;
  private feedEl: HTMLElement;
  private boardEl: HTMLElement;
  private lines: { el: HTMLElement; until: number }[] = [];
  private boardOpen = false;
  private boardUntil = 0;
  private last = '';
  /** odveta: tlačítko na tabulce po konci zápasu */
  private again: HTMLButtonElement | null = null;
  /** Obrana ostrova: trup jádra při poslední hlášce „útočí na jádro“ a kdy byla */
  private coreSeen = 0;
  private coreNoteAt = 0;

  constructor(root: HTMLElement, private net: NetSession) {
    this.bar = el('div', 'fight-bar');
    this.feedEl = el('div', 'feed');
    this.boardEl = el('div', 'board');
    this.boardEl.className = 'hidden';
    root.append(this.bar, this.feedEl, this.boardEl);
  }

  get isBoardOpen(): boolean { return this.boardOpen; }

  /** Tab / tlačítko: tabulka skóre (jen při zápasu) */
  toggleBoard(): void {
    if (!this.net.fight && !this.boardOpen) return;
    this.boardOpen = !this.boardOpen;
    this.boardUntil = 0;
    if (this.boardOpen) this.renderBoard(this.net.board(), this.net.fight?.score ?? [0, 0], null, this.net.fight?.game, undefined, this.net.fight?.def);
    this.boardEl.classList.toggle('hidden', !this.boardOpen);
  }

  /** Hláška do přehledu (události vlajky) */
  note(text: string, team: 0 | 1 | 2): void {
    const line = document.createElement('div');
    line.textContent = `⚑ ${text}`;
    line.style.color = TEAM_COLOR[team];
    this.push(line);
  }

  feed(k: FeedLine): void {
    const line = document.createElement('div');
    if (k.mine || k.me) line.className = 'mine';
    const name = (n: string, team: number): HTMLElement => {
      const b = document.createElement('b');
      b.textContent = n;
      b.style.color = TEAM_COLOR[team as 0 | 1 | 2];
      return b;
    };
    if (k.by) line.append(name(k.by, k.byTeam), ' ✕ ', name(k.victim, k.victimTeam));
    else line.append(name(k.victim, k.victimTeam), ` ${t('fight.crashed')}`);
    this.push(line);
  }

  private push(line: HTMLElement): void {
    this.feedEl.prepend(line);
    this.lines.unshift({ el: line, until: performance.now() + FEED_MS });
    while (this.lines.length > NET.FEED) this.lines.pop()!.el.remove();
  }

  /** Konec zápasu: tabulka s výsledkem na pár sekund (Obléhání: vlajky a vítěz z místnosti) */
  over(score: [number, number], rows: BoardRow[], game?: FlagGame, win?: 0 | 1 | 2, best?: string[], def?: DefenseInfo): void {
    const me = rows.find((r) => r.me);
    const w = win ?? (score[0] === score[1] ? 0 : score[0] > score[1] ? 1 : 2);
    const res = def ? t('def.over', score[0]) : w === 0 ? t('fight.draw') : w === me?.team ? t('fight.won') : t('fight.lost');
    this.renderBoard(rows, game ? game.caps : score, res, game, best, def);
    // odveta: stejný mód a týmy, začne, až pro ni hlasuje většina hráčů v místnosti
    const b = document.createElement('button');
    b.className = 'again';
    b.textContent = t('fight.again');
    b.addEventListener('click', (e) => { e.stopPropagation(); b.blur(); b.disabled = true; this.net.rematch(); });
    this.again = b;
    this.boardEl.append(b);
    this.boardOpen = true;
    this.boardUntil = performance.now() + END_BOARD_MS;
    this.boardEl.classList.remove('hidden');
  }

  private renderBoard(rows: BoardRow[], score: [number, number], title: string | null, game?: FlagGame, best?: string[], def?: DefenseInfo): void {
    this.boardEl.replaceChildren();
    this.again = null;
    const h = document.createElement('h2');
    h.textContent = title ?? t(def ? 'def.title' : game ? (game.mode === 'ctf' ? 'ctf.title' : 'siege.title') : 'fight.title');
    const sc = document.createElement('p');
    sc.className = 'score';
    // Obrana ostrova: skóre = odražené vlny a sestřelená monstra (coop, bez týmů)
    if (def) sc.append(t('def.score', score[0], score[1]));
    else {
      if (game) sc.append(`${t('siege.caps')} `);
      sc.append(teamScore(1, score[0]), ' : ', teamScore(2, score[1]));
    }
    if (game?.mode === 'siege' && game.best.some((b) => b >= 0)) {
      sc.append(document.createElement('br'), game.best.map((b, i) => `${t(i ? 'fight.red' : 'fight.blue')} ${b >= 0 ? t('siege.time', mmss(b)) : '–'}`).join(' · '));
    }
    const tb = document.createElement('table');
    const head = tb.insertRow();
    const cols = [t('fight.pilot'), t('fight.pts'), ...(game ? [t('fight.caps')] : []), t('fight.kills'), t('fight.deaths')];
    for (const c of cols) { const th = document.createElement('th'); th.textContent = c; head.append(th); }
    for (const r of rows) {
      const tr = tb.insertRow();
      if (r.me) tr.className = 'me';
      const n = tr.insertCell(); n.textContent = r.name; n.style.color = TEAM_COLOR[r.team];
      tr.insertCell().textContent = String(r.pts);
      if (game) tr.insertCell().textContent = String(r.caps);
      tr.insertCell().textContent = String(r.kills);
      tr.insertCell().textContent = String(r.deaths);
    }
    this.boardEl.append(h, sc, tb);
    // konec zápasu: nejlepší v každé roli (práce obránce není vidět v sestřelech)
    const named = (best ?? []).map((n, i) => (n ? `${t(`best.${MODES[i]}`)}: ${n}` : '')).filter(Boolean);
    if (named.length) { const p = document.createElement('p'); p.className = 'best'; p.textContent = named.join(' · '); this.boardEl.append(p); }
  }

  /** Hlasy pro odvetu (n z need); tabulka vydrží, dokud se hlasuje */
  vote(n: number, need: number): void {
    if (!this.again) return;
    this.again.textContent = `${t('fight.again')} ${n}/${need}`;
    if (this.boardUntil) this.boardUntil = Math.max(this.boardUntil, performance.now() + END_BOARD_MS);
  }

  /** Jednou za snímek */
  update(): void {
    const now = performance.now();
    while (this.lines.length && this.lines[this.lines.length - 1].until < now) this.lines.pop()!.el.remove();
    if (this.boardUntil && now > this.boardUntil) { this.boardUntil = 0; this.boardOpen = false; this.boardEl.classList.add('hidden'); }
    const f = this.net.fight;
    let text = '';
    if (f) {
      const rn = this.net.roomNow, me = this.net.fighter;
      text = rn < f.at ? `${t('fight.title')} · ${t('fight.in', Math.ceil((f.at - rn) / 1000))}`
        : `${f.score[0]}|${f.score[1]}|${mmss(f.end - rn)}`;
      if (me?.back && rn >= f.at) text += `\n${t('fight.back', Math.max(0, Math.ceil((me.back - rn) / 1000)))}`;
      const g = f.game, d = f.def;
      if (d) {
        // Obrana ostrova: vlna (nebo odpočet další), trup jádra, zbývající monstra
        const phase = rn < f.at ? t('fight.in', Math.ceil((f.at - rn) / 1000))
          : d.next ? t('def.next', d.wave + 1, Math.max(0, Math.ceil((d.next - rn) / 1000))) : `${t('def.wave', d.wave)} · ${t('def.left', d.left)}`;
        text = `${t('def.title')} · ${phase} · ${t('def.hull', d.hp, d.max)}`;
        if (me?.back && rn >= f.at) text += `\n${t('fight.back', Math.max(0, Math.ceil((me.back - rn) / 1000)))}`;
        // monstra u jádra: hláška nejvýš jednou za 10 s
        const now2 = performance.now();
        if (d.hp < this.coreSeen && now2 - this.coreNoteAt > 10_000) { this.coreNoteAt = now2; this.note(t('def.coreHit'), 1); }
        this.coreSeen = d.hp;
      } else if (g?.mode === 'ctf') {
        // CTF: body do CTF_CAPS, zbývající čas; v prodloužení první bod vyhrává
        const phase = rn < f.at ? t('fight.in', Math.ceil((f.at - rn) / 1000))
          : g.ot ? `${t('ctf.ot')} ${mmss(g.rend - rn)}` : mmss(g.rend - rn);
        text = `${g.caps[0]}|${g.caps[1]}|${t('ctf.to', NET.CTF_CAPS)} · ${phase}`;
        if (me?.back && rn >= f.at) text += `\n${t('fight.back', Math.max(0, Math.ceil((me.back - rn) / 1000)))}`;
      } else if (g) {
        // Obléhání: kolo, moje úloha, fáze (příprava / zbývá), donesené vlajky
        const role = me ? t(me.team === g.def ? 'siege.def' : 'siege.att') : '';
        const phase = rn < g.start ? t('fight.in', Math.ceil((g.start - rn) / 1000))
          : rn < g.play ? t('siege.prep', mmss(g.play - rn)) : mmss(g.rend - rn);
        text = `${g.caps[0]}|${g.caps[1]}|${t('siege.round', g.round + 1)} · ${role} · ${phase}`;
        if (me?.back && rn >= f.at && (me.team === g.def || rn >= g.play)) text += `\n${t('fight.back', Math.max(0, Math.ceil((me.back - rn) / 1000)))}`;
      }
      if (this.boardOpen && !this.boardUntil) this.renderBoard(this.net.board(), g ? g.caps : f.score, null, g, undefined, d);
    } else if (this.boardOpen && !this.boardUntil) { this.boardOpen = false; this.boardEl.classList.add('hidden'); }
    if (text === this.last) return;
    this.last = text;
    this.bar.replaceChildren();
    if (!text) return;
    const [main, sub] = text.split('\n');
    const parts = main.split('|');
    const top = document.createElement('div');
    if (parts.length === 3) top.append(teamScore(1, Number(parts[0])), ' : ', teamScore(2, Number(parts[1])), ` · ${parts[2]}`);
    else top.textContent = main;
    this.bar.append(top);
    if (sub) { const d = document.createElement('div'); d.className = 'back'; d.textContent = sub; this.bar.append(d); }
  }
}

function el(tag: string, id: string): HTMLElement {
  const e = document.createElement(tag);
  e.id = id;
  return e;
}

function teamScore(team: 1 | 2, n: number): HTMLElement {
  const b = document.createElement('b');
  b.textContent = `${t(team === 1 ? 'fight.blue' : 'fight.red')} ${n}`;
  b.style.color = TEAM_COLOR[team];
  return b;
}
