/**
 * Pure, deterministic administrator-reviewed retention and ZDR evidence model.
 *
 * This module is intentionally separate from provider-catalog defaults,
 * discovered inventory, modality metadata and successful-call observations.
 * Every provider remains unverified until dated vendor evidence is reviewed.
 */

export const RETENTION_POSTURES = ['verified_zdr', 'retains', 'unknown'] as const;
export type RetentionPosture = (typeof RETENTION_POSTURES)[number];

export const TRAINING_POLICIES = ['no_training', 'may_train', 'unknown'] as const;
export type TrainingPolicy = (typeof TRAINING_POLICIES)[number];

export const COLLECTION_POLICIES = ['no_collection', 'may_collect', 'unknown'] as const;
export type CollectionPolicy = (typeof COLLECTION_POLICIES)[number];

export const CACHE_POLICIES = ['no_persistent_cache', 'persistent_allowed', 'unknown'] as const;
export type CachePolicy = (typeof CACHE_POLICIES)[number];

export const DEFAULT_UNVERIFIED_PROVIDER_KINDS = [
  'nvidia',
  'ollama',
  'zhipu',
  'groq',
  'google',
  'mistral',
] as const;
export type DefaultUnverifiedProviderKind = (typeof DEFAULT_UNVERIFIED_PROVIDER_KINDS)[number];

export const DEFAULT_RETENTION_POSTURES: Readonly<
  Record<DefaultUnverifiedProviderKind, RetentionPosture>
> = Object.freeze({
  nvidia: 'unknown',
  ollama: 'unknown',
  zhipu: 'unknown',
  groq: 'unknown',
  google: 'unknown',
  mistral: 'unknown',
});

export interface RetentionTarget {
  readonly providerKind: string;
  readonly origin: string;
  readonly path: string;
  readonly operation: string;
  readonly accountId: string;
  readonly credentialRevision: string | number;
  readonly upstreamModelId: string;
  readonly modelVersion: string | null;
  readonly region: string;
  readonly tierOrPlan: string;
}

export interface RetentionAttestation extends RetentionTarget {
  readonly attestationId: string;
  readonly posture: RetentionPosture;
  readonly trainingPolicy: TrainingPolicy;
  readonly collectionPolicy: CollectionPolicy;
  readonly cachePolicy: CachePolicy;
  readonly evidenceUrl: string;
  readonly contractRevision: string;
  readonly reviewer: string;
  readonly verifiedAt: string;
  readonly expiresAt: string;
  readonly revokedAt: string | null;
  readonly generation: number;
}

export type RetentionReasonCode =
  | 'retention_not_required'
  | 'zdr_verified'
  | 'invalid_input'
  | 'invalid_target'
  | 'zdr_evidence_missing'
  | 'zdr_evidence_invalid'
  | 'zdr_evidence_conflict'
  | 'zdr_evidence_revoked'
  | 'zdr_evidence_expired'
  | 'zdr_evidence_not_yet_valid'
  | 'zdr_evidence_mismatch'
  | 'zdr_posture_not_verified'
  | 'zdr_training_not_prohibited'
  | 'zdr_collection_not_prohibited'
  | 'zdr_cache_not_prohibited';

export interface RetentionEligibility {
  readonly allowed: boolean;
  readonly reasonCode: RetentionReasonCode;
  readonly posture: RetentionPosture;
  readonly zdrVerified: boolean;
  readonly requireZdr: boolean;
  readonly attestationId?: string;
  readonly generation?: number;
}

export interface RetentionEvaluationOptions {
  readonly nowMs: number;
  readonly requireZdr: boolean;
  readonly auxiliaryKind?: string;
}

export const CREDENTIAL_REVISION_KINDS = ['string', 'number'] as const;
export type CredentialRevisionKind = (typeof CREDENTIAL_REVISION_KINDS)[number];

export interface EncodedCredentialRevision {
  readonly kind: CredentialRevisionKind;
  readonly value: string;
}

function isValidCredentialRevisionString(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 1 &&
    value.length <= 256 &&
    value === value.trim() &&
    !hasControlChars(value)
  );
}

export function encodeCredentialRevision(revision: string | number): EncodedCredentialRevision {
  if (isValidCredentialRevisionString(revision)) {
    return { kind: 'string', value: revision };
  }
  if (typeof revision === 'number' && Number.isSafeInteger(revision) && revision >= 0) {
    return { kind: 'number', value: String(revision) };
  }
  throw new RangeError(
    'credential revision must be a non-empty exact string or non-negative safe integer',
  );
}

export function decodeCredentialRevision(kind: string, value: string): string | number {
  if (kind === 'string') {
    if (!isValidCredentialRevisionString(value)) {
      throw new RangeError('encoded string credential revision is invalid');
    }
    return value;
  }
  if (kind === 'number') {
    if (typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/.test(value)) {
      throw new RangeError('encoded numeric credential revision is not canonical');
    }
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < 0 || String(parsed) !== value) {
      throw new RangeError('encoded numeric credential revision is out of range');
    }
    return parsed;
  }
  throw new RangeError('credential revision kind must be string or number');
}

export class RetentionEvidenceValidationError extends Error {
  readonly issues: readonly string[];

  constructor(issues: readonly string[]) {
    super(issues[0] ?? 'Invalid retention evidence');
    this.name = 'RetentionEvidenceValidationError';
    this.issues = Object.freeze([...issues]);
  }
}

const targetKeys = new Set([
  'providerKind',
  'origin',
  'path',
  'operation',
  'accountId',
  'credentialRevision',
  'upstreamModelId',
  'modelVersion',
  'region',
  'tierOrPlan',
]);

const attestationKeys = new Set([
  ...targetKeys,
  'attestationId',
  'posture',
  'trainingPolicy',
  'collectionPolicy',
  'cachePolicy',
  'evidenceUrl',
  'contractRevision',
  'reviewer',
  'verifiedAt',
  'expiresAt',
  'revokedAt',
  'generation',
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasControlChars(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

function isSafeTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function requireExactString(
  value: unknown,
  field: string,
  issues: string[],
  maxLength: number,
): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > maxLength ||
    value !== value.trim() ||
    hasControlChars(value)
  ) {
    issues.push(`${field} must be a non-empty exact string`);
    return '';
  }
  return value;
}

function isValidQualifiedDnsHostname(hostname: string): boolean {
  if (hostname.length === 0 || hostname.length > 253) return false;
  if (hostname.includes('[') || hostname.includes(']') || hostname.includes(':')) return false;
  const labels = hostname.split('.');
  if (labels.length < 2) return false;
  for (const label of labels) {
    if (
      label.length === 0 ||
      label.length > 63 ||
      !/^[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?$/.test(label)
    ) {
      return false;
    }
  }
  const tld = labels[labels.length - 1] ?? '';
  if (!/[A-Za-z]/.test(tld)) return false;
  if (/^(?:\d{1,3}\.){3}\d{1,3}$/.test(hostname)) return false;
  return true;
}

function isValidPortText(port: string): boolean {
  if (!/^[1-9][0-9]{0,4}$/.test(port)) return false;
  const value = Number(port);
  return value >= 1 && value <= 65535;
}

function parseRawHttpsAuthority(
  authority: string,
): { readonly host: string; readonly port?: string } | null {
  if (authority.length === 0 || authority.includes('[') || authority.includes(']')) return null;
  const colonIndex = authority.indexOf(':');
  if (colonIndex === -1) return { host: authority };
  if (authority.indexOf(':', colonIndex + 1) !== -1) return null;
  const host = authority.slice(0, colonIndex);
  const port = authority.slice(colonIndex + 1);
  if (!isValidPortText(port)) return null;
  return { host, port };
}

function rawHttpsAuthority(value: string): string | null {
  if (!value.startsWith('https://')) return null;
  const rest = value.slice('https://'.length);
  const boundary = rest.search(/[/?#]/);
  return boundary === -1 ? rest : rest.slice(0, boundary);
}

function requireHttpsOrigin(value: unknown, field: string, issues: string[]): string {
  if (
    typeof value !== 'string' ||
    value.length > 512 ||
    value !== value.trim() ||
    hasControlChars(value) ||
    !/^https:\/\/[^\s/?#@]+$/.test(value)
  ) {
    issues.push(`${field} must be a strict https origin without path, query, fragment or userinfo`);
    return '';
  }
  const authority = rawHttpsAuthority(value);
  const parts = authority === null ? null : parseRawHttpsAuthority(authority);
  if (parts === null || !isValidQualifiedDnsHostname(parts.host)) {
    issues.push(`${field} must use a qualified DNS hostname with an optional valid port`);
    return '';
  }
  try {
    const parsed = new URL(value);
    if (
      parsed.protocol !== 'https:' ||
      parsed.username !== '' ||
      parsed.password !== '' ||
      parsed.pathname !== '/' ||
      parsed.search !== '' ||
      parsed.hash !== '' ||
      parsed.hostname.toLowerCase() !== parts.host.toLowerCase() ||
      !isValidQualifiedDnsHostname(parsed.hostname)
    ) {
      throw new RangeError('invalid origin');
    }
  } catch {
    issues.push(`${field} must be a strict https origin without path, query, fragment or userinfo`);
    return '';
  }
  return value;
}

function requireHttpsUrl(value: unknown, field: string, issues: string[]): string {
  if (
    typeof value !== 'string' ||
    value.length > 512 ||
    !value.startsWith('https://') ||
    value !== value.trim() ||
    hasControlChars(value) ||
    !/^https:\/\/[^\s/?#@]+(?:[/?#][^\s]*)?$/.test(value)
  ) {
    issues.push(`${field} must be a valid https URL with a qualified DNS host`);
    return '';
  }
  const authority = rawHttpsAuthority(value);
  const parts = authority === null ? null : parseRawHttpsAuthority(authority);
  if (parts === null || !isValidQualifiedDnsHostname(parts.host)) {
    issues.push(`${field} must use a qualified DNS hostname with an optional valid port`);
    return '';
  }
  try {
    const parsed = new URL(value);
    if (
      parsed.protocol !== 'https:' ||
      parsed.username !== '' ||
      parsed.password !== '' ||
      parsed.hostname.toLowerCase() !== parts.host.toLowerCase() ||
      !isValidQualifiedDnsHostname(parsed.hostname)
    ) {
      issues.push(`${field} must be a valid https URL without credentials`);
      return '';
    }
  } catch {
    issues.push(`${field} must be a valid https URL with a qualified DNS host`);
    return '';
  }
  return value;
}

function requirePath(value: unknown, field: string, issues: string[]): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > 512 ||
    !value.startsWith('/') ||
    value !== value.trim() ||
    hasControlChars(value)
  ) {
    issues.push(`${field} must be an absolute path string`);
    return '';
  }
  return value;
}

function requireCredentialRevision(
  value: unknown,
  field: string,
  issues: string[],
): string | number {
  if (isValidCredentialRevisionString(value)) return value;
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  issues.push(`${field} must be an exact non-empty string or non-negative safe integer`);
  return '';
}

function requireModelVersion(value: unknown, field: string, issues: string[]): string | null {
  if (value === null) return null;
  return requireExactString(value, field, issues, 256);
}

function requireEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T,
  field: string,
  issues: string[],
): T {
  if (typeof value === 'string' && (allowed as readonly string[]).includes(value)) {
    return value as T;
  }
  issues.push(`${field} is invalid`);
  return fallback;
}

const timestampPattern =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/;

function parseTimestampMs(value: unknown): number {
  if (typeof value !== 'string') throw new RangeError('timestamp must be a string');
  const match = timestampPattern.exec(value);
  if (!match) throw new RangeError('timestamp must be strict ISO-8601 with timezone');
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const millisecond = Number((match[7] ?? '0').padEnd(3, '0'));
  const zone = match[8] ?? 'Z';
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) {
    throw new RangeError('timestamp components are invalid');
  }
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, millisecond);
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day ||
    date.getUTCHours() !== hour ||
    date.getUTCMinutes() !== minute ||
    date.getUTCSeconds() !== second
  ) {
    throw new RangeError('timestamp date is invalid');
  }
  let utcMs = date.getTime();
  if (zone !== 'Z') {
    const sign = zone.startsWith('+') ? 1 : -1;
    const offsetHours = Number(zone.slice(1, 3));
    const offsetMinutes = Number(zone.slice(4, 6));
    if (offsetHours > 23 || offsetMinutes > 59) throw new RangeError('timestamp offset is invalid');
    utcMs -= sign * (offsetHours * 60 + offsetMinutes) * 60_000;
  }
  if (!Number.isSafeInteger(utcMs) || utcMs < 0) throw new RangeError('timestamp is out of range');
  return utcMs;
}

function requireTimestamp(value: unknown, field: string, issues: string[]): string {
  try {
    parseTimestampMs(value);
    return value as string;
  } catch {
    issues.push(`${field} must be a valid strict ISO-8601 timestamp`);
    return '';
  }
}

function requireRevokedAt(value: unknown, field: string, issues: string[]): string | null {
  if (value === null) return null;
  return requireTimestamp(value, field, issues);
}

function validateTargetIssues(
  raw: unknown,
  checkUnknownKeys = true,
): {
  readonly target: RetentionTarget;
  readonly issues: readonly string[];
} {
  if (!isPlainObject(raw)) {
    return {
      target: {
        providerKind: '',
        origin: '',
        path: '',
        operation: '',
        accountId: '',
        credentialRevision: '',
        upstreamModelId: '',
        modelVersion: null,
        region: '',
        tierOrPlan: '',
      },
      issues: ['target must be an object'],
    };
  }
  const issues: string[] = [];
  if (checkUnknownKeys) {
    for (const key of Object.keys(raw)) {
      if (!targetKeys.has(key)) issues.push('target has unexpected field');
    }
  }
  const target: RetentionTarget = {
    providerKind: requireExactString(raw.providerKind, 'providerKind', issues, 128),
    origin: requireHttpsOrigin(raw.origin, 'origin', issues),
    path: requirePath(raw.path, 'path', issues),
    operation: requireExactString(raw.operation, 'operation', issues, 128),
    accountId: requireExactString(raw.accountId, 'accountId', issues, 256),
    credentialRevision: requireCredentialRevision(
      raw.credentialRevision,
      'credentialRevision',
      issues,
    ),
    upstreamModelId: requireExactString(raw.upstreamModelId, 'upstreamModelId', issues, 512),
    modelVersion: requireModelVersion(raw.modelVersion, 'modelVersion', issues),
    region: requireExactString(raw.region, 'region', issues, 128),
    tierOrPlan: requireExactString(raw.tierOrPlan, 'tierOrPlan', issues, 256),
  };
  return { target, issues };
}

function validateAttestationEntry(
  raw: unknown,
  index: number,
  issues: string[],
): RetentionAttestation | null {
  const label = `attestation[${index}]`;
  if (!isPlainObject(raw)) {
    issues.push(`${label} must be an object`);
    return null;
  }
  for (const key of Object.keys(raw)) {
    if (!attestationKeys.has(key)) issues.push(`${label} has unexpected field`);
  }
  const base = validateTargetIssues(raw, false);
  for (const issue of base.issues) issues.push(`${label}.${issue}`);
  const verifiedAt = requireTimestamp(raw.verifiedAt, `${label}.verifiedAt`, issues);
  const expiresAt = requireTimestamp(raw.expiresAt, `${label}.expiresAt`, issues);
  const revokedAt = requireRevokedAt(raw.revokedAt, `${label}.revokedAt`, issues);
  if (
    verifiedAt !== '' &&
    expiresAt !== '' &&
    parseTimestampMs(expiresAt) <= parseTimestampMs(verifiedAt)
  ) {
    issues.push(`${label}.expiresAt must be after verifiedAt`);
  }
  let generation = 0;
  if (
    typeof raw.generation !== 'number' ||
    !Number.isSafeInteger(raw.generation) ||
    raw.generation < 1
  ) {
    issues.push(`${label}.generation must be an integer >= 1`);
  } else {
    generation = raw.generation;
  }
  const evidenceUrl = requireHttpsUrl(raw.evidenceUrl, `${label}.evidenceUrl`, issues);
  const contractRevision = requireExactString(
    raw.contractRevision,
    `${label}.contractRevision`,
    issues,
    256,
  );
  const reviewer = requireExactString(raw.reviewer, `${label}.reviewer`, issues, 256);
  const attestationId = requireExactString(
    raw.attestationId,
    `${label}.attestationId`,
    issues,
    256,
  );
  const posture = requireEnum(
    raw.posture,
    RETENTION_POSTURES,
    'unknown',
    `${label}.posture`,
    issues,
  );
  const trainingPolicy = requireEnum(
    raw.trainingPolicy,
    TRAINING_POLICIES,
    'unknown',
    `${label}.trainingPolicy`,
    issues,
  );
  const collectionPolicy = requireEnum(
    raw.collectionPolicy,
    COLLECTION_POLICIES,
    'unknown',
    `${label}.collectionPolicy`,
    issues,
  );
  const cachePolicy = requireEnum(
    raw.cachePolicy,
    CACHE_POLICIES,
    'unknown',
    `${label}.cachePolicy`,
    issues,
  );
  return {
    attestationId,
    ...base.target,
    posture,
    trainingPolicy,
    collectionPolicy,
    cachePolicy,
    evidenceUrl,
    contractRevision,
    reviewer,
    verifiedAt,
    expiresAt,
    revokedAt,
    generation,
  };
}

export function validateRetentionAttestations(
  attestations: unknown,
): readonly RetentionAttestation[] {
  if (!Array.isArray(attestations)) {
    throw new RetentionEvidenceValidationError(['attestations must be an array']);
  }
  const issues: string[] = [];
  const validated: RetentionAttestation[] = [];
  for (let index = 0; index < attestations.length; index++) {
    const entry = validateAttestationEntry(attestations[index], index, issues);
    if (entry !== null) validated.push(entry);
  }
  if (issues.length > 0) throw new RetentionEvidenceValidationError(issues);
  return validated;
}

function validateTarget(raw: unknown): RetentionTarget {
  const { target, issues } = validateTargetIssues(raw);
  if (issues.length > 0) throw new RetentionEvidenceValidationError(issues);
  return target;
}

function isExactAuxiliary(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= 256 &&
    value === value.trim() &&
    !hasControlChars(value)
  );
}

function sameBinding(attestation: RetentionAttestation, target: RetentionTarget): boolean {
  return (
    attestation.providerKind === target.providerKind &&
    attestation.origin === target.origin &&
    attestation.path === target.path &&
    attestation.operation === target.operation &&
    attestation.accountId === target.accountId &&
    attestation.credentialRevision === target.credentialRevision &&
    attestation.upstreamModelId === target.upstreamModelId &&
    attestation.modelVersion === target.modelVersion &&
    attestation.region === target.region &&
    attestation.tierOrPlan === target.tierOrPlan
  );
}

function termSignature(attestation: RetentionAttestation): string {
  return JSON.stringify([
    attestation.posture,
    attestation.trainingPolicy,
    attestation.collectionPolicy,
    attestation.cachePolicy,
    attestation.evidenceUrl,
    attestation.contractRevision,
    attestation.reviewer,
    attestation.verifiedAt,
    attestation.expiresAt,
  ]);
}

function isStrictZdr(attestation: RetentionAttestation): boolean {
  return (
    attestation.posture === 'verified_zdr' &&
    attestation.trainingPolicy === 'no_training' &&
    attestation.collectionPolicy === 'no_collection' &&
    attestation.cachePolicy === 'no_persistent_cache'
  );
}

function isActiveAt(attestation: RetentionAttestation, nowMs: number): boolean {
  try {
    const verifiedAtMs = parseTimestampMs(attestation.verifiedAt);
    const expiresAtMs = parseTimestampMs(attestation.expiresAt);
    const revokedAtMs =
      attestation.revokedAt === null ? null : parseTimestampMs(attestation.revokedAt);
    return (
      (revokedAtMs === null || revokedAtMs > nowMs) && verifiedAtMs <= nowMs && expiresAtMs > nowMs
    );
  } catch {
    return false;
  }
}

function compareText(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function eligibility(
  allowed: boolean,
  reasonCode: RetentionReasonCode,
  requireZdr: boolean,
  posture: RetentionPosture,
  zdrVerified: boolean,
  attestationId?: string,
  generation?: number,
): RetentionEligibility {
  return {
    allowed,
    reasonCode,
    posture,
    zdrVerified,
    requireZdr,
    ...(attestationId === undefined ? {} : { attestationId }),
    ...(generation === undefined ? {} : { generation }),
  };
}

function failedEvaluation(
  reasonCode: RetentionReasonCode,
  requireZdr: boolean,
  posture: RetentionPosture = 'unknown',
): RetentionEligibility {
  return eligibility(false, reasonCode, requireZdr, posture, false);
}

export function evaluateRetentionEligibility(
  rawTarget: RetentionTarget,
  rawAttestations: readonly RetentionAttestation[] | null | undefined,
  options: RetentionEvaluationOptions,
): RetentionEligibility {
  if (
    !isPlainObject(options) ||
    !isSafeTimestamp(options.nowMs) ||
    typeof options.requireZdr !== 'boolean' ||
    (options.auxiliaryKind !== undefined && !isExactAuxiliary(options.auxiliaryKind))
  ) {
    return failedEvaluation('invalid_input', true);
  }
  const requireZdr = options.requireZdr;
  let target: RetentionTarget;
  try {
    target = validateTarget(rawTarget);
  } catch {
    return failedEvaluation('invalid_target', requireZdr);
  }

  if (rawAttestations === undefined || rawAttestations === null) {
    if (requireZdr) return failedEvaluation('zdr_evidence_missing', true);
    return eligibility(true, 'retention_not_required', false, 'unknown', false);
  }
  if (!Array.isArray(rawAttestations)) {
    if (requireZdr) return failedEvaluation('zdr_evidence_invalid', true);
    return eligibility(true, 'retention_not_required', false, 'unknown', false);
  }
  if (rawAttestations.length === 0) {
    if (requireZdr) return failedEvaluation('zdr_evidence_missing', true);
    return eligibility(true, 'retention_not_required', false, 'unknown', false);
  }

  let attestations: readonly RetentionAttestation[];
  try {
    attestations = validateRetentionAttestations(rawAttestations);
  } catch {
    if (requireZdr) return failedEvaluation('zdr_evidence_invalid', true);
    return eligibility(true, 'retention_not_required', false, 'unknown', false);
  }

  const auxiliaryKind = options.auxiliaryKind;
  const matched = attestations.filter(
    (attestation) =>
      sameBinding(attestation, target) &&
      (auxiliaryKind === undefined || attestation.operation === auxiliaryKind),
  );

  const optionalUnknown = (): RetentionEligibility =>
    eligibility(true, 'retention_not_required', false, 'unknown', false);

  if (matched.length === 0) {
    return requireZdr ? failedEvaluation('zdr_evidence_mismatch', true) : optionalUnknown();
  }

  let maxGeneration = 0;
  for (const attestation of matched) {
    if (attestation.generation > maxGeneration) maxGeneration = attestation.generation;
  }
  const top = matched
    .filter((attestation) => attestation.generation === maxGeneration)
    .sort((left, right) => compareText(left.attestationId, right.attestationId));

  const nowMs = options.nowMs;
  for (const attestation of top) {
    if (attestation.revokedAt !== null && parseTimestampMs(attestation.revokedAt) <= nowMs) {
      return requireZdr ? failedEvaluation('zdr_evidence_revoked', true) : optionalUnknown();
    }
  }
  for (const attestation of top) {
    if (parseTimestampMs(attestation.verifiedAt) > nowMs) {
      return requireZdr ? failedEvaluation('zdr_evidence_not_yet_valid', true) : optionalUnknown();
    }
  }
  for (const attestation of top) {
    if (parseTimestampMs(attestation.expiresAt) <= nowMs) {
      return requireZdr ? failedEvaluation('zdr_evidence_expired', true) : optionalUnknown();
    }
  }

  const topSignatures = new Set(top.map(termSignature));
  if (topSignatures.size > 1) {
    return requireZdr ? failedEvaluation('zdr_evidence_conflict', true) : optionalUnknown();
  }
  const representative = top[0];
  if (representative === undefined) {
    return requireZdr ? failedEvaluation('zdr_evidence_missing', true) : optionalUnknown();
  }
  const representativeSignature = termSignature(representative);
  for (const attestation of matched) {
    if (attestation.generation === maxGeneration) continue;
    if (!isActiveAt(attestation, nowMs)) continue;
    if (termSignature(attestation) !== representativeSignature) {
      return requireZdr ? failedEvaluation('zdr_evidence_conflict', true) : optionalUnknown();
    }
  }

  const strict = isStrictZdr(representative);
  if (!requireZdr) {
    return eligibility(
      true,
      'retention_not_required',
      false,
      representative.posture,
      strict,
      representative.attestationId,
      maxGeneration,
    );
  }

  if (representative.posture !== 'verified_zdr') {
    return failedEvaluation('zdr_posture_not_verified', true, representative.posture);
  }
  if (representative.trainingPolicy !== 'no_training') {
    return failedEvaluation('zdr_training_not_prohibited', true, representative.posture);
  }
  if (representative.collectionPolicy !== 'no_collection') {
    return failedEvaluation('zdr_collection_not_prohibited', true, representative.posture);
  }
  if (representative.cachePolicy !== 'no_persistent_cache') {
    return failedEvaluation('zdr_cache_not_prohibited', true, representative.posture);
  }
  return eligibility(
    true,
    'zdr_verified',
    true,
    'verified_zdr',
    true,
    representative.attestationId,
    maxGeneration,
  );
}

export function defaultRetentionPosture(_providerKind: string): RetentionPosture {
  void _providerKind;
  return 'unknown';
}

export const JEV_AUXILIARY_KINDS = ['jev_choice', 'jev_judge', 'jev_live_preview'] as const;
export type JevAuxiliaryKind = (typeof JEV_AUXILIARY_KINDS)[number];

export interface JevZdrOptions {
  readonly nowMs: number;
  readonly sharePrompt: boolean;
  readonly auxiliaryKind: JevAuxiliaryKind;
}

export function isJevAllowedUnderZdr(
  target: RetentionTarget,
  attestations: readonly RetentionAttestation[] | null | undefined,
  options: JevZdrOptions,
): boolean {
  if (
    !isPlainObject(options) ||
    !isSafeTimestamp(options.nowMs) ||
    typeof options.sharePrompt !== 'boolean' ||
    !JEV_AUXILIARY_KINDS.includes(options.auxiliaryKind)
  ) {
    return false;
  }
  // sharePrompt=false does not waive the strict ZDR evidence requirement.
  const result = evaluateRetentionEligibility(target, attestations, {
    nowMs: options.nowMs,
    requireZdr: true,
    auxiliaryKind: options.auxiliaryKind,
  });
  return result.allowed && result.reasonCode === 'zdr_verified' && result.zdrVerified;
}

export const STORED_CACHE_KINDS = ['google_cache', 'cached_content'] as const;
export const STORED_CACHE_OPERATIONS = ['create', 'reference', 'delete'] as const;

export interface StoredCacheOperationRequest {
  readonly cacheKind: string;
  readonly operation: string;
}

export type StoredCacheReasonCode =
  | 'cleanup_delete_only'
  | 'zdr_stored_cache_forbidden'
  | 'invalid_cache_operation';

export interface StoredCacheDecision {
  readonly allowed: boolean;
  readonly reasonCode: StoredCacheReasonCode;
  readonly cleanupDeleteOnly: boolean;
}

export function isStoredCacheOperationAllowedUnderZdr(
  operation: StoredCacheOperationRequest,
): StoredCacheDecision {
  if (!isPlainObject(operation)) {
    return { allowed: false, reasonCode: 'invalid_cache_operation', cleanupDeleteOnly: false };
  }
  const cacheKind = operation.cacheKind;
  const op = operation.operation;
  if (
    typeof cacheKind !== 'string' ||
    typeof op !== 'string' ||
    !(STORED_CACHE_KINDS as readonly string[]).includes(cacheKind) ||
    !(STORED_CACHE_OPERATIONS as readonly string[]).includes(op)
  ) {
    return { allowed: false, reasonCode: 'invalid_cache_operation', cleanupDeleteOnly: false };
  }
  if (op === 'delete') {
    return { allowed: true, reasonCode: 'cleanup_delete_only', cleanupDeleteOnly: true };
  }
  return { allowed: false, reasonCode: 'zdr_stored_cache_forbidden', cleanupDeleteOnly: false };
}

export function isStoredContentAllowedUnderZdr(requireZdr: boolean): boolean {
  return requireZdr === false;
}
