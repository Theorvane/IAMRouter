import type { ProviderAccountKind } from './provider-catalog.ts';

/**
 * Reviewed signed-catalog entries only. The signed freellmapi.co roster is not bundled in Git;
 * entries require recorded revision/date, exact provider + upstream ID, supported modality,
 * pinned origin and path. An empty catalog keeps every B-only provider inactive.
 */
export interface ReviewedFreeModelEntry {
  readonly providerKind: ProviderAccountKind;
  readonly upstreamModelId: string;
  readonly basePath: string;
  readonly modality: 'chat' | 'image' | 'video' | 'audio' | 'embeddings' | 'rerank' | 'moderation';
  readonly origin: string;
  readonly catalogRevision: string;
  readonly recordedAt: string;
}

export const REVIEWED_FREE_MODEL_CATALOG: readonly ReviewedFreeModelEntry[] = Object.freeze([]);
