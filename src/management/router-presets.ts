import type { ConfigurationDisplay, RoutingSettingsChoices } from './owned-configuration-client.ts';
import { addNamedRoutingRoute } from './routing-settings-editor.ts';

export const BUILTIN_ROUTER_PRESETS = Object.freeze([
  Object.freeze({ id: 'jev', name: 'Jev Router', strategy: 'priority', type: 'jev' }),
  Object.freeze({
    id: 'priority',
    name: 'Priority Router',
    strategy: 'priority',
    type: 'algorithmic',
  }),
  Object.freeze({
    id: 'weighted',
    name: 'Weighted Router',
    strategy: 'weighted',
    type: 'algorithmic',
  }),
  Object.freeze({
    id: 'latency',
    name: 'Latency Router',
    strategy: 'latency',
    type: 'algorithmic',
  }),
] as const);
export type RouterPreset = (typeof BUILTIN_ROUTER_PRESETS)[number];
export type RouterPresetId = RouterPreset['id'];

export function rebindCustomRouter(
  route: ConfigurationDisplay['routes'][number],
  choices: RoutingSettingsChoices,
  sourceAlias: string,
): ConfigurationDisplay['routes'][number] {
  const strategy =
    route.strategy === 'jev' || route.strategy === 'jev-research'
      ? (route.onUndecided ?? 'priority')
      : route.strategy === 'administrator-priority'
        ? 'priority'
        : route.strategy;
  const preset = createRouterFromPreset(
    { providers: [], routes: [] },
    choices,
    sourceAlias,
    strategy,
  ).routes[0];
  if (!preset) throw new Error('Invalid router source');
  const { sourceAlias: _previous, ...rest } = route;
  return {
    ...rest,
    ...(sourceAlias === route.alias ? {} : { sourceAlias }),
    candidates: preset.candidates,
    policy: {
      ...route.policy,
      maxAttempts: Math.min(route.policy?.maxAttempts ?? 4, preset.candidates.length),
    },
  };
}

export function routerPresetStatus(
  preset: RouterPreset,
  choices: RoutingSettingsChoices,
  jevConnected: boolean,
): 'needsModels' | 'needsJev' | 'ready' {
  if (!choices.mappings.length) return 'needsModels';
  return preset.id === 'jev' && !jevConnected ? 'needsJev' : 'ready';
}

/** Templates confer no authority: every copy still binds one approved source. */
export function createRouterFromPreset(
  configuration: ConfigurationDisplay,
  choices: RoutingSettingsChoices,
  sourceAlias: string,
  presetId: RouterPresetId,
): ConfigurationDisplay {
  const preset = BUILTIN_ROUTER_PRESETS.find((item) => item.id === presetId);
  if (!preset) throw new Error('Invalid router preset');
  const next = addNamedRoutingRoute(configuration, choices, sourceAlias);
  return {
    ...next,
    routes: next.routes.map((route, index) =>
      index !== next.routes.length - 1
        ? route
        : {
            ...route,
            name: `${preset.name} Custom`,
            strategy: preset.id === 'jev' ? 'jev' : preset.strategy,
            jevEnabled: preset.id === 'jev',
            ...(preset.id === 'jev' ? { onUndecided: 'priority' as const, timeoutMs: 1500 } : {}),
            candidates: route.candidates.map((candidate) => ({
              ...candidate,
              ...(preset.id === 'weighted' ? { priority: 0, weight: 1 } : {}),
            })),
          },
    ),
  };
}
