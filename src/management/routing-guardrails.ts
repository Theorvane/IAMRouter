/**
 * Standalone browser-safe routing guardrails panel core.
 *
 * Intended for deferred classic `/management-guardrails.js` delivery, so this module has no
 * imports. Every dynamic value is written through `textContent`, `value` or static attributes;
 * no HTML parsing, inline styles or inline event handlers are used.
 */

export const ROUTING_GUARDRAILS_PATH = '/management/v1/routing/guardrails';
export const ROUTING_GUARDRAILS_SCOPE_KINDS = [
  'org',
  'principal',
  'key',
  'router',
  'provider_account',
] as const;
export type RoutingGuardrailsScopeKind = (typeof ROUTING_GUARDRAILS_SCOPE_KINDS)[number];
export const DEFAULT_ALERT_THRESHOLD_PERCENT = 80;
export const UNVERIFIED_PROVIDER_KINDS = [
  'nvidia',
  'ollama',
  'zhipu',
  'groq',
  'google',
  'mistral',
] as const;

export type RoutingGuardrailsLocale = 'en' | 'ko';

const copyEn = {
  title: 'Routing guardrails',
  subtitle:
    'Scoped guardrails for providers, models, regions, strict ZDR, session affinity, budgets and alerts. Reset windows use UTC calendar day and month boundaries.',
  loading: 'Loading routing guardrails...',
  empty: 'No routing guardrail scopes are configured. Create the first scope below.',
  readOnly: 'Read-only: your principal can view routing guardrails but cannot change them.',
  denied: 'Access denied. Your principal cannot manage routing guardrails.',
  invalid: 'The routing guardrails input is invalid. Correct the listed values.',
  serverInvalid: 'The server rejected the routing guardrails request as invalid.',
  conflict:
    'Conflict: the saved scope changed on the server. The edit was not retried or saved. Reload the latest scope before editing again.',
  unavailable: 'Routing guardrails are unavailable. Reload or try again.',
  invalidResponse:
    'The server returned an invalid routing guardrails response. Reload to try again.',
  unconfirmed:
    'The save could not be confirmed. The server may have applied it. Reload the latest routing guardrail scope before editing or retrying.',
  insertDuplicateScope:
    'A scope with this kind and ID is already loaded. Select the existing row or reload instead of inserting it again.',
  insertSecondOrg:
    'Only one organization scope is allowed. Select the loaded organization row or reload instead of inserting another organization.',
  saved: 'Saved. The form shows the confirmed server state.',
  saving: 'Saving...',
  actionSave: 'Save',
  actionReload: 'Reload',
  scopeSection: 'Scope',
  scopeKind: 'Scope kind',
  scopeId: 'Scope ID',
  version: 'Version',
  generation: 'Generation',
  newScope: 'New scope',
  existingScope: 'Existing scope (optimistic concurrency)',
  expectedInsert: 'Expected concurrency: none (insert).',
  expectedUpdate: 'Expected concurrency: exact saved version and generation.',
  scopeKindOrg: 'Organization (org)',
  scopeKindPrincipal: 'Principal (principal)',
  scopeKindKey: 'API key (key)',
  scopeKindRouter: 'Router (router)',
  scopeKindProviderAccount: 'Provider account (provider_account)',
  scopePicker: 'Configured scope',
  listsSection: 'Allow and deny lists',
  allowedProviders: 'Allowed providers',
  deniedProviders: 'Denied providers',
  allowedModels: 'Allowed models',
  deniedModels: 'Denied models',
  allowedRegions: 'Allowed regions',
  deniedRegions: 'Denied regions',
  listAllowConfigured:
    'Restrict allowlist (unchecked keeps omitted or null unrestricted; enabled empty list denies all)',
  listDenyConfigured:
    'Configure denylist (unchecked keeps omitted or null; enabled empty list denies nothing)',
  listPlaceholder: 'One entry per line',
  denyPrecedence:
    'Deny entries always take precedence over allow entries, even when the same entry appears in both lists. An omitted or null allowlist is unrestricted; an enabled empty allowlist denies all entries; an enabled empty denylist denies nothing.',
  zdrSection: 'Strict ZDR and session affinity',
  requireZdr: 'Require strict ZDR',
  zdrWarning:
    'Strict ZDR fails closed without dated administrator-reviewed evidence and forbids stored content and cache reuse. All six live providers remain unverified: nvidia, ollama, zhipu, groq, google, mistral.',
  sessionAffinity: 'Enable X-Session-Id session affinity (router scope only; default off)',
  sessionAffinityNote:
    'Session affinity is an opt-in equal-best-tier tie-breaker and never overrides a valid Jev winner, IAM deny, health, quota, caps or ZDR gates.',
  capsSection: 'Caps, alerts and UTC windows',
  dailyUsdMicros: 'Daily USD cap (micro-USD, integer >= 0)',
  monthlyUsdMicros: 'Monthly USD cap (micro-USD, integer >= 0)',
  dailyTokens: 'Daily token cap (integer >= 0)',
  monthlyTokens: 'Monthly token cap (integer >= 0)',
  requestsPerMinute: 'Requests per minute (integer >= 1)',
  requestsPerDay: 'Requests per day (integer >= 1)',
  alertThreshold: 'Alert threshold percent (1-99; default 80 when a cap is configured)',
  capsNote:
    'Blank caps are uncapped. No monetary defaults are invented. Totals reset on UTC calendar day and month boundaries; 100% is the hard stop.',
  utcWindows: 'Current UTC reset windows',
  utcDayWindow: 'UTC day window',
  utcMonthWindow: 'UTC month window',
  utcUnavailable: 'UTC reset windows unavailable.',
  errorInvalidScopeKind: 'Invalid scope kind.',
  errorInvalidScopeId:
    'Scope ID must be 1-256 characters matching the identifier format without control characters or wildcards.',
  errorInvalidExpected:
    'Expected version and generation must be positive safe integers or insert (none).',
  errorInvalidRequireZdr: 'Require strict ZDR must be a boolean.',
  errorInvalidSessionAffinity: 'Session affinity is router-only and must be a boolean.',
  errorInvalidListEntry:
    'List entries must be trimmed non-empty strings of at most 256 characters without control characters.',
  errorInvalidDailyUsdMicros: 'Daily USD micros must be a safe integer >= 0 or blank.',
  errorInvalidMonthlyUsdMicros: 'Monthly USD micros must be a safe integer >= 0 or blank.',
  errorInvalidDailyTokens: 'Daily tokens must be a safe integer >= 0 or blank.',
  errorInvalidMonthlyTokens: 'Monthly tokens must be a safe integer >= 0 or blank.',
  errorInvalidRequestsPerMinute: 'Requests per minute must be a safe integer >= 1 or blank.',
  errorInvalidRequestsPerDay: 'Requests per day must be a safe integer >= 1 or blank.',
  errorInvalidAlertThreshold: 'Alert threshold must be an integer between 1 and 99 or blank.',
} as const;

export type RoutingGuardrailsCopyKey = keyof typeof copyEn;

const copyKo: Record<RoutingGuardrailsCopyKey, string> = {
  title: '라우팅 보호 규칙',
  subtitle:
    '공급자, 모델, 지역, 엄격한 ZDR, 세션 친화성, 예산 및 경고에 대한 범위별 보호 규칙입니다. 재설정 창은 UTC 달력 일 및 월 경계를 사용합니다.',
  loading: '라우팅 보호 규칙 불러오는 중...',
  empty: '구성된 라우팅 보호 규칙 범위가 없습니다. 아래에서 첫 범위를 만드세요.',
  readOnly: '읽기 전용: 이 주체는 라우팅 보호 규칙을 볼 수 있지만 변경할 수 없습니다.',
  denied: '접근 거부: 이 주체는 라우팅 보호 규칙을 관리할 수 없습니다.',
  invalid: '라우팅 보호 규칙 입력이 유효하지 않습니다. 표시된 값을 수정하세요.',
  serverInvalid: '서버가 라우팅 보호 규칙 요청을 유효하지 않은 것으로 거부했습니다.',
  conflict:
    '충돌: 서버의 저장된 범위가 변경되었습니다. 편집 내용은 자동 재시도되거나 저장되지 않았습니다. 다시 편집하기 전에 최신 범위를 새로고침하세요.',
  unavailable: '라우팅 보호 규칙을 지금 사용할 수 없습니다. 새로고침하거나 다시 시도하세요.',
  invalidResponse: '서버가 유효하지 않은 라우팅 보호 규칙 응답을 반환했습니다. 새로고침하세요.',
  unconfirmed:
    '저장을 확인할 수 없습니다. 서버가 이미 반영했을 수 있습니다. 다시 편집하거나 재시도하기 전에 최신 라우팅 보호 규칙 범위를 새로고침하세요.',
  insertDuplicateScope:
    '이 종류와 ID의 범위가 이미 로드되어 있습니다. 다시 삽입하지 말고 기존 행을 선택하거나 새로고침하세요.',
  insertSecondOrg:
    '조직 범위는 하나만 허용됩니다. 다른 조직을 삽입하지 말고 로드된 조직 행을 선택하거나 새로고침하세요.',
  saved: '저장했습니다. 양식에 확인된 서버 상태가 표시됩니다.',
  saving: '저장 중...',
  actionSave: '저장',
  actionReload: '새로고침',
  scopeSection: '범위',
  scopeKind: '범위 종류',
  scopeId: '범위 ID',
  version: '버전',
  generation: '세대',
  newScope: '새 범위',
  existingScope: '기존 범위(낙관적 동시성)',
  expectedInsert: '예상 동시성: 없음(삽입).',
  expectedUpdate: '예상 동시성: 저장된 정확한 버전과 세대.',
  scopeKindOrg: '조직(org)',
  scopeKindPrincipal: '주체(principal)',
  scopeKindKey: 'API 키(key)',
  scopeKindRouter: '라우터(router)',
  scopeKindProviderAccount: '공급자 계정(provider_account)',
  scopePicker: '구성된 범위',
  listsSection: '허용 및 거부 목록',
  allowedProviders: '허용 공급자',
  deniedProviders: '거부 공급자',
  allowedModels: '허용 모델',
  deniedModels: '거부 모델',
  allowedRegions: '허용 지역',
  deniedRegions: '거부 지역',
  listAllowConfigured:
    '허용 목록 제한(선택 해제 시 생략 또는 null 무제한 유지, 활성화된 빈 목록은 모두 거부)',
  listDenyConfigured:
    '거부 목록 구성(선택 해제 시 생략 또는 null 유지, 활성화된 빈 목록은 아무것도 거부하지 않음)',
  listPlaceholder: '한 줄에 하나씩 입력',
  denyPrecedence:
    '거부 항목은 같은 항목이 두 목록에 모두 있어도 항상 허용 항목보다 우선합니다. 생략되거나 null인 허용 목록은 무제한이고, 활성화된 빈 허용 목록은 모두 거부하며, 활성화된 빈 거부 목록은 아무것도 거부하지 않습니다.',
  zdrSection: '엄격한 ZDR 및 세션 친화성',
  requireZdr: '엄격한 ZDR 요구',
  zdrWarning:
    '엄격한 ZDR은 날짜가 기록된 관리자 검토 증거가 없으면 차단되고 저장된 콘텐츠와 캐시 재사용을 금지합니다. 현재 여섯 개 활성 공급자 모두 미검증 상태입니다: nvidia, ollama, zhipu, groq, google, mistral.',
  sessionAffinity: 'X-Session-Id 세션 친화성 사용(라우터 범위 전용, 기본 꺼짐)',
  sessionAffinityNote:
    '세션 친화성은 동등 최선 등급에서 선택적으로 쓰는 동점 처리이며 유효한 Jev 승자, IAM 거부, 상태, 할당량, 상한 또는 ZDR 게이트를 절대 덮어쓰지 않습니다.',
  capsSection: '상한, 경고 및 UTC 창',
  dailyUsdMicros: '일일 USD 상한(마이크로 USD, 정수 >= 0)',
  monthlyUsdMicros: '월간 USD 상한(마이크로 USD, 정수 >= 0)',
  dailyTokens: '일일 토큰 상한(정수 >= 0)',
  monthlyTokens: '월간 토큰 상한(정수 >= 0)',
  requestsPerMinute: '분당 요청 수(정수 >= 1)',
  requestsPerDay: '일일 요청 수(정수 >= 1)',
  alertThreshold: '경고 임계값 퍼센트(1-99, 상한이 설정되면 기본 80)',
  capsNote:
    '비어 있는 상한은 무제한입니다. 금액 기본값은 임의로 만들지 않습니다. 합계는 UTC 달력 일 및 월 경계에서 재설정되며 100%는 강제 중지입니다.',
  utcWindows: '현재 UTC 재설정 창',
  utcDayWindow: 'UTC 일 창',
  utcMonthWindow: 'UTC 월 창',
  utcUnavailable: 'UTC 재설정 창을 표시할 수 없습니다.',
  errorInvalidScopeKind: '범위 종류가 유효하지 않습니다.',
  errorInvalidScopeId: '범위 ID는 제어 문자나 와일드카드 없이 식별자 형식의 1-256자여야 합니다.',
  errorInvalidExpected: '예상 버전과 세대는 양의 안전한 정수이거나 삽입(없음)이어야 합니다.',
  errorInvalidRequireZdr: '엄격한 ZDR 요구는 불리언이어야 합니다.',
  errorInvalidSessionAffinity: '세션 친화성은 라우터 전용이며 불리언이어야 합니다.',
  errorInvalidListEntry:
    '목록 항목은 제어 문자 없는 256자 이하의 공백이 제거된 비어 있지 않은 문자열이어야 합니다.',
  errorInvalidDailyUsdMicros: '일일 USD 마이크로는 0 이상의 안전한 정수 또는 빈 값이어야 합니다.',
  errorInvalidMonthlyUsdMicros: '월간 USD 마이크로는 0 이상의 안전한 정수 또는 빈 값이어야 합니다.',
  errorInvalidDailyTokens: '일일 토큰은 0 이상의 안전한 정수 또는 빈 값이어야 합니다.',
  errorInvalidMonthlyTokens: '월간 토큰은 0 이상의 안전한 정수 또는 빈 값이어야 합니다.',
  errorInvalidRequestsPerMinute: '분당 요청 수는 1 이상의 안전한 정수 또는 빈 값이어야 합니다.',
  errorInvalidRequestsPerDay: '일일 요청 수는 1 이상의 안전한 정수 또는 빈 값이어야 합니다.',
  errorInvalidAlertThreshold: '경고 임계값은 1에서 99 사이의 정수 또는 빈 값이어야 합니다.',
};

export const ROUTING_GUARDRAILS_COPY: {
  readonly en: { readonly [key in RoutingGuardrailsCopyKey]: string };
  readonly ko: { readonly [key in RoutingGuardrailsCopyKey]: string };
} = { en: copyEn, ko: copyKo };

export interface RoutingGuardrailsEvent {
  preventDefault(): void;
}
export interface RoutingGuardrailsElement {
  textContent: string | null;
  value: string;
  checked?: boolean;
  disabled: boolean;
  type: string;
  setAttribute(name: string, value: string): void;
  removeAttribute(name: string): void;
  append(...nodes: (RoutingGuardrailsElement | string)[]): void;
  replaceChildren(...nodes: RoutingGuardrailsElement[]): void;
  addEventListener(type: string, listener: (event: RoutingGuardrailsEvent) => void): void;
  focus(): void;
}
export interface RoutingGuardrailsDocument {
  createElement(tag: string): RoutingGuardrailsElement;
}
export interface RoutingGuardrailsRequestInit {
  readonly method: 'GET' | 'PUT';
  readonly body?: unknown;
  readonly signal?: AbortSignal;
}
export interface RoutingGuardrailsResponse {
  readonly status: number;
  readonly ok: boolean;
  json(): Promise<unknown>;
}
export interface RoutingGuardrailsI18n {
  getLocale(): RoutingGuardrailsLocale;
  subscribe?(listener: (locale: RoutingGuardrailsLocale) => void): () => void;
}
export interface RoutingGuardrailsEnv {
  readonly root: RoutingGuardrailsElement;
  readonly document: RoutingGuardrailsDocument;
  readonly request: (
    path: string,
    init?: RoutingGuardrailsRequestInit,
  ) => Promise<RoutingGuardrailsResponse>;
  readonly permissions: {
    readonly routingRead: boolean;
    readonly routingWrite: boolean;
  };
  readonly locale?: RoutingGuardrailsLocale;
  readonly i18n?: RoutingGuardrailsI18n;
  readonly now?: () => number;
}
export type RoutingGuardrailsState =
  | 'loading'
  | 'hidden'
  | 'empty'
  | 'ready'
  | 'read-only'
  | 'denied'
  | 'invalid'
  | 'conflict'
  | 'unavailable';
export interface RoutingGuardrailsController {
  dispose(): void;
  logout(): void;
  reload(): Promise<void>;
  setLocale(locale: RoutingGuardrailsLocale): void;
  getState(): RoutingGuardrailsState;
}
export interface RoutingGuardrailsExpected {
  readonly version: number;
  readonly generation: number;
}
export interface RoutingGuardrailsScope {
  readonly scopeKind: RoutingGuardrailsScopeKind;
  readonly scopeId: string;
  readonly version: number;
  readonly generation: number;
  readonly requireZdr?: boolean;
  readonly sessionAffinityEnabled?: boolean;
  readonly allowedProviders?: readonly string[] | null;
  readonly deniedProviders?: readonly string[] | null;
  readonly allowedModels?: readonly string[] | null;
  readonly deniedModels?: readonly string[] | null;
  readonly allowedRegions?: readonly string[] | null;
  readonly deniedRegions?: readonly string[] | null;
  readonly dailyUsdMicros?: number | null;
  readonly monthlyUsdMicros?: number | null;
  readonly dailyTokens?: number | null;
  readonly monthlyTokens?: number | null;
  readonly requestsPerMinute?: number | null;
  readonly requestsPerDay?: number | null;
  readonly alertThresholdPercent?: number;
}
export interface RoutingGuardrailsWrite {
  readonly scopeKind: RoutingGuardrailsScopeKind;
  readonly scopeId: string;
  readonly expected: RoutingGuardrailsExpected | null;
  readonly requireZdr: boolean;
  readonly sessionAffinityEnabled?: boolean;
  readonly allowedProviders?: readonly string[] | null;
  readonly deniedProviders?: readonly string[] | null;
  readonly allowedModels?: readonly string[] | null;
  readonly deniedModels?: readonly string[] | null;
  readonly allowedRegions?: readonly string[] | null;
  readonly deniedRegions?: readonly string[] | null;
  readonly dailyUsdMicros?: number | null;
  readonly monthlyUsdMicros?: number | null;
  readonly dailyTokens?: number | null;
  readonly monthlyTokens?: number | null;
  readonly requestsPerMinute?: number | null;
  readonly requestsPerDay?: number | null;
  readonly alertThresholdPercent?: number;
}
export type RoutingGuardrailsListMode = 'omit' | 'null' | 'list';
export interface RoutingGuardrailsListDraft {
  mode: RoutingGuardrailsListMode;
  text: string;
  base: 'omit' | 'null';
}
export interface RoutingGuardrailsCapDraft {
  text: string;
  base: 'omit' | 'null';
}
export interface RoutingGuardrailsDraft {
  scopeKind: RoutingGuardrailsScopeKind;
  scopeId: string;
  expected: RoutingGuardrailsExpected | null;
  requireZdr: boolean;
  sessionAffinityEnabled: boolean;
  allowedProviders: RoutingGuardrailsListDraft;
  deniedProviders: RoutingGuardrailsListDraft;
  allowedModels: RoutingGuardrailsListDraft;
  deniedModels: RoutingGuardrailsListDraft;
  allowedRegions: RoutingGuardrailsListDraft;
  deniedRegions: RoutingGuardrailsListDraft;
  dailyUsdMicros: RoutingGuardrailsCapDraft;
  monthlyUsdMicros: RoutingGuardrailsCapDraft;
  dailyTokens: RoutingGuardrailsCapDraft;
  monthlyTokens: RoutingGuardrailsCapDraft;
  requestsPerMinute: RoutingGuardrailsCapDraft;
  requestsPerDay: RoutingGuardrailsCapDraft;
  alertThresholdPercent: string;
}
export type RoutingGuardrailsErrorCode =
  | 'invalid_scope_kind'
  | 'invalid_scope_id'
  | 'invalid_expected'
  | 'invalid_require_zdr'
  | 'invalid_session_affinity'
  | 'invalid_list_entry'
  | 'invalid_daily_usd_micros'
  | 'invalid_monthly_usd_micros'
  | 'invalid_daily_tokens'
  | 'invalid_monthly_tokens'
  | 'invalid_requests_per_minute'
  | 'invalid_requests_per_day'
  | 'invalid_alert_threshold';
export interface RoutingGuardrailsValidationResult {
  readonly ok: boolean;
  readonly write: RoutingGuardrailsWrite | null;
  readonly errors: readonly RoutingGuardrailsErrorCode[];
}
export interface RoutingGuardrailsDestination {
  readonly providerKind: string;
  readonly modelId: string;
  readonly region: string;
}
export interface RoutingGuardrailsUtcWindow {
  readonly key: string;
  readonly startIso: string;
  readonly endIso: string;
}
export interface RoutingGuardrailsUtcWindows {
  readonly day: RoutingGuardrailsUtcWindow;
  readonly month: RoutingGuardrailsUtcWindow;
}
type ListPolicy = Pick<
  RoutingGuardrailsScope,
  | 'allowedProviders'
  | 'deniedProviders'
  | 'allowedModels'
  | 'deniedModels'
  | 'allowedRegions'
  | 'deniedRegions'
>;

const ERROR_COPY_KEYS: Record<RoutingGuardrailsErrorCode, RoutingGuardrailsCopyKey> = {
  invalid_scope_kind: 'errorInvalidScopeKind',
  invalid_scope_id: 'errorInvalidScopeId',
  invalid_expected: 'errorInvalidExpected',
  invalid_require_zdr: 'errorInvalidRequireZdr',
  invalid_session_affinity: 'errorInvalidSessionAffinity',
  invalid_list_entry: 'errorInvalidListEntry',
  invalid_daily_usd_micros: 'errorInvalidDailyUsdMicros',
  invalid_monthly_usd_micros: 'errorInvalidMonthlyUsdMicros',
  invalid_daily_tokens: 'errorInvalidDailyTokens',
  invalid_monthly_tokens: 'errorInvalidMonthlyTokens',
  invalid_requests_per_minute: 'errorInvalidRequestsPerMinute',
  invalid_requests_per_day: 'errorInvalidRequestsPerDay',
  invalid_alert_threshold: 'errorInvalidAlertThreshold',
};

const KIND_COPY_KEYS: Record<RoutingGuardrailsScopeKind, RoutingGuardrailsCopyKey> = {
  org: 'scopeKindOrg',
  principal: 'scopeKindPrincipal',
  key: 'scopeKindKey',
  router: 'scopeKindRouter',
  provider_account: 'scopeKindProviderAccount',
};

const LIST_FIELDS = [
  ['allowedProviders', 'allowedProviders', 'listAllowConfigured'],
  ['deniedProviders', 'deniedProviders', 'listDenyConfigured'],
  ['allowedModels', 'allowedModels', 'listAllowConfigured'],
  ['deniedModels', 'deniedModels', 'listDenyConfigured'],
  ['allowedRegions', 'allowedRegions', 'listAllowConfigured'],
  ['deniedRegions', 'deniedRegions', 'listDenyConfigured'],
] as const;

const CAP_FIELDS = [
  ['dailyUsdMicros', 'dailyUsdMicros', 0, 'invalid_daily_usd_micros'],
  ['monthlyUsdMicros', 'monthlyUsdMicros', 0, 'invalid_monthly_usd_micros'],
  ['dailyTokens', 'dailyTokens', 0, 'invalid_daily_tokens'],
  ['monthlyTokens', 'monthlyTokens', 0, 'invalid_monthly_tokens'],
  ['requestsPerMinute', 'requestsPerMinute', 1, 'invalid_requests_per_minute'],
  ['requestsPerDay', 'requestsPerDay', 1, 'invalid_requests_per_day'],
] as const;

const ALLOWED_SCOPE_KEYS = new Set([
  'scopeKind',
  'scopeId',
  'version',
  'generation',
  'requireZdr',
  'sessionAffinityEnabled',
  'allowedProviders',
  'deniedProviders',
  'allowedModels',
  'deniedModels',
  'allowedRegions',
  'deniedRegions',
  'dailyUsdMicros',
  'monthlyUsdMicros',
  'dailyTokens',
  'monthlyTokens',
  'requestsPerMinute',
  'requestsPerDay',
  'alertThresholdPercent',
]);

const identifierPattern = /^[A-Za-z0-9][A-Za-z0-9._:@/-]*$/u;

function hasControlChars(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function isScopeIdentifier(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 1 &&
    value.length <= 256 &&
    !hasControlChars(value) &&
    identifierPattern.test(value)
  );
}

function isSafePositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function emptyListDraft(): RoutingGuardrailsListDraft {
  return { mode: 'omit', text: '', base: 'omit' };
}

function emptyCapDraft(): RoutingGuardrailsCapDraft {
  return { text: '', base: 'omit' };
}

function listDraftFromRecord(
  record: Record<string, unknown>,
  key: string,
): RoutingGuardrailsListDraft {
  if (!Object.hasOwn(record, key)) return emptyListDraft();
  const value = record[key];
  if (value === null) return { mode: 'null', text: '', base: 'null' };
  const entries = Array.isArray(value) ? (value as readonly string[]) : [];
  return { mode: 'list', text: entries.join('\n'), base: 'null' };
}

function capDraftFromRecord(
  record: Record<string, unknown>,
  key: string,
): RoutingGuardrailsCapDraft {
  if (!Object.hasOwn(record, key)) return emptyCapDraft();
  const value = record[key];
  if (value === null) return { text: '', base: 'null' };
  return { text: typeof value === 'number' ? String(value) : '', base: 'null' };
}

export function emptyGuardrailDraft(): RoutingGuardrailsDraft {
  return {
    scopeKind: 'org',
    scopeId: '',
    expected: null,
    requireZdr: false,
    sessionAffinityEnabled: false,
    allowedProviders: emptyListDraft(),
    deniedProviders: emptyListDraft(),
    allowedModels: emptyListDraft(),
    deniedModels: emptyListDraft(),
    allowedRegions: emptyListDraft(),
    deniedRegions: emptyListDraft(),
    dailyUsdMicros: emptyCapDraft(),
    monthlyUsdMicros: emptyCapDraft(),
    dailyTokens: emptyCapDraft(),
    monthlyTokens: emptyCapDraft(),
    requestsPerMinute: emptyCapDraft(),
    requestsPerDay: emptyCapDraft(),
    alertThresholdPercent: '',
  };
}

export function draftFromGuardrailScope(scope: RoutingGuardrailsScope): RoutingGuardrailsDraft {
  const record = scope as unknown as Record<string, unknown>;
  return {
    scopeKind: scope.scopeKind,
    scopeId: scope.scopeId,
    expected: { version: scope.version, generation: scope.generation },
    requireZdr: scope.requireZdr === true,
    sessionAffinityEnabled: scope.sessionAffinityEnabled === true,
    allowedProviders: listDraftFromRecord(record, 'allowedProviders'),
    deniedProviders: listDraftFromRecord(record, 'deniedProviders'),
    allowedModels: listDraftFromRecord(record, 'allowedModels'),
    deniedModels: listDraftFromRecord(record, 'deniedModels'),
    allowedRegions: listDraftFromRecord(record, 'allowedRegions'),
    deniedRegions: listDraftFromRecord(record, 'deniedRegions'),
    dailyUsdMicros: capDraftFromRecord(record, 'dailyUsdMicros'),
    monthlyUsdMicros: capDraftFromRecord(record, 'monthlyUsdMicros'),
    dailyTokens: capDraftFromRecord(record, 'dailyTokens'),
    monthlyTokens: capDraftFromRecord(record, 'monthlyTokens'),
    requestsPerMinute: capDraftFromRecord(record, 'requestsPerMinute'),
    requestsPerDay: capDraftFromRecord(record, 'requestsPerDay'),
    alertThresholdPercent:
      scope.alertThresholdPercent === undefined ? '' : String(scope.alertThresholdPercent),
  };
}

function validateListDraft(
  draft: RoutingGuardrailsListDraft,
  errors: RoutingGuardrailsErrorCode[],
): readonly string[] | null | undefined {
  if (draft.mode === 'omit') return undefined;
  if (draft.mode === 'null') return null;
  const lines = draft.text.split(/\r?\n/u);
  const seen = new Set<string>();
  const normalized: string[] = [];
  let invalid = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed.length === 0) continue;
    if (trimmed.length > 256 || hasControlChars(trimmed)) {
      invalid = true;
      continue;
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      normalized.push(trimmed);
    }
  }
  if (invalid) {
    errors.push('invalid_list_entry');
    return undefined;
  }
  return normalized;
}

function validateCapDraft(
  draft: RoutingGuardrailsCapDraft,
  minimum: number,
  code: RoutingGuardrailsErrorCode,
  errors: RoutingGuardrailsErrorCode[],
): number | null | undefined {
  const raw = draft.text.trim();
  if (raw.length === 0) return draft.base === 'omit' ? undefined : null;
  if (!/^[0-9]+$/u.test(raw)) {
    errors.push(code);
    return undefined;
  }
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < minimum) {
    errors.push(code);
    return undefined;
  }
  return parsed;
}

export function validateGuardrailDraft(
  draft: RoutingGuardrailsDraft,
): RoutingGuardrailsValidationResult {
  const errors: RoutingGuardrailsErrorCode[] = [];
  const scopeKind = draft.scopeKind as string;
  if (!ROUTING_GUARDRAILS_SCOPE_KINDS.includes(scopeKind as RoutingGuardrailsScopeKind)) {
    errors.push('invalid_scope_kind');
  }
  if (!isScopeIdentifier(draft.scopeId)) errors.push('invalid_scope_id');
  if (draft.expected !== null) {
    if (
      !isPlainObject(draft.expected) ||
      !isSafePositiveInteger(draft.expected.version) ||
      !isSafePositiveInteger(draft.expected.generation)
    ) {
      errors.push('invalid_expected');
    }
  }
  if (typeof draft.requireZdr !== 'boolean') errors.push('invalid_require_zdr');
  if (
    typeof draft.sessionAffinityEnabled !== 'boolean' ||
    (draft.sessionAffinityEnabled && scopeKind !== 'router')
  ) {
    errors.push('invalid_session_affinity');
  }
  const allowedProviders = validateListDraft(draft.allowedProviders, errors);
  const deniedProviders = validateListDraft(draft.deniedProviders, errors);
  const allowedModels = validateListDraft(draft.allowedModels, errors);
  const deniedModels = validateListDraft(draft.deniedModels, errors);
  const allowedRegions = validateListDraft(draft.allowedRegions, errors);
  const deniedRegions = validateListDraft(draft.deniedRegions, errors);
  const caps: Record<string, number | null | undefined> = {};
  for (const [field, , minimum, code] of CAP_FIELDS) {
    caps[field] = validateCapDraft(draft[field], minimum, code, errors);
  }
  let alertThresholdPercent: number | undefined;
  const thresholdRaw = draft.alertThresholdPercent.trim();
  if (thresholdRaw.length > 0) {
    if (/^[0-9]+$/u.test(thresholdRaw)) {
      const parsed = Number(thresholdRaw);
      if (Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= 99) {
        alertThresholdPercent = parsed;
      } else {
        errors.push('invalid_alert_threshold');
      }
    } else {
      errors.push('invalid_alert_threshold');
    }
  }
  if (errors.length > 0) return { ok: false, write: null, errors };

  const write: {
    scopeKind: RoutingGuardrailsScopeKind;
    scopeId: string;
    expected: RoutingGuardrailsExpected | null;
    requireZdr: boolean;
    sessionAffinityEnabled?: boolean;
    allowedProviders?: readonly string[] | null;
    deniedProviders?: readonly string[] | null;
    allowedModels?: readonly string[] | null;
    deniedModels?: readonly string[] | null;
    allowedRegions?: readonly string[] | null;
    deniedRegions?: readonly string[] | null;
    dailyUsdMicros?: number | null;
    monthlyUsdMicros?: number | null;
    dailyTokens?: number | null;
    monthlyTokens?: number | null;
    requestsPerMinute?: number | null;
    requestsPerDay?: number | null;
    alertThresholdPercent?: number;
  } = {
    scopeKind: draft.scopeKind,
    scopeId: draft.scopeId,
    expected: draft.expected,
    requireZdr: draft.requireZdr,
  };
  if (draft.scopeKind === 'router') write.sessionAffinityEnabled = draft.sessionAffinityEnabled;
  if (allowedProviders !== undefined) write.allowedProviders = allowedProviders;
  if (deniedProviders !== undefined) write.deniedProviders = deniedProviders;
  if (allowedModels !== undefined) write.allowedModels = allowedModels;
  if (deniedModels !== undefined) write.deniedModels = deniedModels;
  if (allowedRegions !== undefined) write.allowedRegions = allowedRegions;
  if (deniedRegions !== undefined) write.deniedRegions = deniedRegions;
  for (const [field] of CAP_FIELDS) {
    const value = caps[field];
    if (value !== undefined) write[field] = value;
  }
  if (alertThresholdPercent !== undefined) write.alertThresholdPercent = alertThresholdPercent;
  return { ok: true, write, errors: [] };
}

function normalizeStringList(value: unknown): readonly string[] | null | undefined {
  if (value === null) return null;
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<string>();
  const normalized: string[] = [];
  for (const entry of value) {
    if (typeof entry !== 'string') return undefined;
    const trimmed = entry.trim();
    if (trimmed.length === 0 || trimmed.length > 256 || hasControlChars(trimmed)) {
      return undefined;
    }
    if (!seen.has(trimmed)) {
      seen.add(trimmed);
      normalized.push(trimmed);
    }
  }
  return normalized;
}

function normalizeCapValue(value: unknown, minimum: number): number | null | undefined {
  if (value === null) return null;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum) return value;
  return undefined;
}

export function normalizeGuardrailScope(raw: unknown): RoutingGuardrailsScope | null {
  if (!isPlainObject(raw)) return null;
  for (const key of Object.keys(raw)) {
    if (!ALLOWED_SCOPE_KEYS.has(key)) return null;
  }
  const scopeKind = raw.scopeKind;
  if (
    typeof scopeKind !== 'string' ||
    !ROUTING_GUARDRAILS_SCOPE_KINDS.includes(scopeKind as RoutingGuardrailsScopeKind)
  ) {
    return null;
  }
  if (!isScopeIdentifier(raw.scopeId)) return null;
  if (!isSafePositiveInteger(raw.version) || !isSafePositiveInteger(raw.generation)) return null;
  const requireZdr = raw.requireZdr;
  if (requireZdr !== undefined && typeof requireZdr !== 'boolean') return null;
  const sessionAffinityEnabled = raw.sessionAffinityEnabled;
  if (sessionAffinityEnabled !== undefined && typeof sessionAffinityEnabled !== 'boolean') {
    return null;
  }
  if (sessionAffinityEnabled === true && scopeKind !== 'router') return null;

  const normalized: {
    scopeKind: RoutingGuardrailsScopeKind;
    scopeId: string;
    version: number;
    generation: number;
    requireZdr?: boolean;
    sessionAffinityEnabled?: boolean;
    allowedProviders?: readonly string[] | null;
    deniedProviders?: readonly string[] | null;
    allowedModels?: readonly string[] | null;
    deniedModels?: readonly string[] | null;
    allowedRegions?: readonly string[] | null;
    deniedRegions?: readonly string[] | null;
    dailyUsdMicros?: number | null;
    monthlyUsdMicros?: number | null;
    dailyTokens?: number | null;
    monthlyTokens?: number | null;
    requestsPerMinute?: number | null;
    requestsPerDay?: number | null;
    alertThresholdPercent?: number;
  } = {
    scopeKind: scopeKind as RoutingGuardrailsScopeKind,
    scopeId: raw.scopeId,
    version: raw.version,
    generation: raw.generation,
  };
  if (requireZdr !== undefined) normalized.requireZdr = requireZdr;
  if (sessionAffinityEnabled !== undefined) {
    normalized.sessionAffinityEnabled = sessionAffinityEnabled;
  }
  for (const [field] of LIST_FIELDS) {
    if (!Object.hasOwn(raw, field)) continue;
    const value = normalizeStringList(raw[field]);
    if (value === undefined) return null;
    normalized[field] = value;
  }
  for (const field of [
    'dailyUsdMicros',
    'monthlyUsdMicros',
    'dailyTokens',
    'monthlyTokens',
  ] as const) {
    if (!Object.hasOwn(raw, field)) continue;
    const value = normalizeCapValue(raw[field], 0);
    if (value === undefined) return null;
    normalized[field] = value;
  }
  for (const field of ['requestsPerMinute', 'requestsPerDay'] as const) {
    if (!Object.hasOwn(raw, field)) continue;
    const value = normalizeCapValue(raw[field], 1);
    if (value === undefined) return null;
    normalized[field] = value;
  }
  if (Object.hasOwn(raw, 'alertThresholdPercent')) {
    const value = raw.alertThresholdPercent;
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 99) {
      return null;
    }
    normalized.alertThresholdPercent = value;
  }
  return normalized;
}

export function evaluateGuardrailLists(
  policy: ListPolicy,
  destination: RoutingGuardrailsDestination,
): 'allow' | 'deny' {
  const denied = (list: readonly string[] | null | undefined, value: string) =>
    Array.isArray(list) && list.includes(value);
  const allowed = (list: readonly string[] | null | undefined, value: string) =>
    !Array.isArray(list) || list.includes(value);
  if (
    denied(policy.deniedProviders, destination.providerKind) ||
    !allowed(policy.allowedProviders, destination.providerKind) ||
    denied(policy.deniedModels, destination.modelId) ||
    !allowed(policy.allowedModels, destination.modelId) ||
    denied(policy.deniedRegions, destination.region) ||
    !allowed(policy.allowedRegions, destination.region)
  ) {
    return 'deny';
  }
  return 'allow';
}

function utcMilliseconds(year: number, month: number, day: number): number {
  const date = new Date(0);
  date.setUTCFullYear(year, month, day);
  date.setUTCHours(0, 0, 0, 0);
  return date.getTime();
}

function padNumber(value: number, width: number): string {
  return String(value).padStart(width, '0');
}

export function utcGuardrailWindows(nowMs: number): RoutingGuardrailsUtcWindows | null {
  if (typeof nowMs !== 'number' || !Number.isSafeInteger(nowMs) || nowMs < 0) return null;
  const date = new Date(nowMs);
  if (Number.isNaN(date.getTime())) return null;
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  const day = date.getUTCDate();
  const dayStart = utcMilliseconds(year, month, day);
  const dayEnd = utcMilliseconds(year, month, day + 1);
  const monthStart = utcMilliseconds(year, month, 1);
  const monthEnd = utcMilliseconds(year, month + 1, 1);
  return {
    day: {
      key: `utc-day:${padNumber(year, 4)}-${padNumber(month + 1, 2)}-${padNumber(day, 2)}`,
      startIso: new Date(dayStart).toISOString(),
      endIso: new Date(dayEnd).toISOString(),
    },
    month: {
      key: `utc-month:${padNumber(year, 4)}-${padNumber(month + 1, 2)}`,
      startIso: new Date(monthStart).toISOString(),
      endIso: new Date(monthEnd).toISOString(),
    },
  };
}

function normalizeScopeListPayload(payload: unknown): RoutingGuardrailsScope[] | null {
  if (!isPlainObject(payload) || !Array.isArray(payload.scopes)) return null;
  const scopes: RoutingGuardrailsScope[] = [];
  const seen = new Set<string>();
  let orgId: string | undefined;
  for (const raw of payload.scopes) {
    const scope = normalizeGuardrailScope(raw);
    if (!scope) return null;
    const key = `${scope.scopeKind}\u0000${scope.scopeId}`;
    if (seen.has(key)) return null;
    if (scope.scopeKind === 'org') {
      if (orgId !== undefined && orgId !== scope.scopeId) return null;
      orgId = scope.scopeId;
    }
    seen.add(key);
    scopes.push(scope);
  }
  return scopes;
}

export function mountRoutingGuardrailsPanel(
  env: RoutingGuardrailsEnv,
): RoutingGuardrailsController {
  const doc = env.document;
  const canRead = () => env.permissions.routingRead === true;
  const canWrite = () => env.permissions.routingWrite === true;
  let locale: RoutingGuardrailsLocale = env.locale === 'ko' ? 'ko' : 'en';
  let stopped = false;
  let epoch = 0;
  let pending: AbortController | undefined;
  let saving = false;
  let state: RoutingGuardrailsState = 'loading';
  let noticeKey: RoutingGuardrailsCopyKey | undefined = 'loading';
  let errorCodes: readonly RoutingGuardrailsErrorCode[] = [];
  let scopes: RoutingGuardrailsScope[] = [];
  let selected: number | null = null;
  let draft = emptyGuardrailDraft();
  let hasData = false;
  let controls: Record<string, RoutingGuardrailsElement | undefined> = {};
  let controlsActive = false;
  let unsubscribe: (() => void) | undefined;

  const copy = (key: RoutingGuardrailsCopyKey) => ROUTING_GUARDRAILS_COPY[locale][key];

  function el(tag: string, className?: string, text?: string): RoutingGuardrailsElement {
    const node = doc.createElement(tag);
    if (className !== undefined) node.setAttribute('class', className);
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function setDisabled(node: RoutingGuardrailsElement, disabled: boolean) {
    node.disabled = disabled;
    if (disabled) node.setAttribute('disabled', '');
    else node.removeAttribute('disabled');
  }

  function input(
    name: string,
    className = 'og-guardrails-input',
    type = 'text',
  ): RoutingGuardrailsElement {
    const node = el('input', className);
    node.type = type;
    node.setAttribute('type', type);
    node.setAttribute('name', name);
    node.setAttribute('id', `og-guardrails-${name}`);
    return node;
  }

  function readDraftFromControls(base: RoutingGuardrailsDraft): RoutingGuardrailsDraft {
    if (!controlsActive) return base;
    const kindNode = controls.scopeKind;
    const kindValue = kindNode?.value;
    const next: RoutingGuardrailsDraft = {
      ...base,
      scopeKind:
        typeof kindValue === 'string' &&
        ROUTING_GUARDRAILS_SCOPE_KINDS.includes(kindValue as RoutingGuardrailsScopeKind)
          ? (kindValue as RoutingGuardrailsScopeKind)
          : base.scopeKind,
      scopeId: controls.scopeId?.value ?? base.scopeId,
      expected: base.expected,
      requireZdr: controls.requireZdr?.checked === true,
      sessionAffinityEnabled: controls.sessionAffinityEnabled?.checked === true,
      alertThresholdPercent: controls.alertThresholdPercent?.value ?? base.alertThresholdPercent,
    };
    if (base.expected !== null) {
      next.scopeKind = base.scopeKind;
      next.scopeId = base.scopeId;
    }
    if (next.scopeKind !== 'router') next.sessionAffinityEnabled = false;
    for (const [field] of LIST_FIELDS) {
      const current = base[field];
      const checkbox = controls[`${field}Configured`];
      const textarea = controls[field];
      const configured = checkbox ? checkbox.checked === true : current.mode === 'list';
      next[field] = configured
        ? { mode: 'list', text: textarea?.value ?? current.text, base: current.base }
        : { mode: current.base, text: '', base: current.base };
    }
    for (const [field] of CAP_FIELDS) {
      const current = base[field];
      next[field] = { text: controls[field]?.value ?? current.text, base: current.base };
    }
    return next;
  }

  function startNewDraft() {
    if (stopped || saving || !canWrite() || state === 'conflict') return;
    selected = null;
    draft = emptyGuardrailDraft();
    errorCodes = [];
    noticeKey = scopes.length === 0 ? 'empty' : undefined;
    state = scopes.length === 0 ? 'empty' : 'ready';
    render();
  }

  function renderWindows(): RoutingGuardrailsElement {
    const aside = el('aside', 'og-guardrails-windows');
    aside.append(el('h3', undefined, copy('utcWindows')));
    const now = typeof env.now === 'function' ? env.now() : Date.now();
    const windows = utcGuardrailWindows(now);
    if (!windows) {
      aside.append(el('p', undefined, copy('utcUnavailable')));
      return aside;
    }
    const dayText = `${copy('utcDayWindow')}: ${windows.day.key} [${windows.day.startIso}, ${windows.day.endIso})`;
    const monthText = `${copy('utcMonthWindow')}: ${windows.month.key} [${windows.month.startIso}, ${windows.month.endIso})`;
    aside.append(el('p', undefined, dayText), el('p', undefined, monthText));
    return aside;
  }

  function render() {
    if (stopped) return;
    controls = {};
    controlsActive = false;
    const panel = el('section', 'og-guardrails');
    panel.setAttribute('aria-label', copy('title'));
    panel.setAttribute('data-state', state);
    panel.setAttribute('aria-busy', saving || state === 'loading' ? 'true' : 'false');
    if (state === 'hidden') {
      panel.setAttribute('hidden', '');
      env.root.replaceChildren(panel);
      return;
    }
    const header = el('header', 'og-guardrails-header');
    header.append(
      el('h2', 'og-guardrails-title', copy('title')),
      el('p', 'og-guardrails-subtitle', copy('subtitle')),
    );
    panel.append(header);
    if (noticeKey !== undefined) {
      const status = el('p', 'og-guardrails-status', copy(noticeKey));
      status.setAttribute(
        'role',
        state === 'invalid' || state === 'conflict' || state === 'unavailable' || state === 'denied'
          ? 'alert'
          : 'status',
      );
      status.setAttribute('data-notice', noticeKey);
      panel.append(status);
    }
    if (errorCodes.length > 0) {
      const list = el('ul', 'og-guardrails-errors');
      list.setAttribute('role', 'alert');
      const uniqueCodes = [...new Set(errorCodes)];
      for (const code of uniqueCodes) {
        list.append(el('li', undefined, copy(ERROR_COPY_KEYS[code])));
      }
      panel.append(list);
    }
    const showForm = hasData && state !== 'loading' && state !== 'denied';
    if (showForm) {
      const lockFields = !canWrite() || saving || state === 'read-only' || state === 'conflict';
      const form = el('div', 'og-guardrails-form');
      const scopeBlock = el('section', 'og-guardrails-scope');
      scopeBlock.append(el('h3', undefined, copy('scopeSection')));
      if (scopes.length > 0) {
        const pickerLabel = el('label', undefined, copy('scopePicker'));
        pickerLabel.setAttribute('for', 'og-guardrails-scopePicker');
        const picker = el('select', 'og-guardrails-select');
        picker.setAttribute('name', 'scopePicker');
        picker.setAttribute('id', 'og-guardrails-scopePicker');
        for (let index = 0; index < scopes.length; index++) {
          const scope = scopes[index];
          if (!scope) continue;
          const option = el(
            'option',
            undefined,
            `${copy(KIND_COPY_KEYS[scope.scopeKind])} - ${scope.scopeId}`,
          );
          option.setAttribute('value', String(index));
          option.value = String(index);
          picker.append(option);
        }
        if (canWrite()) {
          const newOption = el('option', undefined, copy('newScope'));
          newOption.setAttribute('value', 'new');
          newOption.value = 'new';
          picker.append(newOption);
        }
        picker.value = selected === null ? 'new' : String(selected);
        const pickerLocked = saving || state === 'conflict';
        setDisabled(picker, pickerLocked);
        controls.scopePicker = picker;
        picker.addEventListener('change', () => {
          if (stopped || pickerLocked) return;
          if (picker.value === 'new') {
            startNewDraft();
            return;
          }
          const index = Number(picker.value);
          if (!Number.isSafeInteger(index) || index < 0 || index >= scopes.length) return;
          const scope = scopes[index];
          if (!scope) return;
          selected = index;
          draft = draftFromGuardrailScope(scope);
          errorCodes = [];
          noticeKey = canWrite() ? undefined : 'readOnly';
          state = canWrite() ? 'ready' : 'read-only';
          render();
        });
        scopeBlock.append(pickerLabel, picker);
      }

      const scopeKindLabel = el('label', undefined, copy('scopeKind'));
      scopeKindLabel.setAttribute('for', 'og-guardrails-scopeKind');
      const scopeKind = el('select', 'og-guardrails-select');
      scopeKind.setAttribute('name', 'scopeKind');
      scopeKind.setAttribute('id', 'og-guardrails-scopeKind');
      for (const kind of ROUTING_GUARDRAILS_SCOPE_KINDS) {
        const option = el('option', undefined, copy(KIND_COPY_KEYS[kind]));
        option.setAttribute('value', kind);
        option.value = kind;
        scopeKind.append(option);
      }
      scopeKind.value = draft.scopeKind;
      const identityLocked = draft.expected !== null;
      setDisabled(scopeKind, identityLocked || lockFields);
      controls.scopeKind = scopeKind;
      if (!identityLocked) {
        scopeKind.addEventListener('change', () => {
          if (stopped || lockFields) return;
          draft = readDraftFromControls(draft);
          if (draft.scopeKind !== 'router') draft.sessionAffinityEnabled = false;
          draft.expected = null;
          errorCodes = [];
          render();
        });
      }

      const scopeIdLabel = el('label', undefined, copy('scopeId'));
      scopeIdLabel.setAttribute('for', 'og-guardrails-scopeId');
      const scopeId = input('scopeId');
      scopeId.value = draft.scopeId;
      setDisabled(scopeId, identityLocked || lockFields);
      controls.scopeId = scopeId;

      const concurrency = el('p', 'og-guardrails-concurrency');
      if (draft.expected === null) {
        concurrency.textContent = copy('expectedInsert');
      } else {
        concurrency.append(
          el('span', undefined, `${copy('version')}: ${draft.expected.version}`),
          ' - ',
          el('span', undefined, `${copy('generation')}: ${draft.expected.generation}`),
          ' - ',
          el('span', undefined, copy('expectedUpdate')),
        );
      }
      scopeBlock.append(scopeKindLabel, scopeKind, scopeIdLabel, scopeId, concurrency);
      form.append(scopeBlock);

      const lists = el('section', 'og-guardrails-lists');
      lists.append(el('h3', undefined, copy('listsSection')));
      for (const [field, labelKey, configuredKey] of LIST_FIELDS) {
        const current = draft[field];
        const wrap = el('div', 'og-guardrails-field');
        const label = el('label', undefined, copy(labelKey));
        label.setAttribute('for', `og-guardrails-${field}`);
        const configured = input(`${field}Configured`, 'og-guardrails-check', 'checkbox');
        configured.checked = current.mode === 'list';
        configured.setAttribute('aria-label', `${copy(labelKey)} - ${copy(configuredKey)}`);
        setDisabled(configured, lockFields);
        controls[`${field}Configured`] = configured;
        const textarea = el('textarea', 'og-guardrails-textarea');
        textarea.setAttribute('name', field);
        textarea.setAttribute('id', `og-guardrails-${field}`);
        textarea.setAttribute('placeholder', copy('listPlaceholder'));
        textarea.value = current.mode === 'list' ? current.text : '';
        const syncTextarea = () => setDisabled(textarea, lockFields || configured.checked !== true);
        syncTextarea();
        configured.addEventListener('change', () => {
          if (stopped) return;
          syncTextarea();
        });
        controls[field] = textarea;
        wrap.append(label, configured, el('span', undefined, copy(configuredKey)), textarea);
        lists.append(wrap);
      }
      lists.append(el('p', 'og-guardrails-note', copy('denyPrecedence')));
      form.append(lists);

      const zdr = el('section', 'og-guardrails-zdr');
      zdr.append(el('h3', undefined, copy('zdrSection')));
      const zdrWrap = el('div', 'og-guardrails-field');
      const zdrCheckbox = input('requireZdr', 'og-guardrails-check', 'checkbox');
      zdrCheckbox.checked = draft.requireZdr;
      setDisabled(zdrCheckbox, lockFields);
      controls.requireZdr = zdrCheckbox;
      const zdrLabel = el('label', undefined, copy('requireZdr'));
      zdrLabel.setAttribute('for', 'og-guardrails-requireZdr');
      zdrWrap.append(zdrCheckbox, zdrLabel);
      zdr.append(zdrWrap, el('p', 'og-guardrails-warning', copy('zdrWarning')));
      if (draft.scopeKind === 'router') {
        const affinityWrap = el('div', 'og-guardrails-field');
        const affinity = input('sessionAffinityEnabled', 'og-guardrails-check', 'checkbox');
        affinity.checked = draft.sessionAffinityEnabled;
        setDisabled(affinity, lockFields);
        controls.sessionAffinityEnabled = affinity;
        const affinityLabel = el('label', undefined, copy('sessionAffinity'));
        affinityLabel.setAttribute('for', 'og-guardrails-sessionAffinityEnabled');
        affinityWrap.append(affinity, affinityLabel);
        zdr.append(affinityWrap, el('p', 'og-guardrails-note', copy('sessionAffinityNote')));
      }
      form.append(zdr);

      const caps = el('section', 'og-guardrails-caps');
      caps.append(el('h3', undefined, copy('capsSection')));
      for (const [field, labelKey] of CAP_FIELDS) {
        const wrap = el('div', 'og-guardrails-field');
        const label = el('label', undefined, copy(labelKey));
        label.setAttribute('for', `og-guardrails-${field}`);
        const fieldInput = input(field);
        fieldInput.setAttribute('inputmode', 'numeric');
        fieldInput.value = draft[field].text;
        setDisabled(fieldInput, lockFields);
        controls[field] = fieldInput;
        wrap.append(label, fieldInput);
        caps.append(wrap);
      }
      const thresholdWrap = el('div', 'og-guardrails-field');
      const thresholdLabel = el('label', undefined, copy('alertThreshold'));
      thresholdLabel.setAttribute('for', 'og-guardrails-alertThresholdPercent');
      const threshold = input('alertThresholdPercent');
      threshold.setAttribute('inputmode', 'numeric');
      threshold.setAttribute('placeholder', String(DEFAULT_ALERT_THRESHOLD_PERCENT));
      threshold.value = draft.alertThresholdPercent;
      setDisabled(threshold, lockFields);
      controls.alertThresholdPercent = threshold;
      thresholdWrap.append(thresholdLabel, threshold);
      caps.append(thresholdWrap, el('p', 'og-guardrails-note', copy('capsNote')));
      form.append(caps);
      controlsActive = true;
      panel.append(form);
    }
    panel.append(renderWindows());
    if (state !== 'denied') {
      const actions = el('div', 'og-guardrails-actions');
      if (showForm) {
        const save = el('button', 'og-guardrails-button og-guardrails-save', copy('actionSave'));
        save.setAttribute('type', 'button');
        save.setAttribute('name', 'save');
        const saveDisabled =
          saving ||
          !canWrite() ||
          state === 'read-only' ||
          state === 'conflict' ||
          state === 'loading';
        setDisabled(save, saveDisabled);
        save.addEventListener('click', (event) => {
          event.preventDefault();
          if (saveDisabled) return;
          void savePanel();
        });
        actions.append(save);
      }
      if (showForm && canWrite()) {
        const fresh = el(
          'button',
          'og-guardrails-button og-guardrails-new-scope',
          copy('newScope'),
        );
        fresh.setAttribute('type', 'button');
        fresh.setAttribute('name', 'newScope');
        const freshDisabled = saving || state === 'conflict';
        setDisabled(fresh, freshDisabled);
        fresh.addEventListener('click', (event) => {
          event.preventDefault();
          if (freshDisabled) return;
          startNewDraft();
        });
        actions.append(fresh);
      }
      const reload = el(
        'button',
        'og-guardrails-button og-guardrails-reload',
        copy('actionReload'),
      );
      reload.setAttribute('type', 'button');
      reload.setAttribute('name', 'reload');
      const reloadDisabled = saving || state === 'loading';
      setDisabled(reload, reloadDisabled);
      reload.addEventListener('click', (event) => {
        event.preventDefault();
        if (reloadDisabled) return;
        void loadPanel();
      });
      actions.append(reload);
      panel.append(actions);
    }
    env.root.replaceChildren(panel);
  }

  function clearData() {
    hasData = false;
    scopes = [];
    selected = null;
    draft = emptyGuardrailDraft();
    errorCodes = [];
    controls = {};
    controlsActive = false;
  }

  async function loadPanel(): Promise<void> {
    if (stopped || saving) return;
    if (!canRead()) {
      clearData();
      state = 'denied';
      noticeKey = 'denied';
      render();
      return;
    }
    ++epoch;
    pending?.abort();
    const turn = epoch;
    const controller = new AbortController();
    pending = controller;
    clearData();
    state = 'loading';
    noticeKey = 'loading';
    render();
    try {
      const response = await env.request(ROUTING_GUARDRAILS_PATH, {
        method: 'GET',
        signal: controller.signal,
      });
      if (stopped || turn !== epoch) return;
      if (!response.ok) {
        pending = undefined;
        clearData();
        state =
          response.status === 404
            ? 'hidden'
            : response.status === 403
              ? 'denied'
              : response.status === 400
                ? 'invalid'
                : response.status === 409
                  ? 'conflict'
                  : 'unavailable';
        noticeKey =
          state === 'hidden'
            ? undefined
            : state === 'denied'
              ? 'denied'
              : state === 'invalid'
                ? 'serverInvalid'
                : state === 'conflict'
                  ? 'conflict'
                  : 'unavailable';
        render();
        return;
      }
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        if (stopped || turn !== epoch) return;
        pending = undefined;
        clearData();
        state = 'unavailable';
        noticeKey = 'invalidResponse';
        render();
        return;
      }
      if (stopped || turn !== epoch) return;
      const normalizedScopes = normalizeScopeListPayload(payload);
      if (!normalizedScopes) {
        pending = undefined;
        clearData();
        state = 'unavailable';
        noticeKey = 'invalidResponse';
        render();
        return;
      }
      pending = undefined;
      hasData = true;
      scopes = normalizedScopes;
      const first = scopes[0];
      selected = first ? 0 : null;
      draft = first ? draftFromGuardrailScope(first) : emptyGuardrailDraft();
      errorCodes = [];
      noticeKey = undefined;
      state = !canWrite() ? 'read-only' : scopes.length === 0 ? 'empty' : 'ready';
      noticeKey = state === 'empty' ? 'empty' : state === 'read-only' ? 'readOnly' : undefined;
      render();
    } catch {
      if (stopped || turn !== epoch) return;
      pending = undefined;
      clearData();
      state = 'unavailable';
      noticeKey = 'unavailable';
      render();
    }
  }

  async function savePanel(): Promise<void> {
    if (
      stopped ||
      saving ||
      !hasData ||
      !canWrite() ||
      state === 'conflict' ||
      state === 'loading' ||
      state === 'denied' ||
      state === 'hidden' ||
      state === 'read-only'
    ) {
      return;
    }
    draft = readDraftFromControls(draft);
    const prepared = validateGuardrailDraft(draft);
    if (!prepared.ok || !prepared.write) {
      errorCodes = prepared.errors;
      state = 'invalid';
      noticeKey = 'invalid';
      saving = false;
      render();
      return;
    }
    const write = prepared.write;
    if (write.expected === null) {
      const duplicate = scopes.some(
        (scope) => scope.scopeKind === write.scopeKind && scope.scopeId === write.scopeId,
      );
      const secondOrg =
        !duplicate &&
        write.scopeKind === 'org' &&
        scopes.some((scope) => scope.scopeKind === 'org');
      if (duplicate || secondOrg) {
        errorCodes = [];
        state = 'invalid';
        noticeKey = duplicate ? 'insertDuplicateScope' : 'insertSecondOrg';
        saving = false;
        render();
        return;
      }
    }
    errorCodes = [];
    noticeKey = 'saving';
    saving = true;
    ++epoch;
    pending?.abort();
    const turn = epoch;
    const controller = new AbortController();
    pending = controller;
    render();
    try {
      const response = await env.request(ROUTING_GUARDRAILS_PATH, {
        method: 'PUT',
        body: write,
        signal: controller.signal,
      });
      if (stopped || turn !== epoch) return;
      if (!response.ok) {
        pending = undefined;
        saving = false;
        if (response.status === 404) {
          clearData();
          state = 'hidden';
          noticeKey = undefined;
        } else if (response.status === 403) {
          state = 'denied';
          noticeKey = 'denied';
        } else if (response.status === 400) {
          state = 'invalid';
          noticeKey = 'serverInvalid';
        } else if (response.status === 409) {
          state = 'conflict';
          noticeKey = 'conflict';
        } else {
          state = 'unavailable';
          noticeKey = 'unconfirmed';
        }
        render();
        return;
      }
      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        if (stopped || turn !== epoch) return;
        pending = undefined;
        saving = false;
        state = 'unavailable';
        noticeKey = 'unconfirmed';
        render();
        return;
      }
      if (stopped || turn !== epoch) return;
      const saved = isPlainObject(payload) ? normalizeGuardrailScope(payload.scope) : null;
      const identityMismatch =
        saved !== null && (saved.scopeKind !== write.scopeKind || saved.scopeId !== write.scopeId);
      const staleCounters =
        saved !== null &&
        write.expected !== null &&
        (saved.version <= write.expected.version || saved.generation <= write.expected.generation);
      if (!saved || identityMismatch || staleCounters) {
        pending = undefined;
        saving = false;
        state = 'unavailable';
        noticeKey = 'unconfirmed';
        render();
        return;
      }
      if (write.expected === null) {
        const duplicate = scopes.some(
          (scope) => scope.scopeKind === saved.scopeKind && scope.scopeId === saved.scopeId,
        );
        const secondOrg =
          !duplicate &&
          saved.scopeKind === 'org' &&
          scopes.some((scope) => scope.scopeKind === 'org');
        if (duplicate || secondOrg) {
          pending = undefined;
          saving = false;
          state = 'unavailable';
          noticeKey = duplicate ? 'insertDuplicateScope' : 'insertSecondOrg';
          render();
          return;
        }
      }
      pending = undefined;
      saving = false;
      const existingIndex = scopes.findIndex(
        (scope) => scope.scopeKind === saved.scopeKind && scope.scopeId === saved.scopeId,
      );
      if (existingIndex >= 0) {
        scopes = scopes.map((scope, index) => (index === existingIndex ? saved : scope));
        selected = existingIndex;
      } else {
        scopes = [...scopes, saved];
        selected = scopes.length - 1;
      }
      draft = draftFromGuardrailScope(saved);
      hasData = true;
      errorCodes = [];
      state = canWrite() ? 'ready' : 'read-only';
      noticeKey = 'saved';
      render();
    } catch {
      if (stopped || turn !== epoch) return;
      pending = undefined;
      saving = false;
      state = 'unavailable';
      noticeKey = 'unconfirmed';
      render();
    }
  }

  function dispose() {
    if (stopped) return;
    stopped = true;
    ++epoch;
    pending?.abort();
    pending = undefined;
    saving = false;
    unsubscribe?.();
    unsubscribe = undefined;
    clearData();
    noticeKey = undefined;
    env.root.replaceChildren();
  }

  function setLocale(next: RoutingGuardrailsLocale) {
    if (stopped || next === locale) return;
    if (controlsActive) draft = readDraftFromControls(draft);
    locale = next;
    ++epoch;
    pending?.abort();
    pending = undefined;
    if (saving) {
      saving = false;
      if (noticeKey === 'saving') noticeKey = undefined;
    }
    if (state === 'loading') {
      void loadPanel();
      return;
    }
    if (noticeKey === 'saving') noticeKey = undefined;
    render();
  }

  if (env.i18n) {
    locale = env.i18n.getLocale() === 'ko' ? 'ko' : 'en';
    if (typeof env.i18n.subscribe === 'function') {
      unsubscribe = env.i18n.subscribe((next) => setLocale(next));
    }
  }
  void loadPanel();
  return {
    dispose,
    logout() {
      dispose();
    },
    reload() {
      return loadPanel();
    },
    setLocale,
    getState() {
      return state;
    },
  };
}
