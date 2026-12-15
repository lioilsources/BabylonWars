// Hláška o jiné verzi protokolu (plán 01 §4.3, §10 bod 7). Web se aktualizuje
// hned, obchody o dny později: starší aplikace dostane odkaz do obchodu, web
// tlačítko pro nové načtení; když je starší server (nasazuje se), jen počkat.
// Hra pro jednoho běží dál, hláška se dá zavřít.
import { storeUrl, versionVerdict, type Platform } from '../app-links';
import { PROTO } from '../../net/protocol';
import { t } from '../i18n';

export class OutdatedBanner {
  readonly el: HTMLElement;

  constructor(root: HTMLElement, private platform: Platform) {
    this.el = document.createElement('div');
    this.el.id = 'outdated';
    this.el.className = 'hidden';
    // klepnutí na hlášku nesmí zavřít úvodní obrazovku ani střílet
    this.el.addEventListener('pointerdown', (e) => e.stopPropagation());
    root.append(this.el);
  }

  /** serverProto = verze místnosti nebo lobby (null = neuvedla → starší je klient) */
  show(serverProto: number | null): void {
    const verdict = versionVerdict(serverProto, PROTO);
    const p = document.createElement('p');
    const buttons: HTMLElement[] = [];
    if (verdict === 'server-old') {
      p.textContent = t('ver.server');
    } else if (this.platform === 'web') {
      p.textContent = t('ver.web');
      const b = document.createElement('button');
      b.textContent = t('ver.webBtn');
      b.className = 'primary';
      b.addEventListener('click', () => location.reload());
      buttons.push(b);
    } else {
      p.textContent = t('ver.store');
      // odkaz s target=_blank otevře Capacitor mimo aplikaci (App Store / Google Play)
      const a = document.createElement('a');
      a.textContent = t('ver.storeBtn');
      a.className = 'primary';
      a.href = storeUrl(this.platform);
      a.target = '_blank';
      a.rel = 'noopener';
      buttons.push(a);
    }
    const close = document.createElement('button');
    close.textContent = t('ver.close');
    close.addEventListener('click', () => this.el.classList.add('hidden'));
    const row = document.createElement('div');
    row.append(...buttons, close);
    this.el.replaceChildren(p, row);
    this.el.classList.remove('hidden');
  }
}
