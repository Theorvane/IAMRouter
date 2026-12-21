import { InvalidOwnedConfiguration, type OwnedConfiguration } from './owned-configuration.ts';

/** Rechecked on selection and runtime reads; a catalog change cannot silently shadow a saved ID. */
export async function validateNamedRoutingModelIds(
  configuration: OwnedConfiguration,
  client: {
    query(sql: string, params: readonly unknown[]): Promise<{ readonly rows: readonly unknown[] }>;
  },
): Promise<void> {
  const aliases = configuration.routes
    .filter((route) => route.sourceAlias !== undefined)
    .map((route) => route.alias);
  if (aliases.length === 0) return;
  const { rows } = await client.query(
    'SELECT alias FROM catalog_models WHERE alias = ANY($1::text[]) LIMIT 1',
    [aliases],
  );
  if (rows.length > 0) throw new InvalidOwnedConfiguration();
}
