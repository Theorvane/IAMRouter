import type { AuditAttribution } from '../audit/attribution.ts';
import type { ChatRequest } from '../gateway/chat-handler.ts';
import type { OpenRouterChatAttempt, OpenRouterChatFailure } from '../providers/openrouter-chat.ts';
import type { UpstreamStatus } from '../providers/upstream-status.ts';
import type { UsageHandoff } from '../usage/capture-attempt.ts';
import { authorizeCandidates, type CandidateAuthorizationInput } from './authorize-candidates.ts';

interface DelegatedAuditBase extends AuditAttribution {
  readonly requestId: string;
  readonly routeVersion: string;
  readonly modelAlias: string;
}

export type DelegatedRouteAuditEvent =
  | (DelegatedAuditBase & {
      readonly kind: 'delegated-denied';
      readonly reason: 'no-candidates' | 'mapping-unavailable' | 'limit' | 'configuration';
    })
  | (DelegatedAuditBase & {
      readonly kind: 'delegated-selection';
      readonly upstreamModelId: string;
      readonly candidateIds: readonly string[];
      readonly authorizedProviderSlugs: readonly string[];
    })
  | (DelegatedAuditBase & {
      readonly kind: 'delegated-attempt';
      readonly upstreamModelId: string;
      readonly candidateIds: readonly string[];
      readonly authorizedProviderSlugs: readonly string[];
      readonly outcome: 'succeeded' | 'failed';
      readonly failureCategory?: OpenRouterChatFailure['category'];
      readonly possiblyBilled?: boolean;
    })
  | (DelegatedAuditBase & {
      readonly kind: 'usage-handoff-failed';
      readonly attemptId: string;
      readonly candidateIds: readonly string[];
      readonly outcome: 'succeeded' | 'failed';
      readonly possiblyBilled: boolean;
    });

export interface DelegatedRoutePorts<T> extends UsageHandoff {
  readonly resolveVerifiedProviderSlug?: (
    providerId: string,
    upstreamModelId: string,
  ) => Promise<string | undefined>;
  readonly checkLimit: () => Promise<boolean>;
  readonly writeAudit: (event: DelegatedRouteAuditEvent) => Promise<void>;
  readonly invokeOpenRouter?: (
    credentialRef: string,
    attempt: OpenRouterChatAttempt,
    request: ChatRequest,
  ) => Promise<T>;
}

export interface DelegatedRouteInput<T>
  extends Omit<CandidateAuthorizationInput, 'routeKind'>,
    AuditAttribution {
  readonly requestId: string;
  readonly routeVersion: string;
  readonly credentialRef: string;
  readonly request: ChatRequest;
  readonly ports: DelegatedRoutePorts<T>;
}

export type DelegatedRouteResult<T> =
  | {
      readonly status: 'denied';
      readonly reason: 'no-candidates' | 'mapping-unavailable' | 'limit' | 'configuration';
    }
  | {
      readonly status: 'failed';
      readonly reason:
        | 'audit-unavailable'
        | 'credential-unavailable'
        | 'configuration-unavailable'
        | 'usage-unavailable';
      readonly possiblyBilled?: boolean;
    }
  | {
      readonly status: 'failed';
      readonly reason: 'upstream-failed';
      readonly possiblyBilled?: boolean;
      readonly retryAfterSeconds?: number;
      readonly upstreamStatus?: UpstreamStatus;
    }
  | { readonly status: 'invoked'; readonly response: T };

/** Legacy DTOs remain readable; hosted delegated execution is retired before admission. */
export async function invokeDelegatedRoute<T>(
  input: DelegatedRouteInput<T>,
): Promise<DelegatedRouteResult<T>> {
  const reason = authorizeCandidates({
    principalActive: input.principalActive,
    modelAlias: input.modelAlias,
    routeKind: 'delegated',
    candidates: input.candidates,
    statements: input.statements,
  }).candidates.length
    ? 'configuration'
    : 'no-candidates';
  try {
    await input.ports.writeAudit({
      principalId: input.principalId,
      credentialId: input.credentialId,
      policyVersions: input.policyVersions,
      requestId: input.requestId,
      routeVersion: input.routeVersion,
      modelAlias: input.modelAlias,
      kind: 'delegated-denied',
      reason,
    });
  } catch {
    return { status: 'failed', reason: 'audit-unavailable' };
  }
  return { status: 'denied', reason };
}
