import type { JevBudgetCap } from '../routing/jev-limits.ts';
import type { JevSelectionOptionsAudit } from '../routing/jev-selection-evidence.ts';
import type { JevShortlistSummary } from '../routing/routing-trace.ts';
import type { JevFailureStage, OwnedJevFallbackReason } from '../shared/audit/event-projection.ts';
import type { AuditAttribution } from './attribution.ts';

type OwnedRoutingAuditBase = AuditAttribution & {
  readonly requestId: string;
  readonly routeVersion: string;
  readonly modelAlias: string;
};

/** Nonsecret metadata emitted by the opt-in owned core; no runtime activation. */
export type OwnedRoutingAuditEvent = OwnedRoutingAuditBase &
  (
    | { readonly kind: 'owned-selection-started'; readonly candidateIds: readonly string[] }
    | {
        readonly kind: 'owned-selection';
        readonly candidateId: string;
        readonly selection: 'strategy' | 'deterministic-fallback';
        readonly strategy: 'administrator-priority' | 'jev-research' | 'custom';
        readonly shortlist?: JevShortlistSummary;
        readonly jevFallbackReason?: OwnedJevFallbackReason;
        readonly jevHttpStatus?: number;
        readonly topProbability?: number;
        readonly selectedProbability?: number;
        readonly margin?: number | null;
        readonly minProbability?: number;
        readonly minMargin?: number;
        readonly latencyMs?: number;
        readonly firstRejectedCount?: number;
        readonly budgetCap?: JevBudgetCap;
        readonly jevCandidateCount?: number;
        readonly shortlistCount?: number;
        readonly jevFailureStage?: JevFailureStage;
        readonly selectionOptions?: JevSelectionOptionsAudit;
      }
    | {
        readonly kind: 'owned-denied';
        readonly reason: 'no-candidates' | 'configuration' | 'reservation';
      }
  );
