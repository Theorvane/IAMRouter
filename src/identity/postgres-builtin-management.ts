import { randomUUID } from 'node:crypto';
import {
  type EvidenceCorrelation,
  evidenceCorrelationSchema,
} from '../audit/evidence-correlation.ts';
import type { PolicyVersion } from '../policy/evaluate-attachments.ts';
import { MANAGED_POLICIES } from '../policy/managed-policies.ts';
import type { PostgresConnection } from '../storage/postgres-connection.ts';
import { validManagementPasswordRecord } from './builtin-management-password.ts';
import type { IdentitySnapshotSqlClient } from './postgres-snapshots.ts';

export interface ManagementCredential {
  readonly account: string;
  readonly principalId: string;
  readonly passwordRecord: string;
  readonly revision: string;
  readonly enabled: boolean;
}
export type ManagementAuthOperation =
  | 'enroll'
  | 'login'
  | 'logout'
  | 'session'
  | 'principal'
  | 'models';
export type ManagementAuthOutcome = 'allowed' | 'denied' | 'throttled' | 'unavailable';
export function validManagementAccount(account: string): boolean {
  return /^[a-z0-9][a-z0-9._-]{0,63}$/u.test(account);
}
// Check on the actual append connection, not a different pooled startup connection.
const durableAudit = `current_setting('synchronous_commit') <> 'off' AND EXISTS (
  SELECT 1 FROM pg_class WHERE oid='management_auth_audit'::regclass
  AND relkind='r' AND relpersistence='p'
)`;
const storeUnavailable = () => new Error('Management authentication store unavailable');
function validIdentifier(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 256 &&
    !Array.from(value).some((character) => {
      const code = character.charCodeAt(0);
      return code < 32 || code === 127;
    })
  );
}

export type BootstrapFirstOwnerResult =
  | { readonly status: 'enrolled'; readonly principalId: string }
  | { readonly status: 'already_initialized' }
  | { readonly status: 'principal_conflict' };

class BootstrapAlreadyInitialized extends Error {}
class BootstrapPrincipalConflict extends Error {}

/**
 * Single atomic advisory-locked transaction for temporary 0-account first-owner enrollment.
 * Verifies durable synchronous commit and logged ordinary audit table on the commit connection.
 */
export async function bootstrapFirstOwner(
  writer: Pick<PostgresConnection, 'transaction'>,
  account: string,
  passwordRecord: string,
  requestId: string,
): Promise<BootstrapFirstOwnerResult> {
  const principalId = `human:${account}`;
  if (
    !validManagementAccount(account) ||
    !validIdentifier(principalId) ||
    !validIdentifier(requestId) ||
    !validManagementPasswordRecord(passwordRecord)
  ) {
    throw storeUnavailable();
  }
  try {
    return await writer.transaction(async (tx) => {
      await tx.query(
        "SELECT pg_advisory_xact_lock(hashtext('iamrouter_builtin_first_owner_bootstrap'))",
        [],
      );
      const state = await tx.query(
        `SELECT (${durableAudit}) AS durable,
          EXISTS (SELECT 1 FROM management_credentials) AS has_credentials,
          EXISTS (SELECT 1 FROM iam_principals WHERE principal_id=$1) AS has_principal`,
        [principalId],
      );
      const row = state.rows[0] as Record<string, unknown> | undefined;
      if (
        state.rows.length !== 1 ||
        !row ||
        typeof row.durable !== 'boolean' ||
        typeof row.has_credentials !== 'boolean' ||
        typeof row.has_principal !== 'boolean'
      ) {
        throw storeUnavailable();
      }
      if (!row.durable) throw storeUnavailable();
      if (row.has_credentials) throw new BootstrapAlreadyInitialized();
      if (row.has_principal) throw new BootstrapPrincipalConflict();
      await tx.query(
        "INSERT INTO iam_principals(principal_id, kind, active) VALUES ($1, 'human', true)",
        [principalId],
      );
      const hasIamV2 = await tx.query(
        "SELECT to_regclass('public.iam_groups') IS NOT NULL AS has_v2",
        [],
      );
      const v2Ready = (hasIamV2.rows[0] as { has_v2?: unknown } | undefined)?.has_v2 === true;
      const adminPolicy = MANAGED_POLICIES[0];
      if (!adminPolicy) throw storeUnavailable();
      if (v2Ready) {
        const nowMs = Date.now();
        for (const policy of MANAGED_POLICIES) {
          await tx.query(
            `INSERT INTO iam_policies(policy_id, version, statements, kind, description, default_version)
             VALUES ($1, $2, $3::jsonb, 'managed', $4, 1)
             ON CONFLICT (policy_id) DO NOTHING`,
            [
              policy.id,
              policy.version,
              JSON.stringify(policy.document.Statement),
              policy.description,
            ],
          );
          await tx.query(
            `INSERT INTO iam_policy_versions(policy_id, version_number, version_label, document, created_by, created_at_ms)
             VALUES ($1, 1, $2, $3::jsonb, 'system:bootstrap', $4)
             ON CONFLICT (policy_id, version_number) DO NOTHING`,
            [policy.id, policy.version, JSON.stringify(policy.document), nowMs],
          );
        }
        await tx.query(
          `INSERT INTO iam_groups(group_id, description)
           VALUES ('admins', 'Full organization administrators')
           ON CONFLICT (group_id) DO NOTHING`,
          [],
        );
        await tx.query(
          `INSERT INTO iam_group_policies(group_id, policy_id)
           VALUES ('admins', $1)
           ON CONFLICT (group_id, policy_id) DO NOTHING`,
          [adminPolicy.id],
        );
        await tx.query(
          `INSERT INTO iam_group_members(group_id, principal_id)
           VALUES ('admins', $1)
           ON CONFLICT (group_id, principal_id) DO NOTHING`,
          [principalId],
        );
      } else {
        await tx.query(
          `INSERT INTO iam_policies(policy_id, version, statements)
           VALUES ($1, $2, $3::jsonb)
           ON CONFLICT (policy_id) DO NOTHING`,
          [adminPolicy.id, adminPolicy.version, JSON.stringify(adminPolicy.document.Statement)],
        );
      }
      await tx.query(
        `INSERT INTO iam_principal_policies(principal_id, policy_id)
         VALUES ($1, $2)
         ON CONFLICT (principal_id, policy_id) DO NOTHING`,
        [principalId, adminPolicy.id],
      );
      await tx.query(
        'INSERT INTO management_credentials(account_name, principal_id, password_record, revision) VALUES ($1, $2, $3, $4)',
        [account, principalId, passwordRecord, randomUUID()],
      );
      const auditResult = await tx.query(
        `INSERT INTO management_auth_audit(request_id, operation, outcome, principal_id)
         SELECT $1, 'enroll', 'allowed', $2 WHERE ${durableAudit}
         RETURNING event_id`,
        [requestId, principalId],
      );
      if (auditResult.rows.length !== 1) throw storeUnavailable();
      return { status: 'enrolled', principalId } as const;
    });
  } catch (error) {
    if (error instanceof BootstrapAlreadyInitialized) return { status: 'already_initialized' };
    if (error instanceof BootstrapPrincipalConflict) return { status: 'principal_conflict' };
    throw storeUnavailable();
  }
}

export function createBuiltinManagementStore(client: IdentitySnapshotSqlClient) {
  const unavailable = storeUnavailable;
  const identifier = validIdentifier;
  return {
    async hasCredentials(): Promise<boolean> {
      try {
        const result = await client.query(
          'SELECT EXISTS (SELECT 1 FROM management_credentials) AS has_credentials',
          [],
        );
        const row = result.rows[0] as Record<string, unknown> | undefined;
        if (result.rows.length !== 1 || !row || typeof row.has_credentials !== 'boolean') {
          throw unavailable();
        }
        return row.has_credentials;
      } catch {
        throw unavailable();
      }
    },
    async credential(account: string): Promise<ManagementCredential | undefined> {
      if (!validManagementAccount(account)) return undefined;
      try {
        const result = await client.query(
          'SELECT account_name, principal_id, password_record, revision, enabled FROM management_credentials WHERE account_name=$1',
          [account],
        );
        if (result.rows.length === 0) return undefined;
        const value = result.rows[0];
        if (result.rows.length !== 1 || !value || typeof value !== 'object') throw unavailable();
        const row = value as Record<string, unknown>;
        if (
          row.account_name !== account ||
          !identifier(row.principal_id) ||
          !identifier(row.revision) ||
          typeof row.password_record !== 'string' ||
          !validManagementPasswordRecord(row.password_record) ||
          typeof row.enabled !== 'boolean'
        )
          throw unavailable();
        return {
          account,
          principalId: row.principal_id,
          passwordRecord: row.password_record,
          revision: row.revision,
          enabled: row.enabled,
        };
      } catch {
        throw unavailable();
      }
    },
    /** Single autocommit statement: the credential cannot survive failure of its audit append. */
    async enroll(
      account: string,
      principalId: string,
      passwordRecord: string,
      requestId: string,
    ): Promise<void> {
      if (
        !validManagementAccount(account) ||
        !identifier(principalId) ||
        !identifier(requestId) ||
        !validManagementPasswordRecord(passwordRecord)
      )
        throw unavailable();
      try {
        const result = await client.query(
          `WITH enrolled AS (
          INSERT INTO management_credentials(account_name, principal_id, password_record, revision)
          SELECT $1, principal_id, $3, $4 FROM iam_principals
          WHERE principal_id=$2 AND kind='human' AND active=true AND ${durableAudit}
          RETURNING principal_id
        ) INSERT INTO management_auth_audit(request_id,operation,outcome,principal_id)
          SELECT $5,'enroll','allowed',principal_id FROM enrolled RETURNING event_id`,
          [account, principalId, passwordRecord, randomUUID(), requestId],
        );
        if (result.rows.length !== 1) throw unavailable();
      } catch {
        try {
          await client.query(
            `INSERT INTO management_auth_audit(request_id,operation,outcome,principal_id) SELECT $1,'enroll','denied',NULL WHERE ${durableAudit}`,
            [requestId],
          );
        } catch {
          /* A denial never becomes success when its required audit is unavailable. */
        }
        throw unavailable();
      }
    },
    async audit(
      operation: ManagementAuthOperation,
      outcome: ManagementAuthOutcome,
      principalId: string | null,
      requestId: string,
      policyVersions: readonly PolicyVersion[] | null = null,
      evidenceCorrelation?: EvidenceCorrelation,
    ): Promise<void> {
      if (!identifier(requestId) || (principalId !== null && !identifier(principalId)))
        throw unavailable();
      try {
        const correlation =
          evidenceCorrelation === undefined
            ? undefined
            : evidenceCorrelationSchema.parse(evidenceCorrelation);
        const result = await client.query(
          correlation === undefined
            ? `INSERT INTO management_auth_audit(request_id,operation,outcome,principal_id,policy_versions) SELECT $1,$2,$3,$4,$5::jsonb WHERE ${durableAudit} RETURNING event_id`
            : `INSERT INTO management_auth_audit(request_id,operation,outcome,principal_id,policy_versions,evidence_correlation) SELECT $1,$2,$3,$4,$5::jsonb,$6::jsonb WHERE ${durableAudit} RETURNING event_id`,
          [
            requestId,
            operation,
            outcome,
            principalId,
            policyVersions === null
              ? null
              : JSON.stringify(policyVersions.map(({ id, version }) => ({ id, version }))),
            ...(correlation === undefined ? [] : [JSON.stringify(correlation)]),
          ],
        );
        if (result.rows.length !== 1) throw unavailable();
      } catch {
        throw unavailable();
      }
    },
  };
}
