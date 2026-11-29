/** What the page needs from the demo runtime, which is loaded only when a screen first needs data. */
export interface Demo {
  /** Whether the demo is being written to IndexedDB (false when the browser blocks storage). */
  persistence: () => 'saved' | 'memory';
  reset: () => Promise<void>;
  pin: string;
}
