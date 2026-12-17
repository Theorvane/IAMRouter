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
  Object.freeze({
    id: 'ModelInvokeAll',
    description: 'Invoke all approved routes, upstream models, inference providers, and Jev.',
    version: 'v1',
    document: parsePolicyDocument({
      Version: POLICY_DOCUMENT_VERSION,
      Statement: [
        {
          Sid: 'InvokeAllRoutes',
          Effect: 'Allow',
          Action: ['route:Invoke', 'jev:Ask', 'llm:InvokeModel'],
          Resource: ['arn:iamrouter::route/*', 'model:*'],
        },
        {
          Sid: 'UseApprovedModelsAndProviders',
          Effect: 'Allow',
          Action: ['model:Use', 'provider:Use', 'llm:UseProvider'],
          Resource: ['arn:iamrouter::model/*', 'arn:iamrouter::provider/*', 'provider:*'],
        },
      ],
    }).document,
  }),
  Object.freeze({
    id: 'RoutingOperator',
    description: 'Read, author, and publish routing configurations and inspect gateway health.',
    version: 'v1',
    document: parsePolicyDocument({
      Version: POLICY_DOCUMENT_VERSION,
      Statement: [
        {
          Sid: 'ManageRoutingConfigurations',
          Effect: 'Allow',
          Action: [
            'route:Read',
            'route:Write',
            'route:Publish',
            'routing:ReadConfiguration',
            'routing:WriteConfiguration',
            'routing:PublishConfiguration',
          ],
          Resource: ['arn:iamrouter::route/*', 'routing-configuration:organization'],
        },
        {
          Sid: 'InspectHealth',
          Effect: 'Allow',
          Action: 'health:Read',
          Resource: '*',
        },
      ],
    }).document,
  }),
  Object.freeze({
    id: 'ProviderKeyManager',
    description: 'Create, rotate, and disable provider accounts and encrypted provider keys.',
    version: 'v1',
    document: parsePolicyDocument({
      Version: POLICY_DOCUMENT_VERSION,
      Statement: [
        {
          Sid: 'ManageProviderAccountsAndKeys',
          Effect: 'Allow',
          Action: ['provider:Write', 'routing:ReadConfiguration', 'routing:WriteConfiguration'],
          Resource: ['arn:iamrouter::provider/*', 'routing-configuration:organization'],
        },
        {
          Sid: 'InspectProviderHealth',
          Effect: 'Allow',
          Action: 'health:Read',
          Resource: '*',
        },
      ],
    }).document,
  }),
  Object.freeze({
    id: 'UsageAnalyticsViewer',
    description: 'Read organization-wide usage analytics, cost attribution, and gateway health.',
    version: 'v1',
    document: parsePolicyDocument({
      Version: POLICY_DOCUMENT_VERSION,
      Statement: [
        {
          Sid: 'ReadUsageAndHealth',
          Effect: 'Allow',
          Action: ['usage:ReadAll', 'health:Read'],
          Resource: '*',
        },
      ],
    }).document,
  }),
]);

export const MANAGED_POLICY_IDS = new Set<string>(MANAGED_POLICIES.map((p) => p.id));
