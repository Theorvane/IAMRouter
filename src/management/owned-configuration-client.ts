import { ROUTING_CONFIGURATION_MAX_BYTES } from '../configuration/routing-payload-limits.ts';
import type { CatalogRequest } from './catalog-client.ts';

export interface ConfigurationPublication {
  readonly revision: number | null;
  readonly generation: number;
}
export interface Destination {
  readonly id: string;
  readonly transportProviderId: string;
  readonly providerId: string;
  readonly upstreamModelId: string;
  readonly providerSlug: string | null;
  readonly priority: number;
  readonly weight?: number;
  readonly description?: string;
}
export type ConfigurationRouteStrategy =
  | 'administrator-priority'
  | 'priority'
  | 'weighted'
  | 'latency'
  | 'jev-research'
  | 'jev';
export interface ConfigurationRoutePolicy {
  readonly maxAttempts?: number;
  readonly totalTimeoutMs?: number;
  readonly firstTokenTimeoutMs?: number;
}
export interface ConfigurationDisplay {
  readonly providers: readonly {
    readonly id: string;
    readonly kind: string;
    readonly origin: string;
  }[];
  readonly routes: readonly {
    readonly id: string;
    readonly alias: string;
    readonly name?: string;
    readonly sourceAlias?: string;
    readonly strategy: ConfigurationRouteStrategy;
    readonly candidates: readonly Destination[];
    readonly policy?: ConfigurationRoutePolicy;
    readonly sharePrompt: boolean;
    readonly jevEnabled?: boolean;
    readonly minProbability?: number;
    readonly minMargin?: number;
    readonly timeoutMs?: number;
    readonly question?: string;
    readonly onUndecided?: 'priority' | 'weighted' | 'latency';
  }[];
}
export interface ConfigurationRead {
  readonly publication: ConfigurationPublication;
  readonly configuration?: ConfigurationDisplay;
  readonly provenance?: {
    readonly routeId: string;
    readonly version: string;
    readonly kind: string;
  } | null;
}
export type ConfigurationOutcome<T> =
  | { readonly state: 'ready'; readonly data: T }
  | {
      readonly state:
        | 'invalid'
        | 'missing'
        | 'conflict'
        | 'denied'
        | 'unauthenticated'
        | 'unavailable';
    };

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
  return value as Record<string, unknown>;
}
function integer(value: unknown, minimum: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum)
    throw new Error();
  return value;
}
function id(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length > 256 ||
    !/^[A-Za-z0-9][A-Za-z0-9._+:/@-]*$/u.test(value)
  )
    throw new Error();
  return value;
}
function list(value: unknown, maximum = 128, minimum = 1): unknown[] {
  if (!Array.isArray(value) || value.length < minimum || value.length > maximum) throw new Error();
  return value;
}
function routeName(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !value.trim() ||
    value.trim().length > 256 ||
    /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(value)
  )
    throw new Error();
  return value.trim();
}
function unique(values: readonly string[]) {
  if (new Set(values).size !== values.length) throw new Error();
}
function publication(value: unknown): ConfigurationPublication {
  const row = object(value);
  const generation = integer(row.generation, 0);
  if (generation > Number.MAX_SAFE_INTEGER - 1) throw new Error();
  return { revision: row.revision === null ? null : integer(row.revision, 1), generation };
}
function providerDisplay(value: unknown) {
  const item = object(value);
  const origin = item.origin;
  if (typeof origin !== 'string' || origin.length > 2048) throw new Error();
  const url = new URL(origin);
  if (url.protocol !== 'https:' || url.origin !== origin || url.username || url.password)
    throw new Error();
  if (!['openai', 'anthropic', 'google', 'openrouter'].includes(String(item.kind)))
    throw new Error();
  return { id: id(item.id), kind: String(item.kind), origin };
}
/** Project only display fields; never retain a credential reference in UI state. */
function display(value: unknown, referencesRedacted = false): ConfigurationDisplay {
  const row = object(value);
  if (row.schemaVersion !== 1) throw new Error();
  const providers = list(row.providers, 128, 0).map(providerDisplay);
  unique(providers.map((p) => p.id));
  const routes = list(row.routes, 128, 0).map((value) => {
    const route = object(value);
    const validStrategies: readonly ConfigurationRouteStrategy[] = [
      'administrator-priority',
      'priority',
      'weighted',
      'latency',
      'jev-research',
      'jev',
    ];
    const strategy = validStrategies.includes(route.strategy as ConfigurationRouteStrategy)
      ? (route.strategy as ConfigurationRouteStrategy)
      : (() => {
          throw new Error();
        })();
    const isJevStrategy = strategy === 'jev-research' || strategy === 'jev';
    const research = object(route.research);
    if (
      typeof research.enabled !== 'boolean' ||
      research.environment !== 'research' ||
      typeof research.sharePrompt !== 'boolean'
    )
      throw new Error();
    if (!isJevStrategy && (research.enabled || research.credentialRef !== undefined))
      throw new Error();
    if (
      research.credentialRef !== undefined &&
      (typeof research.credentialRef !== 'string' ||
        research.credentialRef.length < 1 ||
        research.credentialRef.length > 1024 ||
        /[\s\p{Cc}]/u.test(research.credentialRef))
    )
      throw new Error();
    if (
      !referencesRedacted &&
      isJevStrategy &&
      research.enabled &&
      research.credentialRef === undefined
    )
      throw new Error();
    for (const key of ['minProbability', 'minMargin'] as const) {
      const threshold = research[key];
      if (
        threshold !== undefined &&
        (typeof threshold !== 'number' ||
          !Number.isFinite(threshold) ||
          threshold < 0 ||
          threshold > 1)
      )
        throw new Error();
    }
    let policy: ConfigurationRoutePolicy | undefined;
    if (route.policy !== undefined) {
      const p = object(route.policy);
      policy = {
        ...(p.maxAttempts === undefined ? {} : { maxAttempts: integer(p.maxAttempts, 1) }),
        ...(p.totalTimeoutMs === undefined
          ? {}
          : { totalTimeoutMs: integer(p.totalTimeoutMs, 1000) }),
        ...(p.firstTokenTimeoutMs === undefined
          ? {}
          : { firstTokenTimeoutMs: integer(p.firstTokenTimeoutMs, 500) }),
      };
    }
    const candidates = list(route.candidates, 1024).map((value) => {
      const candidate = object(value);
      let description: string | undefined;
      if (candidate.description !== undefined) {
        if (typeof candidate.description !== 'string') throw new Error();
        const trimmed = candidate.description.trim();
        if (
          trimmed.length < 1 ||
          trimmed.length > 256 ||
          /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(trimmed)
        )
          throw new Error();
        description = trimmed;
      }
      const weight = candidate.weight === undefined ? undefined : integer(candidate.weight, 1);
      if (weight !== undefined && weight > 1000) throw new Error();
      const result: Destination = {
        id: id(candidate.id),
        transportProviderId: id(candidate.transportProviderId),
        providerId: id(candidate.providerId),
        upstreamModelId: id(candidate.upstreamModelId),
        providerSlug: candidate.providerSlug === null ? null : id(candidate.providerSlug),
        priority: integer(candidate.priority, Number.MIN_SAFE_INTEGER),
        ...(weight === undefined ? {} : { weight }),
        ...(description === undefined ? {} : { description }),
      };
      const provider = providers.find((p) => p.id === result.transportProviderId);
      if (
        !provider ||
        (provider.kind === 'openrouter'
          ? result.providerSlug === null
          : result.providerSlug !== null || result.providerId !== provider.id)
      )
        throw new Error();
      return result;
    });
    unique(candidates.map((c) => c.id));
    unique(
      candidates.map((c) =>
        JSON.stringify([c.transportProviderId, c.providerId, c.upstreamModelId]),
      ),
    );
    const onUndecided: 'priority' | 'weighted' | 'latency' | undefined =
      research.onUndecided === 'priority' ||
      research.onUndecided === 'weighted' ||
      research.onUndecided === 'latency'
        ? research.onUndecided
        : undefined;
    return {
      id: id(route.id),
      alias: id(route.alias),
      ...(route.name === undefined ? {} : { name: routeName(route.name) }),
      ...(route.sourceAlias === undefined ? {} : { sourceAlias: id(route.sourceAlias) }),
      strategy,
      candidates,
      ...(policy === undefined ? {} : { policy }),
      sharePrompt: research.sharePrompt,
      ...(research.enabled ? { jevEnabled: true } : {}),
      ...(typeof research.minProbability === 'number'
        ? { minProbability: research.minProbability }
        : {}),
      ...(typeof research.minMargin === 'number' ? { minMargin: research.minMargin } : {}),
      ...(typeof research.timeoutMs === 'number' && Number.isSafeInteger(research.timeoutMs)
        ? { timeoutMs: research.timeoutMs }
        : {}),
      ...(typeof research.question === 'string' ? { question: research.question } : {}),
      ...(onUndecided === undefined ? {} : { onUndecided }),
    };
  });
  unique(routes.map((r) => r.id));
  unique(routes.map((r) => r.alias));
  return { providers, routes };
}
function read(value: unknown, revision: number | null): ConfigurationRead {
  const row = object(value);
  const current = publication(row.publication);
  if (revision === null) {
    if (Object.keys(row).length !== 1) throw new Error();
    return { publication: current };
  }
  const configuration = display(row.configuration);
  const source = row.provenance;
  if (source === null) return { publication: current, configuration, provenance: null };
  const provenance = object(source);
  if (provenance.kind !== 'managed' && provenance.kind !== 'delegated') throw new Error();
  return {
    publication: current,
    configuration,
    provenance: {
      routeId: id(provenance.routeId),
      version: id(provenance.version),
      kind: provenance.kind,
    },
  };
}
async function execute<T>(
  request: CatalogRequest,
  operation: 'read' | 'publish' | 'create' | 'save',
  input: unknown,
  decode: (value: unknown) => T,
  signal: AbortSignal,
): Promise<ConfigurationOutcome<T>> {
  const controller = new AbortController();
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let response: Response | undefined;
  const cancelBody = () => {
    try {
      void (reader ? reader.cancel() : response?.body?.cancel())?.catch(() => undefined);
    } catch {
      /* Best effort. */
    }
  };
  const abort = () => {
    controller.abort();
    cancelBody();
  };
  let onAbort!: () => void;
  const interrupted = new Promise<ConfigurationOutcome<T>>((resolve) => {
    onAbort = () => resolve({ state: 'unavailable' });
    controller.signal.addEventListener('abort', onAbort, { once: true });
  });
  signal.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, 30_000);
  if (signal.aborted) abort();
  const run = async (): Promise<ConfigurationOutcome<T>> => {
    if (controller.signal.aborted) return { state: 'unavailable' };
    try {
      response = await request(`/management/v1/routing-configurations/${operation}`, {
        method: 'POST',
        cache: 'no-store',
        redirect: 'error',
        headers: { 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify(input),
        signal: controller.signal,
      });
      if (controller.signal.aborted) {
        cancelBody();
        return { state: 'unavailable' };
      }
      if (response.status === 400) return { state: 'invalid' };
      if (response.status === 401) return { state: 'unauthenticated' };
      if (response.status === 403) return { state: 'denied' };
      if (response.status === 404) return { state: 'missing' };
      if (response.status === 409) return { state: 'conflict' };
      if (
        response.status !== (operation === 'create' ? 201 : 200) ||
        response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !==
          'application/json' ||
        !response.body
      )
        return { state: 'unavailable' };
      reader = response.body.getReader();
      const decoder = new TextDecoder('utf-8', { fatal: true });
      let size = 0;
      let text = '';
      while (!controller.signal.aborted) {
        const next = await reader.read();
        if (next.done) {
          const value: unknown = JSON.parse(text + decoder.decode());
          return controller.signal.aborted
            ? { state: 'unavailable' }
            : { state: 'ready', data: decode(value) };
        }
        size += next.value.byteLength;
        // Provider/mapping fields can make a valid saved revision larger than its create envelope.
        if (size > ROUTING_CONFIGURATION_MAX_BYTES) return { state: 'unavailable' };
        text += decoder.decode(next.value, { stream: true });
      }
      return { state: 'unavailable' };
    } catch {
      return { state: 'unavailable' };
    } finally {
      cancelBody();
    }
  };
  try {
    return await Promise.race([interrupted, run()]);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
    controller.signal.removeEventListener('abort', onAbort);
  }
}
export function readOwnedConfiguration(
  request: CatalogRequest,
  revision: number | null,
  signal: AbortSignal,
) {
  return execute(request, 'read', { revision }, (value) => read(value, revision), signal);
}

export interface RoutingSettingsRead {
  readonly publication: ConfigurationPublication;
  readonly configuration?: ConfigurationDisplay;
  readonly defaults?:
    | { readonly state: 'empty' }
    | { readonly state: 'ready'; readonly configuration: ConfigurationDisplay };
}

export interface RoutingSettingsChoices {
  readonly providers: ConfigurationDisplay['providers'];
  readonly mappings: readonly {
    readonly alias: string;
    readonly transportProviderId: string;
    readonly providerId: string;
    readonly upstreamModelId: string;
    readonly providerSlug: string | null;
    readonly verified: true;
  }[];
}
/** Approved editor options without retaining server credential references. */
export function readRoutingSettingsChoices(request: CatalogRequest, signal: AbortSignal) {
  return execute(
    request,
    'read',
    { view: 'approved-registry' },
    (value): RoutingSettingsChoices => {
      const row = object(object(value).registry);
      if (
        !Array.isArray(row.providers) ||
        row.providers.length > 128 ||
        !Array.isArray(row.mappings) ||
        row.mappings.length > 16384
      )
        throw new Error();
      const providers = row.providers.map(providerDisplay);
      unique(providers.map((provider) => provider.id));
      const mappings = row.mappings.map((value) => {
        const mapping = object(value);
        if (mapping.verified !== true) throw new Error();
        const result = {
          alias: id(mapping.alias),
          transportProviderId: id(mapping.transportProviderId),
          providerId: id(mapping.providerId),
          upstreamModelId: id(mapping.upstreamModelId),
          providerSlug: mapping.providerSlug === null ? null : id(mapping.providerSlug),
          verified: true as const,
        };
        const provider = providers.find((provider) => provider.id === result.transportProviderId);
        if (
          !provider ||
          (provider.kind !== 'openrouter' &&
            (result.providerId !== provider.id || result.providerSlug !== null))
        )
          throw new Error();
        return result;
      });
      const origins: Record<string, string> = {
        openai: 'https://api.openai.com',
        anthropic: 'https://api.anthropic.com',
        google: 'https://generativelanguage.googleapis.com',
        openrouter: 'https://openrouter.ai',
      };
      const eligible = providers.filter((provider) => provider.origin === origins[provider.kind]);
      return {
        providers: eligible,
        mappings: mappings.filter((mapping) =>
          eligible.some((provider) => provider.id === mapping.transportProviderId),
        ),
      };
    },
    signal,
  );
}

/** Current settings and unsaved defaults; no revision history or credential references. */
export function readRoutingSettings(request: CatalogRequest, signal: AbortSignal) {
  return execute(
    request,
    'read',
    { view: 'settings' },
    (value): RoutingSettingsRead => {
      const row = object(value);
      const current = publication(row.publication);
      if (current.revision !== null) {
        if (row.defaults !== undefined) throw new Error();
        return { publication: current, configuration: display(row.configuration, true) };
      }
      if (row.configuration !== undefined) throw new Error();
      const defaults = object(row.defaults);
      if (defaults.state === 'empty') {
        keys(defaults, ['state']);
        return { publication: current, defaults: { state: 'empty' } };
      }
      if (defaults.state !== 'ready') throw new Error();
      keys(defaults, ['state', 'configuration']);
      return {
        publication: current,
        defaults: { state: 'ready', configuration: display(defaults.configuration, true) },
      };
    },
    signal,
  );
}

/** Shared credential-free draft projection for preview and settings Save. */
export function routingPreviewRoute(route: ConfigurationDisplay['routes'][number]) {
  const isJev = route.strategy === 'jev' || route.strategy === 'jev-research';
  return {
    id: route.id,
    alias: route.alias,
    ...(route.sourceAlias === undefined ? {} : { sourceAlias: route.sourceAlias }),
    strategy: route.strategy,
    candidates: route.candidates.map((candidate) => ({
      id: candidate.id,
      transportProviderId: candidate.transportProviderId,
      providerId: candidate.providerId,
      upstreamModelId: candidate.upstreamModelId,
      providerSlug: candidate.providerSlug,
      priority: candidate.priority,
      ...(candidate.weight === undefined ? {} : { weight: candidate.weight }),
      ...(candidate.description === undefined ? {} : { description: candidate.description }),
    })),
    ...(route.policy === undefined ? {} : { policy: { ...route.policy } }),
    research: {
      enabled: isJev && route.jevEnabled === true,
      sharePrompt: route.sharePrompt,
      ...(route.minProbability === undefined ? {} : { minProbability: route.minProbability }),
      ...(route.minMargin === undefined ? {} : { minMargin: route.minMargin }),
      ...(route.timeoutMs === undefined ? {} : { timeoutMs: route.timeoutMs }),
      ...(route.question === undefined ? {} : { question: route.question }),
      ...(route.onUndecided === undefined ? {} : { onUndecided: route.onUndecided }),
    },
  };
}

/** One explicit atomic Save. The server hydrates approved secret references and revalidates IAM. */
export function saveRoutingSettings(
  request: CatalogRequest,
  configuration: ConfigurationDisplay,
  expected: ConfigurationPublication,
  signal: AbortSignal,
) {
  const referencedProviderIds = new Set(
    configuration.routes.flatMap((route) =>
      route.candidates.map((candidate) => candidate.transportProviderId),
    ),
  );
  const savedConfiguration = {
    schemaVersion: 1,
    providers: configuration.providers
      .filter((provider) => referencedProviderIds.has(provider.id))
      .map((provider) => ({
        id: provider.id,
        kind: provider.kind,
        origin: provider.origin,
      })),
    routes: configuration.routes.map((route) => {
      const draft = routingPreviewRoute(route);
      return {
        ...draft,
        ...(route.name === undefined ? {} : { name: route.name }),
        research: { ...draft.research, environment: 'research' },
      };
    }),
  };
  return execute(
    request,
    'save',
    {
      configuration: savedConfiguration,
      expectedRevision: expected.revision,
      expectedGeneration: expected.generation,
    },
    (value) => {
      const row = object(value);
      keys(row, ['revision', 'generation']);
      const current = publication(row);
      if (current.revision === null || current.generation !== expected.generation + 1)
        throw new Error();
      return current;
    },
    signal,
  );
}
export interface ConfigurationRevisionPage {
  readonly revisions: readonly { readonly revision: number; readonly createdAtMs: number }[];
  readonly nextCursor: string | null;
}
export function listOwnedConfigurationRevisions(
  request: CatalogRequest,
  cursor: string | null,
  signal: AbortSignal,
) {
  return execute(
    request,
    'read',
    { view: 'revisions', limit: 20, cursor },
    (value): ConfigurationRevisionPage => {
      const row = object(value);
      keys(row, ['revisions', 'nextCursor']);
      if (!Array.isArray(row.revisions) || row.revisions.length > 20) throw new Error();
      let previous =
        cursor === null
          ? Number.POSITIVE_INFINITY
          : Number(/^v1:20:([1-9][0-9]*)$/u.exec(cursor)?.[1]);
      if (Number.isNaN(previous)) throw new Error();
      const revisions = row.revisions.map((value) => {
        const item = object(value);
        keys(item, ['revision', 'createdAtMs']);
        const revision = integer(item.revision, 1);
        if (revision >= previous) throw new Error();
        previous = revision;
        return { revision, createdAtMs: integer(item.createdAtMs, 0) };
      });
      const last = revisions.at(-1);
      if (
        row.nextCursor !== null &&
        (revisions.length !== 20 || !last || row.nextCursor !== `v1:20:${last.revision}`)
      )
        throw new Error();
      return { revisions, nextCursor: row.nextCursor === null ? null : String(row.nextCursor) };
    },
    signal,
  );
}
export function publishOwnedConfiguration(
  request: CatalogRequest,
  revision: number,
  expected: ConfigurationPublication,
  signal: AbortSignal,
) {
  return execute(
    request,
    'publish',
    { revision, expectedRevision: expected.revision, expectedGeneration: expected.generation },
    (value) => {
      const row = object(value);
      if (
        Object.keys(row).length !== 2 ||
        row.revision !== revision ||
        row.generation !== expected.generation + 1
      )
        throw new Error();
      return publication(row);
    },
    signal,
  );
}

export interface RegistrationProvider {
  readonly id: string;
  readonly kind: string;
  readonly origin: string;
  readonly credentialRef: string;
}
export interface RegistrationMapping {
  readonly alias: string;
  readonly transportProviderId: string;
  readonly providerId: string;
  readonly upstreamModelId: string;
  readonly providerSlug: string | null;
  readonly verified: true;
}
export interface RegistrationRegistry {
  readonly version: string;
  readonly providers: readonly RegistrationProvider[];
  readonly mappings: readonly RegistrationMapping[];
}
export interface RegistrationConfiguration {
  readonly schemaVersion: 1;
  readonly providers: readonly RegistrationProvider[];
  readonly routes: readonly {
    readonly id: string;
    readonly alias: string;
    readonly strategy: 'administrator-priority';
    readonly candidates: readonly Destination[];
    readonly research: {
      readonly enabled: false;
      readonly environment: 'research';
      readonly sharePrompt: boolean;
    };
  }[];
}
function keys(row: Record<string, unknown>, expected: readonly string[]) {
  if (Object.keys(row).length !== expected.length || expected.some((key) => !(key in row)))
    throw new Error();
}
function registry(value: unknown): RegistrationRegistry {
  const envelope = object(value);
  keys(envelope, ['registry']);
  const row = object(envelope.registry);
  const rowKeys = Object.keys(row);
  const hasJev = Object.hasOwn(row, 'jev');
  if (
    rowKeys.length !== (hasJev ? 4 : 3) ||
    !['version', 'providers', 'mappings'].every((key) => key in row)
  ) {
    throw new Error();
  }
  if (hasJev) {
    const jev = object(row.jev);
    if (typeof jev.origin !== 'string' || !Array.isArray(jev.credentialRefs)) {
      throw new Error();
    }
  }
  if (
    !Array.isArray(row.providers) ||
    row.providers.length > 128 ||
    !Array.isArray(row.mappings) ||
    row.mappings.length > 16384
  )
    throw new Error();
  const providers = row.providers.map((value) => {
    const provider = object(value);
    keys(provider, ['id', 'kind', 'origin', 'credentialRef']);
    const checked = providerDisplay(provider);
    if (
      !checked ||
      typeof provider.credentialRef !== 'string' ||
      provider.credentialRef.length < 1 ||
      provider.credentialRef.length > 1024 ||
      /[\s\p{Cc}]/u.test(provider.credentialRef)
    )
      throw new Error();
    return { ...checked, credentialRef: provider.credentialRef };
  });
  unique(providers.map((provider) => provider.id));
  const mappings = row.mappings.map((value) => {
    const item = object(value);
    keys(item, [
      'alias',
      'transportProviderId',
      'providerId',
      'upstreamModelId',
      'providerSlug',
      'verified',
    ]);
    if (item.verified !== true) throw new Error();
    const mapping = {
      alias: id(item.alias),
      transportProviderId: id(item.transportProviderId),
      providerId: id(item.providerId),
      upstreamModelId: id(item.upstreamModelId),
      providerSlug: item.providerSlug === null ? null : id(item.providerSlug),
      verified: true as const,
    };
    const provider = providers.find((provider) => provider.id === mapping.transportProviderId);
    if (
      !provider ||
      (provider.kind === 'openrouter'
        ? mapping.providerSlug === null ||
          !/^[A-Za-z0-9][A-Za-z0-9._/+:-]*$/u.test(mapping.providerSlug) ||
          !/^[A-Za-z0-9][A-Za-z0-9._/+:-]*$/u.test(mapping.upstreamModelId)
        : mapping.providerId !== provider.id || mapping.providerSlug !== null)
    )
      throw new Error();
    return mapping;
  });
  unique(
    mappings.map((mapping) =>
      JSON.stringify([
        mapping.alias,
        mapping.transportProviderId,
        mapping.providerId,
        mapping.upstreamModelId,
      ]),
    ),
  );
  const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  mappings.sort(
    (a, b) =>
      compare(a.alias, b.alias) ||
      compare(a.transportProviderId, b.transportProviderId) ||
      compare(a.providerId, b.providerId) ||
      compare(a.upstreamModelId, b.upstreamModelId),
  );
  return { version: id(row.version), providers, mappings };
}
export function readRegistrationRegistry(request: CatalogRequest, signal: AbortSignal) {
  return execute(request, 'read', { view: 'approved-registry' }, registry, signal);
}
export function createOwnedConfiguration(
  request: CatalogRequest,
  configuration: RegistrationConfiguration,
  signal: AbortSignal,
) {
  return execute(
    request,
    'create',
    { configuration },
    (value) => {
      const row = object(value);
      keys(row, ['revision']);
      return { revision: integer(row.revision, 1) };
    },
    signal,
  );
}

export function registrationDisplay(
  configuration: RegistrationConfiguration,
): ConfigurationDisplay {
  return display(configuration);
}
