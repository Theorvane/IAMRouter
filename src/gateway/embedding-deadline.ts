import type { MigrationConnection, MigrationTransaction } from '../storage/postgres-migrations.ts';
import { waitForStreamOperation } from '../streaming/wait-for-stream-operation.ts';

const CLEANUP_MS = 1000;
/** One monotonic invocation budget; unknown configuration gets the minimum supported budget. */
export function createEmbeddingDeadline(caller: AbortSignal) {
  const started = performance.now();
  const execution = new AbortController();
  const cleanup = new AbortController();
  const signal = AbortSignal.any([caller, execution.signal]);
  let end = started + 500;
  let cleanupEnd = end + CLEANUP_MS;
  let timer: ReturnType<typeof setTimeout>;
  let cleanupTimer: ReturnType<typeof setTimeout>;
  const arm = () => {
    clearTimeout(timer);
    clearTimeout(cleanupTimer);
    timer = setTimeout(() => execution.abort(), Math.max(0, end - performance.now()));
    cleanupTimer = setTimeout(() => cleanup.abort(), Math.max(0, cleanupEnd - performance.now()));
    cleanupTimer.unref();
  };
  const cancel = () => {
    cleanupEnd = Math.min(cleanupEnd, performance.now() + CLEANUP_MS);
    clearTimeout(cleanupTimer);
    cleanupTimer = setTimeout(() => cleanup.abort(), Math.max(0, cleanupEnd - performance.now()));
    cleanupTimer.unref();
  };
  caller.addEventListener('abort', cancel, { once: true });
  arm();
  if (caller.aborted) cancel();
  return {
    signal,
    cleanupSignal: cleanup.signal,
    remaining: () => Math.max(0, end - performance.now()),
    cleanupRemaining: () => Math.max(0, cleanupEnd - performance.now()),
    setBudget(ms: number) {
      if (signal.aborted) throw new Error('Embedding deadline expired');
      end = started + ms;
      cleanupEnd = end + CLEANUP_MS;
      arm();
      if (end <= performance.now()) execution.abort();
    },
    dispose() {
      clearTimeout(timer);
      caller.removeEventListener('abort', cancel);
      // Timeout audit can still be finishing after the execution task settled.
      if (!signal.aborted && end > performance.now()) clearTimeout(cleanupTimer);
    },
  };
}

/** Never recover authoritative SQL errors. Late callbacks cannot issue another statement/commit. */
export function createEmbeddingDeadlineConnection(
  base: MigrationConnection,
  workSignal: AbortSignal,
  settleSignal: AbortSignal,
  remaining: () => number,
): MigrationConnection & Pick<MigrationTransaction, 'query'> {
  const assertCurrent = () => {
    if (workSignal.aborted || remaining() <= 0)
      throw new Error('Embedding database deadline expired');
  };
  const transaction: MigrationConnection['transaction'] = (callback) => {
    assertCurrent();
    const pending = base.transaction(async (tx) => {
      assertCurrent();
      const timeout = async () => {
        assertCurrent();
        await waitForStreamOperation(
          tx.query(
            "SELECT set_config('statement_timeout',$1,true),set_config('lock_timeout',$1,true)",
            [`${Math.max(1, Math.floor(remaining()))}ms`],
          ),
          workSignal,
        );
        assertCurrent();
      };
      const scoped: MigrationTransaction = {
        query: async (sql, params) => {
          await timeout();
          const result = await waitForStreamOperation(tx.query(sql, params), workSignal);
          assertCurrent();
          return result;
        },
        exec: async (sql) => {
          await timeout();
          const result = await waitForStreamOperation(tx.exec(sql), workSignal);
          assertCurrent();
          return result;
        },
      };
      const result = await waitForStreamOperation(callback(scoped), workSignal);
      assertCurrent();
      return result;
    });
    // Keep observing commit/rollback during the bounded cleanup allowance. An uncertain
    // commit is never acknowledged; existing durable recovery retains its liability.
    return waitForStreamOperation(pending, settleSignal);
  };
  return {
    transaction,
    query: (sql, params) =>
      waitForStreamOperation(
        transaction((tx) => tx.query(sql, params)),
        workSignal,
      ),
  };
}
