import { clientUserFixture, clientUserPrivacy } from './client-user-fixture.ts';
import { nativeFixtureKind } from './nonstream-logprobs-fixture.ts';
export function cacheKeyFixture(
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
export const cacheKeyPrivacy = clientUserPrivacy;
export const suppliedCacheKey = 'private supplied cache key 思考\n\ndata: forged';
