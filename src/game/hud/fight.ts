// HUD Přestřelky (M4): skóre týmů a čas nahoře, přehled sestřelů vpravo,
// tabulka skóre (Tab, tlačítko, sama na konci zápasu).
import { NET } from '../../net/protocol';
import { TEAM_COLOR } from '../entities/ships-view';
import type { BoardRow, FeedLine, NetSession } from '../net/net-session';
import { t } from '../i18n';

const FEED_MS = 6000;
const END_BOARD_MS = 12_000;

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
    if (this.boardOpen) this.renderBoard(this.net.board(), this.net.fight?.score ?? [0, 0], null);
    this.boardEl.classList.toggle('hidden', !this.boardOpen);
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
    this.feedEl.prepend(line);
    this.lines.unshift({ el: line, until: performance.now() + FEED_MS });
    while (this.lines.length > NET.FEED) this.lines.pop()!.el.remove();
  }

  /** Konec zápasu: tabulka s výsledkem na pár sekund */
  over(score: [number, number], rows: BoardRow[]): void {
    const me = rows.find((r) => r.me);
    const res = score[0] === score[1] ? t('fight.draw') : (score[0] > score[1] ? 1 : 2) === me?.team ? t('fight.won') : t('fight.lost');
    this.renderBoard(rows, score, res);
    this.boardOpen = true;
    this.boardUntil = performance.now() + END_BOARD_MS;
    this.boardEl.classList.remove('hidden');
  }

  private renderBoard(rows: BoardRow[], score: [number, number], title: string | null): void {
    this.boardEl.replaceChildren();
    const h = document.createElement('h2');
    h.textContent = title ?? t('fight.title');
    const sc = document.createElement('p');
    sc.className = 'score';
    sc.append(teamScore(1, score[0]), ' : ', teamScore(2, score[1]));
    const tb = document.createElement('table');
    const head = tb.insertRow();
    for (const c of [t('fight.pilot'), t('fight.kills'), t('fight.deaths')]) { const th = document.createElement('th'); th.textContent = c; head.append(th); }
    for (const r of rows) {
      const tr = tb.insertRow();
      if (r.me) tr.className = 'me';
      const n = tr.insertCell(); n.textContent = r.name; n.style.color = TEAM_COLOR[r.team];
      tr.insertCell().textContent = String(r.kills);
      tr.insertCell().textContent = String(r.deaths);
    }
    this.boardEl.append(h, sc, tb);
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
      if (this.boardOpen && !this.boardUntil) this.renderBoard(this.net.board(), f.score, null);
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
