import type { MigrationConnection, MigrationTransaction } from '../storage/postgres-migrations.ts';

/** Optional SQL has its own recovery boundary and bounded server-side waits.
 * The adapter's explicit scope is required to recover its sticky failure state.
 * Embedded test connections implement ordinary PostgreSQL savepoint semantics.
 */
export async function optionalModelMetadata<T>(
  connection: MigrationConnection,
  client: Pick<MigrationTransaction, 'query' | 'optional'> | undefined,
  action: (tx: MigrationTransaction) => Promise<T>,
): Promise<T | undefined> {
  const bounded = async (tx: MigrationTransaction) => {
    const result = await tx.query(
      `SELECT current_setting('statement_timeout') AS statement_timeout,
              current_setting('lock_timeout') AS lock_timeout`,
      [],
    );
    const settings = result.rows[0] as { statement_timeout: string; lock_timeout: string };
    await tx.query(
      "SELECT set_config('statement_timeout', '200ms', true), set_config('lock_timeout', '100ms', true)",
      [],
    );
    const value = await action(tx);
    await tx.query(
      "SELECT set_config('statement_timeout', $1, true), set_config('lock_timeout', $2, true)",
      [settings.statement_timeout, settings.lock_timeout],
    );
    return value;
  };
  const scoped = async (tx: Pick<MigrationTransaction, 'query' | 'optional'>) => {
    if (tx.optional) return tx.optional(bounded);
    await tx.query('SAVEPOINT optional_model_metadata', []);
    try {
      const value = await bounded({ query: tx.query, exec: (sql) => tx.query(sql, []) });
      await tx.query('RELEASE SAVEPOINT optional_model_metadata', []);
      return value;
    } catch {
      // Recovery failures must escape: the owning transaction is no longer safe.
      await tx.query('ROLLBACK TO SAVEPOINT optional_model_metadata', []);
      await tx.query('RELEASE SAVEPOINT optional_model_metadata', []);
      return undefined;
    }
  };
  if (client) return scoped(client);
  try {
    return await connection.transaction(scoped);
  } catch {
    // This transaction contains optional work only.
    return undefined;
  }
}
