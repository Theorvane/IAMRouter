import type { ConditionOperator } from './conditions.ts';
import { MANAGED_POLICIES } from './managed-policies.ts';
import {
  POLICY_DOCUMENT_VERSION,
  type PolicyDocument,
  parsePolicyDocument,
} from './policy-document.ts';

export const IAM_ACTION_CATEGORIES = [
  'Routes & Models',
  'Providers & Keys',
  'Proxy Tokens',
  'IAM & Access',
  'Usage & Overview',
  'Audit & Logs',
] as const;

export type IamActionCategory = (typeof IAM_ACTION_CATEGORIES)[number];

export interface IamActionDefinition {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly category: IamActionCategory;
  readonly resourcePrefix: string;
}

export interface IamResourcePreset {
  readonly value: string;
  readonly label: string;
  readonly category: string;
}

export interface IamConditionOperatorDefinition {
  readonly id: ConditionOperator;
  readonly label: string;
  readonly symbol: string;
  readonly valueType: 'number' | 'string' | 'boolean' | 'cidr';
}

export interface IamConditionKeyDefinition {
  readonly id: string;
  readonly label: string;
  readonly valueType: 'number' | 'string' | 'boolean' | 'cidr';
  readonly placeholder: string;
}

export interface IamPolicyTemplate {
  readonly id: string;
  readonly name: string;
  readonly category: 'Guardrail' | 'Access' | 'Operations';
  readonly description: string;
  readonly document: PolicyDocument;
}

export const IAM_ACTION_CATALOG: readonly IamActionDefinition[] = Object.freeze([
  // Routes & Models
  Object.freeze({
    id: 'route:Invoke',
    label: 'Invoke routes',
    description: 'Send chat completion requests to configured routing aliases.',
    category: 'Routes & Models',
    resourcePrefix: 'arn:iamrouter::route/*',
  }),
  Object.freeze({
    id: 'model:Use',
    label: 'Use upstream models',
    description: 'Allow requests to target specific upstream model identifiers.',
    category: 'Routes & Models',
    resourcePrefix: 'arn:iamrouter::model/*',
  }),
  Object.freeze({
    id: 'jev:Ask',
    label: 'Ask Jev selector',
    description: 'Allow Jev decision routing on eligible multi-candidate routes.',
    category: 'Routes & Models',
    resourcePrefix: 'arn:iamrouter::route/*',
  }),
  Object.freeze({
    id: 'route:Read',
    label: 'Read routing config',
    description: 'Inspect routing drafts, immutable revisions, and published routes.',
    category: 'Routes & Models',
    resourcePrefix: 'arn:iamrouter::route/*',
  }),
  Object.freeze({
    id: 'route:Write',
    label: 'Write routing drafts',
    description: 'Create immutable routing configuration revisions.',
    category: 'Routes & Models',
    resourcePrefix: 'arn:iamrouter::route/*',
  }),
  Object.freeze({
    id: 'route:Publish',
    label: 'Publish routing config',
    description: 'Activate a routing configuration revision on the live gateway.',
    category: 'Routes & Models',
    resourcePrefix: 'arn:iamrouter::route/*',
  }),
  Object.freeze({
    id: 'llm:InvokeModel',
    label: 'Invoke model (legacy)',
    description: 'Legacy gateway action for model invocation compatibility.',
    category: 'Routes & Models',
    resourcePrefix: 'model:*',
  }),

  // Providers & Keys
  Object.freeze({
    id: 'provider:Use',
    label: 'Use inference providers',
    description: 'Permit requests to route through specific upstream providers.',
    category: 'Providers & Keys',
    resourcePrefix: 'arn:iamrouter::provider/*',
  }),
  Object.freeze({
    id: 'provider:Write',
    label: 'Manage provider accounts & keys',
    description: 'Create, rotate, enable, or disable provider accounts and encrypted keys.',
    category: 'Providers & Keys',
    resourcePrefix: 'arn:iamrouter::provider/*',
  }),
  Object.freeze({
    id: 'llm:UseProvider',
    label: 'Use provider (legacy)',
    description: 'Legacy gateway action for upstream provider compatibility.',
    category: 'Providers & Keys',
    resourcePrefix: 'provider:*',
  }),
  Object.freeze({
    id: 'routing:ReadConfiguration',
    label: 'Read routing & registry',
    description: 'Read published routing revisions and approved provider registry.',
    category: 'Providers & Keys',
    resourcePrefix: 'routing-configuration:organization',
  }),
  Object.freeze({
    id: 'routing:WriteConfiguration',
    label: 'Write routing & providers',
    description: 'Author routing revisions and manage provider account entries.',
    category: 'Providers & Keys',
    resourcePrefix: 'routing-configuration:organization',
  }),
  Object.freeze({
    id: 'routing:PublishConfiguration',
    label: 'Publish routing revision',
    description: 'Publish an existing routing revision as active.',
    category: 'Providers & Keys',
    resourcePrefix: 'routing-configuration:organization',
  }),

  // Proxy Tokens
  Object.freeze({
    id: 'token:ManageSelf',
    label: 'Manage own API keys',
    description: 'Issue, list, and revoke proxy tokens scoped to the signed-in principal.',
    category: 'Proxy Tokens',
    resourcePrefix: 'arn:iamrouter::user/${iam:username}',
  }),
  Object.freeze({
    id: 'token:Manage',
    label: 'Manage all API keys',
    description: 'Issue, list, and revoke proxy tokens for any principal.',
    category: 'Proxy Tokens',
    resourcePrefix: 'arn:iamrouter::user/*',
  }),

  // IAM & Access
  Object.freeze({
    id: 'iam:Read',
    label: 'Read IAM configuration',
    description: 'Inspect users, groups, roles, policies, catalog, and run Policy Simulator.',
    category: 'IAM & Access',
    resourcePrefix: 'arn:iamrouter::iam/*',
  }),
  Object.freeze({
    id: 'iam:Write',
    label: 'Write IAM configuration',
    description: 'Create and modify users, groups, roles, policies, and attachments.',
    category: 'IAM & Access',
    resourcePrefix: 'arn:iamrouter::iam/*',
  }),
  Object.freeze({
    id: 'iam:AssumeRole',
    label: 'Assume temporary role',
    description: 'Mint short-lived credentials for an explicitly trusted role.',
    category: 'IAM & Access',
    resourcePrefix: 'arn:iamrouter::role/*',
  }),
  Object.freeze({
    id: 'iam:Manage',
    label: 'Manage IAM (legacy)',
    description: 'Legacy IAM and token administration permission alias.',
    category: 'IAM & Access',
    resourcePrefix: 'arn:iamrouter::iam/*',
  }),

  // Usage & Overview
  Object.freeze({
    id: 'usage:ReadSelf',
    label: 'Read own usage & overview',
    description: 'View personal usage history, latency, tokens, and personal quota.',
    category: 'Usage & Overview',
    resourcePrefix: 'arn:iamrouter::user/${iam:username}',
  }),
  Object.freeze({
    id: 'usage:ReadAll',
    label: 'Read organization usage',
    description: 'View organization-wide usage analytics, costs, and global limits.',
    category: 'Usage & Overview',
    resourcePrefix: '*',
  }),
  Object.freeze({
    id: 'reservations:ReadSelf',
    label: 'Read own quota reservations',
    description: 'Inspect own active reservation limits and usage window.',
    category: 'Usage & Overview',
    resourcePrefix: 'principal:${iam:username}',
  }),
  Object.freeze({
    id: 'health:Read',
    label: 'Read gateway health',
    description: 'Inspect gateway and upstream provider health diagnostics.',
    category: 'Usage & Overview',
    resourcePrefix: '*',
  }),

  // Audit & Logs
  Object.freeze({
    id: 'audit:Read',
    label: 'Read audit logs',
    description: 'Query durable gateway and IAM management audit logs.',
    category: 'Audit & Logs',
    resourcePrefix: '*',
  }),
]);

export const IAM_RESOURCE_PRESETS: readonly IamResourcePreset[] = Object.freeze([
  Object.freeze({ value: '*', label: 'All resources (*)', category: 'Global' }),
  Object.freeze({ value: 'arn:iamrouter::route/*', label: 'All routes', category: 'Routes' }),
  Object.freeze({ value: 'arn:iamrouter::route/auto', label: 'route/auto', category: 'Routes' }),
  Object.freeze({
    value: 'arn:iamrouter::route/auto:coding',
    label: 'route/auto:coding',
    category: 'Routes',
  }),
  Object.freeze({ value: 'arn:iamrouter::model/*', label: 'All models', category: 'Models' }),
  Object.freeze({
    value: 'arn:iamrouter::provider/*',
    label: 'All providers',
    category: 'Providers',
  }),
  Object.freeze({
    value: 'routing-configuration:organization',
    label: 'Routing configuration (org)',
    category: 'Routing',
  }),
  Object.freeze({
    value: 'arn:iamrouter::user/${iam:username}',
    label: 'Own user (${iam:username})',
    category: 'Identity',
  }),
  Object.freeze({ value: 'arn:iamrouter::user/*', label: 'All users', category: 'Identity' }),
  Object.freeze({ value: 'arn:iamrouter::group/*', label: 'All groups', category: 'Identity' }),
  Object.freeze({ value: 'arn:iamrouter::role/*', label: 'All roles', category: 'Identity' }),
  Object.freeze({ value: 'arn:iamrouter::policy/*', label: 'All policies', category: 'Identity' }),
  Object.freeze({
    value: 'arn:iamrouter::iam/settings',
    label: 'IAM settings',
    category: 'Identity',
  }),
]);

export const IAM_CONDITION_OPERATORS: readonly IamConditionOperatorDefinition[] = Object.freeze([
  Object.freeze({
    id: 'NumericEquals',
    label: 'Numeric Equals (=)',
    symbol: '=',
    valueType: 'number',
  }),
  Object.freeze({
    id: 'NumericNotEquals',
    label: 'Numeric Not Equals (≠)',
    symbol: '≠',
    valueType: 'number',
  }),
  Object.freeze({
    id: 'NumericLessThan',
    label: 'Numeric Less Than (<)',
    symbol: '<',
    valueType: 'number',
  }),
  Object.freeze({
    id: 'NumericLessThanEquals',
    label: 'Numeric Less Than or Equal (≤)',
    symbol: '≤',
    valueType: 'number',
  }),
  Object.freeze({
    id: 'NumericGreaterThan',
    label: 'Numeric Greater Than (>)',
    symbol: '>',
    valueType: 'number',
  }),
  Object.freeze({
    id: 'NumericGreaterThanEquals',
    label: 'Numeric Greater Than or Equal (≥)',
    symbol: '≥',
    valueType: 'number',
  }),
  Object.freeze({
    id: 'StringEquals',
    label: 'String Equals',
    symbol: '=',
    valueType: 'string',
  }),
  Object.freeze({
    id: 'StringNotEquals',
    label: 'String Not Equals',
    symbol: '≠',
    valueType: 'string',
  }),
  Object.freeze({
    id: 'StringLike',
    label: 'String Like (glob *)',
    symbol: '~',
    valueType: 'string',
  }),
  Object.freeze({
    id: 'StringNotLike',
    label: 'String Not Like (glob *)',
    symbol: '!~',
    valueType: 'string',
  }),
  Object.freeze({
    id: 'Bool',
    label: 'Boolean',
    symbol: 'is',
    valueType: 'boolean',
  }),
  Object.freeze({
    id: 'IpAddress',
    label: 'IP Address / CIDR',
    symbol: 'in',
    valueType: 'cidr',
  }),
  Object.freeze({
    id: 'NotIpAddress',
    label: 'Not IP Address / CIDR',
    symbol: 'not in',
    valueType: 'cidr',
  }),
]);

export const IAM_CONDITION_KEYS: readonly IamConditionKeyDefinition[] = Object.freeze([
  Object.freeze({
    id: 'iam:SpendTodayUsd',
    label: 'Daily Spend (USD)',
    valueType: 'number',
    placeholder: '5.0',
  }),
  Object.freeze({
    id: 'iam:RequestsLastMinute',
    label: 'Requests / Minute',
    valueType: 'number',
    placeholder: '30',
  }),
  Object.freeze({
    id: 'iam:RequestsToday',
    label: 'Requests Today',
    valueType: 'number',
    placeholder: '500',
  }),
  Object.freeze({
    id: 'iam:InputTokens',
    label: 'Estimated Input Tokens',
    valueType: 'number',
    placeholder: '200000',
  }),
  Object.freeze({
    id: 'jev:CallsToday',
    label: 'Jev Decisions Today',
    valueType: 'number',
    placeholder: '1000',
  }),
  Object.freeze({
    id: 'jev:PromptShared',
    label: 'Jev Prompt Shared',
    valueType: 'boolean',
    placeholder: 'true',
  }),
  Object.freeze({
    id: 'sso:Group',
    label: 'SSO Group',
    valueType: 'string',
    placeholder: 'engineering',
  }),
  Object.freeze({
    id: 'iam:SourceIp',
    label: 'Client Source IP / CIDR',
    valueType: 'cidr',
    placeholder: '10.0.0.0/8',
  }),
]);

export const IAM_POLICY_TEMPLATES: readonly IamPolicyTemplate[] = Object.freeze([
  Object.freeze({
    id: 'DenyHighCostModels',
    name: 'Deny High-Cost Models',
    category: 'Guardrail',
    description:
      'Explicitly block frontier high-cost model tiers (Opus, o1/o3-pro) while keeping standard models allowed.',
    document: parsePolicyDocument({
      Version: POLICY_DOCUMENT_VERSION,
      Statement: [
        {
          Sid: 'DenyFrontierHighCostModels',
          Effect: 'Deny',
          Action: ['model:Use', 'llm:InvokeModel'],
          Resource: [
            'arn:iamrouter::model/anthropic/claude-opus*',
            'arn:iamrouter::model/openai/o1*',
            'arn:iamrouter::model/openai/o3-pro*',
            'model:anthropic/claude-opus*',
            'model:claude-opus*',
            'model:openai/o1*',
            'model:openai/o3-pro*',
          ],
        },
      ],
    }).document,
  }),
  Object.freeze({
    id: 'DailyBudgetCap',
    name: 'Daily Budget Cap ($5)',
    category: 'Guardrail',
    description: 'Explicitly deny route invocation once daily estimated spend reaches $5 USD.',
    document: parsePolicyDocument({
      Version: POLICY_DOCUMENT_VERSION,
      Statement: [
        {
          Sid: 'StopAtDailyBudget',
          Effect: 'Deny',
          Action: 'route:Invoke',
          Resource: 'arn:iamrouter::route/*',
          Condition: {
            NumericGreaterThanEquals: {
              'iam:SpendTodayUsd': 5,
            },
          },
        },
      ],
    }).document,
  }),
  Object.freeze({
    id: 'RateLimitGuardrail',
    name: 'Per-Minute Rate Limit',
    category: 'Guardrail',
    description: 'Explicitly deny route invocation above 30 requests per minute.',
    document: parsePolicyDocument({
      Version: POLICY_DOCUMENT_VERSION,
      Statement: [
        {
          Sid: 'SlowDownBurstTraffic',
          Effect: 'Deny',
          Action: 'route:Invoke',
          Resource: 'arn:iamrouter::route/*',
          Condition: {
            NumericGreaterThan: {
              'iam:RequestsLastMinute': 30,
            },
          },
        },
      ],
    }).document,
  }),
  Object.freeze({
    id: 'InputTokenLimit',
    name: 'Input Token Ceiling (200K)',
    category: 'Guardrail',
    description: 'Block oversized prompts exceeding 200,000 estimated input tokens.',
    document: parsePolicyDocument({
      Version: POLICY_DOCUMENT_VERSION,
      Statement: [
        {
          Sid: 'CapInputTokens',
          Effect: 'Deny',
          Action: 'route:Invoke',
          Resource: 'arn:iamrouter::route/*',
          Condition: {
            NumericGreaterThan: {
              'iam:InputTokens': 200000,
            },
          },
        },
      ],
    }).document,
  }),
  Object.freeze({
    id: 'RestrictToCorporateIp',
    name: 'Corporate Network Only',
    category: 'Guardrail',
    description: 'Explicitly deny route calls originating outside trusted private CIDR ranges.',
    document: parsePolicyDocument({
      Version: POLICY_DOCUMENT_VERSION,
      Statement: [
        {
          Sid: 'RequirePrivateNetwork',
          Effect: 'Deny',
          Action: 'route:Invoke',
          Resource: 'arn:iamrouter::route/*',
          Condition: {
            NotIpAddress: {
              'iam:SourceIp': ['10.0.0.0/8', '192.168.0.0/16'],
            },
          },
        },
      ],
    }).document,
  }),
  Object.freeze({
    id: 'BlockUnapprovedProviders',
    name: 'Block OpenRouter Aggregator',
    category: 'Guardrail',
    description: 'Force direct-only provider execution by denying OpenRouter transport.',
    document: parsePolicyDocument({
      Version: POLICY_DOCUMENT_VERSION,
      Statement: [
        {
          Sid: 'DenyOpenRouterProvider',
          Effect: 'Deny',
          Action: ['provider:Use', 'llm:UseProvider'],
          Resource: ['arn:iamrouter::provider/openrouter', 'provider:openrouter'],
        },
      ],
    }).document,
  }),
  Object.freeze({
    id: 'JevWithoutPrompt',
    name: 'Jev Metadata-Only Guardrail',
    category: 'Guardrail',
    description: 'Deny Jev model selection whenever prompt body sharing is enabled.',
    document: parsePolicyDocument({
      Version: POLICY_DOCUMENT_VERSION,
      Statement: [
        {
          Sid: 'NoPromptToJev',
          Effect: 'Deny',
          Action: 'jev:Ask',
          Resource: 'arn:iamrouter::route/*',
          Condition: {
            Bool: {
              'jev:PromptShared': true,
            },
          },
        },
      ],
    }).document,
  }),
  Object.freeze({
    id: 'RouteInvokeScoped',
    name: 'Scoped Developer Route Access',
    category: 'Access',
    description: 'Allow calling auto and auto:coding routes across approved models and providers.',
    document: parsePolicyDocument({
      Version: POLICY_DOCUMENT_VERSION,
      Statement: [
        {
          Sid: 'CallApprovedRoutes',
          Effect: 'Allow',
          Action: ['route:Invoke', 'jev:Ask', 'llm:InvokeModel'],
          Resource: [
            'arn:iamrouter::route/auto',
            'arn:iamrouter::route/auto:coding',
            'model:auto',
            'model:auto:coding',
          ],
        },
        {
          Sid: 'UseApprovedTargets',
          Effect: 'Allow',
          Action: ['model:Use', 'provider:Use', 'llm:UseProvider'],
          Resource: ['arn:iamrouter::model/*', 'arn:iamrouter::provider/*', 'provider:*'],
        },
      ],
    }).document,
  }),
]);

export function getPolicyCatalog() {
  return Object.freeze({
    version: POLICY_DOCUMENT_VERSION,
    actionCategories: IAM_ACTION_CATEGORIES,
    actions: IAM_ACTION_CATALOG,
    resourcePresets: IAM_RESOURCE_PRESETS,
    conditionOperators: IAM_CONDITION_OPERATORS,
    conditionKeys: IAM_CONDITION_KEYS,
    templates: IAM_POLICY_TEMPLATES,
    managedPolicies: Object.freeze(
      MANAGED_POLICIES.map((policy) =>
        Object.freeze({
          id: policy.id,
          description: policy.description,
          version: policy.version,
          document: policy.document,
        }),
      ),
    ),
  });
}
