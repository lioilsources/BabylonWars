// Limit dotazů na žebříčky a zápisy výsledků (plán 01, §2.2: každý požadavek
// Workeru je jeden ze 100 000 denně a každé čtení D1 stojí řádky). Pevné okno
// na klíč (IP adresa nebo id hráče), v paměti objektu Lobby — po jeho
// uspání se počítá znovu, což nevadí: jde o brzdu proti smyčkám a spamu, ne
// o účetnictví. Mapa se čistí, aby nerostla bez meze.
export class RateLimit {
  private hits = new Map<string, { n: number; until: number }>();

  constructor(private max: number, private windowMs: number, private now: () => number, private cap = 5000) {}

  /** true = smí; false = vyčerpal okno */
  take(key: string): boolean {
    const now = this.now();
    let e = this.hits.get(key);
    if (!e || now >= e.until) {
      if (!e && this.hits.size >= this.cap) this.prune(now);
      e = { n: 0, until: now + this.windowMs };
      this.hits.set(key, e);
    }
    if (e.n >= this.max) return false;
    e.n++;
    return true;
  }

  get size(): number { return this.hits.size; }

  private prune(now: number): void {
    for (const [k, e] of this.hits) if (now >= e.until) this.hits.delete(k);
    // pořád plno (útok z mnoha adres): zapomeň nejstarší polovinu
    if (this.hits.size >= this.cap) {
      let drop = this.hits.size >> 1;
      for (const k of this.hits.keys()) { if (drop-- <= 0) break; this.hits.delete(k); }
    }
  }
}
