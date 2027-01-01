// Keep local constants inside src/shared so browser workspace builds stay self-contained.
const MAX_JEV_OPTIONS = 8;
const MAX_LEGACY_JEV_OPTIONS = 255;

/** Closed-set enum-only HTTP 404 diagnostics permitted on failed attempt events. */
export const AUDIT_HTTP404_DIAGNOSTIC_REASONS = [
  'openai-model-not-found',
  'non-openai-no-usage-404',
  'non-openai-host',
  'missing-model-not-found-code',
  'unexpected-error-type',
  'usage-present',
  'billing-or-quota-error',
  'unrecognized-envelope',
  'choices-present',
  'content-present',
  'stream-data-present',
  'non-json',
  'oversized-body',
  'empty-body',
  'invalid-json',
  'duplicate-json-key',
  'aborted',
  'read-error',
] as const;
export const AUDIT_HTTP404_BODY_SHAPES = [
  'empty',
  'json_object',
  'json_array',
  'json_scalar',
  'plain_text',
  'event_stream',
  'invalid_json',
  'duplicate_json_key',
  'oversized',
  'incomplete',
  'other',
] as const;
export const AUDIT_HTTP404_CONTENT_TYPE_CLASSES = [
  'json',
  'text',
  'event_stream',
  'other',
  'missing',
] as const;
export const AUDIT_HTTP404_RETRY_BLOCKED_BY = [
  'none',
  'usage',
  'content',
  'envelope',
  'read_fault',
  'host',
  'provider_contract',
  'other',
] as const;
/** Closed-set abort/timeout diagnostics permitted on failed attempt events. */
export const AUDIT_ATTEMPT_DIAGNOSTIC_REASONS = ['aborted', 'timeout'] as const;
export const AUDIT_ATTEMPT_RETRY_BLOCKED_BY = [
  'client-abort',
  'deadline',
  'attempt-limit',
  'none',
] as const;

/** Exact nonsecret principal references; never normalized or interpreted as patterns. */
export function validAuditPrincipalReference(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= 256 &&
    !/[\p{Cc}]/u.test(value)
  );
}

export class InvalidGatewayAuditEvent extends Error {
  constructor() {
    super('Invalid gateway audit event');
    this.name = 'InvalidGatewayAuditEvent';
  }
}

type RecordValue = Record<string, unknown>;

function record(value: unknown): RecordValue {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new InvalidGatewayAuditEvent();
  }
  return value as RecordValue;
}

function identifier(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length < 1 ||
    value.length > 256 ||
    !/^[A-Za-z0-9][A-Za-z0-9._+:/@-]*$/u.test(value)
  ) {
    throw new InvalidGatewayAuditEvent();
  }
  return value;
}

function principalReference(value: unknown): string {
  if (!validAuditPrincipalReference(value)) throw new InvalidGatewayAuditEvent();
  return value;
}

function credentialIdentifier(value: unknown): string {
  if (typeof value === 'string' && /^[A-Za-z0-9_-]{22}$/u.test(value)) return value;
  return identifier(value);
}

function count(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new InvalidGatewayAuditEvent();
  }
  return value;
}

function boolean(value: unknown): boolean {
  if (typeof value !== 'boolean') throw new InvalidGatewayAuditEvent();
  return value;
}

function oneOf<T extends string>(value: unknown, choices: readonly T[]): T {
  if (typeof value !== 'string' || !choices.includes(value as T)) {
    throw new InvalidGatewayAuditEvent();
  }
  return value as T;
}

function identifiers(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > 1024) throw new InvalidGatewayAuditEvent();
  return value.map(identifier);
}

function optionalIdentifier(value: unknown): string | undefined {
  return value === undefined ? undefined : identifier(value);
}

function optionalBoolean(value: unknown): boolean | undefined {
  return value === undefined ? undefined : boolean(value);
}

function attemptDiagnostics(event: RecordValue, httpStatus: number | undefined) {
  const rawReason = event.diagnosticReason;
  const rawRetry = event.retryBlockedBy;
  const rawBodyShape = event.bodyShape;
  const rawContentType = event.contentTypeClass;
  if (rawReason === 'timeout' || rawRetry === 'client-abort') {
    if (
      event.outcome !== 'failed' ||
      httpStatus === 404 ||
      rawBodyShape !== undefined ||
      rawContentType !== undefined ||
      (rawRetry === 'client-abort' ? rawReason !== 'aborted' : rawReason !== 'timeout')
    )
      throw new InvalidGatewayAuditEvent();
    return {
      diagnosticReason: oneOf(rawReason, AUDIT_ATTEMPT_DIAGNOSTIC_REASONS),
      bodyShape: undefined,
      contentTypeClass: undefined,
      retryBlockedBy: oneOf(rawRetry, AUDIT_ATTEMPT_RETRY_BLOCKED_BY),
    };
  }
  const diagnosticReason =
    rawReason === undefined ? undefined : oneOf(rawReason, AUDIT_HTTP404_DIAGNOSTIC_REASONS);
  const bodyShape =
    rawBodyShape === undefined ? undefined : oneOf(rawBodyShape, AUDIT_HTTP404_BODY_SHAPES);
  const contentTypeClass =
    rawContentType === undefined
      ? undefined
      : oneOf(rawContentType, AUDIT_HTTP404_CONTENT_TYPE_CLASSES);
  const retryBlockedBy =
    rawRetry === undefined ? undefined : oneOf(rawRetry, AUDIT_HTTP404_RETRY_BLOCKED_BY);
  if (
    (diagnosticReason !== undefined ||
      bodyShape !== undefined ||
      contentTypeClass !== undefined ||
      retryBlockedBy !== undefined) &&
    (event.outcome !== 'failed' || (httpStatus !== undefined && httpStatus !== 404))
  )
    throw new InvalidGatewayAuditEvent();
  return { diagnosticReason, bodyShape, contentTypeClass, retryBlockedBy };
}

function policyVersions(value: unknown): { id: string; version: string }[] {
  if (!Array.isArray(value) || value.length > 1024) throw new InvalidGatewayAuditEvent();
  return value.map((entry: unknown) => {
    const policy = record(entry);
    return { id: identifier(policy.id), version: identifier(policy.version) };
  });
}

function decision(value: unknown): RecordValue {
  const input = record(value);
  const source = oneOf(input.source, ['jev', 'fallback', 'order'] as const);
  if (source === 'order') return { source };
  const model = optionalIdentifier(input.model);
  const confidence = input.confidence;
  if (
    confidence !== undefined &&
    (typeof confidence !== 'number' ||
      !Number.isFinite(confidence) ||
      confidence < 0 ||
      confidence > 1)
  ) {
    throw new InvalidGatewayAuditEvent();
  }
  if (source === 'jev' && (model === undefined || confidence === undefined)) {
    throw new InvalidGatewayAuditEvent();
  }
  const reason =
    source === 'fallback'
      ? oneOf(input.reason, [
          'unavailable',
          'invalid-response',
          'invalid-choice',
          'low-confidence',
        ] as const)
      : undefined;
  const usage = input.usage === undefined ? undefined : record(input.usage);
  return {
    source,
    ...(reason === undefined ? {} : { reason }),
    ...(model === undefined ? {} : { model }),
    ...(confidence === undefined ? {} : { confidence }),
    ...(usage === undefined
      ? {}
      : {
          usage: { inputTokens: count(usage.inputTokens), outputTokens: count(usage.outputTokens) },
        }),
  };
}

/** Owned events are closed data records, including nonenumerable and symbol keys. */
function ownedFields(value: unknown, keys: readonly string[]): RecordValue {
  const input = record(value);
  const prototype: unknown = Object.getPrototypeOf(input);
  if (prototype !== Object.prototype && prototype !== null) throw new InvalidGatewayAuditEvent();
  const actualKeys = Reflect.ownKeys(input);
  if (actualKeys.length !== keys.length) throw new InvalidGatewayAuditEvent();
  for (const key of actualKeys) {
    if (typeof key !== 'string' || !keys.includes(key)) throw new InvalidGatewayAuditEvent();
    const descriptor = Object.getOwnPropertyDescriptor(input, key);
    if (!descriptor || !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable)
      throw new InvalidGatewayAuditEvent();
  }
  return input;
}

function ownedArray(value: unknown, minimum: number, maximum = 1024): unknown[] {
  if (
    !Array.isArray(value) ||
    Object.getPrototypeOf(value) !== Array.prototype ||
    value.length < minimum ||
    value.length > maximum
  )
    throw new InvalidGatewayAuditEvent();
  if (Reflect.ownKeys(value).length !== value.length + 1) throw new InvalidGatewayAuditEvent();
  return Array.from({ length: value.length }, (_, index) => {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (!descriptor || !Object.hasOwn(descriptor, 'value') || !descriptor.enumerable)
      throw new InvalidGatewayAuditEvent();
    return descriptor.value as unknown;
  });
}

export const OWNED_JEV_FALLBACK_REASONS = [
  'invalid-request',
  'unauthorized',
  'rate-limited',
  'upstream-error',
  'unavailable',
  'state-limit',
  'invalid-options',
  'invalid-response',
  'invalid-thresholds',
  'below-threshold',
  'timeout',
  'jev-error',
  'single-candidate',
  'tool-continuation',
  'disabled',
  'circuit-open',
] as const;

export type OwnedJevFallbackReason = (typeof OWNED_JEV_FALLBACK_REASONS)[number];

export const JEV_FAILURE_STAGES = [
  'config-read',
  'client-missing',
  'endpoint',
  'state',
  'shortlist',
  'target-resolution',
  'credential-snapshot',
  'credential-read',
  'request-setup',
  'transport',
  'response',
  'abort',
  'timeout',
  'unknown',
] as const;

export type JevFailureStage = (typeof JEV_FAILURE_STAGES)[number];

const OWNED_JEV_SHORTLIST_REASONS = [
  'candidate-limit',
  'state-limit',
  'candidate-and-state-limit',
] as const;

export function validJevShortlistInvariant(
  eligibleCount: number,
  shortlistedCount: number,
  omittedCount: number,
  reason: unknown,
): boolean {
  if (
    reason !== 'candidate-limit' &&
    reason !== 'state-limit' &&
    reason !== 'candidate-and-state-limit'
  )
    return false;
  if (
    !Number.isSafeInteger(eligibleCount) ||
    !Number.isSafeInteger(shortlistedCount) ||
    !Number.isSafeInteger(omittedCount) ||
    eligibleCount < 2 ||
    eligibleCount > 8192 ||
    shortlistedCount < 0 ||
    shortlistedCount > MAX_LEGACY_JEV_OPTIONS ||
    shortlistedCount > eligibleCount ||
    omittedCount < 1 ||
    shortlistedCount + omittedCount !== eligibleCount
  )
    return false;
  const isValidForCap = (cap: number) =>
    (reason === 'candidate-limit' && eligibleCount > cap && shortlistedCount === cap) ||
    (reason === 'state-limit' && eligibleCount <= cap && shortlistedCount < eligibleCount) ||
    (reason === 'candidate-and-state-limit' && eligibleCount > cap && shortlistedCount < cap);
  return isValidForCap(MAX_JEV_OPTIONS) || isValidForCap(MAX_LEGACY_JEV_OPTIONS);
}

const OWNED_JEV_FAILURE_REASONS = [
  'invalid-request',
  'unauthorized',
  'rate-limited',
  'upstream-error',
  'unavailable',
  'state-limit',
  'invalid-options',
  'invalid-response',
  'invalid-thresholds',
  'timeout',
  'jev-error',
] as const;

function validJevFailureStageRow(
  strategy: unknown,
  selection: unknown,
  fallbackReason: unknown,
  failureStage: JevFailureStage,
): boolean {
  if (strategy !== 'jev-research' || selection !== 'deterministic-fallback') return false;
  if (fallbackReason === undefined) return failureStage === 'unknown';
  return (
    typeof fallbackReason === 'string' &&
    (OWNED_JEV_FAILURE_REASONS as readonly string[]).includes(fallbackReason)
  );
}

function ownedHttpStatus(value: unknown): number {
  const status = count(value);
  if (status < 100 || status > 599) throw new InvalidGatewayAuditEvent();
  return status;
}

function optionalUnitNumber(value: unknown, name: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1)
    throw new InvalidGatewayAuditEvent();
  void name;
  return value;
}

function optionalMarginNumber(value: unknown): number | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < -1 || value > 1)
    throw new InvalidGatewayAuditEvent();
  return value;
}

function optionalBoundedCount(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  return count(value);
}

function optionalShortlistCount(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  const shortlistCount = count(value);
  if (shortlistCount > MAX_JEV_OPTIONS) throw new InvalidGatewayAuditEvent();
  return shortlistCount;
}

function optionalJevFailureStage(value: unknown): JevFailureStage | undefined {
  if (value === undefined) return undefined;
  return oneOf(value, JEV_FAILURE_STAGES);
}

const JEV_BUDGET_CAPS = ['state-chars', 'head', 'rendered', 'options'] as const;
const JEV_JUDGMENT_OUTCOMES = ['answered', 'service_error_only', 'unknown'] as const;
const JEV_SELECTION_OPTION_ID_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,15}$/u;
const JEV_SELECTION_SNAPSHOT_KEYS = [
  'taskTier',
  'speed',
  'reliability',
  'estimatedCost',
  'vision',
  'localRemaining',
  'providerRemaining',
  'room',
  'warmth',
] as const;
const JEV_TASK_TIERS = ['high', 'mid', 'low', 'unk'] as const;
const JEV_SPEED_BUCKETS = ['fast', 'slow', 'unk'] as const;
const JEV_RELIABILITY_BUCKETS = ['good', 'poor', 'unk'] as const;
const JEV_COST_BUCKETS = ['low', 'mid', 'high', 'unk'] as const;
const JEV_VISION_BUCKETS = ['verified', 'no', 'unk'] as const;
const JEV_LEFT_BUCKETS = ['high', 'low', 'out', 'unk'] as const;
const JEV_ROOM_BUCKETS = ['wide', 'near', 'unk'] as const;
const JEV_WARMTH_BUCKETS = ['yes', 'no', 'unk'] as const;

function ownedSelectionOptionSnapshot(value: unknown): RecordValue {
  const input = ownedFields(value, JEV_SELECTION_SNAPSHOT_KEYS);
  return {
    taskTier: oneOf(input.taskTier, JEV_TASK_TIERS),
    speed: oneOf(input.speed, JEV_SPEED_BUCKETS),
    reliability: oneOf(input.reliability, JEV_RELIABILITY_BUCKETS),
    estimatedCost: oneOf(input.estimatedCost, JEV_COST_BUCKETS),
    vision: oneOf(input.vision, JEV_VISION_BUCKETS),
    localRemaining: oneOf(input.localRemaining, JEV_LEFT_BUCKETS),
    providerRemaining: oneOf(input.providerRemaining, JEV_LEFT_BUCKETS),
    room: oneOf(input.room, JEV_ROOM_BUCKETS),
    warmth: oneOf(input.warmth, JEV_WARMTH_BUCKETS),
  };
}

function ownedSelectionOptions(value: unknown): RecordValue {
  const input = ownedFields(value, ['version', 'optionIds', 'options', 'selectedIndex']);
  if (input.version !== 3) throw new InvalidGatewayAuditEvent();
  const optionIdsRaw = ownedArray(input.optionIds, 2, MAX_JEV_OPTIONS);
  const optionsRaw = ownedArray(input.options, 2, MAX_JEV_OPTIONS);
  if (optionIdsRaw.length !== optionsRaw.length) throw new InvalidGatewayAuditEvent();
  const optionIds: string[] = [];
  for (const entry of optionIdsRaw) {
    if (typeof entry !== 'string' || !JEV_SELECTION_OPTION_ID_PATTERN.test(entry))
      throw new InvalidGatewayAuditEvent();
    if (entry !== String.fromCharCode(65 + optionIds.length)) throw new InvalidGatewayAuditEvent();
    optionIds.push(entry);
  }
  const options = optionsRaw.map(ownedSelectionOptionSnapshot);
  const selectedIndexRaw = input.selectedIndex;
  let selectedIndex: number | null;
  if (selectedIndexRaw === null) selectedIndex = null;
  else {
    selectedIndex = count(selectedIndexRaw);
    if (selectedIndex >= optionIds.length) throw new InvalidGatewayAuditEvent();
  }
  return { version: 3, optionIds, options, selectedIndex };
}

function validateSelectionOptionsContext(
  source: Record<string, unknown>,
  selectionOptions: RecordValue,
): void {
  const fallbackReason = Object.hasOwn(source, 'jevFallbackReason')
    ? source.jevFallbackReason
    : undefined;
  if (
    fallbackReason === 'single-candidate' ||
    fallbackReason === 'tool-continuation' ||
    fallbackReason === 'disabled' ||
    fallbackReason === 'circuit-open'
  )
    throw new InvalidGatewayAuditEvent();
  if (
    source.strategy !== 'jev-research' ||
    (typeof source.jevFailureStage === 'string' &&
      [
        'config-read',
        'client-missing',
        'endpoint',
        'state',
        'shortlist',
        'target-resolution',
        'credential-snapshot',
        'credential-read',
        'request-setup',
      ].includes(source.jevFailureStage)) ||
    (selectionOptions.selectedIndex !== null &&
      (fallbackReason !== undefined ||
        Object.hasOwn(source, 'jevFailureStage') ||
        source.selection !== 'strategy'))
  )
    throw new InvalidGatewayAuditEvent();
  const optionIds = selectionOptions.optionIds;
  const optionCount = Array.isArray(optionIds) ? optionIds.length : -1;
  if (Object.hasOwn(source, 'shortlist')) {
    const shortlist = ownedShortlist(source.shortlist);
    if (
      shortlist.shortlistedCount !== optionCount ||
      (Object.hasOwn(source, 'jevCandidateCount') &&
        count(shortlist.eligibleCount) > count(source.jevCandidateCount))
    )
      throw new InvalidGatewayAuditEvent();
  }
  if (Object.hasOwn(source, 'shortlistCount')) {
    const shortlistCount = optionalShortlistCount(source.shortlistCount);
    if (shortlistCount !== undefined && shortlistCount !== optionCount)
      throw new InvalidGatewayAuditEvent();
  }
  if (Object.hasOwn(source, 'jevCandidateCount')) {
    const candidateCount = count(source.jevCandidateCount);
    if (candidateCount < optionCount) throw new InvalidGatewayAuditEvent();
  }
}

function ownedJevJudgment(value: unknown): RecordValue {
  const input = record(value);
  const keys = Reflect.ownKeys(input);
  const allowed = new Set([
    'outcome',
    'reason',
    'topProbability',
    'selectedProbability',
    'margin',
    'minProbability',
    'minMargin',
    'latencyMs',
    'httpStatus',
    'retryEnabled',
    'retryTriggered',
    'descriptorCount',
    'budgetCap',
  ]);
  for (const key of keys) {
    if (typeof key !== 'string' || !allowed.has(key)) throw new InvalidGatewayAuditEvent();
  }
  const outcome = oneOf(input.outcome, JEV_JUDGMENT_OUTCOMES);
  const reason =
    input.reason === undefined
      ? undefined
      : typeof input.reason === 'string' &&
          input.reason.length > 0 &&
          input.reason.length <= 64 &&
          !/[\p{Cc}]/u.test(input.reason)
        ? input.reason
        : (() => {
            throw new InvalidGatewayAuditEvent();
          })();
  return {
    outcome,
    ...(reason === undefined ? {} : { reason }),
    ...(optionalUnitNumber(input.topProbability, 'topProbability') === undefined
      ? {}
      : { topProbability: optionalUnitNumber(input.topProbability, 'topProbability') }),
    ...(optionalUnitNumber(input.selectedProbability, 'selectedProbability') === undefined
      ? {}
      : {
          selectedProbability: optionalUnitNumber(input.selectedProbability, 'selectedProbability'),
        }),
    ...(optionalMarginNumber(input.margin) === undefined
      ? {}
      : { margin: optionalMarginNumber(input.margin) }),
    ...(optionalUnitNumber(input.minProbability, 'minProbability') === undefined
      ? {}
      : { minProbability: optionalUnitNumber(input.minProbability, 'minProbability') }),
    ...(optionalUnitNumber(input.minMargin, 'minMargin') === undefined
      ? {}
      : { minMargin: optionalUnitNumber(input.minMargin, 'minMargin') }),
    ...(optionalBoundedCount(input.latencyMs) === undefined
      ? {}
      : { latencyMs: optionalBoundedCount(input.latencyMs) }),
    ...(input.httpStatus === undefined ? {} : { httpStatus: ownedHttpStatus(input.httpStatus) }),
    ...(input.retryEnabled === undefined ? {} : { retryEnabled: boolean(input.retryEnabled) }),
    ...(input.retryTriggered === undefined
      ? {}
      : { retryTriggered: boolean(input.retryTriggered) }),
    ...(optionalBoundedCount(input.descriptorCount) === undefined
      ? {}
      : { descriptorCount: optionalBoundedCount(input.descriptorCount) }),
    ...(input.budgetCap === undefined
      ? {}
      : { budgetCap: oneOf(input.budgetCap, JEV_BUDGET_CAPS) }),
  };
}

function ownedShortlist(value: unknown): RecordValue {
  const input = ownedFields(value, ['eligibleCount', 'shortlistedCount', 'omittedCount', 'reason']);
  const eligibleCount = count(input.eligibleCount);
  const shortlistedCount = count(input.shortlistedCount);
  const omittedCount = count(input.omittedCount);
  const reason = oneOf(input.reason, OWNED_JEV_SHORTLIST_REASONS);
  if (!validJevShortlistInvariant(eligibleCount, shortlistedCount, omittedCount, reason)) {
    throw new InvalidGatewayAuditEvent();
  }
  return { eligibleCount, shortlistedCount, omittedCount, reason };
}

/** Validate stored owned details before flattening can overwrite reserved attribution keys. */
export function validateOwnedAuditDetails(kind: unknown, value: unknown): void {
  if (kind === 'owned-selection-started')
    ownedFields(value, ['routeVersion', 'modelAlias', 'candidateIds']);
  else if (kind === 'owned-selection') {
    const input = record(value);
    const optionalNames = [
      'shortlist',
      'jevFallbackReason',
      'jevHttpStatus',
      'topProbability',
      'selectedProbability',
      'margin',
      'minProbability',
      'minMargin',
      'latencyMs',
      'firstRejectedCount',
      'budgetCap',
      'jevCandidateCount',
      'shortlistCount',
      'jevFailureStage',
      'selectionOptions',
    ] as const;
    const optionalKeys = optionalNames.filter((key) => Object.hasOwn(input, key));
    ownedFields(value, [
      'routeVersion',
      'modelAlias',
      'candidateId',
      'selection',
      'strategy',
      ...optionalKeys,
    ]);
    if (Object.hasOwn(input, 'shortlist')) ownedShortlist(input.shortlist);
    if (Object.hasOwn(input, 'jevFallbackReason'))
      oneOf(input.jevFallbackReason, OWNED_JEV_FALLBACK_REASONS);
    if (Object.hasOwn(input, 'jevHttpStatus')) ownedHttpStatus(input.jevHttpStatus);
    if (Object.hasOwn(input, 'topProbability'))
      optionalUnitNumber(input.topProbability, 'topProbability');
    if (Object.hasOwn(input, 'selectedProbability'))
      optionalUnitNumber(input.selectedProbability, 'selectedProbability');
    if (Object.hasOwn(input, 'margin')) optionalMarginNumber(input.margin);
    if (Object.hasOwn(input, 'minProbability'))
      optionalUnitNumber(input.minProbability, 'minProbability');
    if (Object.hasOwn(input, 'minMargin')) optionalUnitNumber(input.minMargin, 'minMargin');
    if (Object.hasOwn(input, 'latencyMs')) count(input.latencyMs);
    if (Object.hasOwn(input, 'firstRejectedCount')) count(input.firstRejectedCount);
    if (Object.hasOwn(input, 'budgetCap')) oneOf(input.budgetCap, JEV_BUDGET_CAPS);
    if (Object.hasOwn(input, 'jevCandidateCount')) count(input.jevCandidateCount);
    if (Object.hasOwn(input, 'shortlistCount')) optionalShortlistCount(input.shortlistCount);
    if (Object.hasOwn(input, 'jevFailureStage')) {
      const failureStage = optionalJevFailureStage(input.jevFailureStage);
      if (
        failureStage === undefined ||
        !validJevFailureStageRow(
          input.strategy,
          input.selection,
          Object.hasOwn(input, 'jevFallbackReason') ? input.jevFallbackReason : undefined,
          failureStage,
        )
      )
        throw new InvalidGatewayAuditEvent();
    }
    if (Object.hasOwn(input, 'selectionOptions')) {
      const selectionOptions = ownedSelectionOptions(input.selectionOptions);
      validateSelectionOptionsContext(input, selectionOptions);
    }
  } else if (kind === 'owned-denied') ownedFields(value, ['routeVersion', 'modelAlias', 'reason']);
}

function ownedDetails(event: RecordValue): RecordValue {
  const common = [
    'kind',
    'requestId',
    'principalId',
    'credentialId',
    'policyVersions',
    'routeVersion',
    'modelAlias',
  ];
  const selectionOptionalNames = [
    'shortlist',
    'jevFallbackReason',
    'jevHttpStatus',
    'topProbability',
    'selectedProbability',
    'margin',
    'minProbability',
    'minMargin',
    'latencyMs',
    'firstRejectedCount',
    'budgetCap',
    'jevCandidateCount',
    'shortlistCount',
    'jevFailureStage',
    'selectionOptions',
  ] as const;
  const selectionOptional =
    event.kind === 'owned-selection'
      ? selectionOptionalNames.filter((key) => Object.hasOwn(event, key))
      : [];
  const fields =
    event.kind === 'owned-selection-started'
      ? ['candidateIds']
      : event.kind === 'owned-selection'
        ? ['candidateId', 'selection', 'strategy', ...selectionOptional]
        : ['reason'];
  ownedFields(event, [...common, ...fields]);
  for (const entry of ownedArray(event.policyVersions, 0)) ownedFields(entry, ['id', 'version']);
  const base = {
    routeVersion: identifier(event.routeVersion),
    modelAlias: identifier(event.modelAlias),
  };
  if (event.kind === 'owned-selection-started') {
    const candidateIds = ownedArray(event.candidateIds, 1, 8192).map(identifier);
    if (new Set(candidateIds).size !== candidateIds.length) throw new InvalidGatewayAuditEvent();
    return { ...base, candidateIds };
  }
  if (event.kind === 'owned-selection') {
    if (Object.hasOwn(event, 'jevFailureStage')) {
      const failureStage = optionalJevFailureStage(event.jevFailureStage);
      if (
        failureStage === undefined ||
        !validJevFailureStageRow(
          event.strategy,
          event.selection,
          Object.hasOwn(event, 'jevFallbackReason') ? event.jevFallbackReason : undefined,
          failureStage,
        )
      )
        throw new InvalidGatewayAuditEvent();
    }
    return {
      ...base,
      candidateId: identifier(event.candidateId),
      selection: oneOf(event.selection, ['strategy', 'deterministic-fallback'] as const),
      strategy: oneOf(event.strategy, [
        'administrator-priority',
        'jev-research',
        'custom',
      ] as const),
      ...(Object.hasOwn(event, 'shortlist') ? { shortlist: ownedShortlist(event.shortlist) } : {}),
      ...(Object.hasOwn(event, 'jevFallbackReason')
        ? { jevFallbackReason: oneOf(event.jevFallbackReason, OWNED_JEV_FALLBACK_REASONS) }
        : {}),
      ...(Object.hasOwn(event, 'jevHttpStatus')
        ? { jevHttpStatus: ownedHttpStatus(event.jevHttpStatus) }
        : {}),
      ...(Object.hasOwn(event, 'topProbability')
        ? { topProbability: optionalUnitNumber(event.topProbability, 'topProbability') }
        : {}),
      ...(Object.hasOwn(event, 'selectedProbability')
        ? {
            selectedProbability: optionalUnitNumber(
              event.selectedProbability,
              'selectedProbability',
            ),
          }
        : {}),
      ...(Object.hasOwn(event, 'margin') ? { margin: optionalMarginNumber(event.margin) } : {}),
      ...(Object.hasOwn(event, 'minProbability')
        ? { minProbability: optionalUnitNumber(event.minProbability, 'minProbability') }
        : {}),
      ...(Object.hasOwn(event, 'minMargin')
        ? { minMargin: optionalUnitNumber(event.minMargin, 'minMargin') }
        : {}),
      ...(Object.hasOwn(event, 'latencyMs') ? { latencyMs: count(event.latencyMs) } : {}),
      ...(Object.hasOwn(event, 'firstRejectedCount')
        ? { firstRejectedCount: count(event.firstRejectedCount) }
        : {}),
      ...(Object.hasOwn(event, 'budgetCap')
        ? { budgetCap: oneOf(event.budgetCap, JEV_BUDGET_CAPS) }
        : {}),
      ...(Object.hasOwn(event, 'jevCandidateCount')
        ? { jevCandidateCount: count(event.jevCandidateCount) }
        : {}),
      ...(Object.hasOwn(event, 'shortlistCount')
        ? { shortlistCount: optionalShortlistCount(event.shortlistCount) }
        : {}),
      ...(Object.hasOwn(event, 'jevFailureStage')
        ? { jevFailureStage: optionalJevFailureStage(event.jevFailureStage) }
        : {}),
      ...(() => {
        if (!Object.hasOwn(event, 'selectionOptions')) return {};
        const selectionOptions = ownedSelectionOptions(event.selectionOptions);
        validateSelectionOptionsContext(event, selectionOptions);
        return { selectionOptions };
      })(),
    };
  }
  return {
    ...base,
    reason: oneOf(event.reason, ['no-candidates', 'configuration', 'reservation'] as const),
  };
}

function details(event: RecordValue): RecordValue {
  switch (event.kind) {
    case 'reservation': {
      const attemptId = optionalIdentifier(event.attemptId);
      const evidenceId = optionalIdentifier(event.evidenceId);
      return {
        modelAlias: identifier(event.modelAlias),
        action: oneOf(event.action, [
          'admitted',
          'denied',
          'intent',
          'handoff',
          'completed',
          'expired',
          'reconciled',
          'overrun',
        ] as const),
        ...(attemptId === undefined ? {} : { attemptId }),
        ...(evidenceId === undefined ? {} : { evidenceId }),
      };
    }

    case 'owned-selection-started':
    case 'owned-selection':
    case 'owned-denied':
      return ownedDetails(event);
    case 'management-auth-denied':
    case 'management-auth-unavailable':
      return { operation: oneOf(event.operation, ['issue', 'revoke'] as const) };
    case 'stream-interrupted':
      return {
        routeVersion: identifier(event.routeVersion),
        modelAlias: identifier(event.modelAlias),
        outcome: oneOf(event.outcome, ['cancelled', 'failed'] as const),
        upstreamCompleted: boolean(event.upstreamCompleted),
      };
    case 'auth-denied':
    case 'auth-unavailable':
    case 'model-list-unavailable':
    case 'model-read-unavailable':
      return {};
    case 'route-unavailable':
      return { modelAlias: identifier(event.modelAlias) };
    case 'models-listed':
    case 'models-counted':
      return { count: count(event.count) };
    case 'model-read': {
      const resultCount = count(event.count);
      if (resultCount > 1) throw new InvalidGatewayAuditEvent();
      return { count: resultCount };
    }
    case 'usage-read':
      return {
        targetPrincipalId: principalReference(event.targetPrincipalId),
        count: count(event.count),
        mode: oneOf(event.mode, ['self', 'all'] as const),
      };
    case 'usage-read-denied':
    case 'usage-read-unavailable':
      return {
        targetPrincipalId: principalReference(event.targetPrincipalId),
        mode: oneOf(event.mode, ['self', 'all'] as const),
      };
    case 'audit-history-read':
      return {
        targetPrincipalId: principalReference(event.targetPrincipalId),
        count: count(event.count),
      };
    case 'audit-history-read-denied':
    case 'audit-history-read-unavailable':
      return { targetPrincipalId: principalReference(event.targetPrincipalId) };
    case 'request-denied': {
      const modelAlias = optionalIdentifier(event.modelAlias);
      return {
        reason: oneOf(event.reason, ['invalid-request', 'unknown-model', 'configuration'] as const),
        ...(modelAlias === undefined ? {} : { modelAlias }),
      };
    }
    case 'denied':
      return {
        routeVersion: identifier(event.routeVersion),
        modelAlias: identifier(event.modelAlias),
        reason: oneOf(event.reason, ['no-candidates', 'limit', 'secret-unavailable'] as const),
      };
    case 'selection-started':
      return {
        routeVersion: identifier(event.routeVersion),
        modelAlias: identifier(event.modelAlias),
        eligibleCandidateIds: identifiers(event.eligibleCandidateIds),
      };
    case 'decision':
      return {
        routeVersion: identifier(event.routeVersion),
        modelAlias: identifier(event.modelAlias),
        candidateId: identifier(event.candidateId),
        decision: decision(event.decision),
      };
    case 'attempt': {
      const failureCategory =
        event.failureCategory === undefined
          ? undefined
          : oneOf(event.failureCategory, [
              'rate-limit',
              'server-error',
              'timeout',
              'other',
            ] as const);
      const possiblyBilled = optionalBoolean(event.possiblyBilled);
      const outcome = oneOf(event.outcome, ['succeeded', 'failed'] as const);
      const rawHttpStatus = event.httpStatus;
      let httpStatus: number | undefined;
      if (rawHttpStatus !== undefined) {
        if (
          typeof rawHttpStatus !== 'number' ||
          !Number.isSafeInteger(rawHttpStatus) ||
          rawHttpStatus < 100 ||
          rawHttpStatus > 599
        )
          throw new InvalidGatewayAuditEvent();
        if (outcome === 'succeeded' && rawHttpStatus !== 200) throw new InvalidGatewayAuditEvent();
        httpStatus = rawHttpStatus;
      }
      const { diagnosticReason, bodyShape, contentTypeClass, retryBlockedBy } = attemptDiagnostics(
        event,
        httpStatus,
      );
      return {
        routeVersion: identifier(event.routeVersion),
        modelAlias: identifier(event.modelAlias),
        candidateId: identifier(event.candidateId),
        outcome,
        ...(failureCategory === undefined ? {} : { failureCategory }),
        ...(possiblyBilled === undefined ? {} : { possiblyBilled }),
        ...(httpStatus === undefined ? {} : { httpStatus }),
        ...(diagnosticReason === undefined ? {} : { diagnosticReason }),
        ...(bodyShape === undefined ? {} : { bodyShape }),
        ...(contentTypeClass === undefined ? {} : { contentTypeClass }),
        ...(retryBlockedBy === undefined ? {} : { retryBlockedBy }),
        ...(event.jevJudgment === undefined
          ? {}
          : { jevJudgment: ownedJevJudgment(event.jevJudgment) }),
      };
    }
    case 'delegated-denied':
      return {
        routeVersion: identifier(event.routeVersion),
        modelAlias: identifier(event.modelAlias),
        reason: oneOf(event.reason, [
          'no-candidates',
          'mapping-unavailable',
          'limit',
          'configuration',
        ] as const),
      };
    case 'delegated-selection':
      return {
        routeVersion: identifier(event.routeVersion),
        modelAlias: identifier(event.modelAlias),
        upstreamModelId: identifier(event.upstreamModelId),
        candidateIds: identifiers(event.candidateIds),
        authorizedProviderSlugs: identifiers(event.authorizedProviderSlugs),
      };
    case 'delegated-attempt': {
      const failureCategory =
        event.failureCategory === undefined
          ? undefined
          : oneOf(event.failureCategory, [
              'configuration',
              'credential',
              'rate-limit',
              'server-error',
              'timeout',
              'upstream',
            ] as const);
      const possiblyBilled = optionalBoolean(event.possiblyBilled);
      const outcome = oneOf(event.outcome, ['succeeded', 'failed'] as const);
      const httpStatus = event.httpStatus;
      if (httpStatus !== undefined && (outcome !== 'succeeded' || httpStatus !== 200))
        throw new InvalidGatewayAuditEvent();
      const { diagnosticReason, bodyShape, contentTypeClass, retryBlockedBy } = attemptDiagnostics(
        event,
        httpStatus,
      );
      return {
        routeVersion: identifier(event.routeVersion),
        modelAlias: identifier(event.modelAlias),
        upstreamModelId: identifier(event.upstreamModelId),
        candidateIds: identifiers(event.candidateIds),
        authorizedProviderSlugs: identifiers(event.authorizedProviderSlugs),
        outcome,
        ...(failureCategory === undefined ? {} : { failureCategory }),
        ...(possiblyBilled === undefined ? {} : { possiblyBilled }),
        ...(httpStatus === undefined ? {} : { httpStatus: 200 as const }),
        ...(diagnosticReason === undefined ? {} : { diagnosticReason }),
        ...(bodyShape === undefined ? {} : { bodyShape }),
        ...(contentTypeClass === undefined ? {} : { contentTypeClass }),
        ...(retryBlockedBy === undefined ? {} : { retryBlockedBy }),
      };
    }
    case 'usage-handoff-failed': {
      const candidate = Array.isArray(event.candidateIds)
        ? { candidateIds: identifiers(event.candidateIds) }
        : { candidateId: identifier(event.candidateId) };
      return {
        routeVersion: identifier(event.routeVersion),
        modelAlias: identifier(event.modelAlias),
        attemptId: identifier(event.attemptId),
        ...candidate,
        outcome: oneOf(event.outcome, ['succeeded', 'failed'] as const),
        possiblyBilled: boolean(event.possiblyBilled),
      };
    }
    default:
      throw new InvalidGatewayAuditEvent();
  }
}

/** Project one known metadata event; never serialize the caller's object wholesale. */
export function projectGatewayAuditEvent(value: unknown, now: number) {
  const event = record(value);
  if (!Number.isSafeInteger(now) || now < 0) throw new InvalidGatewayAuditEvent();
  const kind = identifier(event.kind);
  const requestId = identifier(event.requestId);
  const projectedDetails = details(event);
  const anonymous =
    kind === 'auth-denied' ||
    kind === 'auth-unavailable' ||
    kind === 'management-auth-denied' ||
    kind === 'management-auth-unavailable';
  const principalId = anonymous ? null : principalReference(event.principalId);
  const credentialId = anonymous ? null : credentialIdentifier(event.credentialId);
  const versions = anonymous ? null : policyVersions(event.policyVersions);
  return {
    occurredAt: now,
    kind,
    requestId,
    principalId,
    credentialId,
    policyVersions: versions,
    details: projectedDetails,
  };
}
