import assert from 'node:assert/strict';
import { clientUserFixture, clientUserPrivacy } from './client-user-fixture.ts';
export function modalityFixture(
  kind: Parameters<typeof clientUserFixture>[0],
  options: Parameters<typeof clientUserFixture>[1] = {},
) {
  return clientUserFixture(kind, {
    ...options,
    ...(kind === 'openai' || kind === 'openai-replay' ? { upstreamModelId: 'gpt-4o' } : {}),
  });
}
export const textModalities = ['text'] as const;
export function modalityPrivacy(f: ReturnType<typeof clientUserFixture>) {
  clientUserPrivacy(f);
  assert.doesNotMatch(JSON.stringify([f.records, f.audits]), /modalities|private|forged/u);
}
