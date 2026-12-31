import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CONFIGURATION_015, OWNED_BRIDGE_016, RESERVATIONS_015 } from './owned-storage-schema.ts';
import type { MigrationSource } from './postgres-migrations.ts';
import { PROTECTED_IMPORT_017 } from './protected-import-schema.ts';

// Update this manifest whenever a migration is added; deployment must ship every listed file.
const migrationFiles = [
  '001_usage_records.sql',
  '002_proxy_credentials.sql',
  '003_gateway_audit.sql',
  '004_iam_snapshots.sql',
  '005_model_catalog.sql',
  '006_optional_managed_jev.sql',
  '007_direct_provider_registrations.sql',
  '008_token_management_decisions.sql',
  '009_openrouter_provider_mappings.sql',
  '010_model_discovery_metadata.sql',
  '011_sso_identity_bindings.sql',
  '012_sso_catalog_audit.sql',
  '013_sso_usage_audit.sql',
  '014_sso_audit_history_access.sql',
  '015_durable_reservations.sql',
  '015_owned_configuration.sql',
  '016_owned_storage_bridge.sql',
  '017_protected_source_inventory.sql',
  '018_builtin_management.sql',
  '019_management_evidence_correlation.sql',
  '020_iam_management.sql',
  '021_self_service_models.sql',
  '022_jev_selection_evidence.sql',
  '023_proxy_token_lifetimes.sql',
] as const;

export class MigrationSourceUnavailable extends Error {
  constructor() {
    super('Migration sources unavailable');
    this.name = 'MigrationSourceUnavailable';
  }
}

/** Load a complete trusted deployment bundle, preserving SQL bytes used for checksums. */
export async function loadPostgresMigrationSources(
  directory: URL = new URL('../../migrations/', import.meta.url),
): Promise<readonly MigrationSource[]> {
  try {
    const path = fileURLToPath(directory);
    const entries = (await readdir(path, { withFileTypes: true }))
      .filter((entry) => /\.sql$/iu.test(entry.name))
      .sort((left, right) => left.name.localeCompare(right.name));
    if (
      entries.length !== migrationFiles.length ||
      entries.some((entry, index) => entry.name !== migrationFiles[index] || !entry.isFile())
    ) {
      throw new MigrationSourceUnavailable();
    }
    const sources: MigrationSource[] = [];
    let historicalSql: string | undefined;
    for (const name of migrationFiles) {
      const sql = await readFile(join(path, name), 'utf8');
      if (
        sql.trim().length === 0 ||
        (name === '017_protected_source_inventory.sql' &&
          createHash('sha256').update(sql).digest('hex') !== PROTECTED_IMPORT_017)
      )
        throw new MigrationSourceUnavailable();
      if (name === '015_durable_reservations.sql') {
        if (createHash('sha256').update(sql).digest('hex') !== RESERVATIONS_015)
          throw new MigrationSourceUnavailable();
        historicalSql = sql;
      } else if (name === '015_owned_configuration.sql') {
        if (!historicalSql || createHash('sha256').update(sql).digest('hex') !== CONFIGURATION_015)
          throw new MigrationSourceUnavailable();
        sources.push({ version: '015', sql, historicalSql });
      } else {
        if (
          name === '016_owned_storage_bridge.sql' &&
          createHash('sha256').update(sql).digest('hex') !== OWNED_BRIDGE_016
        )
          throw new MigrationSourceUnavailable();
        sources.push({ version: name.slice(0, 3), sql });
      }
    }
    return sources;
  } catch {
    throw new MigrationSourceUnavailable();
  }
}
