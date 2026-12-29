import { z } from 'zod';
import type { PolicyVersion } from '../policy/evaluate-attachments.ts';
import { isExecutableProviderDestination } from '../providers/destination-policy.ts';
import {
  CLOUDFLARE_ACCOUNT_ID_PATTERN,
  isSafePublicHttpsOrigin,
  isValidCloudflareCombinedCredential,
} from '../providers/free-tier-openai-compat.ts';
import {
  getProviderCatalogEntry,
  getStoredProviderCatalogEntry,
  PROVIDER_ACCOUNT_KINDS,
  PROVIDER_AUTH_MECHANISMS,
  PROVIDER_BILLING_TIERS,
  type ProviderAccountKind,
  type ProviderAuthMechanism,
  type ProviderBillingTier,
  QUOTA_RESET_POLICIES,
  QUOTA_UNITS,
  type QuotaResetPolicy,
  type QuotaUnit,
} from '../providers/provider-catalog.ts';

export type {
  ProviderAccountKind,
  ProviderAuthMechanism,
  ProviderBillingTier,
  QuotaResetPolicy,
  QuotaUnit,
};

/** Serializes provider-account lifecycle writes with self-service model and ranking writes. */
export const PROVIDER_ACCOUNT_ADMISSION_LOCK_SQL = 'SELECT pg_advisory_xact_lock(1284, 1)';

export interface RedactedProviderAccount {
  readonly accountId: string;
  readonly providerKind: ProviderAccountKind;
  readonly label: string;
  readonly origin: string;
  readonly enabled: boolean;
  readonly authMechanism?: ProviderAuthMechanism;
  readonly billingTier?: ProviderBillingTier;
  readonly quotaUnit?: QuotaUnit | null;
  readonly quotaLimit?: number | null;
  readonly quotaResetPolicy?: QuotaResetPolicy | null;
  readonly cooldownUntilMs?: number | null;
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
      readonly credential?: string | undefined;
      readonly accountIdentifier?: string | undefined;
      readonly keyless?: boolean | undefined;
      readonly authMechanism?: ProviderAuthMechanism | undefined;
      readonly billingTier?: ProviderBillingTier | undefined;
      readonly quotaUnit?: QuotaUnit | null | undefined;
      readonly quotaLimit?: number | null | undefined;
      readonly quotaResetPolicy?: QuotaResetPolicy | null | undefined;
    }
  | {
      readonly action: 'update';
      readonly accountId: string;
      readonly label: string;
      readonly enabled: boolean;
      readonly origin?: string | undefined;
      readonly billingTier?: ProviderBillingTier | undefined;
      readonly quotaUnit?: QuotaUnit | null | undefined;
      readonly quotaLimit?: number | null | undefined;
      readonly quotaResetPolicy?: QuotaResetPolicy | null | undefined;
    }
  | {
      readonly action: 'rotate-credential';
      readonly accountId: string;
      readonly credential?: string | undefined;
      readonly accountIdentifier?: string | undefined;
      readonly keyless?: boolean | undefined;
    }
  | {
      readonly action: 'set-enabled';
      readonly accountId: string;
      readonly enabled: boolean;
    }
  | {
      readonly action: 'set-cooldown';
      readonly accountId: string;
      readonly cooldownUntilMs: number | null;
    }
  | {
      readonly action: 'delete';
      readonly accountId: string;
    };

export type ProviderAccountWriteResult =
  | { readonly status: 'ok'; readonly account: RedactedProviderAccount }
  | { readonly status: 'conflict' | 'not_found' | 'invalid' };

/** Pluggable write-only credential custody port; absent by default until reviewed encryption/custody is wired. */
export interface BuiltinManagementProviderAccountsPort {
  readonly list: (
    context: ProviderAccountAuditContext,
  ) => Promise<readonly RedactedProviderAccount[]>;
  /** Compare saved bindings; reject retired activation, rotation and rebinding before custody. */
  readonly write: (
    context: ProviderAccountAuditContext,
    mutation: ProviderAccountWriteAction,
  ) => Promise<ProviderAccountWriteResult>;
  readonly auditDenied?: (
    context: ProviderAccountAuditContext,
    operation: 'list' | 'write',
  ) => Promise<void>;
}

const providerKindSchema = z.enum(PROVIDER_ACCOUNT_KINDS);
const authMechanismSchema = z.enum(PROVIDER_AUTH_MECHANISMS);
const billingTierSchema = z.enum(PROVIDER_BILLING_TIERS);
const quotaUnitSchema = z.enum(QUOTA_UNITS);
const quotaResetPolicySchema = z.enum(QUOTA_RESET_POLICIES);
const accountIdSchema = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u);
const accountIdentifierSchema = z.string().trim().regex(CLOUDFLARE_ACCOUNT_ID_PATTERN);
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
const positiveQuotaLimitSchema = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);

const createActionSchema = z
  .strictObject({
    action: z.literal('create'),
    accountId: accountIdSchema,
    providerKind: providerKindSchema,
    label: labelSchema,
    origin: httpsOriginSchema,
    enabled: z.boolean(),
    credential: writeOnlyCredentialSchema.optional(),
    accountIdentifier: accountIdentifierSchema.optional(),
    keyless: z.boolean().optional(),
    authMechanism: authMechanismSchema.optional(),
    billingTier: billingTierSchema.optional(),
    quotaUnit: quotaUnitSchema.nullable().optional(),
    quotaLimit: positiveQuotaLimitSchema.nullable().optional(),
    quotaResetPolicy: quotaResetPolicySchema.nullable().optional(),
  })
  .superRefine((data, ctx) => {
    const entry = getProviderCatalogEntry(data.providerKind);
    if (!entry || !isExecutableProviderDestination(data.providerKind, data.origin)) {
      ctx.addIssue({ code: 'custom', message: 'Unsupported providerKind' });
      return;
    }
    // Pin non-custom catalog providers to their canonical HTTPS origin; require public HTTPS origin for custom.
    if (entry.defaultOrigin) {
      if (data.origin !== entry.defaultOrigin) {
        ctx.addIssue({
          code: 'custom',
          message: 'Origin must match the canonical catalog origin for this provider',
        });
      }
    } else if (!isSafePublicHttpsOrigin(data.origin)) {
      ctx.addIssue({
        code: 'custom',
        message: 'Custom provider origin must be a public HTTPS host',
      });
    }

    if (data.keyless === true) {
      if (!entry.keylessAllowed) {
        ctx.addIssue({ code: 'custom', message: 'Provider does not support keyless mode' });
      }
    } else if (!data.credential) {
      ctx.addIssue({ code: 'custom', message: 'Credential is required' });
    }

    if (entry.requiresAccountId) {
      if (data.accountIdentifier) {
        const token = data.credential?.trim() ?? '';
        if (!token || /[\p{Cc}\s]/u.test(token)) {
          ctx.addIssue({ code: 'custom', message: 'Valid API token is required' });
        }
      } else if (!data.credential || !isValidCloudflareCombinedCredential(data.credential)) {
        ctx.addIssue({
          code: 'custom',
          message: 'Valid provider Account ID and API token are required',
        });
      }
    }
  });

const updateActionSchema = z.strictObject({
  action: z.literal('update'),
  accountId: accountIdSchema,
  label: labelSchema,
  enabled: z.boolean(),
  origin: httpsOriginSchema.optional(),
  billingTier: billingTierSchema.optional(),
  quotaUnit: quotaUnitSchema.nullable().optional(),
  quotaLimit: positiveQuotaLimitSchema.nullable().optional(),
  quotaResetPolicy: quotaResetPolicySchema.nullable().optional(),
});

const rotateActionSchema = z
  .strictObject({
    action: z.literal('rotate-credential'),
    accountId: accountIdSchema,
    credential: writeOnlyCredentialSchema.optional(),
    accountIdentifier: accountIdentifierSchema.optional(),
    keyless: z.boolean().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.keyless !== true && !data.credential) {
      ctx.addIssue({ code: 'custom', message: 'Credential is required' });
    }
  });

const writeActionSchema = z.discriminatedUnion('action', [
  createActionSchema,
  updateActionSchema,
  rotateActionSchema,
  z.strictObject({
    action: z.literal('set-enabled'),
    accountId: accountIdSchema,
    enabled: z.boolean(),
  }),
  z.strictObject({
    action: z.literal('set-cooldown'),
    accountId: accountIdSchema,
    cooldownUntilMs: timestampSchema.nullable(),
  }),
  z.strictObject({
    action: z.literal('delete'),
    accountId: accountIdSchema,
  }),
]);

const redactedOutputSchema = z.object({
  accountId: accountIdSchema,
  providerKind: providerKindSchema,
  label: labelSchema,
  origin: httpsOriginSchema,
  enabled: z.boolean(),
  authMechanism: authMechanismSchema.optional(),
  billingTier: billingTierSchema.optional(),
  quotaUnit: quotaUnitSchema.nullable().optional(),
  quotaLimit: positiveQuotaLimitSchema.nullable().optional(),
  quotaResetPolicy: quotaResetPolicySchema.nullable().optional(),
  cooldownUntilMs: timestampSchema.nullable().optional(),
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
  if (!parsed.success) return undefined;
  // An update can resubmit a saved origin; the writer compares its stored binding.
  if (
    parsed.data.action !== 'update' &&
    'origin' in parsed.data &&
    parsed.data.origin !== undefined &&
    !isExecutableProviderDestination(undefined, parsed.data.origin)
  )
    return undefined;
  return parsed.data;
}

/** Defense-in-depth projection: strips any extra fields so secrets or credentialRefs never escape. */
export function projectRedactedProviderAccount(value: unknown): RedactedProviderAccount {
  const parsed = redactedOutputSchema.parse(value);
  const catalog = getStoredProviderCatalogEntry(parsed.providerKind);
  const authMechanism = parsed.authMechanism ?? catalog?.authMechanism ?? 'api_key';
  const billingTier = parsed.billingTier ?? catalog?.billingTier ?? 'payg';
  const quotaUnit =
    parsed.quotaUnit !== undefined ? parsed.quotaUnit : (catalog?.defaultQuota?.unit ?? null);
  const quotaLimit =
    parsed.quotaLimit !== undefined ? parsed.quotaLimit : (catalog?.defaultQuota?.limit ?? null);
  const quotaResetPolicy =
    parsed.quotaResetPolicy !== undefined
      ? parsed.quotaResetPolicy
      : (catalog?.defaultQuota?.resetPolicy ?? null);
  const cooldownUntilMs = parsed.cooldownUntilMs ?? null;
  return {
    accountId: parsed.accountId,
    providerKind: parsed.providerKind,
    label: parsed.label,
    origin: parsed.origin,
    enabled: parsed.enabled,
    authMechanism,
    billingTier,
    quotaUnit,
    quotaLimit,
    quotaResetPolicy,
    cooldownUntilMs,
    credentialConfigured: parsed.credentialConfigured,
    credentialKeyVersion: parsed.credentialKeyVersion,
    credentialUpdatedAtMs: parsed.credentialUpdatedAtMs,
    updatedAtMs: parsed.updatedAtMs,
  };
}
