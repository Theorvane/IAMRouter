import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { discoverApprovedConfigurationRegistry } from '../configuration/owned-configuration.ts';
import type {
  HttpsRequestPort,
  ProviderAddressResolver,
} from '../providers/public-endpoint-network.ts';
import type { DryRunRouteInput } from '../routing/dry-run.ts';
import type { JevRequestState } from '../routing/jev-request-state.ts';
import {
  createJevStrategy,
  JEV_REPLY_JUDGMENT_MIN_MARGIN,
  JEV_REPLY_JUDGMENT_MIN_PROBABILITY,
  judgeJevReply,
  type StrategyCandidate,
} from '../routing/owned-strategy.ts';
import type {
  JevDecisionSummary,
  JevJudgmentSummary,
  StageFallbackStrategy,
} from '../routing/routing-trace.ts';
import {
  createSanhouseTransport,
  createValidatedJevTransport,
  DEFAULT_SANHOUSE_MAX_RESPONSE_BYTES,
  DEFAULT_SANHOUSE_MIN_MARGIN,
  DEFAULT_SANHOUSE_MIN_PROBABILITY,
  decodeSanhouseResearchDecision,
  SANHOUSE_DECISIONS_URL,
  validateSanhouseEndpoint,
} from '../routing/sanhouse-choice.ts';
import {
  DEFAULT_JEV_TIMEOUT_MS,
  normalizeExecutableJevEndpointUrl,
} from './builtin-management-jev-config.ts';

export const APPROVED_JEV_ORIGIN = new URL(SANHOUSE_DECISIONS_URL).origin;
const maxJevTokenFileBytes = 8192;
const credentialRefPattern = /^[^\s\p{Cc}]{1,1024}$/u;

const invalidConfig = () => new Error('Invalid management Jev configuration');
const custodyUnavailable = () => new Error('Management Jev custody unavailable');

export interface ManagementJevChoiceMetadata {
  readonly configured: true;
  readonly origin: string;
  readonly source?: 'database' | 'environment';
  readonly model?: string;
}

type JevEgressCheck = () => Promise<boolean>;
async function assertJevAllowed(check: JevEgressCheck) {
  if (!(await check())) throw custodyUnavailable();
}
export interface ManagementJevChoicePort {
  readonly origin: string;
  readonly credentialRef?: string;
  /** Internal on-demand secret resolver used only for server-side test connection; never exposed over HTTP. */
  readonly resolveToken?: () => Promise<string | undefined>;
  readonly decide: (input: {
    readonly allowEgress?: JevEgressCheck;
    readonly route: DryRunRouteInput;
    readonly candidates: readonly StrategyCandidate[];
    readonly promptText?: string;
    readonly requestState?: JevRequestState;
    /** Self-service compact Choice wire (concise labels + terse 4-signal state). */
    readonly compact?: boolean;
    readonly signal?: AbortSignal;
    readonly now: () => number;
  }) => Promise<JevDecisionSummary>;
  /** Typed answered-vs-service-error judgment; descriptor-only state and fresh bounded signal. */
  readonly judgeReply?: (input: {
    readonly allowEgress?: JevEgressCheck;
    readonly route: DryRunRouteInput;
    readonly requestState?: JevRequestState;
    readonly selectedCandidateId?: string;
    readonly replyDescriptors: readonly string[];
    readonly signal?: AbortSignal;
    readonly now: () => number;
  }) => Promise<JevJudgmentSummary>;
  readonly validateStartup?: () => Promise<void>;
}

export interface ProtectedJevChoiceCustodyConfig {
  readonly origin: string;
  readonly tokenFile: string;
  readonly credentialRef?: string;
  readonly fetcher?: typeof fetch;
  readonly maxResponseBytes?: number;
}

/** Enforces canonical HTTPS-only, credential-free, non-SSRF approved Jev origin. */
export function validateJevOrigin(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 2048) {
    throw invalidConfig();
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    throw invalidConfig();
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.origin !== value ||
    parsed.username !== '' ||
    parsed.password !== '' ||
    parsed.pathname !== '/' ||
    parsed.search !== '' ||
    parsed.hash !== '' ||
    parsed.origin !== APPROVED_JEV_ORIGIN
  ) {
    throw invalidConfig();
  }
  validateSanhouseEndpoint(`${parsed.origin}/v1/decisions`);
  return parsed.origin;
}

export function validJevCredentialRef(value: unknown): value is string {
  return typeof value === 'string' && credentialRefPattern.test(value);
}

/**
 * Reads an owner-only Jev API JWT/token file with strict ordinary-file, symlink, hardlink,
 * ownership, permission, and size guards. Never leaks paths or secrets in errors.
 */
export async function readProtectedJevToken(filePath: string): Promise<string> {
  try {
    if (
      typeof filePath !== 'string' ||
      filePath.length === 0 ||
      filePath.length > 4096 ||
      filePath.includes('\0') ||
      !isAbsolute(filePath)
    ) {
      throw custodyUnavailable();
    }
    const linkStat = await lstat(filePath);
    if (
      linkStat.isSymbolicLink() ||
      !linkStat.isFile() ||
      linkStat.uid !== process.getuid?.() ||
      (linkStat.mode & 0o077) !== 0
    ) {
      throw custodyUnavailable();
    }
    const handle = await open(filePath, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const stat = await handle.stat();
      if (
        !stat.isFile() ||
        stat.nlink !== 1 ||
        stat.uid !== process.getuid?.() ||
        (stat.mode & 0o077) !== 0 ||
        stat.size < 1 ||
        stat.size > maxJevTokenFileBytes
      ) {
        throw custodyUnavailable();
      }
      const bytes = Buffer.alloc(stat.size + 1);
      try {
        const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
        if (bytesRead !== stat.size || bytesRead > maxJevTokenFileBytes) {
          throw custodyUnavailable();
        }
        const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, bytesRead));
        const token = text.trim();
        if (
          token.length === 0 ||
          token.length > maxJevTokenFileBytes ||
          /[\s\p{Cc}]/u.test(token)
        ) {
          throw custodyUnavailable();
        }
        return token;
      } finally {
        bytes.fill(0);
      }
    } finally {
      await handle.close();
    }
  } catch {
    throw custodyUnavailable();
  }
}

/** Validates the protected Jev token file at startup and discards the secret immediately. */
export async function validateProtectedJevTokenFile(filePath: string): Promise<void> {
  await readProtectedJevToken(filePath);
}

/** Cross-checks configured Jev origin and optional credentialRef against the approved registry. */
export function validateJevChoiceAgainstApprovedRegistry(
  registryInput: unknown,
  config: { readonly origin: string; readonly credentialRef?: string },
): void {
  const registry = discoverApprovedConfigurationRegistry(registryInput);
  if (!registry.jev || registry.jev.origin !== config.origin) {
    throw invalidConfig();
  }
  if (
    config.credentialRef !== undefined &&
    !registry.jev.credentialRefs.includes(config.credentialRef)
  ) {
    throw invalidConfig();
  }
}

export function isValidJevChoicePort(value: unknown): value is ManagementJevChoicePort {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  try {
    validateJevOrigin(row.origin);
  } catch {
    return false;
  }
  if (row.credentialRef !== undefined && !validJevCredentialRef(row.credentialRef)) {
    return false;
  }
  return (
    typeof row.decide === 'function' &&
    (row.validateStartup === undefined || typeof row.validateStartup === 'function')
  );
}

/**
 * Constructs an opt-in ManagementJevChoicePort backed by the fixed Sanhouse transport
 * (`redirect: 'error'`, bounded timeout and response size, on-demand protected token read,
 * zero token leakage).
 */
export function createProtectedJevChoiceClient(
  config: ProtectedJevChoiceCustodyConfig,
): ManagementJevChoicePort {
  const origin = validateJevOrigin(config.origin);
  if (
    typeof config.tokenFile !== 'string' ||
    config.tokenFile.length === 0 ||
    config.tokenFile.length > 4096 ||
    config.tokenFile.includes('\0') ||
    !isAbsolute(config.tokenFile)
  ) {
    throw invalidConfig();
  }
  if (config.credentialRef !== undefined && !validJevCredentialRef(config.credentialRef)) {
    throw invalidConfig();
  }
  const maxResponseBytes = config.maxResponseBytes ?? DEFAULT_SANHOUSE_MAX_RESPONSE_BYTES;
  if (
    !Number.isSafeInteger(maxResponseBytes) ||
    maxResponseBytes < 1 ||
    maxResponseBytes > DEFAULT_SANHOUSE_MAX_RESPONSE_BYTES
  ) {
    throw invalidConfig();
  }

  const effectiveRef = config.credentialRef ?? 'jev:management-configured';
  const transportFor = (allowEgress?: JevEgressCheck) =>
    createSanhouseTransport({
      credentialRef: effectiveRef,
      resolveSecret: async (requestedRef) => {
        if (requestedRef !== effectiveRef) return undefined;
        if (allowEgress) await assertJevAllowed(allowEgress);
        try {
          const token = await readProtectedJevToken(config.tokenFile);
          if (allowEgress) await assertJevAllowed(allowEgress);
          return token;
        } catch {
          return undefined;
        }
      },
      ...(config.fetcher ? { fetcher: config.fetcher } : {}),
      maxResponseBytes,
    });

  const transport = transportFor();
  const port: ManagementJevChoicePort = {
    origin,
    ...(config.credentialRef !== undefined ? { credentialRef: config.credentialRef } : {}),
    resolveToken: async () => {
      try {
        return await readProtectedJevToken(config.tokenFile);
      } catch {
        return undefined;
      }
    },
    validateStartup: async () => {
      await validateProtectedJevTokenFile(config.tokenFile);
    },
    async decide({
      allowEgress,
      route,
      candidates,
      promptText,
      requestState,
      compact,
      signal,
      now,
    }): Promise<JevDecisionSummary> {
      const fallbackStrategy: StageFallbackStrategy = route.research?.onUndecided ?? 'priority';
      const minProbability = route.research?.minProbability ?? DEFAULT_SANHOUSE_MIN_PROBABILITY;
      const minMargin = route.research?.minMargin ?? DEFAULT_SANHOUSE_MIN_MARGIN;
      const thresholds = { minProbability, minMargin };
      const timeoutMs = route.research?.timeoutMs ?? 3000;

      if (route.research?.enabled !== true || (allowEgress && !(await allowEgress()))) {
        return {
          outcome: 'disabled',
          choice: null,
          thresholds,
          fallbackStrategy,
          fallbackReason: 'disabled',
          mode: 'live',
        };
      }
      if (requestState?.signals.isToolContinuation === true) {
        return {
          outcome: 'tool-continuation',
          choice: null,
          thresholds,
          fallbackStrategy,
          fallbackReason: 'tool-continuation',
          mode: 'live',
        };
      }
      if (candidates.length <= 1) {
        return {
          outcome: 'single-candidate',
          choice: null,
          thresholds,
          fallbackStrategy,
          fallbackReason: 'single-candidate',
          mode: 'live',
        };
      }

      const strategy = createJevStrategy({
        enabled: true,
        environment: 'research',
        sharePrompt: route.research?.sharePrompt === true,
        ...(route.research?.sharePrompt === true && promptText !== undefined ? { promptText } : {}),
        ...(requestState === undefined ? {} : { requestState }),
        ...(route.research?.question !== undefined ? { question: route.research.question } : {}),
        fallbackStrategy,
        timeoutMs,
        minProbability,
        minMargin,
        ...(compact === true ? { compactChoice: true } : {}),
        ...(signal ? { signal } : {}),
        now,
        fetchDecision: allowEgress ? transportFor(allowEgress) : transport,
        decodeDecision: (response, options) =>
          decodeSanhouseResearchDecision(response, options, {
            minProbability,
            minMargin,
            fallbackStrategy,
          }),
      });

      const selection = await strategy.selectDetailed?.(candidates);
      const decision = selection?.jevDecision;
      if (!decision) {
        return {
          outcome: 'error',
          choice: null,
          thresholds,
          fallbackStrategy,
          fallbackReason: 'jev-error',
          jevFailureStage: 'unknown',
          mode: 'live',
        };
      }
      const fallbackReason =
        decision.outcome === 'selected'
          ? undefined
          : (decision.fallbackReason ??
            (decision.outcome === 'timeout'
              ? 'timeout'
              : decision.outcome === 'low-confidence'
                ? 'below-threshold'
                : decision.outcome === 'error'
                  ? 'jev-error'
                  : decision.outcome));
      return {
        ...decision,
        thresholds: decision.thresholds ?? thresholds,
        ...(fallbackReason !== undefined ? { fallbackReason } : {}),
        mode: 'live',
      };
    },
    async judgeReply({
      allowEgress,
      route,
      requestState,
      selectedCandidateId,
      replyDescriptors,
      signal,
      now,
    }): Promise<JevJudgmentSummary> {
      if (route.research?.enabled !== true || (allowEgress && !(await allowEgress()))) {
        return {
          outcome: 'unknown',
          reason: 'disabled',
          latencyMs: 0,
          minProbability: JEV_REPLY_JUDGMENT_MIN_PROBABILITY,
          minMargin: JEV_REPLY_JUDGMENT_MIN_MARGIN,
          descriptorCount: replyDescriptors.length,
        };
      }
      return judgeJevReply({
        routeEnabled: true,
        ...(requestState !== undefined ? { requestState } : {}),
        ...(selectedCandidateId !== undefined ? { selectedCandidateId } : {}),
        replyDescriptors,
        timeoutMs: Math.min(250, route.research.timeoutMs ?? 250),
        ...(signal ? { signal } : {}),
        now,
        fetchDecision: allowEgress ? transportFor(allowEgress) : transport,
      });
    },
  };
  return Object.freeze(port);
}

/**
 * Constructs a dynamic ManagementJevChoicePort from a DB-backed configuration record
 * with SSRF-validated public HTTPS endpoint, on-demand decrypted token resolution,
 * optional model override, configurable timeout, and default prompt-sharing setting.
 */
export function createConfiguredJevChoiceClient(config: {
  readonly endpointUrl: string;
  readonly resolveToken: () => Promise<string | undefined>;
  readonly model?: string | null;
  readonly timeoutMs?: number;
  readonly defaultSharePrompt?: boolean;
  readonly fetcher?: typeof fetch;
  readonly httpsRequest?: HttpsRequestPort;
  readonly resolveHost?: ProviderAddressResolver;
  readonly maxResponseBytes?: number;
}): ManagementJevChoicePort {
  const normalized = normalizeExecutableJevEndpointUrl(config.endpointUrl);
  const configuredTimeoutMs = config.timeoutMs ?? DEFAULT_JEV_TIMEOUT_MS;
  const defaultSharePrompt = config.defaultSharePrompt === true;
  const configuredModel =
    typeof config.model === 'string' && config.model.trim().length > 0
      ? config.model.trim()
      : undefined;

  const transportFor = (allowEgress?: JevEgressCheck) =>
    createValidatedJevTransport({
      endpointUrl: normalized.endpointUrl,
      resolveSecret: allowEgress
        ? async () => {
            await assertJevAllowed(allowEgress);
            const token = await config.resolveToken();
            await assertJevAllowed(allowEgress);
            return token;
          }
        : config.resolveToken,
      ...(config.fetcher ? { fetcher: config.fetcher } : {}),
      ...(config.httpsRequest ? { httpsRequest: config.httpsRequest } : {}),
      ...(config.resolveHost ? { resolveHost: config.resolveHost } : {}),
      ...(config.maxResponseBytes !== undefined
        ? { maxResponseBytes: config.maxResponseBytes }
        : {}),
    });

  const transport = transportFor();
  const port: ManagementJevChoicePort = {
    origin: normalized.origin,
    resolveToken: config.resolveToken,
    async decide({
      allowEgress,
      route,
      candidates,
      promptText,
      requestState,
      compact,
      signal,
      now,
    }): Promise<JevDecisionSummary> {
      const fallbackStrategy: StageFallbackStrategy = route.research?.onUndecided ?? 'priority';
      const minProbability = route.research?.minProbability ?? DEFAULT_SANHOUSE_MIN_PROBABILITY;
      const minMargin = route.research?.minMargin ?? DEFAULT_SANHOUSE_MIN_MARGIN;
      const thresholds = { minProbability, minMargin };
      const timeoutMs = route.research?.timeoutMs ?? configuredTimeoutMs;
      const sharePrompt =
        route.research?.sharePrompt !== undefined ? route.research.sharePrompt : defaultSharePrompt;

      if (route.research?.enabled !== true || (allowEgress && !(await allowEgress()))) {
        return {
          outcome: 'disabled',
          choice: null,
          thresholds,
          fallbackStrategy,
          fallbackReason: 'disabled',
          mode: 'live',
        };
      }
      if (requestState?.signals.isToolContinuation === true) {
        return {
          outcome: 'tool-continuation',
          choice: null,
          thresholds,
          fallbackStrategy,
          fallbackReason: 'tool-continuation',
          mode: 'live',
        };
      }
      if (candidates.length <= 1) {
        return {
          outcome: 'single-candidate',
          choice: null,
          thresholds,
          fallbackStrategy,
          fallbackReason: 'single-candidate',
          mode: 'live',
        };
      }

      const strategy = createJevStrategy({
        enabled: true,
        environment: 'research',
        ...(configuredModel !== undefined ? { model: configuredModel } : {}),
        sharePrompt,
        ...(sharePrompt && promptText !== undefined ? { promptText } : {}),
        ...(requestState === undefined ? {} : { requestState }),
        ...(route.research?.question !== undefined ? { question: route.research.question } : {}),
        fallbackStrategy,
        timeoutMs,
        minProbability,
        minMargin,
        ...(compact === true ? { compactChoice: true } : {}),
        ...(signal ? { signal } : {}),
        now,
        fetchDecision: allowEgress ? transportFor(allowEgress) : transport,
        decodeDecision: (response, options) =>
          decodeSanhouseResearchDecision(response, options, {
            minProbability,
            minMargin,
            fallbackStrategy,
          }),
      });

      const selection = await strategy.selectDetailed?.(candidates);
      const decision = selection?.jevDecision;
      if (!decision) {
        return {
          outcome: 'error',
          choice: null,
          thresholds,
          fallbackStrategy,
          fallbackReason: 'jev-error',
          jevFailureStage: 'unknown',
          mode: 'live',
        };
      }
      const fallbackReason =
        decision.outcome === 'selected'
          ? undefined
          : (decision.fallbackReason ??
            (decision.outcome === 'timeout'
              ? 'timeout'
              : decision.outcome === 'low-confidence'
                ? 'below-threshold'
                : decision.outcome === 'error'
                  ? 'jev-error'
                  : decision.outcome));
      return {
        ...decision,
        thresholds: decision.thresholds ?? thresholds,
        ...(fallbackReason !== undefined ? { fallbackReason } : {}),
        mode: 'live',
      };
    },
    async judgeReply({
      allowEgress,
      route,
      requestState,
      selectedCandidateId,
      replyDescriptors,
      signal,
      now,
    }): Promise<JevJudgmentSummary> {
      if (route.research?.enabled !== true || (allowEgress && !(await allowEgress()))) {
        return {
          outcome: 'unknown',
          reason: 'disabled',
          latencyMs: 0,
          minProbability: JEV_REPLY_JUDGMENT_MIN_PROBABILITY,
          minMargin: JEV_REPLY_JUDGMENT_MIN_MARGIN,
          descriptorCount: replyDescriptors.length,
        };
      }
      return judgeJevReply({
        routeEnabled: true,
        ...(requestState !== undefined ? { requestState } : {}),
        ...(selectedCandidateId !== undefined ? { selectedCandidateId } : {}),
        replyDescriptors,
        timeoutMs: Math.min(250, route.research.timeoutMs ?? 250),
        ...(signal ? { signal } : {}),
        now,
        fetchDecision: allowEgress ? transportFor(allowEgress) : transport,
      });
    },
  };
  return Object.freeze(port);
}
