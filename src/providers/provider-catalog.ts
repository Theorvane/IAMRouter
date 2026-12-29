import {
  REVIEWED_FREE_MODEL_CATALOG,
  type ReviewedFreeModelEntry,
} from './reviewed-free-catalog.ts';

export type { ReviewedFreeModelEntry };
export { REVIEWED_FREE_MODEL_CATALOG };

export const PROVIDER_ACCOUNT_KINDS = [
  'openai',
  'anthropic',
  'google',
  'openrouter',
  'groq',
  'cerebras',
  'nvidia',
  'mistral',
  'cohere',
  'cloudflare',
  'huggingface',
  'ollama',
  'zhipu',
  'puter',
  'pollinations',
  'kilo',
  'ovh',
  'aihorde',
  'llm7',
  'routeway',
  'requesty',
  'navy',
  'xkiro',
  'sealion',
  'iteracompute',
  'onomeo',
  'siliconflow',
  'longcat',
  'modelscope',
  'unorouter',
  'orcarouter',
  'cheapllm',
  'llmkiwi',
  'powertokens',
  'bazaarlink',
  'aion',
  'typhoon',
  'zro',
  'electronhub',
  'opencode',
  'codex',
  'custom',
] as const;

export type ProviderAccountKind = (typeof PROVIDER_ACCOUNT_KINDS)[number];

/** A — major general API providers (2). */
export const GENERAL_API_PROVIDER_KINDS = ['openai', 'anthropic'] as const;

/** A+B — general API providers also eligible for verified free pairs (10). */
export const GENERAL_AND_FREE_PROVIDER_KINDS = [
  'google',
  'groq',
  'cerebras',
  'nvidia',
  'mistral',
  'cohere',
  'cloudflare',
  'huggingface',
  'ollama',
  'zhipu',
] as const;

/** B — FreeLLMAPI free offering only, gated by transport + verified exact pairs (21). */
export const FREE_CATALOG_ONLY_PROVIDER_KINDS = [
  'pollinations',
  'kilo',
  'ovh',
  'aihorde',
  'llm7',
  'routeway',
  'requesty',
  'navy',
  'xkiro',
  'sealion',
  'longcat',
  'modelscope',
  'unorouter',
  'orcarouter',
  'cheapllm',
  'llmkiwi',
  'powertokens',
  'bazaarlink',
  'typhoon',
  'zro',
  'electronhub',
] as const;

/** C — closed to registration and execution, including historical rows (8). */
export const CLOSED_PROVIDER_KINDS = [
  'puter',
  'iteracompute',
  'onomeo',
  'siliconflow',
  'aion',
  'opencode',
  'codex',
  'custom',
] as const;

const GENERAL_API_KINDS = new Set<string>(GENERAL_API_PROVIDER_KINDS);
const GENERAL_AND_FREE_KINDS = new Set<string>(GENERAL_AND_FREE_PROVIDER_KINDS);
const FREE_CATALOG_ONLY_KINDS = new Set<string>(FREE_CATALOG_ONLY_PROVIDER_KINDS);
const CLOSED_KINDS = new Set<string>(CLOSED_PROVIDER_KINDS);

function normalizedProviderKind(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim().toLowerCase() : undefined;
}

export function isClosedProviderKind(value: unknown): boolean {
  const kind = normalizedProviderKind(value);
  return kind !== undefined && CLOSED_KINDS.has(kind);
}

export function isFreeCatalogOnlyProviderKind(value: unknown): boolean {
  const kind = normalizedProviderKind(value);
  return kind !== undefined && FREE_CATALOG_ONLY_KINDS.has(kind);
}

export const REVIEWED_FREE_MODEL_PATH = /^(?:\/[A-Za-z0-9_-]+)+$/u;

function matchesReviewedFreeModelPair(
  pair: ReviewedFreeModelEntry,
  providerKind: string,
  catalogEntry: ProviderCatalogEntry,
  modality: string,
): boolean {
  return (
    pair.providerKind === providerKind &&
    pair.modality === modality &&
    pair.origin === catalogEntry.defaultOrigin &&
    REVIEWED_FREE_MODEL_PATH.test(pair.basePath) &&
    pair.catalogRevision.trim() !== '' &&
    pair.recordedAt.trim() !== ''
  );
}

export function isVerifiedFreeModelPair(
  providerKind: string,
  upstreamModelId: string,
  basePath: string,
  modality: string,
  entries: readonly ReviewedFreeModelEntry[] = REVIEWED_FREE_MODEL_CATALOG,
): boolean {
  const kind = normalizedProviderKind(providerKind);
  if (kind === undefined) return false;
  const catalogEntry = STORED_CATALOG_BY_KIND.get(kind);
  if (!catalogEntry) return false;
  return entries.some(
    (pair) =>
      matchesReviewedFreeModelPair(pair, kind, catalogEntry, modality) &&
      pair.upstreamModelId === upstreamModelId &&
      pair.basePath === basePath,
  );
}

export function verifiedFreeModelPath(
  providerKind: string,
  upstreamModelId: string,
  modality: string,
  entries: readonly ReviewedFreeModelEntry[] = REVIEWED_FREE_MODEL_CATALOG,
): string | undefined {
  const kind = normalizedProviderKind(providerKind);
  if (kind === undefined) return undefined;
  const catalogEntry = STORED_CATALOG_BY_KIND.get(kind);
  if (!catalogEntry) return undefined;
  return entries.find(
    (pair) =>
      matchesReviewedFreeModelPair(pair, kind, catalogEntry, modality) &&
      pair.upstreamModelId === upstreamModelId,
  )?.basePath;
}

export function verifiedFreeProviderBasePath(
  providerKind: string,
  entries: readonly ReviewedFreeModelEntry[] = REVIEWED_FREE_MODEL_CATALOG,
): string | undefined {
  const kind = normalizedProviderKind(providerKind);
  if (kind === undefined) return undefined;
  const catalogEntry = STORED_CATALOG_BY_KIND.get(kind);
  if (!catalogEntry) return undefined;
  return entries.find((pair) => matchesReviewedFreeModelPair(pair, kind, catalogEntry, 'chat'))
    ?.basePath;
}

export const PROVIDER_AUTH_MECHANISMS = [
  'api_key',
  'oauth_token',
  'oauth_device',
  'account_session',
  'account_id_token',
  'keyless_or_api_key',
] as const;

export type ProviderAuthMechanism = (typeof PROVIDER_AUTH_MECHANISMS)[number];

export const PROVIDER_BILLING_TIERS = ['free', 'account', 'payg', 'capped'] as const;

export type ProviderBillingTier = (typeof PROVIDER_BILLING_TIERS)[number];

export const QUOTA_UNITS = [
  'RPD',
  'TPD',
  'RPM',
  'TPM',
  'RPH',
  'REQ_5H',
  'TPM_MONTH',
  'NEURONS_DAY',
  'CREDITS',
] as const;

export type QuotaUnit = (typeof QUOTA_UNITS)[number];

export const QUOTA_RESET_POLICIES = [
  'midnight_utc',
  'midnight_pt',
  'rolling_24h',
  'rolling_5h',
  'rolling_1h',
  'rolling_1m',
  'weekly_utc',
  'monthly_utc',
] as const;

export type QuotaResetPolicy = (typeof QUOTA_RESET_POLICIES)[number];

export type ProviderProtocol =
  | 'openai'
  | 'anthropic'
  | 'google'
  | 'openai_compat'
  | 'cloudflare_compat'
  | 'puter_driver'
  | 'aihorde_queue';

export interface ProviderDefaultQuota {
  readonly unit: QuotaUnit;
  readonly limit: number;
  readonly rpm?: number;
  readonly resetPolicy: QuotaResetPolicy;
}

export interface ProviderCatalogEntry {
  readonly kind: ProviderAccountKind;
  readonly name: string;
  readonly category: 'standard' | 'free_tier' | 'account_plan' | 'custom';
  readonly billingTier: 'free' | 'account' | 'payg';
  readonly protocol: ProviderProtocol;
  readonly defaultOrigin: string;
  readonly apiBasePath: string;
  readonly signupUrl: string;
  readonly authMechanism: ProviderAuthMechanism;
  readonly keylessAllowed: boolean;
  readonly requiresAccountId?: boolean;
  readonly forceSingleToolCall?: boolean;
  readonly extraHeaders?: Readonly<Record<string, string>>;
  readonly defaultQuota: ProviderDefaultQuota | null;
  readonly colorSlot: number;
}

const STORED_PROVIDER_CATALOG_ENTRIES: readonly ProviderCatalogEntry[] = Object.freeze([
  {
    kind: 'openai',
    name: 'OpenAI',
    category: 'standard',
    billingTier: 'payg',
    protocol: 'openai',
    defaultOrigin: 'https://api.openai.com',
    apiBasePath: '/v1',
    signupUrl: 'https://platform.openai.com/api-keys',
    authMechanism: 'api_key',
    keylessAllowed: false,
    defaultQuota: null,
    colorSlot: 5,
  },
  {
    kind: 'anthropic',
    name: 'Anthropic',
    category: 'standard',
    billingTier: 'payg',
    protocol: 'anthropic',
    defaultOrigin: 'https://api.anthropic.com',
    apiBasePath: '/v1',
    signupUrl: 'https://console.anthropic.com/settings/keys',
    authMechanism: 'api_key',
    keylessAllowed: false,
    defaultQuota: null,
    colorSlot: 2,
  },
  {
    kind: 'google',
    name: 'Google AI Studio',
    category: 'free_tier',
    billingTier: 'free',
    protocol: 'google',
    defaultOrigin: 'https://generativelanguage.googleapis.com',
    apiBasePath: '/v1beta',
    signupUrl: 'https://aistudio.google.com/apikey',
    authMechanism: 'api_key',
    keylessAllowed: false,
    defaultQuota: { unit: 'RPD', limit: 1500, rpm: 15, resetPolicy: 'midnight_pt' },
    colorSlot: 1,
  },
  {
    kind: 'groq',
    name: 'Groq',
    category: 'free_tier',
    billingTier: 'free',
    protocol: 'openai_compat',
    defaultOrigin: 'https://api.groq.com',
    apiBasePath: '/openai/v1',
    signupUrl: 'https://console.groq.com/keys',
    authMechanism: 'api_key',
    keylessAllowed: false,
    defaultQuota: { unit: 'RPD', limit: 1000, rpm: 30, resetPolicy: 'rolling_24h' },
    colorSlot: 7,
  },
  {
    kind: 'cerebras',
    name: 'Cerebras',
    category: 'free_tier',
    billingTier: 'free',
    protocol: 'openai_compat',
    defaultOrigin: 'https://api.cerebras.ai',
    apiBasePath: '/v1',
    signupUrl: 'https://cloud.cerebras.ai',
    authMechanism: 'api_key',
    keylessAllowed: false,
    defaultQuota: { unit: 'TPD', limit: 1_000_000, rpm: 30, resetPolicy: 'rolling_24h' },
    colorSlot: 4,
  },
  {
    kind: 'nvidia',
    name: 'NVIDIA NIM',
    category: 'free_tier',
    billingTier: 'free',
    protocol: 'openai_compat',
    defaultOrigin: 'https://integrate.api.nvidia.com',
    apiBasePath: '/v1',
    signupUrl: 'https://build.nvidia.com/settings/api-keys',
    authMechanism: 'api_key',
    keylessAllowed: false,
    forceSingleToolCall: true,
    defaultQuota: { unit: 'RPM', limit: 40, rpm: 40, resetPolicy: 'rolling_1m' },
    colorSlot: 6,
  },
  {
    kind: 'mistral',
    name: 'Mistral',
    category: 'free_tier',
    billingTier: 'free',
    protocol: 'openai_compat',
    defaultOrigin: 'https://api.mistral.ai',
    apiBasePath: '/v1',
    signupUrl: 'https://console.mistral.ai/api-keys/',
    authMechanism: 'api_key',
    keylessAllowed: false,
    defaultQuota: { unit: 'TPD', limit: 500_000, rpm: 60, resetPolicy: 'rolling_24h' },
    colorSlot: 2,
  },
  {
    kind: 'cohere',
    name: 'Cohere',
    category: 'free_tier',
    billingTier: 'free',
    protocol: 'openai_compat',
    defaultOrigin: 'https://api.cohere.com',
    apiBasePath: '/compatibility/v1',
    signupUrl: 'https://dashboard.cohere.com/api-keys',
    authMechanism: 'api_key',
    keylessAllowed: false,
    defaultQuota: { unit: 'RPD', limit: 1000, rpm: 20, resetPolicy: 'monthly_utc' },
    colorSlot: 8,
  },
  {
    kind: 'cloudflare',
    name: 'Cloudflare Workers AI',
    category: 'free_tier',
    billingTier: 'free',
    protocol: 'cloudflare_compat',
    defaultOrigin: 'https://api.cloudflare.com',
    apiBasePath: '/client/v4/accounts/{accountId}/ai/v1',
    signupUrl: 'https://dash.cloudflare.com',
    authMechanism: 'account_id_token',
    keylessAllowed: false,
    requiresAccountId: true,
    defaultQuota: { unit: 'NEURONS_DAY', limit: 10_000, resetPolicy: 'midnight_utc' },
    colorSlot: 4,
  },
  {
    kind: 'huggingface',
    name: 'HuggingFace Router',
    category: 'free_tier',
    billingTier: 'free',
    protocol: 'openai_compat',
    defaultOrigin: 'https://router.huggingface.co',
    apiBasePath: '/v1',
    signupUrl: 'https://huggingface.co/settings/tokens',
    authMechanism: 'oauth_token',
    keylessAllowed: false,
    defaultQuota: { unit: 'RPD', limit: 300, resetPolicy: 'monthly_utc' },
    colorSlot: 4,
  },
  {
    kind: 'ollama',
    name: 'Ollama Cloud',
    category: 'free_tier',
    billingTier: 'account',
    protocol: 'openai_compat',
    defaultOrigin: 'https://ollama.com',
    apiBasePath: '/v1',
    signupUrl: 'https://ollama.com/settings/keys',
    authMechanism: 'account_session',
    keylessAllowed: false,
    defaultQuota: { unit: 'REQ_5H', limit: 100, resetPolicy: 'rolling_5h' },
    colorSlot: 5,
  },
  {
    kind: 'zhipu',
    name: 'Zhipu AI (Z.ai)',
    category: 'free_tier',
    billingTier: 'free',
    protocol: 'openai_compat',
    defaultOrigin: 'https://api.z.ai',
    apiBasePath: '/api/paas/v4',
    signupUrl: 'https://z.ai/manage-apikey/apikey-list',
    authMechanism: 'api_key',
    keylessAllowed: false,
    defaultQuota: { unit: 'RPD', limit: 200, resetPolicy: 'midnight_utc' },
    colorSlot: 7,
  },
  {
    kind: 'puter',
    name: 'Puter',
    category: 'account_plan',
    billingTier: 'account',
    protocol: 'puter_driver',
    defaultOrigin: 'https://api.puter.com',
    apiBasePath: '/drivers/call',
    signupUrl: 'https://puter.com/dashboard',
    authMechanism: 'account_session',
    keylessAllowed: false,
    defaultQuota: { unit: 'RPD', limit: 500, resetPolicy: 'monthly_utc' },
    colorSlot: 1,
  },
  {
    kind: 'pollinations',
    name: 'Pollinations',
    category: 'free_tier',
    billingTier: 'free',
    protocol: 'openai_compat',
    defaultOrigin: 'https://gen.pollinations.ai',
    apiBasePath: '/v1',
    signupUrl: 'https://enter.pollinations.ai',
    authMechanism: 'api_key',
    keylessAllowed: false,
    defaultQuota: { unit: 'RPD', limit: 240, resetPolicy: 'rolling_1h' },
    colorSlot: 6,
  },
  {
    kind: 'kilo',
    name: 'Kilo Gateway',
    category: 'free_tier',
    billingTier: 'free',
    protocol: 'openai_compat',
    defaultOrigin: 'https://api.kilo.ai',
    apiBasePath: '/api/gateway/v1',
    signupUrl: 'https://app.kilo.ai',
    authMechanism: 'keyless_or_api_key',
    keylessAllowed: true,
    defaultQuota: { unit: 'RPH', limit: 200, resetPolicy: 'rolling_1h' },
    colorSlot: 3,
  },
  {
    kind: 'ovh',
    name: 'OVH AI Endpoints',
    category: 'free_tier',
    billingTier: 'free',
    protocol: 'openai_compat',
    defaultOrigin: 'https://oai.endpoints.kepler.ai.cloud.ovh.net',
    apiBasePath: '/v1',
    signupUrl: 'https://endpoints.ai.cloud.ovh.net',
    authMechanism: 'keyless_or_api_key',
    keylessAllowed: true,
    defaultQuota: { unit: 'RPD', limit: 120, rpm: 2, resetPolicy: 'rolling_24h' },
    colorSlot: 7,
  },
  {
    kind: 'aihorde',
    name: 'AI Horde',
    category: 'free_tier',
    billingTier: 'free',
    protocol: 'aihorde_queue',
    defaultOrigin: 'https://aihorde.net',
    apiBasePath: '/api/v2',
    signupUrl: 'https://aihorde.net/register',
    authMechanism: 'keyless_or_api_key',
    keylessAllowed: true,
    defaultQuota: { unit: 'RPD', limit: 200, resetPolicy: 'rolling_24h' },
    colorSlot: 8,
  },
  {
    kind: 'llm7',
    name: 'LLM7',
    category: 'free_tier',
    billingTier: 'free',
    protocol: 'openai_compat',
    defaultOrigin: 'https://api.llm7.io',
    apiBasePath: '/v1',
    signupUrl: 'https://llm7.io',
    authMechanism: 'keyless_or_api_key',
    keylessAllowed: true,
    defaultQuota: { unit: 'RPH', limit: 100, resetPolicy: 'rolling_1h' },
    colorSlot: 6,
  },
  {
    kind: 'routeway',
    name: 'Routeway',
    category: 'free_tier',
    billingTier: 'free',
    protocol: 'openai_compat',
    defaultOrigin: 'https://api.routeway.ai',
    apiBasePath: '/v1',
    signupUrl: 'https://routeway.ai',
    authMechanism: 'api_key',
    keylessAllowed: false,
    extraHeaders: { 'User-Agent': 'Mozilla/5.0 IAMRouter/1.0' },
    defaultQuota: { unit: 'RPD', limit: 200, rpm: 20, resetPolicy: 'rolling_24h' },
    colorSlot: 1,
  },
  {
    kind: 'requesty',
    name: 'Requesty',
    category: 'free_tier',
    billingTier: 'free',
    protocol: 'openai_compat',
    defaultOrigin: 'https://router.requesty.ai',
    apiBasePath: '/v1',
    signupUrl: 'https://www.requesty.ai',
    authMechanism: 'api_key',
    keylessAllowed: false,
    defaultQuota: { unit: 'RPD', limit: 200, resetPolicy: 'rolling_24h' },
    colorSlot: 3,
  },
  {
    kind: 'navy',
    name: 'NavyAI',
    category: 'free_tier',
    billingTier: 'free',
    protocol: 'openai_compat',
    defaultOrigin: 'https://api.navy',
    apiBasePath: '/v1',
    signupUrl: 'https://api.navy',
    authMechanism: 'api_key',
    keylessAllowed: false,
    extraHeaders: { 'User-Agent': 'IAMRouter/1.0' },
    defaultQuota: { unit: 'TPD', limit: 150_000, rpm: 20, resetPolicy: 'rolling_24h' },
    colorSlot: 7,
  },
  {
    kind: 'xkiro',
    name: 'xKiro',
    category: 'free_tier',
    billingTier: 'free',
    protocol: 'openai_compat',
    defaultOrigin: 'https://api.xkiro.com',
    apiBasePath: '/v1',
    signupUrl: 'https://xkiro.com',
    authMechanism: 'api_key',
    keylessAllowed: false,
    defaultQuota: { unit: 'TPD', limit: 5_000_000, resetPolicy: 'rolling_24h' },
    colorSlot: 6,
  },
  {
    kind: 'sealion',
    name: 'SEA-LION',
    category: 'free_tier',
    billingTier: 'free',
    protocol: 'openai_compat',
    defaultOrigin: 'https://api.sea-lion.ai',
    apiBasePath: '/v1',
    signupUrl: 'https://sea-lion.ai',
    authMechanism: 'oauth_token',
    keylessAllowed: false,
    defaultQuota: { unit: 'RPD', limit: 600, rpm: 10, resetPolicy: 'rolling_24h' },
    colorSlot: 4,
  },
  {
    kind: 'iteracompute',
    name: 'IteraCompute',
    category: 'free_tier',
    billingTier: 'free',
    protocol: 'openai_compat',
    defaultOrigin: 'https://api.iteracompute.com',
    apiBasePath: '/v1',
    signupUrl: 'https://iteracompute.com/free/',
    authMechanism: 'api_key',
    keylessAllowed: false,
    defaultQuota: { unit: 'TPM_MONTH', limit: 30_000_000, resetPolicy: 'monthly_utc' },
    colorSlot: 1,
  },
  {
    kind: 'onomeo',
    name: 'onomeo',
    category: 'free_tier',
    billingTier: 'free',
    protocol: 'openai_compat',
    defaultOrigin: 'https://api.onomeo.com',
    apiBasePath: '/v1',
    signupUrl: 'https://onomeo.com/dashboard',
    authMechanism: 'api_key',
    keylessAllowed: false,
    defaultQuota: { unit: 'REQ_5H', limit: 30, resetPolicy: 'rolling_5h' },
    colorSlot: 2,
  },
  {
    kind: 'siliconflow',
    name: 'SiliconFlow',
    category: 'free_tier',
    billingTier: 'free',
    protocol: 'openai_compat',
    defaultOrigin: 'https://api.siliconflow.com',
    apiBasePath: '/v1',
    signupUrl: 'https://siliconflow.com',
    authMechanism: 'api_key',
    keylessAllowed: false,
    defaultQuota: { unit: 'RPD', limit: 1000, resetPolicy: 'rolling_24h' },
    colorSlot: 7,
  },
  {
    kind: 'longcat',
    name: 'LongCat',
    category: 'free_tier',
    billingTier: 'free',
    protocol: 'openai_compat',
    defaultOrigin: 'https://api.longcat.chat',
    apiBasePath: '/openai/v1',
    signupUrl: 'https://longcat.chat/platform',
    authMechanism: 'api_key',
    keylessAllowed: false,
    defaultQuota: { unit: 'TPD', limit: 500_000, resetPolicy: 'midnight_utc' },
    colorSlot: 3,
  },
  {
    kind: 'modelscope',
    name: 'ModelScope',
    category: 'free_tier',
    billingTier: 'free',
    protocol: 'openai_compat',
    defaultOrigin: 'https://api-inference.modelscope.cn',
    apiBasePath: '/v1',
    signupUrl: 'https://modelscope.cn/my/myaccesstoken',
    authMechanism: 'oauth_token',
    keylessAllowed: false,
    defaultQuota: { unit: 'RPD', limit: 2000, resetPolicy: 'midnight_utc' },
    colorSlot: 8,
  },
  {
    kind: 'unorouter',
    name: 'UnoRouter',
    category: 'free_tier',
    billingTier: 'free',
    protocol: 'openai_compat',
    defaultOrigin: 'https://api.unorouter.com',
    apiBasePath: '/v1',
    signupUrl: 'https://unorouter.com',
    authMechanism: 'api_key',
    keylessAllowed: false,
    defaultQuota: { unit: 'RPD', limit: 100, rpm: 1, resetPolicy: 'rolling_24h' },
    colorSlot: 4,
  },
  {
    kind: 'orcarouter',
    name: 'OrcaRouter',
    category: 'free_tier',
    billingTier: 'free',
    protocol: 'openai_compat',
    defaultOrigin: 'https://api.orcarouter.ai',
    apiBasePath: '/v1',
    signupUrl: 'https://www.orcarouter.ai',
    authMechanism: 'api_key',
    keylessAllowed: false,
    defaultQuota: { unit: 'RPD', limit: 200, resetPolicy: 'rolling_24h' },
    colorSlot: 7,
  },
  {
    kind: 'cheapllm',
    name: 'cheapllm.shop',
    category: 'free_tier',
    billingTier: 'free',
    protocol: 'openai_compat',
    defaultOrigin: 'https://cheapllm.shop',
    apiBasePath: '/v1',
    signupUrl: 'https://cheapllm.shop/signup',
    authMechanism: 'api_key',
    keylessAllowed: false,
    defaultQuota: { unit: 'TPD', limit: 144_000, resetPolicy: 'rolling_1h' },
    colorSlot: 6,
  },
  {
    kind: 'llmkiwi',
    name: 'LLM.kiwi',
    category: 'free_tier',
    billingTier: 'free',
    protocol: 'openai_compat',
    defaultOrigin: 'https://api.llm.kiwi',
    apiBasePath: '/v1',
    signupUrl: 'https://llm.kiwi/dashboard',
    authMechanism: 'api_key',
    keylessAllowed: false,
    defaultQuota: { unit: 'RPD', limit: 500, rpm: 20, resetPolicy: 'rolling_24h' },
    colorSlot: 3,
  },
  {
    kind: 'powertokens',
    name: 'PowerTokens',
    category: 'free_tier',
    billingTier: 'free',
    protocol: 'openai_compat',
    defaultOrigin: 'https://api.powertokens.ai',
    apiBasePath: '/v1',
    signupUrl: 'https://www.powertokens.ai',
    authMechanism: 'api_key',
    keylessAllowed: false,
    defaultQuota: { unit: 'RPD', limit: 200, resetPolicy: 'rolling_24h' },
    colorSlot: 2,
  },
  {
    kind: 'bazaarlink',
    name: 'BazaarLink',
    category: 'free_tier',
    billingTier: 'free',
    protocol: 'openai_compat',
    defaultOrigin: 'https://bazaarlink.ai',
    apiBasePath: '/api/v1',
    signupUrl: 'https://bazaarlink.ai',
    authMechanism: 'api_key',
    keylessAllowed: false,
    defaultQuota: { unit: 'RPD', limit: 200, resetPolicy: 'rolling_24h' },
    colorSlot: 1,
  },
  {
    kind: 'aion',
    name: 'Aion Labs',
    category: 'free_tier',
    billingTier: 'free',
    protocol: 'openai_compat',
    defaultOrigin: 'https://api.aionlabs.ai',
    apiBasePath: '/v1',
    signupUrl: 'https://www.aionlabs.ai',
    authMechanism: 'api_key',
    keylessAllowed: false,
    defaultQuota: { unit: 'RPD', limit: 200, resetPolicy: 'rolling_24h' },
    colorSlot: 4,
  },
  {
    kind: 'typhoon',
    name: 'Typhoon',
    category: 'free_tier',
    billingTier: 'free',
    protocol: 'openai_compat',
    defaultOrigin: 'https://api.opentyphoon.ai',
    apiBasePath: '/v1',
    signupUrl: 'https://playground.opentyphoon.ai',
    authMechanism: 'api_key',
    keylessAllowed: false,
    defaultQuota: { unit: 'RPD', limit: 200, resetPolicy: 'rolling_24h' },
    colorSlot: 7,
  },
  {
    kind: 'zro',
    name: 'Zro (MoonMath.ai)',
    category: 'free_tier',
    billingTier: 'free',
    protocol: 'openai_compat',
    defaultOrigin: 'https://zro.moonmath.ai',
    apiBasePath: '/v1',
    signupUrl: 'https://zro.moonmath.ai/api-keys',
    authMechanism: 'api_key',
    keylessAllowed: false,
    defaultQuota: { unit: 'RPD', limit: 200, resetPolicy: 'midnight_utc' },
    colorSlot: 6,
  },
  {
    kind: 'electronhub',
    name: 'ElectronHub',
    category: 'free_tier',
    billingTier: 'free',
    protocol: 'openai_compat',
    defaultOrigin: 'https://api.electronhub.ai',
    apiBasePath: '/v1',
    signupUrl: 'https://app.electronhub.ai',
    authMechanism: 'api_key',
    keylessAllowed: false,
    defaultQuota: { unit: 'RPD', limit: 200, resetPolicy: 'weekly_utc' },
    colorSlot: 8,
  },
  {
    kind: 'opencode',
    name: 'OpenCode Zen',
    category: 'account_plan',
    billingTier: 'account',
    protocol: 'openai_compat',
    defaultOrigin: 'https://opencode.ai',
    apiBasePath: '/zen/v1',
    signupUrl: 'https://opencode.ai/auth',
    authMechanism: 'oauth_device',
    keylessAllowed: false,
    defaultQuota: { unit: 'RPD', limit: 200, resetPolicy: 'rolling_24h' },
    colorSlot: 1,
  },
  {
    kind: 'codex',
    name: 'Codex Account',
    category: 'account_plan',
    billingTier: 'account',
    protocol: 'openai_compat',
    defaultOrigin: 'https://chatgpt.com',
    apiBasePath: '/backend-api',
    signupUrl: 'https://chatgpt.com',
    authMechanism: 'oauth_device',
    keylessAllowed: false,
    defaultQuota: { unit: 'REQ_5H', limit: 100, resetPolicy: 'rolling_5h' },
    colorSlot: 3,
  },
  {
    kind: 'custom',
    name: 'Custom (OpenAI-compatible)',
    category: 'custom',
    billingTier: 'payg',
    protocol: 'openai_compat',
    defaultOrigin: '',
    apiBasePath: '/v1',
    signupUrl: '',
    authMechanism: 'keyless_or_api_key',
    keylessAllowed: true,
    defaultQuota: null,
    colorSlot: 5,
  },
]);

/** Historical stored metadata; never included in new-account choices or execution admission. */
export type StoredProviderDefaults = ProviderCatalogEntry;
const RETIRED_PROVIDER_DEFAULTS: ProviderCatalogEntry = {
  kind: 'openrouter',
  name: 'OpenRouter',
  category: 'standard',
  billingTier: 'free',
  protocol: 'openai_compat',
  defaultOrigin: 'https://openrouter.ai',
  apiBasePath: '/api/v1',
  signupUrl: 'https://openrouter.ai',
  authMechanism: 'api_key',
  keylessAllowed: false,
  defaultQuota: { unit: 'RPD', limit: 50, rpm: 20, resetPolicy: 'midnight_utc' },
  colorSlot: 3,
};

const STORED_CATALOG_BY_KIND = new Map<string, ProviderCatalogEntry>([
  ...STORED_PROVIDER_CATALOG_ENTRIES.map((entry) => [entry.kind, entry] as const),
  ['openrouter', RETIRED_PROVIDER_DEFAULTS],
]);

function hasVerifiedSupportedFreePairs(kind: string): boolean {
  const entry = STORED_CATALOG_BY_KIND.get(kind);
  if (!entry) return false;
  if (!['openai', 'openai_compat', 'google', 'cloudflare_compat'].includes(entry.protocol)) {
    return false;
  }
  return REVIEWED_FREE_MODEL_CATALOG.some((pair) =>
    matchesReviewedFreeModelPair(pair, kind, entry, 'chat'),
  );
}

export function isSelectableProviderKind(value: unknown): value is ProviderAccountKind {
  const kind = normalizedProviderKind(value);
  if (kind === undefined) return false;
  if (GENERAL_API_KINDS.has(kind) || GENERAL_AND_FREE_KINDS.has(kind)) return true;
  return FREE_CATALOG_ONLY_KINDS.has(kind) && hasVerifiedSupportedFreePairs(kind);
}

export const PROVIDER_CATALOG: readonly ProviderCatalogEntry[] = Object.freeze(
  STORED_PROVIDER_CATALOG_ENTRIES.filter((entry) => isSelectableProviderKind(entry.kind)),
);

const CATALOG_BY_KIND = new Map<string, ProviderCatalogEntry>(
  PROVIDER_CATALOG.map((entry) => [entry.kind, entry]),
);

export function getStoredProviderCatalogEntry(kind: string): ProviderCatalogEntry | undefined {
  const normalized = normalizedProviderKind(kind);
  return normalized === undefined ? undefined : STORED_CATALOG_BY_KIND.get(normalized);
}

export function isProviderAccountKind(value: unknown): value is ProviderAccountKind {
  return typeof value === 'string' && (PROVIDER_ACCOUNT_KINDS as readonly string[]).includes(value);
}

export function getProviderCatalogEntry(kind: string): ProviderCatalogEntry | undefined {
  return CATALOG_BY_KIND.get(kind.trim().toLowerCase());
}

export function listProviderCatalog(options?: {
  readonly category?: ProviderCatalogEntry['category'];
  readonly freeOnly?: boolean;
}): readonly ProviderCatalogEntry[] {
  if (!options) return PROVIDER_CATALOG;
  return PROVIDER_CATALOG.filter((entry) => {
    if (options.category && entry.category !== options.category) return false;
    if (options.freeOnly && entry.billingTier !== 'free' && entry.billingTier !== 'account') {
      return false;
    }
    return true;
  });
}

export function resolveProviderDefaultOrigin(kind: ProviderAccountKind): string {
  return CATALOG_BY_KIND.get(kind)?.defaultOrigin ?? '';
}

function getPacificOffsetMs(nowMs: number): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Los_Angeles',
    timeZoneName: 'shortOffset',
  }).formatToParts(new Date(nowMs));
  const tzName = parts.find((part) => part.type === 'timeZoneName')?.value ?? 'GMT-8';
  const match = /^GMT([+-])(\d{1,2})(?::?(\d{2}))?$/u.exec(tzName);
  if (!match) return -8 * 3_600_000;
  const sign = match[1] === '-' ? -1 : 1;
  const hours = Number(match[2] ?? '8');
  const minutes = Number(match[3] ?? '0');
  return sign * (hours * 3_600_000 + minutes * 60_000);
}

function pacificMidnightUtcMs(nowMs: number, dayDelta: number): number {
  const offset = getPacificOffsetMs(nowMs);
  const shifted = new Date(nowMs + offset);
  const y = shifted.getUTCFullYear();
  const m = shifted.getUTCMonth();
  const d = shifted.getUTCDate() + dayDelta;
  const approxUtc = Date.UTC(y, m, d, 0, 0, 0) - offset;
  const refinedOffset = getPacificOffsetMs(approxUtc);
  return Date.UTC(y, m, d, 0, 0, 0) - refinedOffset;
}

export function computeQuotaWindowStartMs(resetPolicy: QuotaResetPolicy, nowMs: number): number {
  const date = new Date(nowMs);
  switch (resetPolicy) {
    case 'midnight_utc':
      return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate(), 0, 0, 0);
    case 'midnight_pt':
      return pacificMidnightUtcMs(nowMs, 0);
    case 'rolling_24h':
      return Math.max(0, nowMs - 86_400_000);
    case 'rolling_5h':
      return Math.max(0, nowMs - 5 * 3_600_000);
    case 'rolling_1h':
      return Math.max(0, nowMs - 3_600_000);
    case 'rolling_1m':
      return Math.max(0, nowMs - 60_000);
    case 'weekly_utc': {
      const dayOfWeek = date.getUTCDay();
      const daysSinceMonday = (dayOfWeek + 6) % 7;
      return Date.UTC(
        date.getUTCFullYear(),
        date.getUTCMonth(),
        date.getUTCDate() - daysSinceMonday,
        0,
        0,
        0,
      );
    }
    case 'monthly_utc':
      return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1, 0, 0, 0);
  }
}

export function computeNextResetMs(resetPolicy: QuotaResetPolicy, nowMs: number): number {
  const date = new Date(nowMs);
  switch (resetPolicy) {
    case 'midnight_utc':
      return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + 1, 0, 0, 0);
    case 'midnight_pt':
      return pacificMidnightUtcMs(nowMs, 1);
    case 'rolling_24h':
      return nowMs + 86_400_000;
    case 'rolling_5h':
      return nowMs + 5 * 3_600_000;
    case 'rolling_1h':
      return nowMs + 3_600_000;
    case 'rolling_1m':
      return nowMs + 60_000;
    case 'weekly_utc': {
      const dayOfWeek = date.getUTCDay();
      const daysUntilNextMonday = 7 - ((dayOfWeek + 6) % 7);
      return Date.UTC(
        date.getUTCFullYear(),
        date.getUTCMonth(),
        date.getUTCDate() + daysUntilNextMonday,
        0,
        0,
        0,
      );
    }
    case 'monthly_utc':
      return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1, 0, 0, 0);
  }
}

export function isTokenQuotaUnit(unit: QuotaUnit): boolean {
  return unit === 'TPD' || unit === 'TPM' || unit === 'TPM_MONTH';
}

export function evaluateQuotaStatus(input: {
  readonly used: number;
  readonly limit: number;
  readonly cooldownUntilMs: number | null;
  readonly nowMs: number;
}): {
  readonly remaining: number;
  readonly remainingPct: number;
  readonly status: 'ok' | 'warn' | 'out';
} {
  const safeLimit = Math.max(1, Math.floor(input.limit));
  const safeUsed = Math.max(0, Math.floor(input.used));
  const remaining = Math.max(0, safeLimit - safeUsed);
  const remainingPct = Math.min(100, Math.max(0, Math.round((remaining / safeLimit) * 100)));
  const inCooldown =
    input.cooldownUntilMs !== null &&
    Number.isFinite(input.cooldownUntilMs) &&
    input.cooldownUntilMs > input.nowMs;
  const status: 'ok' | 'warn' | 'out' =
    inCooldown || remaining === 0 ? 'out' : remainingPct <= 25 ? 'warn' : 'ok';
  return { remaining, remainingPct, status };
}
