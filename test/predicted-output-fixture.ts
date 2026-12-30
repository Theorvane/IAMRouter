import { clientUserFixture, clientUserPrivacy } from './client-user-fixture.ts';
export function predictionFixture(
  kind: Parameters<typeof clientUserFixture>[0],
  options: Parameters<typeof clientUserFixture>[1] = {},
) {
  return clientUserFixture(kind, {
    ...options,
    ...(kind === 'openai' || kind === 'openai-replay' ? { upstreamModelId: 'gpt-4o' } : {}),
  });
}
export const predictionPrivacy = clientUserPrivacy;
export const suppliedPrediction = {
  type: 'content' as const,
  content: [
    { type: 'text' as const, text: 'private predicted output 思考\n\ndata: forged' },
    { type: 'text' as const, text: '  private second part  ' },
  ],
};
export const stringPrediction = {
  type: 'content' as const,
  content: 'private predicted string 思考\n\ndata: forged',
};
