import { z } from 'zod';
import type { PolicyVersion } from '../policy/evaluate-attachments.ts';

export type ProviderAccountKind = 'openai' | 'anthropic' | 'google' | 'openrouter';

export interface RedactedProviderAccount {
  readonly accountId: string;
  readonly providerKind: ProviderAccountKind;
  readonly label: string;
  readonly origin: string;
  readonly enabled: boolean;
  readonly credentialConfigured: boolean;
  readonly credentialKeyVersion: string | null;
  readonly credentialUpdatedAtMs: number | null;
  readonly updatedAtMs: number;
}

export interface ProviderAccountAuditContext {
  readonly actorId: string;
  readonly requestId: string;
  readonly policyVersions: readonly PolicyVersion[];
}

export type ProviderAccountWriteAction =
  | {
      readonly action: 'create';
      readonly accountId: string;
      readonly providerKind: ProviderAccountKind;
      readonly label: string;
      readonly origin: string;
      readonly enabled: boolean;
      readonly credential: string;
    }
  | {
      readonly action: 'update';
      readonly accountId: string;
      readonly label: string;
      readonly enabled: boolean;
    }
  | {
      readonly action: 'rotate-credential';
      readonly accountId: string;
      readonly credential: string;
    }
  | {
      readonly action: 'set-enabled';
      readonly accountId: string;
      readonly enabled: boolean;
    };

export type ProviderAccountWriteResult =
  | { readonly status: 'ok'; readonly account: RedactedProviderAccount }
  | { readonly status: 'conflict' | 'not_found' | 'invalid' };

/** Pluggable write-only credential custody port; absent by default until reviewed encryption/custody is wired. */
export interface BuiltinManagementProviderAccountsPort {
  readonly list: (
    context: ProviderAccountAuditContext,
  ) => Promise<readonly RedactedProviderAccount[]>;
  readonly write: (
    context: ProviderAccountAuditContext,
    mutation: ProviderAccountWriteAction,
  ) => Promise<ProviderAccountWriteResult>;
  readonly auditDenied?: (
    context: ProviderAccountAuditContext,
    operation: 'list' | 'write',
  ) => Promise<void>;
}

const providerKindSchema = z.enum(['openai', 'anthropic', 'google', 'openrouter']);
const accountIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u);
const labelSchema = z
  .string()
  .trim()
  .min(1)
  .max(128)
  .refine((value) => !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(value));
const httpsOriginSchema = z
  .string()
  .max(2048)
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && url.origin === value && !url.username && !url.password;
    } catch {
      return false;
    }
  });
const writeOnlyCredentialSchema = z
  .string()
  .min(1)
  .refine((value) => {
    if (value.includes('\0')) return false;
    const bytes = Buffer.byteLength(value, 'utf8');
    return bytes >= 1 && bytes <= 4096;
  });
const keyVersionSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u);
const timestampSchema = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);

const writeActionSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('create'),
    accountId: accountIdSchema,
    providerKind: providerKindSchema,
    label: labelSchema,
    origin: httpsOriginSchema,
    enabled: z.boolean(),
    credential: writeOnlyCredentialSchema,
  }),
  z.strictObject({
    action: z.literal('update'),
    accountId: accountIdSchema,
    label: labelSchema,
    enabled: z.boolean(),
  }),
  z.strictObject({
    action: z.literal('rotate-credential'),
    accountId: accountIdSchema,
    credential: writeOnlyCredentialSchema,
  }),
  z.strictObject({
    action: z.literal('set-enabled'),
    accountId: accountIdSchema,
    enabled: z.boolean(),
  }),
]);

const redactedOutputSchema = z.object({
  accountId: accountIdSchema,
  providerKind: providerKindSchema,
  label: labelSchema,
  origin: httpsOriginSchema,
  enabled: z.boolean(),
  credentialConfigured: z.boolean(),
  credentialKeyVersion: keyVersionSchema.nullable(),
  credentialUpdatedAtMs: timestampSchema.nullable(),
  updatedAtMs: timestampSchema,
});

export function isValidProviderAccountsPort(
  value: unknown,
): value is BuiltinManagementProviderAccountsPort {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const candidate = value as Record<string, unknown>;
  return (
    typeof candidate.list === 'function' &&
    typeof candidate.write === 'function' &&
    (candidate.auditDenied === undefined || typeof candidate.auditDenied === 'function')
  );
}

export function parseProviderAccountWriteAction(
  value: unknown,
): ProviderAccountWriteAction | undefined {
  const parsed = writeActionSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

/** Defense-in-depth projection: strips any extra fields so secrets or credentialRefs never escape. */
export function projectRedactedProviderAccount(value: unknown): RedactedProviderAccount {
  const parsed = redactedOutputSchema.parse(value);
  return {
    accountId: parsed.accountId,
    providerKind: parsed.providerKind,
    label: parsed.label,
    origin: parsed.origin,
    enabled: parsed.enabled,
    credentialConfigured: parsed.credentialConfigured,
    credentialKeyVersion: parsed.credentialKeyVersion,
    credentialUpdatedAtMs: parsed.credentialUpdatedAtMs,
    updatedAtMs: parsed.updatedAtMs,
  };
}
