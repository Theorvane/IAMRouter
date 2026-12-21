import {
  discoverApprovedConfigurationRegistry,
  OWNED_PROVIDER_ORIGINS,
  type OwnedConfiguration,
  parseOwnedConfiguration,
} from './owned-configuration.ts';

export type RoutingSettingsDefaults =
  | { readonly state: 'empty' }
  | { readonly state: 'ready'; readonly configuration: OwnedConfiguration };

/** Unsaved suggestions from trusted configured mappings; never an activation operation. */
export function buildRoutingSettingsDefaults(input: unknown): RoutingSettingsDefaults {
  const registry = discoverApprovedConfigurationRegistry(input);
  const eligibleProviderIds = new Set(
    registry.providers
      .filter((provider) => provider.origin === OWNED_PROVIDER_ORIGINS[provider.kind])
      .map((provider) => provider.id),
  );
  const mappings = registry.mappings.filter((mapping) =>
    eligibleProviderIds.has(mapping.transportProviderId),
  );
  if (mappings.length === 0) return { state: 'empty' };
  const aliases = [...new Set(mappings.map((mapping) => mapping.alias))];
  const reserved = new Set(registry.mappings.map((mapping) => mapping.alias));
  const routes = aliases.map((sourceAlias) => {
    const base = `route/${sourceAlias.slice(0, 240)}`;
    let alias = base;
    for (let suffix = 2; reserved.has(alias); suffix++) alias = `${base}-${suffix}`;
    reserved.add(alias);
    return {
      id: alias,
      alias,
      sourceAlias,
      strategy: 'administrator-priority',
      candidates: mappings
        .filter((mapping) => mapping.alias === sourceAlias)
        .map((mapping, index) => ({
          id: `candidate-${index + 1}`,
          transportProviderId: mapping.transportProviderId,
          providerId: mapping.providerId,
          upstreamModelId: mapping.upstreamModelId,
          providerSlug: mapping.providerSlug,
          priority: index,
        })),
      research: { enabled: false, environment: 'research', sharePrompt: false },
    };
  });
  const providerIds = new Set(
    routes.flatMap((route) => route.candidates.map((candidate) => candidate.transportProviderId)),
  );
  return {
    state: 'ready',
    configuration: parseOwnedConfiguration({
      schemaVersion: 1,
      providers: registry.providers.filter((provider) => providerIds.has(provider.id)),
      routes,
    }),
  };
}
