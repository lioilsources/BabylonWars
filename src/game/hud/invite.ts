// Pozvánka do místnosti (plán 01, §5.1): kód, odkaz, QR pro kamaráda
// vedle, systémové sdílení (WhatsApp, Messenger…) a kopírování.
import qrcode from 'qrcode-generator';
import { t } from '../i18n';

export class InvitePanel {
  readonly el: HTMLElement;
  private body: HTMLElement;
  private link = '';

  constructor(root: HTMLElement, private onLeave: () => void) {
    this.el = document.createElement('div');
    this.el.id = 'invite';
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
  }

  get isOpen(): boolean { return this.el.classList.contains('open'); }

  open(code: string, link: string, players: number): void {
    document.exitPointerLock?.();
    this.link = link;
    this.render(code, players);
    this.el.classList.add('open');
  }

  close(): void { this.el.classList.remove('open'); }

  private render(code: string, players: number): void {
    const b = this.body;
    b.replaceChildren();
    const h = document.createElement('h2');
    h.textContent = t('inv.title');
    const c = document.createElement('div');
    c.className = 'code';
    c.textContent = code;
    const p = document.createElement('p');
    p.textContent = t('inv.text', players);
    const qr = qrcode(0, 'M');
    qr.addData(this.link);
    qr.make();
    const img = document.createElement('div');
    img.className = 'qr';
    img.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
    const url = document.createElement('input');
    url.readOnly = true;
    url.value = this.link;
    url.addEventListener('focus', () => url.select());
    const row = document.createElement('div');
    row.className = 'buttons';
    const btn = (label: string, fn: (el: HTMLButtonElement) => void): HTMLButtonElement => {
      const el = document.createElement('button');
      el.textContent = label;
      el.addEventListener('click', () => fn(el));
      row.append(el);
      return el;
    };
    if (typeof navigator.share === 'function') {
      btn(t('inv.share'), () => { navigator.share({ title: 'DoggioWars', text: t('inv.shareText', code), url: this.link }).catch(() => { /* zrušeno */ }); });
    }
    btn(t('inv.copy'), (el) => {
      const done = (): void => { el.textContent = t('inv.copied'); };
      if (navigator.clipboard) navigator.clipboard.writeText(this.link).then(done, () => { url.select(); });
      else url.select();
    });
    btn(t('inv.leave'), () => { this.close(); this.onLeave(); });
    btn(t('inv.close'), () => this.close());
    b.append(h, c, img, p, url, row);
  }
}
