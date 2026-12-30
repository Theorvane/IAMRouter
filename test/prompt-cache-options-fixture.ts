import assert from 'node:assert/strict';
import { clientUserFixture, clientUserPrivacy } from './client-user-fixture.ts';
import { nativeFixtureKind } from './nonstream-logprobs-fixture.ts';
export function cacheOptionsFixture(
  kind: Parameters<typeof clientUserFixture>[0],
  options: Parameters<typeof clientUserFixture>[1] = {},
) {
  const upstreamModelId =
    kind === 'openai' || kind === 'openai-replay'
      ? 'gpt-4o'
      : nativeFixtureKind(kind) === 'anthropic'
        ? 'claude-sonnet-4-5'
        : 'upstream-model';
  return clientUserFixture(kind, { ...options, upstreamModelId });
}
export const suppliedCacheOptions = { mode: 'explicit' as const, ttl: '30m' as const };
export function cacheOptionsPrivacy(f: ReturnType<typeof clientUserFixture>) {
  clientUserPrivacy(f);
  assert.doesNotMatch(
    JSON.stringify([f.records, f.audits]),
    /prompt_cache_options|explicit|30m|12h|private|forged/u,
  );
}
