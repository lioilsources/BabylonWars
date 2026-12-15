// Pozvánka pro diváky (!join na Twitchi, plán 01 §5.7): nemodální rámeček
// v rohu obrazovky s kódem místnosti, odkazem a QR. Diváci ho vidí ve streamu;
// do chatu hra psát nemůže (chatbridge čte chat anonymně).
import qrcode from 'qrcode-generator';
import { t } from '../i18n';

/** Jak dlouho rámeček visí (s); další !join ho obnoví */
export const JOIN_SHOW_S = 60;

export class JoinBanner {
  private el: HTMLElement;
  private timer = 0;

  constructor(root: HTMLElement) {
    this.el = document.createElement('div');
    this.el.id = 'join-banner';
    this.el.className = 'hidden';
    root.append(this.el);
  }

  show(code: string, link: string): void {
    const qr = qrcode(0, 'M');
    qr.addData(link);
    qr.make();
    const img = document.createElement('div');
    img.className = 'qr';
    img.innerHTML = qr.createSvgTag({ cellSize: 3, margin: 1, scalable: true });
    const txt = document.createElement('div');
    const h = document.createElement('b');
    h.textContent = t('join.title');
    const c = document.createElement('div');
    c.className = 'code';
    c.textContent = code;
    const p = document.createElement('small');
    p.textContent = link.replace(/^https?:\/\//, '');
    txt.append(h, c, p);
    this.el.replaceChildren(img, txt);
    this.el.classList.remove('hidden');
    clearTimeout(this.timer);
    this.timer = window.setTimeout(() => this.el.classList.add('hidden'), JOIN_SHOW_S * 1000);
  }
}
