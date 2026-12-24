export interface OptimisticUpdateOptions<TSnapshot, TResult> {
  /** Capture minimal state needed to roll back if the request fails. */
  snapshot: () => TSnapshot;
  /** Synchronously apply the optimistic UI change before awaiting the network. */
  apply: () => void;
  /** Execute the remote mutation. */
  request: () => Promise<TResult>;
  /** Restore state captured in snapshot() when request() rejects. */
  rollback: (previous: TSnapshot) => void;
  /** Optional hook invoked after request() succeeds (e.g. reconcile server response). */
  onSuccess?: (result: TResult) => void;
  /** Optional error reporter invoked after rollback(). */
  onError?: (error: unknown) => void;
}

/**
 * Execute an optimistic UI mutation with automatic snapshot rollback on failure.
 * Returns `{ ok: true, result }` on success or `{ ok: false, error }` on failure.
 */
export async function runOptimistic<TSnapshot, TResult>(
  options: OptimisticUpdateOptions<TSnapshot, TResult>,
): Promise<{ ok: true; result: TResult } | { ok: false; error: unknown }> {
  const previous = options.snapshot();
  options.apply();
  try {
    const result = await options.request();
    options.onSuccess?.(result);
    return { ok: true, result };
  } catch (error) {
    options.rollback(previous);
    options.onError?.(error);
    return { ok: false, error };
  }
}

/**
 * Simple bounded LRU-ish in-memory SWR cache for instant view switching
 * (e.g. switching between Dialogue sessions without skeleton flash).
 */
export class BoundedSWRMap<T> {
  private readonly store = new Map<string, { value: T; updatedAt: number }>();

  constructor(private readonly maxEntries = 20) {}

  get(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    // Refresh recency
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T): void {
    if (this.store.has(key)) {
      this.store.delete(key);
    }
    this.store.set(key, { value, updatedAt: Date.now() });
    while (this.store.size > this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      if (oldestKey === undefined) break;
      this.store.delete(oldestKey);
    }
  }

  delete(key: string): void {
    this.store.delete(key);
  }
}
