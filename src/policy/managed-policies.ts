import {
  POLICY_DOCUMENT_VERSION,
  type PolicyDocument,
  parsePolicyDocument,
} from './policy-document.ts';

export interface ManagedPolicyDefinition {
  readonly id: string;
  readonly description: string;
  readonly version: string;
  readonly document: PolicyDocument;
}

export const MANAGED_POLICIES: readonly ManagedPolicyDefinition[] = Object.freeze([
  Object.freeze({
    id: 'AdministratorAccess',
    description: 'Full access to all IAMRouter management, IAM, routing, and model operations.',
    version: 'v1',
    document: parsePolicyDocument({
      Version: POLICY_DOCUMENT_VERSION,
      Statement: [
        {
          Sid: 'AllowAllActions',
          Effect: 'Allow',
          Action: '*',
          Resource: '*',
        },
      ],
    }).document,
  }),
  Object.freeze({
    id: 'SelfService',
    description: 'Manage own API keys and read own usage, quota reservations, and account info.',
    version: 'v1',
    document: parsePolicyDocument({
      Version: POLICY_DOCUMENT_VERSION,
      Statement: [
        {
          Sid: 'OwnKeysUsageAndReservations',
          Effect: 'Allow',
          Action: ['token:ManageSelf', 'usage:ReadSelf', 'reservations:ReadSelf'],
          Resource: ['arn:iamrouter::user/${iam:username}', 'principal:${iam:username}'],
        },
      ],
    }).document,
  }),
  Object.freeze({
    id: 'ReadOnlyAudit',
    description: 'Read-only access to organization usage, audit logs, health, and IAM settings.',
    version: 'v1',
    document: parsePolicyDocument({
      Version: POLICY_DOCUMENT_VERSION,
      Statement: [
        {
          Sid: 'ReadAuditUsageAndIam',
          Effect: 'Allow',
          Action: ['usage:ReadAll', 'audit:Read', 'iam:Read', 'health:Read'],
          Resource: '*',
        },
      ],
    }).document,
  }),
]);

export const MANAGED_POLICY_IDS = new Set<string>(MANAGED_POLICIES.map((p) => p.id));
