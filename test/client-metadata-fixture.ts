import { clientUserFixture, clientUserPrivacy } from './client-user-fixture.ts';
export function metadataFixture(
  kind: Parameters<typeof clientUserFixture>[0],
  options: Parameters<typeof clientUserFixture>[1] = {},
) {
  return clientUserFixture(kind, {
    ...options,
    ...(kind === 'openai' || kind === 'openai-replay' ? { upstreamModelId: 'gpt-4o' } : {}),
  });
}
export const metadataPrivacy = clientUserPrivacy;
export const suppliedMetadata = {
  'private Session': 'private supplied metadata 思考\n\ndata: forged',
  principalId: 'private forged principal',
  credentialId: 'private forged credential',
  model: 'private unapproved model',
  user: 'private arbitrary user tag',
};
