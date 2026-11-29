import type { PeriodKind } from '../../../shared/fees.ts';

/**
 * Cash entries a collector makes without signal are kept here, on the phone, and sent later. Each entry carries the
 * idempotency key it will be sent with and the time the cash was taken, so a resend after a dropped answer cannot
 * create a second receipt, and the receipt is dated for when the cash changed hands. The queue is a plain list in
 * `localStorage` (or any store with the same two methods), so it survives a reload and a closed tab.
 */
export interface OutboxEntry {
  key: string;
  stallId: number;
  stallNo: string;
  kind: PeriodKind;
  /** What the fee was when the cash was taken, for the collector's list only; the server decides the real amount. */
  amountKes: number;
  collectedAt: number;
  state: 'queued' | 'failed';
  message?: string;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export type SendResult =
  | { kind: 'recorded' }
  | { kind: 'held' }
  | { kind: 'refused'; message: string }
  | { kind: 'offline' };

export interface FlushResult {
  recorded: number;
  held: number;
  failed: number;
  /** True when sending stopped because there is still no signal. */
  stopped: boolean;
}

export class Outbox {
  private flushing: Promise<FlushResult> | null = null;

  constructor(
    private readonly storage: StorageLike,
    private readonly name: string,
  ) {}

  list(): OutboxEntry[] {
    try {
      const parsed: unknown = JSON.parse(this.storage.getItem(this.name) ?? '[]');
      return Array.isArray(parsed)
        ? (parsed as OutboxEntry[]).filter((e) => typeof e?.key === 'string')
        : [];
    } catch {
      return [];
    }
  }

  private save(entries: OutboxEntry[]): void {
    try {
      this.storage.setItem(this.name, JSON.stringify(entries));
    } catch {
      /* storage full or blocked: the entry stays on screen until the page closes */
    }
  }

  queued = (): OutboxEntry[] => this.list().filter((e) => e.state === 'queued');
  failed = (): OutboxEntry[] => this.list().filter((e) => e.state === 'failed');

  /** Add an entry unless one with the same key is already there (a double tap). */
  add(entry: Omit<OutboxEntry, 'state'>): boolean {
    const all = this.list();
    if (
      all.some(
        (e) =>
          e.key === entry.key ||
          (e.state === 'queued' && e.stallId === entry.stallId && e.kind === entry.kind),
      )
    )
      return false;
    this.save([...all, { ...entry, state: 'queued' }]);
    return true;
  }

  dismiss(key: string): void {
    this.save(this.list().filter((e) => e.key !== key));
  }

  /** Send queued entries in the order they were made. One flush at a time; a second call waits for the first. */
  flush(send: (e: OutboxEntry) => Promise<SendResult>): Promise<FlushResult> {
    this.flushing ??= this.run(send).finally(() => {
      this.flushing = null;
    });
    return this.flushing;
  }

  private async run(send: (e: OutboxEntry) => Promise<SendResult>): Promise<FlushResult> {
    const result: FlushResult = { recorded: 0, held: 0, failed: 0, stopped: false };
    for (const entry of this.queued()) {
      let r: SendResult;
      try {
        r = await send(entry);
      } catch {
        r = { kind: 'offline' };
      }
      if (r.kind === 'offline') {
        result.stopped = true;
        break;
      }
      if (r.kind === 'refused') {
        this.save(
          this.list().map((e) =>
            e.key === entry.key ? { ...e, state: 'failed' as const, message: r.message } : e,
          ),
        );
        result.failed += 1;
      } else {
        this.dismiss(entry.key);
        if (r.kind === 'held') result.held += 1;
        else result.recorded += 1;
      }
    }
    return result;
  }
}
