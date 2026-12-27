import {
  attestOwnedConfiguration,
  OWNED_PROVIDER_ORIGINS,
  type OwnedConfiguration,
  parseOwnedConfiguration,
  validConfigurationId,
} from '../configuration/owned-configuration.ts';
import { validateNamedRoutingModelIds } from '../configuration/routing-model-id-collisions.ts';
import { evaluate, type Statement } from '../policy/evaluate.ts';
import { isExecutableProviderDestination } from '../providers/destination-policy.ts';
import type { HealthDestination, HealthEvidence } from '../routing/automatic-health.ts';
import type { PublishedModel } from './chat-handler.ts';
import {
  clock,
  digest,
  healthy,
  OwnedRuntimeUnavailable,
  ownedHealthDestination,
  parseRuntimeApproval,
  type RuntimeApproval,
  type RuntimeEntry,
} from './owned-runtime-approval.ts';
import type { ModelCatalogSqlClient } from './postgres-model-catalog.ts';
export interface OwnedCatalogPrincipal {
  readonly id: string;
  readonly active: boolean;
  readonly statements: readonly Statement[];
}
export interface RuntimeModelCatalog {
  readonly listPublishedModels: (
    principal?: OwnedCatalogPrincipal,
  ) => Promise<readonly PublishedModel[]>;
  readonly findPublishedModel: (
    alias: string,
    principal: OwnedCatalogPrincipal,
  ) => Promise<PublishedModel | undefined>;
}
export interface OwnedModelCatalogPorts {
  readonly connection: ModelCatalogSqlClient;
  readonly now: () => number;
  readonly loadRuntimeApproval: (principalId: string) => Promise<unknown>;
  readonly readHealth: (destination: HealthDestination) => HealthEvidence | Promise<HealthEvidence>;
  readonly legacyCatalog?: {
    readonly listPublishedModels: () => Promise<readonly PublishedModel[]>;
  };
}
type Candidate = OwnedConfiguration['routes'][number]['candidates'][number];
type Provider = OwnedConfiguration['providers'][number];
export interface Destination {
  readonly candidate: Candidate;
  readonly provider: Provider;
  readonly entry: RuntimeEntry;
  readonly health: HealthDestination;
}
export interface Snapshot {
  readonly configuration: OwnedConfiguration;
  readonly revision: number;
  readonly generation: number;
  readonly created: number;
  readonly approval: RuntimeApproval;
  readonly fingerprint: string;
  readonly version: string;
}

/** A named ID reuses one exact approved source slot, including its account and liability bounds. */
function sourceEntry(
  approval: RuntimeApproval,
  route: OwnedConfiguration['routes'][number],
  candidate: Candidate,
): RuntimeEntry | undefined {
  const entries = approval.entries.filter(
    (entry) =>
      entry.alias === (route.sourceAlias ?? route.alias) &&
      (route.sourceAlias !== undefined || entry.candidateId === candidate.id) &&
      entry.transportProviderId === candidate.transportProviderId &&
      entry.providerId === candidate.providerId &&
      entry.upstreamModelId === candidate.upstreamModelId &&
      entry.providerSlug === candidate.providerSlug,
  );
  return entries.length === 1 ? entries[0] : undefined;
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new OwnedRuntimeUnavailable();
  return value as Record<string, unknown>;
}
function number(value: unknown): number {
  const n = typeof value === 'string' && /^(0|[1-9][0-9]*)$/u.test(value) ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0)
    throw new OwnedRuntimeUnavailable();
  return n;
}
function permitted(principal: OwnedCatalogPrincipal, action: string, resource: string): boolean {
  return (
    evaluate({
      principalActive: principal.active,
      principalId: principal.id,
      statements: principal.statements,
      action,
      resource,
    }).effect === 'Allow'
  );
}

/** Read-only routing authority shared by inference and management; no secrets, admission or upstream calls. */
export function createPostgresOwnedModelCatalog(ports: OwnedModelCatalogPorts) {
  const { connection, now, loadRuntimeApproval, readHealth } = ports;
  async function snapshot(principal: OwnedCatalogPrincipal): Promise<Snapshot | undefined> {
    try {
      const { rows } = await connection.query(
        `SELECT p.revision_id::text,p.generation::text,r.schema_version,r.configuration,r.registry_version,r.created_at_ms::text
        FROM owned_configuration_publication p LEFT JOIN owned_configuration_revisions r ON r.revision_id=p.revision_id WHERE p.singleton=true`,
        [],
      );
      if (rows.length !== 1) throw new OwnedRuntimeUnavailable();
      const row = record(rows[0]);
      if (row.revision_id === null) return undefined;
      if (row.schema_version !== 1 || !validConfigurationId(row.registry_version))
        throw new OwnedRuntimeUnavailable();
      const configuration = parseOwnedConfiguration(row.configuration);
      await validateNamedRoutingModelIds(configuration, connection);
      if (ports.legacyCatalog) {
        const legacy = await ports.legacyCatalog.listPublishedModels();
        if (
          configuration.routes.some((route) => legacy.some((model) => model.alias === route.alias))
        )
          throw new OwnedRuntimeUnavailable();
      }
      const executionProviders = configuration.providers.filter((provider) =>
        isExecutableProviderDestination(provider.kind, provider.origin),
      );
      const executionIds = new Set(executionProviders.map((provider) => provider.id));
      const executionConfiguration = {
        ...configuration,
        providers: executionProviders,
        routes: configuration.routes
          .map((route) => ({
            ...route,
            candidates: route.candidates.filter((candidate) =>
              executionIds.has(candidate.transportProviderId),
            ),
          }))
          .filter((route) => route.candidates.length > 0),
      };
      const approval = parseRuntimeApproval(
        await loadRuntimeApproval(principal.id),
        clock(now),
        executionIds,
      );
      const registryVersion = attestOwnedConfiguration(executionConfiguration, approval.registry);
      const revision = number(row.revision_id),
        generation = number(row.generation),
        created = number(row.created_at_ms);
      if (revision < 1 || generation > Number.MAX_SAFE_INTEGER - 1)
        throw new OwnedRuntimeUnavailable();
      for (const route of configuration.routes)
        for (const candidate of route.candidates) {
          const provider = configuration.providers.find(
            (p) => p.id === candidate.transportProviderId,
          );
          if (!provider) throw new OwnedRuntimeUnavailable();
          if (!isExecutableProviderDestination(provider.kind, provider.origin)) continue;
          const entry = sourceEntry(approval, route, candidate);
          if (
            !entry ||
            provider.origin !== OWNED_PROVIDER_ORIGINS[provider.kind] ||
            entry.origin !== provider.origin ||
            entry.registryVersion !== registryVersion ||
            ['transportProviderId', 'providerId', 'upstreamModelId', 'providerSlug'].some(
              (field) => record(entry)[field] !== record(candidate)[field],
            )
          )
            throw new OwnedRuntimeUnavailable();
        }
      const fingerprint = digest({
        configuration,
        approval,
        revision,
        generation,
        created,
        registryVersion,
        recordedRegistryVersion: row.registry_version,
      });
      return {
        configuration,
        approval,
        revision,
        generation,
        created,
        fingerprint,
        version: `owned/v1/${revision}/${generation}/${fingerprint}`,
      };
    } catch {
      throw new OwnedRuntimeUnavailable();
    }
  }
  async function destinations(
    snapshot: Snapshot,
    route: OwnedConfiguration['routes'][number],
    principal: OwnedCatalogPrincipal,
  ): Promise<Destination[]> {
    if (
      ![route.alias, ...(route.sourceAlias ? [route.sourceAlias] : [])].every((alias) =>
        permitted(principal, 'llm:InvokeModel', `model:${alias}`),
      )
    )
      return [];
    const result: Destination[] = [];
    for (const candidate of route.candidates) {
      if (
        !permitted(principal, 'llm:UseProvider', `provider:${candidate.providerId}`) ||
        !permitted(principal, 'llm:UseProvider', `provider:${candidate.transportProviderId}`)
      )
        continue;
      const provider = snapshot.configuration.providers.find(
        (p) => p.id === candidate.transportProviderId,
      );
      if (!provider) throw new OwnedRuntimeUnavailable();
      if (!isExecutableProviderDestination(provider.kind, provider.origin)) continue;
      const entry = sourceEntry(snapshot.approval, route, candidate);
      if (!entry) throw new OwnedRuntimeUnavailable();
      const health = ownedHealthDestination(
        route.sourceAlias ?? route.alias,
        { ...candidate, id: entry.candidateId },
        provider.origin,
      );
      try {
        if (!healthy(await readHealth(health), health, snapshot.approval, clock(now))) continue;
      } catch {
        continue;
      }
      result.push({ candidate, provider, entry, health });
    }
    return result;
  }

  const listPublishedModels = async (
    input?: OwnedCatalogPrincipal,
  ): Promise<readonly PublishedModel[]> => {
    if (!input) throw new OwnedRuntimeUnavailable();
    const principal = structuredClone(input),
      current = await snapshot(principal);
    const models: PublishedModel[] = [
      ...((await ports.legacyCatalog?.listPublishedModels()) ?? []),
    ];
    if (!current) return models;
    for (const route of current.configuration.routes) {
      const allowed = await destinations(current, route, principal);
      if (allowed.length)
        models.push({
          alias: route.alias,
          created: Math.floor(current.created / 1000),
          enabled: true,
          routes: [
            {
              kind: 'managed' as const,
              candidates: allowed.map((d) => ({
                id: d.candidate.id,
                kind: 'managed' as const,
                providerId: d.candidate.providerId,
                upstreamModelId: d.candidate.upstreamModelId,
              })),
            },
          ],
        });
    }
    return models;
  };
  return {
    snapshot,
    destinations,
    listPublishedModels,
    async findPublishedModel(alias: string, principal: OwnedCatalogPrincipal) {
      return (await listPublishedModels(principal)).find((model) => model.alias === alias);
    },
  };
}
