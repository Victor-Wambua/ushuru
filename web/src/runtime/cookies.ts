/**
 * A minimal cookie jar. A response that never crossed the network cannot set a browser cookie, so
 * the page keeps one: it stores what the server's Set-Cookie headers ask for and sends it back on the
 * next request, exactly the way the server-side session code expects.
 *
 * Demo-only trade-off: a real deployment's session cookie is HttpOnly, so scripts cannot read it. Here
 * the page itself holds it, in sessionStorage so a reload keeps you signed in; it ends with the tab.
 */
interface Stored {
  value: string;
  /** Epoch ms, or null for a session cookie. */
  expires: number | null;
}

export class CookieJar {
  private readonly items = new Map<string, Stored>();

  constructor(
    private readonly now: () => number = Date.now,
    private readonly storageKey: string | null = null,
  ) {
    if (!storageKey) return;
    try {
      const raw = sessionStorage.getItem(storageKey);
      if (raw)
        for (const [k, v] of Object.entries(JSON.parse(raw) as Record<string, Stored>))
          this.items.set(k, v);
    } catch {
      /* blocked or corrupt: start empty */
    }
  }

  private save(): void {
    if (!this.storageKey) return;
    try {
      sessionStorage.setItem(this.storageKey, JSON.stringify(Object.fromEntries(this.items)));
    } catch {
      /* the session then lasts until the page reloads */
    }
  }

  store(setCookies: string[]): void {
    for (const line of setCookies) {
      const [pair = '', ...attrs] = line.split(';').map((s) => s.trim());
      const eq = pair.indexOf('=');
      if (eq < 1) continue;
      const name = pair.slice(0, eq);
      const value = pair.slice(eq + 1);
      let expires: number | null = null;
      let remove = value === '';
      for (const attr of attrs) {
        const [k = '', v = ''] = attr.split('=');
        const key = k.toLowerCase();
        if (key === 'max-age') {
          const seconds = Number(v);
          if (Number.isFinite(seconds)) {
            if (seconds <= 0) remove = true;
            else expires = this.now() + seconds * 1000;
          }
        } else if (key === 'expires' && expires === null) {
          const t = Date.parse(v);
          if (!Number.isNaN(t)) {
            if (t <= this.now()) remove = true;
            else expires = t;
          }
        }
      }
      if (remove) this.items.delete(name);
      else this.items.set(name, { value, expires });
    }
    this.save();
  }

  header(): string {
    const t = this.now();
    const live: string[] = [];
    for (const [name, c] of this.items) {
      if (c.expires !== null && c.expires <= t) this.items.delete(name);
      else live.push(`${name}=${c.value}`);
    }
    return live.join('; ');
  }

  clear(): void {
    this.items.clear();
    this.save();
  }
}
