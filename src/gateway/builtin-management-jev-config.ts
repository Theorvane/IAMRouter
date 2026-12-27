import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import type { PolicyVersion } from '../policy/evaluate-attachments.ts';
import { assertExecutableProviderDestination } from '../providers/destination-policy.ts';
import { isSafePublicHttpsOrigin } from '../providers/free-tier-openai-compat.ts';
import { createEncryptedProviderStore } from '../storage/encrypted-provider-storage.ts';

export const DEFAULT_JEV_TIMEOUT_MS = 3000;
export const MIN_JEV_TIMEOUT_MS = 500;
export const MAX_JEV_TIMEOUT_MS = 30_000;
export const JEV_ROUTING_CREDENTIAL_REF = 'jev-routing:default';
const MAX_JEV_TOKEN_BYTES = 4096;
const MAX_JEV_MODEL_LENGTH = 256;

export class JevOriginChangeRequiresTokenError extends Error {
  constructor() {
    super('Changing endpoint origin requires a new API token or clearToken');
    this.name = 'JevOriginChangeRequiresTokenError';
  }
}

export type JevConfigSource = 'database' | 'environment' | 'unconfigured';
export type JevConfigAuditOperation = 'read' | 'write' | 'delete' | 'test';
export type JevConfigAuditOutcome = 'allowed' | 'denied' | 'invalid' | 'unavailable' | 'error';

export interface JevConfigAuditContext {
  readonly actorId: string;
  readonly requestId: string;
  readonly policyVersions: readonly PolicyVersion[];
}

export interface StoredJevConfigRecord {
  readonly enabled: boolean;
  readonly endpointUrl: string;
  readonly origin: string;
  readonly model: string | null;
  readonly timeoutMs: number;
  readonly defaultSharePrompt: boolean;
  readonly tokenConfigured: boolean;
  readonly tokenUpdatedAt: number | null;
  readonly updatedAt: number;
}

export interface RedactedJevConfig {
  readonly enabled: boolean;
  readonly endpointUrl: string | null;
  readonly origin: string | null;
  readonly model: string | null;
  readonly timeoutMs: number;
  readonly defaultSharePrompt: boolean;
  readonly tokenConfigured: boolean;
  readonly tokenUpdatedAt: number | null;
  readonly updatedAt: number | null;
  readonly source: JevConfigSource;
  readonly writable?: boolean;
  readonly envFallbackAvailable?: boolean;
}

export interface JevConfigWriteInput {
  readonly enabled: boolean;
  readonly endpointUrl: string;
  readonly model: string | null;
  readonly timeoutMs: number;
  readonly defaultSharePrompt: boolean;
  readonly token?: string;
  readonly clearToken?: boolean;
}

export interface JevConfigTestInput {
  readonly endpointUrl?: string;
  readonly token?: string;
  readonly clearToken?: boolean;
  readonly model?: string | null;
  readonly timeoutMs?: number;
}

export interface ManagementJevConfigStorePort {
  readonly get: (context?: JevConfigAuditContext) => Promise<StoredJevConfigRecord | undefined>;
  readonly put: (
    context: JevConfigAuditContext,
    input: JevConfigWriteInput,
  ) => Promise<StoredJevConfigRecord>;
  readonly remove: (context: JevConfigAuditContext) => Promise<{ readonly deleted: boolean }>;
  readonly resolveToken: () => Promise<string | undefined>;
  readonly auditEvent?: (
    context: JevConfigAuditContext,
    operation: JevConfigAuditOperation,
    outcome: JevConfigAuditOutcome,
  ) => Promise<void>;
}

/**
 * Validates and normalizes an administrator-configured public HTTPS Jev endpoint URL or origin.
 * Rejects non-HTTPS, credentials, query/fragment, non-decisions paths, loopback/private/link-local
 * IPs, localhost/internal/single-label hostnames. Returns canonical `{ origin, endpointUrl }`.
 */
export function normalizeJevEndpointUrl(raw: unknown): {
  readonly origin: string;
  readonly endpointUrl: string;
} {
  if (typeof raw !== 'string') {
    throw new Error('Endpoint URL must be a string');
  }
  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > 2048 ||
    /[\s\p{Cc}\p{Cf}\u2028\u2029]/u.test(trimmed)
  ) {
    throw new Error('Invalid Jev endpoint URL');
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Invalid Jev endpoint URL');
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.search !== '' ||
    parsed.hash !== ''
  ) {
    throw new Error('Jev endpoint URL must be a credential-free HTTPS URL without query or hash');
  }
  if (
    parsed.pathname !== '/' &&
    parsed.pathname !== '/v1/decisions' &&
    parsed.pathname !== '/v1/decisions/'
  ) {
    throw new Error('Jev endpoint URL must be an origin or /v1/decisions path');
  }
  if (!isSafePublicHttpsOrigin(parsed.origin)) {
    throw new Error('Jev endpoint URL must target a public HTTPS host');
  }
  return {
    origin: parsed.origin,
    endpointUrl: `${parsed.origin}/v1/decisions`,
  };
}

/** New writes/execution use this gate; historical reads use syntax-only normalization. */
export function normalizeExecutableJevEndpointUrl(raw: unknown) {
  const normalized = normalizeJevEndpointUrl(raw);
  assertExecutableProviderDestination(undefined, normalized.origin);
  return normalized;
}

export function normalizeOptionalJevModel(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') {
    throw new Error('Model must be a string or null');
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.length > MAX_JEV_MODEL_LENGTH || /[\p{Cc}\p{Cf}\u2028\u2029]/u.test(trimmed)) {
    throw new Error('Invalid Jev model identifier');
  }
  return trimmed;
}

export function validateJevBearerToken(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new Error('Token must be a string');
  }
  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    trimmed.includes('\0') ||
    /[\s\p{Cc}]/u.test(trimmed) ||
    Buffer.byteLength(trimmed, 'utf8') > MAX_JEV_TOKEN_BYTES
  ) {
    throw new Error('Invalid Jev API token');
  }
  return trimmed;
}

const rawWriteSchema = z.strictObject({
  enabled: z.boolean(),
  endpointUrl: z.string().optional(),
  origin: z.string().optional(),
  token: z.string().optional(),
  clearToken: z.boolean().optional(),
  model: z.string().nullable().optional(),
  timeoutMs: z.number().int().min(MIN_JEV_TIMEOUT_MS).max(MAX_JEV_TIMEOUT_MS).optional(),
  defaultSharePrompt: z.boolean().optional(),
});

const rawTestSchema = z.strictObject({
  endpointUrl: z.string().optional(),
  origin: z.string().optional(),
  token: z.string().optional(),
  clearToken: z.boolean().optional(),
  model: z.string().nullable().optional(),
  timeoutMs: z.number().int().min(MIN_JEV_TIMEOUT_MS).max(MAX_JEV_TIMEOUT_MS).optional(),
});

export function parseJevConfigWriteInput(
  raw: unknown,
):
  | { readonly ok: true; readonly data: JevConfigWriteInput }
  | { readonly ok: false; readonly message: string } {
  const parsed = rawWriteSchema.safeParse(raw);
  if (!parsed.success) {
    return { ok: false, message: 'Invalid Jev configuration payload' };
  }
  const input = parsed.data;
  const endpointRaw = input.endpointUrl ?? input.origin;
  if (!endpointRaw) {
    return { ok: false, message: 'Endpoint URL is required' };
  }
  let normalizedEndpoint: { readonly origin: string; readonly endpointUrl: string };
  try {
    normalizedEndpoint = normalizeExecutableJevEndpointUrl(endpointRaw);
    if (input.endpointUrl !== undefined && input.origin !== undefined) {
      const originCheck = normalizeExecutableJevEndpointUrl(input.origin);
      if (originCheck.origin !== normalizedEndpoint.origin) {
        return { ok: false, message: 'endpointUrl and origin must match' };
      }
    }
  } catch {
    return { ok: false, message: 'Endpoint URL must be a public HTTPS host or /v1/decisions URL' };
  }

  let model: string | null;
  try {
    model = normalizeOptionalJevModel(input.model);
  } catch {
    return { ok: false, message: 'Invalid model identifier' };
  }

  const rawTokenTrimmed = typeof input.token === 'string' ? input.token.trim() : '';
  const clearToken = input.clearToken === true;
  if (clearToken && rawTokenTrimmed.length > 0) {
    return { ok: false, message: 'Cannot provide token and clearToken simultaneously' };
  }

  let token: string | undefined;
  if (rawTokenTrimmed.length > 0) {
    try {
      token = validateJevBearerToken(rawTokenTrimmed);
    } catch {
      return { ok: false, message: 'Invalid API token format' };
    }
  }

  return {
    ok: true,
    data: {
      enabled: input.enabled,
      endpointUrl: normalizedEndpoint.endpointUrl,
      model,
      timeoutMs: input.timeoutMs ?? DEFAULT_JEV_TIMEOUT_MS,
      defaultSharePrompt: input.defaultSharePrompt === true,
      ...(token !== undefined ? { token } : {}),
      ...(clearToken ? { clearToken: true } : {}),
    },
  };
}

export function parseJevConfigTestInput(
  raw: unknown,
):
  | { readonly ok: true; readonly data: JevConfigTestInput }
  | { readonly ok: false; readonly message: string } {
  const parsed = rawTestSchema.safeParse(raw ?? {});
  if (!parsed.success) {
    return { ok: false, message: 'Invalid Jev test connection payload' };
  }
  const input = parsed.data;
  let endpointUrl: string | undefined;
  const endpointRaw = input.endpointUrl ?? input.origin;
  if (endpointRaw !== undefined && endpointRaw.trim().length > 0) {
    try {
      const normalized = normalizeExecutableJevEndpointUrl(endpointRaw);
      if (
        input.endpointUrl !== undefined &&
        input.origin !== undefined &&
        input.origin.trim().length > 0
      ) {
        const originCheck = normalizeExecutableJevEndpointUrl(input.origin);
        if (originCheck.origin !== normalized.origin) {
          return { ok: false, message: 'endpointUrl and origin must match' };
        }
      }
      endpointUrl = normalized.endpointUrl;
    } catch {
      return {
        ok: false,
        message: 'Endpoint URL must be a public HTTPS host or /v1/decisions URL',
      };
    }
  }

  let model: string | null | undefined;
  if (input.model !== undefined) {
    try {
      model = normalizeOptionalJevModel(input.model);
    } catch {
      return { ok: false, message: 'Invalid model identifier' };
    }
  }

  const rawTokenTrimmed = typeof input.token === 'string' ? input.token.trim() : '';
  const clearToken = input.clearToken === true;
  if (clearToken && rawTokenTrimmed.length > 0) {
    return { ok: false, message: 'Cannot provide token and clearToken simultaneously' };
  }
  let token: string | undefined;
  if (rawTokenTrimmed.length > 0) {
    try {
      token = validateJevBearerToken(rawTokenTrimmed);
    } catch {
      return { ok: false, message: 'Invalid API token format' };
    }
  }

  return {
    ok: true,
    data: {
      ...(endpointUrl !== undefined ? { endpointUrl } : {}),
      ...(token !== undefined ? { token } : {}),
      ...(clearToken ? { clearToken: true } : {}),
      ...(model !== undefined ? { model } : {}),
      ...(input.timeoutMs !== undefined ? { timeoutMs: input.timeoutMs } : {}),
    },
  };
}

export function isValidJevConfigStorePort(value: unknown): value is ManagementJevConfigStorePort {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  return (
    typeof row.get === 'function' &&
    typeof row.put === 'function' &&
    typeof row.remove === 'function' &&
    typeof row.resolveToken === 'function' &&
    (row.auditEvent === undefined || typeof row.auditEvent === 'function')
  );
}

/**
 * In-memory AES-256-GCM encrypted Jev configuration store for tests and non-PG development.
 * Exercises the exact same envelope encryption (`createEncryptedProviderStore`) as PostgreSQL.
 */
export function createInMemoryJevConfigStore(options?: {
  readonly now?: () => number;
  readonly wrappingKey?: Uint8Array;
  readonly keyId?: string;
}): ManagementJevConfigStorePort & {
  readonly auditLog: readonly {
    readonly occurredAtMs: number;
    readonly requestId: string;
    readonly actorId: string;
    readonly operation: JevConfigAuditOperation;
    readonly outcome: JevConfigAuditOutcome;
    readonly tokenRotated: boolean;
    readonly tokenCleared: boolean;
  }[];
} {
  const now = options?.now ?? Date.now;
  const keyId = options?.keyId ?? 'mem-k1';
  const wrappingKey = options?.wrappingKey ? Buffer.from(options.wrappingKey) : randomBytes(32);
  const envelopes = new Map<string, unknown>();
  const encryptedStore = createEncryptedProviderStore(
    {
      async query(sql, params) {
        if (sql.startsWith('INSERT INTO provider_credential_envelopes')) {
          const ref = String(params[0]);
          const envelope = JSON.parse(String(params[1])) as unknown;
          envelopes.set(ref, envelope);
          return { rows: [] };
        }
        if (sql.startsWith('SELECT credential_ref, envelope FROM provider_credential_envelopes')) {
          const ref = String(params[0]);
          if (!envelopes.has(ref)) return { rows: [] };
          return { rows: [{ credential_ref: ref, envelope: envelopes.get(ref) }] };
        }
        return { rows: [] };
      },
    },
    async (requestedKeyId) => (requestedKeyId === keyId ? Uint8Array.from(wrappingKey) : undefined),
  );

  let record: StoredJevConfigRecord | undefined;
  const auditLog: {
    readonly occurredAtMs: number;
    readonly requestId: string;
    readonly actorId: string;
    readonly operation: JevConfigAuditOperation;
    readonly outcome: JevConfigAuditOutcome;
    readonly tokenRotated: boolean;
    readonly tokenCleared: boolean;
  }[] = [];

  return {
    auditLog,
    async auditEvent(context, operation, outcome) {
      auditLog.push({
        occurredAtMs: now(),
        requestId: context.requestId,
        actorId: context.actorId,
        operation,
        outcome,
        tokenRotated: false,
        tokenCleared: false,
      });
    },
    async get(context) {
      if (context) {
        auditLog.push({
          occurredAtMs: now(),
          requestId: context.requestId,
          actorId: context.actorId,
          operation: 'read',
          outcome: 'allowed',
          tokenRotated: false,
          tokenCleared: false,
        });
      }
      return record ? { ...record } : undefined;
    },
    async put(context, input) {
      const normalized = normalizeExecutableJevEndpointUrl(input.endpointUrl);
      const model = normalizeOptionalJevModel(input.model);
      const nowMs = now();
      let tokenConfigured = record?.tokenConfigured ?? false;
      let tokenUpdatedAt = record?.tokenUpdatedAt ?? null;
      let tokenRotated = false;
      let tokenCleared = false;
      const hasNewToken = input.token !== undefined && input.token.trim().length > 0;

      if (
        record?.tokenConfigured === true &&
        normalized.origin !== record.origin &&
        !hasNewToken &&
        input.clearToken !== true
      ) {
        auditLog.push({
          occurredAtMs: nowMs,
          requestId: context.requestId,
          actorId: context.actorId,
          operation: 'write',
          outcome: 'invalid',
          tokenRotated: false,
          tokenCleared: false,
        });
        throw new JevOriginChangeRequiresTokenError();
      }

      if (hasNewToken && input.token !== undefined) {
        const cleanToken = validateJevBearerToken(input.token);
        await encryptedStore.put(JEV_ROUTING_CREDENTIAL_REF, keyId, cleanToken);
        tokenConfigured = true;
        tokenUpdatedAt = nowMs;
        tokenRotated = true;
      } else if (input.clearToken === true) {
        envelopes.delete(JEV_ROUTING_CREDENTIAL_REF);
        tokenConfigured = false;
        tokenUpdatedAt = null;
        tokenCleared = true;
      }

      record = Object.freeze({
        enabled: input.enabled,
        endpointUrl: normalized.endpointUrl,
        origin: normalized.origin,
        model,
        timeoutMs: input.timeoutMs,
        defaultSharePrompt: input.defaultSharePrompt,
        tokenConfigured,
        tokenUpdatedAt,
        updatedAt: nowMs,
      });
      auditLog.push({
        occurredAtMs: nowMs,
        requestId: context.requestId,
        actorId: context.actorId,
        operation: 'write',
        outcome: 'allowed',
        tokenRotated,
        tokenCleared,
      });
      return { ...record };
    },
    async remove(context) {
      const deleted = record !== undefined;
      record = undefined;
      envelopes.delete(JEV_ROUTING_CREDENTIAL_REF);
      auditLog.push({
        occurredAtMs: now(),
        requestId: context.requestId,
        actorId: context.actorId,
        operation: 'delete',
        outcome: 'allowed',
        tokenRotated: false,
        tokenCleared: deleted,
      });
      return { deleted };
    },
    async resolveToken() {
      if (!record?.tokenConfigured) return undefined;
      return await encryptedStore.read(JEV_ROUTING_CREDENTIAL_REF);
    },
  };
}
