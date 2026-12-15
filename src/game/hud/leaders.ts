// Obrazovka žebříčků (plán 01, M7 část 3): denní výzva (dnes / včera) a módy
// z D1 (Přestřelka, Obléhání, CTF, Obrana; týden / celkem). Data přes Worker
// (GET /daily, GET /top); klient je drží minutu v paměti a ptá se jen při
// otevřené obrazovce a při přepnutí záložky (server má navíc limit na adresu).
import { dayKey } from '../../net/daily';
import { formatTime } from '../../sim/race';
import { t } from '../i18n';
import { dailyTop, modeTop, type DailyRow, type TopRow } from '../net/lobby';

export type LeaderTab = 'daily' | 'fight' | 'siege' | 'ctf' | 'defense';
export const LEADER_TABS: readonly LeaderTab[] = ['daily', 'fight', 'siege', 'ctf', 'defense'];

/** Řádky tabulky (záhlaví + data) — čisté kvůli testům */
export function leaderTable(tab: LeaderTab, rows: readonly (DailyRow | TopRow)[]): string[][] {
  if (tab === 'daily') {
    return [['#', t('top.name'), t('top.time'), t('top.tries')],
      ...(rows as DailyRow[]).map((r, i) => [String(i + 1), r.nick, formatTime(r.time), String(r.tries)])];
  }
  const head = ['#', t('top.name'), t('top.pts'), t('top.games')];
  // vlajky jen v módech s vlajkou
  if (tab === 'siege' || tab === 'ctf') head.push(t('top.caps'));
  return [head, ...(rows as TopRow[]).map((r, i) => {
    const row = [String(i + 1), r.nick, String(r.pts), String(r.games)];
    if (tab === 'siege' || tab === 'ctf') row.push(String(r.caps));
    return row;
  })];
}

export class LeadersPanel {
  readonly el: HTMLElement;
  private body: HTMLElement;
  private tab: LeaderTab = 'daily';
  /** denní: false = dnes, true = včera; módy: false = týden, true = celkem */
  private alt = false;
  private req = 0;

  constructor(root: HTMLElement, private roomsUrl: string) {
    this.el = document.createElement('div');
    this.el.id = 'leaders';
    this.body = document.createElement('div');
    this.body.className = 'panel';
    this.el.append(this.body);
    root.append(this.el);
    this.el.addEventListener('click', (e) => { if (e.target === this.el) this.close(); });
    for (const ev of ['keydown', 'keyup'] as const) {
      this.el.addEventListener(ev, (e) => {
        if (ev === 'keydown' && (e as KeyboardEvent).key === 'Escape') this.close();
        e.stopPropagation();
      });
    }
    // Esc i bez fokusu v panelu (přepnutí záložky překreslí tlačítka a fokus zmizí)
    addEventListener('keydown', (e) => { if (e.key === 'Escape' && this.isOpen) this.close(); });
  }

  get isOpen(): boolean { return this.el.classList.contains('open'); }

  open(tab?: LeaderTab): void {
    document.exitPointerLock?.();
    if (tab) { this.tab = tab; this.alt = false; }
    this.el.classList.add('open');
    void this.load();
  }

  close(): void { this.el.classList.remove('open'); this.req++; }

  toggle(): void { if (this.isOpen) this.close(); else this.open(); }

  private async load(): Promise<void> {
    const id = ++this.req, tab = this.tab, alt = this.alt;
    this.render(null, true);
    const rows = tab === 'daily'
      ? await dailyTop(this.roomsUrl, dayKey(Date.now() - (alt ? 86_400_000 : 0)))
      : await modeTop(this.roomsUrl, tab, !alt);
    if (id === this.req) this.render(rows, false);
  }

  private render(rows: readonly (DailyRow | TopRow)[] | null, loading: boolean): void {
    const b = this.body;
    b.replaceChildren();
    const h = document.createElement('h2');
    h.textContent = t('top.title');
    const tabs = document.createElement('div');
    tabs.className = 'buttons';
    for (const k of LEADER_TABS) {
      const el = document.createElement('button');
      el.textContent = t(`top.${k}`);
      el.classList.toggle('on', k === this.tab);
      el.addEventListener('click', () => { this.tab = k; this.alt = false; void this.load(); });
      tabs.append(el);
    }
    const sub = document.createElement('div');
    sub.className = 'buttons';
    const pair = this.tab === 'daily' ? ['top.today', 'top.yesterday'] as const : ['top.week', 'top.all'] as const;
    pair.forEach((key, i) => {
      const el = document.createElement('button');
      el.textContent = t(key);
      el.classList.toggle('on', this.alt === (i === 1));
      el.addEventListener('click', () => { this.alt = i === 1; void this.load(); });
      sub.append(el);
    });
    const note = document.createElement('p');
    let table: HTMLTableElement | null = null;
    if (loading) note.textContent = t('top.loading');
    else if (!rows) note.textContent = t('top.down');
    else if (!rows.length) note.textContent = t(this.tab === 'daily' ? 'top.emptyDaily' : 'top.empty');
    else {
      table = document.createElement('table');
      leaderTable(this.tab, rows).forEach((r, i) => {
        const tr = document.createElement('tr');
        for (const c of r) {
          const td = document.createElement(i === 0 ? 'th' : 'td');
          td.textContent = c;
          tr.append(td);
        }
        table!.append(tr);
      });
      note.textContent = this.tab === 'daily' ? t('top.dailyHint') : t('top.modeHint');
    }
    const close = document.createElement('button');
    close.textContent = t('inv.close');
    close.addEventListener('click', () => this.close());
    b.append(h, tabs, sub, ...(table ? [table] : []), note, close);
  }
}
