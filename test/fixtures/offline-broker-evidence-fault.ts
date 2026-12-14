/** Child-process test preload only; never imported by the fixture runner or runtime. */
import { PGlite } from '@electric-sql/pglite';

const fault = process.env.OPENGRANTER_OFFLINE_EVIDENCE_FAULT;
if (!['nonce', 'completion', 'denial', 'audit-rollback'].includes(fault ?? ''))
  throw new Error('Invalid synthetic evidence fault');
let caseIndex = 0;
PGlite.prototype.query = new Proxy(PGlite.prototype.query, {
  async apply(target, context, args: unknown[]) {
    const result = (await Reflect.apply(target, context, args)) as {
      rows: Record<string, unknown>[];
    };
    if (args[0] === 'SELECT state FROM offline_broker_nonces') {
      caseIndex++;
      if (fault === 'nonce' && caseIndex === 1)
        return { ...result, rows: result.rows.map((row) => ({ ...row, state: 'admitted' })) };
    }
    if (args[0] === 'SELECT action FROM offline_broker_audit ORDER BY sequence') {
      if (fault === 'completion' && caseIndex === 1)
        return {
          ...result,
          rows: result.rows.map((row) =>
            row.action === 'completed' ? { ...row, action: 'admitted' } : row,
          ),
        };
      if (fault === 'denial' && caseIndex === 2)
        return {
          ...result,
          rows: result.rows.map((row) =>
            row.action === 'denied' ? { ...row, action: 'admitted' } : row,
          ),
        };
      if (fault === 'audit-rollback' && caseIndex === 7)
        return { ...result, rows: [{ action: 'denied' }] };
    }
    return result;
  },
});
