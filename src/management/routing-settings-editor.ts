import type {
  ConfigurationDisplay,
  Destination,
  RoutingSettingsChoices,
} from './owned-configuration-client.ts';
export type SettingsRoute = ConfigurationDisplay['routes'][number];
export function addNamedRoutingRoute(
  configuration: ConfigurationDisplay,
  choices: RoutingSettingsChoices,
  sourceAlias: string,
): ConfigurationDisplay {
  const mappings = choices.mappings.filter((mapping) => mapping.alias === sourceAlias);
  if (mappings.length === 0 || mappings.length > 1024 || configuration.routes.length >= 128)
    throw new Error('Invalid route source');
  const reserved = new Set([
    ...choices.mappings.map((mapping) => mapping.alias),
    ...configuration.routes.map((route) => route.alias),
  ]);
  const base = `route/${sourceAlias.slice(0, 240)}`;
  let alias = base;
  for (let n = 2; reserved.has(alias); n++) alias = `${base}-${n}`;
  let id = alias;
  for (let n = 2; configuration.routes.some((route) => route.id === id); n++) id = `${base}-${n}`;
  const candidates: Destination[] = mappings.map((mapping, index) => ({
    id: `target-${index + 1}`,
    transportProviderId: mapping.transportProviderId,
    providerId: mapping.providerId,
    upstreamModelId: mapping.upstreamModelId,
    providerSlug: mapping.providerSlug,
    priority: index,
  }));
  const providerIds = new Set([
    ...configuration.providers.map((provider) => provider.id),
    ...candidates.map((candidate) => candidate.transportProviderId),
  ]);
  const providers = choices.providers.filter((provider) => providerIds.has(provider.id));
  for (const provider of configuration.providers)
    if (!providers.some((p) => p.id === provider.id)) providers.push({ ...provider });
  return {
    providers,
    routes: [
      ...structuredClone(configuration.routes),
      {
        id,
        alias,
        sourceAlias,
        strategy: 'priority',
        candidates,
        policy: { maxAttempts: Math.min(4, candidates.length), totalTimeoutMs: 45000 },
        sharePrompt: false,
        jevEnabled: false,
      },
    ],
  };
}
export function renameRoutingModel(route: SettingsRoute, alias: string): SettingsRoute {
  const sourceAlias = route.sourceAlias ?? route.alias;
  const { sourceAlias: _previous, ...rest } = route;
  return { ...rest, alias, ...(alias === sourceAlias ? {} : { sourceAlias }) };
}
export function moveRoutingStage(
  route: SettingsRoute,
  stage: number,
  direction: -1 | 1,
): SettingsRoute {
  const stages = [...new Set(route.candidates.map((candidate) => candidate.priority))].sort(
    (a, b) => a - b,
  );
  const index = stages.indexOf(stage);
  const other = stages[index + direction];
  if (index < 0 || other === undefined) return route;
  return {
    ...route,
    candidates: route.candidates.map((candidate) => ({
      ...candidate,
      priority:
        candidate.priority === stage
          ? other
          : candidate.priority === other
            ? stage
            : candidate.priority,
    })),
  };
}
