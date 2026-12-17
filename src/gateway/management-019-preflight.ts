import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { loadPostgresMigrationSources } from '../storage/postgres-migration-sources.ts';
import type { MigrationConnection, MigrationTransaction } from '../storage/postgres-migrations.ts';
import { validatePostgresMigrationHistory } from '../storage/postgres-migrations.ts';
import { migrationBundleDigest } from './offline-private-launch.ts';

export const SQL_DIGEST = '4adae3fd2315663a561dce950d096bd23bd2af027611c9a5bdeff6eb1c2e3b4f';
export const EXPECTED_SHA256 = '6f889dfc4ab2d885735f9e37f1e5c120baa697e5902c2d46be30b81ca03ccbb7';
export const structuralSql = `
SELECT jsonb_build_object(
 'relations', (SELECT jsonb_agg(jsonb_build_object('name',c.relname,'kind',c.relkind,'persistence',c.relpersistence,'rls',c.relrowsecurity,'forceRls',c.relforcerowsecurity,'partition',c.relispartition) ORDER BY c.relname)
 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='public' AND c.relname IN ('management_credentials','management_auth_audit','management_auth_audit_event_id_seq')),
 'columns', (SELECT jsonb_agg(jsonb_build_object('table',c.relname,'name',a.attname,'type',pg_catalog.format_type(a.atttypid,a.atttypmod),'notNull',a.attnotnull,'identity',a.attidentity,'generated',a.attgenerated,'default',pg_catalog.pg_get_expr(d.adbin,d.adrelid),'collation',co.collname) ORDER BY c.relname,a.attname)
 FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace JOIN pg_catalog.pg_attribute a ON a.attrelid=c.oid
 LEFT JOIN pg_catalog.pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum LEFT JOIN pg_catalog.pg_collation co ON co.oid=a.attcollation
 WHERE n.nspname='public' AND c.relname IN ('management_credentials','management_auth_audit') AND a.attnum>0 AND NOT a.attisdropped),
 'constraints', (SELECT jsonb_agg(jsonb_build_object('table',c.relname,'name',k.conname,'type',k.contype,'validated',k.convalidated,'deferrable',k.condeferrable,'deferred',k.condeferred,'definition',pg_catalog.pg_get_constraintdef(k.oid,true)) ORDER BY c.relname,k.conname)
 FROM pg_catalog.pg_constraint k JOIN pg_catalog.pg_class c ON c.oid=k.conrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='public' AND c.relname IN ('management_credentials','management_auth_audit')),
 'indexes', (SELECT jsonb_agg(jsonb_build_object('table',c.relname,'name',ic.relname,'definition',pg_catalog.pg_get_indexdef(i.indexrelid),'valid',i.indisvalid,'ready',i.indisready,'live',i.indislive) ORDER BY c.relname,ic.relname)
 FROM pg_catalog.pg_index i JOIN pg_catalog.pg_class c ON c.oid=i.indrelid JOIN pg_catalog.pg_class ic ON ic.oid=i.indexrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
 WHERE n.nspname='public' AND c.relname IN ('management_credentials','management_auth_audit')),
 'triggers', (SELECT coalesce(jsonb_agg(jsonb_build_object('table',c.relname,'function',t.tgfoid::regproc::text,'type',t.tgtype,'enabled',t.tgenabled,'internal',t.tgisinternal,'deferrable',t.tgdeferrable,'deferred',t.tginitdeferred,'constraint',k.conname,'definition',CASE WHEN t.tgisinternal THEN NULL ELSE pg_catalog.pg_get_triggerdef(t.oid) END) ORDER BY c.relname,t.tgfoid::regproc::text,t.tgtype),'[]'::jsonb) FROM pg_catalog.pg_trigger t JOIN pg_catalog.pg_class c ON c.oid=t.tgrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace LEFT JOIN pg_catalog.pg_constraint k ON k.oid=t.tgconstraint LEFT JOIN pg_catalog.pg_class kc ON kc.oid=k.conrelid LEFT JOIN pg_catalog.pg_namespace kn ON kn.oid=kc.relnamespace WHERE (n.nspname='public' AND c.relname IN ('management_credentials','management_auth_audit')) OR (kn.nspname='public' AND kc.relname IN ('management_credentials','management_auth_audit'))),
 'rules', (SELECT coalesce(jsonb_agg(pg_catalog.pg_get_ruledef(r.oid) ORDER BY r.rulename),'[]'::jsonb) FROM pg_catalog.pg_rewrite r JOIN pg_catalog.pg_class c ON c.oid=r.ev_class JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname IN ('management_credentials','management_auth_audit')),
 'sequence', (SELECT jsonb_build_object('name',c.relname,'type',pg_catalog.format_type(s.seqtypid,NULL),'start',s.seqstart::text,'increment',s.seqincrement::text,'min',s.seqmin::text,'max',s.seqmax::text,'cache',s.seqcache::text,'cycle',s.seqcycle,'identityLink',pg_catalog.pg_get_serial_sequence('public.management_auth_audit','event_id'),'dependency',d.deptype,'column',a.attname)
 FROM pg_catalog.pg_sequence s JOIN pg_catalog.pg_class c ON c.oid=s.seqrelid JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
 JOIN pg_catalog.pg_depend d ON d.objid=c.oid AND d.classid='pg_class'::regclass AND d.refclassid='pg_class'::regclass AND d.deptype='i'
 JOIN pg_catalog.pg_class t ON t.oid=d.refobjid JOIN pg_catalog.pg_namespace tn ON tn.oid=t.relnamespace JOIN pg_catalog.pg_attribute a ON a.attrelid=t.oid AND a.attnum=d.refobjsubid
 WHERE n.nspname='public' AND c.relname='management_auth_audit_event_id_seq' AND tn.nspname='public' AND t.relname='management_auth_audit')
) AS structure`;

export async function readStructure(tx: MigrationTransaction): Promise<unknown> {
  const result = await tx.query(structuralSql, []);
  if (result.rows.length !== 1) throw new Error('Management019 preflight unavailable');
  const value = (result.rows[0] as { structure: unknown }).structure;
  if (JSON.stringify(value).length > 65536) throw new Error('Management019 preflight unavailable');
  return value;
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(stable).join(',') + ']';
  if (value && typeof value === 'object')
    return (
      '{' +
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => JSON.stringify(k) + ':' + stable(v))
        .join(',') +
      '}'
    );
  return JSON.stringify(value);
}

export async function validateStructure(
  tx: MigrationTransaction,
  approvedOwner: string,
  expectedUrl = new URL('../../assets/management-019.json', import.meta.url),
): Promise<void> {
  try {
    const bytes = await readFile(expectedUrl);
    if (
      bytes.length > 65536 ||
      createHash('sha256').update(bytes).digest('hex') !== EXPECTED_SHA256
    )
      throw new Error();
    const expected: unknown = JSON.parse(bytes.toString('utf8'));
    await tx.query('SELECT FROM public.management_credentials LIMIT 0', []);
    await tx.query('SELECT FROM public.management_auth_audit LIMIT 0', []);
    const inheritance = await tx.query(
      `SELECT EXISTS (
      SELECT 1 FROM pg_catalog.pg_inherits i
      JOIN pg_catalog.pg_class c ON c.oid=i.inhrelid OR c.oid=i.inhparent
      JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname='public' AND c.relname IN ('management_credentials','management_auth_audit')
    ) AS inherited`,
      [],
    );
    if (
      inheritance.rows.length !== 1 ||
      (inheritance.rows[0] as { inherited?: unknown }).inherited !== false
    )
      throw new Error();
    if (stable(await readStructure(tx)) !== stable(expected)) throw new Error();
    const owners = await tx.query(
      `SELECT c.relname, pg_catalog.pg_get_userbyid(c.relowner) AS owner FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname='public' AND c.relname IN ('management_credentials','management_auth_audit','management_auth_audit_event_id_seq') ORDER BY c.relname`,
      [],
    );
    if (
      owners.rows.length !== 3 ||
      !approvedOwner ||
      owners.rows.some((row) => (row as { owner: string }).owner !== approvedOwner)
    )
      throw new Error();
  } catch {
    throw new Error('Management019 preflight unavailable');
  }
}

/** Pinned019 preflight for the separate custodied management composition only. */
export async function preflight(
  connection: MigrationConnection,
  approvedOwner: string,
): Promise<void> {
  try {
    const sources = (await loadPostgresMigrationSources()).slice(0, 19);
    if (migrationBundleDigest(sources) !== SQL_DIGEST || sources.length !== 19) throw new Error();
    await connection.transaction(async (tx) => {
      await tx.exec(
        "SET LOCAL search_path=pg_catalog,public; SET LOCAL statement_timeout='3000ms'; SET LOCAL lock_timeout='500ms'; SET TRANSACTION READ ONLY",
      );
      const version = await tx.query(
        "SELECT current_setting('server_version_num')::int AS version",
        [],
      );
      const major = Number((version.rows[0] as { version?: unknown } | undefined)?.version);
      if (!Number.isSafeInteger(major) || major < 170000 || major >= 180000) throw new Error();
      await validatePostgresMigrationHistory({ transaction: (callback) => callback(tx) }, sources);
      await validateStructure(tx, approvedOwner);
    });
  } catch {
    throw new Error('Management019 preflight unavailable');
  }
}
