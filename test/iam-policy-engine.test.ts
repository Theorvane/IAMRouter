import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  evaluateConditionBlock,
  parseCidr,
  validateConditionBlock,
} from '../src/policy/conditions.ts';
import {
  evaluate,
  evaluateAnyAllowed,
  evaluateWithTrace,
  matchesPattern,
} from '../src/policy/evaluate.ts';
import {
  evaluateAttachments,
  evaluateAttachmentsWithTrace,
} from '../src/policy/evaluate-attachments.ts';
import {
  evaluateTrustPolicy,
  InvalidPolicyDocumentError,
  POLICY_DOCUMENT_VERSION,
  parsePolicyDocument,
  parseStoredStatements,
  parseTrustPolicyDocument,
  validatePolicyDocument,
} from '../src/policy/policy-document.ts';

test('fail-closed parser rejects unknown policy, statement, and condition fields', () => {
  const validDoc = {
    Version: POLICY_DOCUMENT_VERSION,
    Statement: [
      {
        Sid: 'AllowAuto',
        Effect: 'Allow',
        Action: 'route:Invoke',
        Resource: 'arn:iamrouter::route/auto',
      },
    ],
  };
  const parsed = parsePolicyDocument(validDoc);
  assert.equal(parsed.document.Version, POLICY_DOCUMENT_VERSION);
  assert.equal(parsed.statements.length, 1);

  // Unknown top-level key
  assert.throws(
    () => parsePolicyDocument({ ...validDoc, UnknownTop: true }),
    InvalidPolicyDocumentError,
  );
  // Unknown statement key
  assert.throws(
    () =>
      parsePolicyDocument({
        Version: POLICY_DOCUMENT_VERSION,
        Statement: [
          {
            Effect: 'Allow',
            Action: 'route:Invoke',
            Resource: 'arn:iamrouter::route/auto',
            UnknownField: 'drop-me-not',
          },
        ],
      }),
    InvalidPolicyDocumentError,
  );
  // Unknown condition operator
  assert.throws(
    () =>
      parsePolicyDocument({
        Version: POLICY_DOCUMENT_VERSION,
        Statement: [
          {
            Effect: 'Allow',
            Action: 'route:Invoke',
            Resource: '*',
            Condition: { UnknownOperator: { 'iam:SpendTodayUsd': 5 } },
          },
        ],
      }),
    InvalidPolicyDocumentError,
  );
  // Type mismatch in condition values
  assert.throws(
    () =>
      parsePolicyDocument({
        Version: POLICY_DOCUMENT_VERSION,
        Statement: [
          {
            Effect: 'Deny',
            Action: 'route:Invoke',
            Resource: '*',
            Condition: { NumericGreaterThan: { 'iam:SpendTodayUsd': 'not-a-number' } },
          },
        ],
      }),
    InvalidPolicyDocumentError,
  );
  assert.throws(
    () =>
      parsePolicyDocument({
        Version: POLICY_DOCUMENT_VERSION,
        Statement: [
          {
            Effect: 'Deny',
            Action: 'jev:Ask',
            Resource: '*',
            Condition: { Bool: { 'jev:PromptShared': 'maybe' } },
          },
        ],
      }),
    InvalidPolicyDocumentError,
  );
  assert.throws(
    () =>
      parsePolicyDocument({
        Version: POLICY_DOCUMENT_VERSION,
        Statement: [
          {
            Effect: 'Allow',
            Action: 'route:Invoke',
            Resource: '*',
            Condition: { IpAddress: { 'aws:SourceIp': '999.999.999.999/33' } },
          },
        ],
      }),
    InvalidPolicyDocumentError,
  );

  // Legacy statement array must also reject unknown fields fail-closed
  assert.throws(
    () =>
      parseStoredStatements([
        {
          effect: 'Allow',
          actions: ['llm:InvokeModel'],
          resources: ['model:chat'],
          unexpectedExtra: 'should-fail',
        },
      ]),
    InvalidPolicyDocumentError,
  );

  // Validation helper returns human-readable errors without throwing
  const validation = validatePolicyDocument({
    Version: '1999-01-01',
    ExtraKey: 1,
    Statement: [],
  });
  assert.equal(validation.valid, false);
  if (!validation.valid) {
    assert.ok(validation.errors.length >= 2);
  }
});

test('condition evaluation enforces numeric, string, boolean, and IP/CIDR operators', () => {
  const { statements } = parsePolicyDocument({
    Version: POLICY_DOCUMENT_VERSION,
    Statement: [
      {
        Sid: 'AllowDevRoutes',
        Effect: 'Allow',
        Action: ['route:Invoke', 'jev:Ask'],
        Resource: 'arn:iamrouter::route/*',
        Condition: {
          StringLike: { 'iam:ClientApp': 'opencode-*' },
          IpAddress: { 'iam:SourceIp': ['10.20.0.0/16', '2001:db8::/32'] },
        },
      },
      {
        Sid: 'DenyOverBudget',
        Effect: 'Deny',
        Action: 'route:Invoke',
        Resource: 'arn:iamrouter::route/*',
        Condition: {
          NumericGreaterThanEquals: { 'iam:SpendTodayUsd': 5 },
        },
      },
      {
        Sid: 'DenyHighRate',
        Effect: 'Deny',
        Action: 'route:Invoke',
        Resource: 'arn:iamrouter::route/*',
        Condition: {
          NumericGreaterThan: { 'iam:RequestsLastMinute': 30 },
        },
      },
      {
        Sid: 'DenyJevPrompt',
        Effect: 'Deny',
        Action: 'jev:Ask',
        Resource: 'arn:iamrouter::route/*',
        Condition: {
          Bool: { 'jev:PromptShared': true },
        },
      },
    ],
  });

  // Matching all Allow conditions and none of Deny conditions -> Allow
  assert.deepEqual(
    evaluate({
      principalActive: true,
      action: 'route:Invoke',
      resource: 'arn:iamrouter::route/auto',
      statements,
      context: {
        'iam:ClientApp': 'opencode-cli',
        'iam:SourceIp': '10.20.42.7',
        'iam:SpendTodayUsd': 1.84,
        'iam:RequestsLastMinute': 6,
      },
    }),
    { effect: 'Allow', reason: 'allowed' },
  );

  // IPv6 CIDR match works
  assert.deepEqual(
    evaluate({
      principalActive: true,
      action: 'route:Invoke',
      resource: 'arn:iamrouter::route/auto',
      statements,
      context: {
        'iam:ClientApp': 'opencode-web',
        'iam:SourceIp': '2001:db8::abcd:1',
        'iam:SpendTodayUsd': 0,
        'iam:RequestsLastMinute': 1,
      },
    }),
    { effect: 'Allow', reason: 'allowed' },
  );

  // Disallowed IP fails Allow condition -> implicit-deny
  assert.deepEqual(
    evaluate({
      principalActive: true,
      action: 'route:Invoke',
      resource: 'arn:iamrouter::route/auto',
      statements,
      context: {
        'iam:ClientApp': 'opencode-cli',
        'iam:SourceIp': '192.168.1.5',
        'iam:SpendTodayUsd': 1.0,
        'iam:RequestsLastMinute': 1,
      },
    }),
    { effect: 'Deny', reason: 'implicit-deny' },
  );

  // Spend >= 5 triggers Explicit Deny
  assert.deepEqual(
    evaluate({
      principalActive: true,
      action: 'route:Invoke',
      resource: 'arn:iamrouter::route/auto',
      statements,
      context: {
        'iam:ClientApp': 'opencode-cli',
        'iam:SourceIp': '10.20.1.1',
        'iam:SpendTodayUsd': 5,
        'iam:RequestsLastMinute': 1,
      },
    }),
    { effect: 'Deny', reason: 'explicit-deny' },
  );

  // Rate > 30 triggers Explicit Deny
  assert.deepEqual(
    evaluate({
      principalActive: true,
      action: 'route:Invoke',
      resource: 'arn:iamrouter::route/auto',
      statements,
      context: {
        'iam:ClientApp': 'opencode-cli',
        'iam:SourceIp': '10.20.1.1',
        'iam:SpendTodayUsd': 1,
        'iam:RequestsLastMinute': 31,
      },
    }),
    { effect: 'Deny', reason: 'explicit-deny' },
  );

  // Bool condition Deny on Jev prompt sharing
  assert.deepEqual(
    evaluate({
      principalActive: true,
      action: 'jev:Ask',
      resource: 'arn:iamrouter::route/auto',
      statements,
      context: {
        'iam:ClientApp': 'opencode-cli',
        'iam:SourceIp': '10.20.1.1',
        'jev:PromptShared': true,
      },
    }),
    { effect: 'Deny', reason: 'explicit-deny' },
  );

  // Missing context fails closed: missing SpendTodayUsd triggers Deny guardrail
  assert.deepEqual(
    evaluate({
      principalActive: true,
      action: 'route:Invoke',
      resource: 'arn:iamrouter::route/auto',
      statements,
      context: {
        'iam:ClientApp': 'opencode-cli',
        'iam:SourceIp': '10.20.1.1',
      },
    }),
    { effect: 'Deny', reason: 'explicit-deny' },
  );

  // Missing Allow condition key fails closed -> implicit-deny
  const { statements: allowOnly } = parsePolicyDocument({
    Version: POLICY_DOCUMENT_VERSION,
    Statement: [
      {
        Sid: 'ConditionalAllow',
        Effect: 'Allow',
        Action: 'route:Invoke',
        Resource: 'arn:iamrouter::route/auto',
        Condition: { StringEquals: { 'sso:Group': 'engineering' } },
      },
    ],
  });
  assert.deepEqual(
    evaluate({
      principalActive: true,
      action: 'route:Invoke',
      resource: 'arn:iamrouter::route/auto',
      statements: allowOnly,
      context: {},
    }),
    { effect: 'Deny', reason: 'implicit-deny' },
  );
});

test('variable interpolation scopes resources to principalId without wildcard injection', () => {
  const { statements } = parsePolicyDocument({
    Version: POLICY_DOCUMENT_VERSION,
    Statement: [
      {
        Sid: 'SelfOnly',
        Effect: 'Allow',
        Action: ['token:ManageSelf', 'usage:ReadSelf'],
        Resource: 'arn:iamrouter::user/${iam:username}',
      },
    ],
  });
  assert.deepEqual(
    evaluate({
      principalActive: true,
      principalId: 'human:alice',
      action: 'token:ManageSelf',
      resource: 'arn:iamrouter::user/human:alice',
      statements,
    }),
    { effect: 'Allow', reason: 'allowed' },
  );
  assert.deepEqual(
    evaluate({
      principalActive: true,
      principalId: 'human:alice',
      action: 'token:ManageSelf',
      resource: 'arn:iamrouter::user/human:bob',
      statements,
    }),
    { effect: 'Deny', reason: 'implicit-deny' },
  );
  // A principalId containing '*' must not act as a wildcard
  assert.deepEqual(
    evaluate({
      principalActive: true,
      principalId: '*',
      action: 'token:ManageSelf',
      resource: 'arn:iamrouter::user/human:bob',
      statements,
    }),
    { effect: 'Deny', reason: 'implicit-deny' },
  );
});

test('Explicit Deny overrides Allow across direct, group, and inline policies with exact trace', () => {
  const adminAllow = parsePolicyDocument({
    Version: POLICY_DOCUMENT_VERSION,
    Statement: [{ Sid: 'AllAllow', Effect: 'Allow', Action: '*', Resource: '*' }],
  }).statements;
  const denyOpenRouter = parsePolicyDocument({
    Version: POLICY_DOCUMENT_VERSION,
    Statement: [
      {
        Sid: 'BlockOpenRouter',
        Effect: 'Deny',
        Action: 'provider:Use',
        Resource: 'arn:iamrouter::provider/openrouter',
      },
    ],
  }).statements;
  const inlineBudgetDeny = parsePolicyDocument({
    Version: POLICY_DOCUMENT_VERSION,
    Statement: [
      {
        Sid: 'InlineCap',
        Effect: 'Deny',
        Action: 'route:Invoke',
        Resource: 'arn:iamrouter::route/*',
        Condition: { NumericGreaterThanEquals: { 'iam:SpendTodayUsd': 1 } },
      },
    ],
  }).statements;

  const snapshot = {
    principal: {
      id: 'human:member01',
      kind: 'human' as const,
      active: true,
      directPolicyIds: ['BlockUnapproved'],
      groupIds: ['admins'],
      roleIds: [],
      inlinePolicies: [{ name: 'daily-cap', statements: inlineBudgetDeny }],
    },
    groups: [{ id: 'admins', policyIds: ['AdministratorAccess'] }],
    roles: [],
    policies: [
      { id: 'AdministratorAccess', version: 'v1', statements: adminAllow },
      { id: 'BlockUnapproved', version: 'v2', statements: denyOpenRouter },
    ],
  };

  // Explicit Deny beats AdministratorAccess
  const denied = evaluateAttachmentsWithTrace({
    ...snapshot,
    action: 'provider:Use',
    resource: 'arn:iamrouter::provider/openrouter',
  });
  assert.equal(denied.effect, 'Deny');
  assert.equal(denied.reason, 'explicit-deny');
  assert.equal(denied.decidingStatement?.policyId, 'BlockUnapproved');
  assert.equal(denied.decidingStatement?.sid, 'BlockOpenRouter');
  assert.equal(denied.decidingStatement?.source, 'direct');

  // Inline conditional Deny overrides group Allow
  const budgetDenied = evaluateAttachmentsWithTrace({
    ...snapshot,
    action: 'route:Invoke',
    resource: 'arn:iamrouter::route/auto',
    context: { 'iam:SpendTodayUsd': 2.5 },
  });
  assert.equal(budgetDenied.effect, 'Deny');
  assert.equal(budgetDenied.reason, 'explicit-deny');
  assert.equal(budgetDenied.decidingStatement?.source, 'inline:daily-cap');
  assert.equal(budgetDenied.decidingStatement?.sid, 'InlineCap');

  // Under budget -> allowed by group AdministratorAccess
  const allowed = evaluateAttachmentsWithTrace({
    ...snapshot,
    action: 'route:Invoke',
    resource: 'arn:iamrouter::route/auto',
    context: { 'iam:SpendTodayUsd': 0.5 },
  });
  assert.equal(allowed.effect, 'Allow');
  assert.equal(allowed.reason, 'allowed');
  assert.equal(allowed.decidingStatement?.policyId, 'AdministratorAccess');
  assert.equal(allowed.decidingStatement?.source, 'group:admins');

  // Standard evaluateAttachments stays backward-compatible
  assert.deepEqual(
    evaluateAttachments({
      ...snapshot,
      action: 'route:Invoke',
      resource: 'arn:iamrouter::route/auto',
      context: { 'iam:SpendTodayUsd': 0.5 },
    }),
    {
      effect: 'Allow',
      reason: 'allowed',
      policyVersions: [
        { id: 'BlockUnapproved', version: 'v2' },
        { id: 'AdministratorAccess', version: 'v1' },
      ],
    },
  );
});

test('trust policy parser and evaluator enforce strict Principal and Condition checks', () => {
  const trust = parseTrustPolicyDocument({
    Version: POLICY_DOCUMENT_VERSION,
    Statement: [
      {
        Sid: 'AllowCiAgent',
        Effect: 'Allow',
        Principal: { IAM: ['arn:iamrouter::user/service:ci-agent'] },
        Action: 'iam:AssumeRole',
      },
      {
        Sid: 'AllowSsoEngineering',
        Effect: 'Allow',
        Principal: { Federated: 'sso' },
        Action: 'iam:AssumeRole',
        Condition: { StringEquals: { 'sso:Group': 'engineering' } },
      },
    ],
  });

  assert.equal(
    evaluateTrustPolicy(trust, { principalId: 'service:ci-agent', authMethod: 'standard' }).allowed,
    true,
  );
  assert.equal(
    evaluateTrustPolicy(trust, { principalId: 'human:owner', authMethod: 'standard' }).allowed,
    false,
  );
  assert.equal(
    evaluateTrustPolicy(trust, {
      principalId: 'human:dev1',
      authMethod: 'sso',
      context: { 'sso:Group': 'engineering' },
    }).allowed,
    true,
  );
  assert.equal(
    evaluateTrustPolicy(trust, {
      principalId: 'human:dev1',
      authMethod: 'sso',
      context: { 'sso:Group': 'marketing' },
    }).allowed,
    false,
  );

  // Unknown field in trust policy must fail closed
  assert.throws(
    () =>
      parseTrustPolicyDocument({
        Version: POLICY_DOCUMENT_VERSION,
        Statement: [
          {
            Effect: 'Allow',
            Principal: { IAM: 'arn:iamrouter::user/service:ci-agent' },
            Action: 'iam:AssumeRole',
            Resource: '*',
          },
        ],
      }),
    InvalidPolicyDocumentError,
  );

  // evaluateWithTrace works standalone
  const trace = evaluateWithTrace({
    principalActive: true,
    action: 'route:Invoke',
    resource: 'arn:iamrouter::route/auto',
    statements: [],
  });
  assert.equal(trace.effect, 'Deny');
  assert.equal(trace.reason, 'implicit-deny');
  assert.equal(trace.decidingStatement, undefined);
});

test('negated condition operators fail closed on type/format mismatch and Object.prototype keys', () => {
  // Type/format mismatch on negated operators must return 'failed', NEVER 'matched'
  assert.equal(
    evaluateConditionBlock(
      validateConditionBlock({ NotIpAddress: { 'aws:SourceIp': '10.0.0.0/8' } }).block,
      { 'aws:SourceIp': 'not-an-ip-address' },
    ),
    'failed',
  );
  assert.equal(
    evaluateConditionBlock(
      validateConditionBlock({ NumericNotEquals: { 'iam:SpendTodayUsd': 5 } }).block,
      { 'iam:SpendTodayUsd': 'not-a-number' },
    ),
    'failed',
  );
  assert.equal(
    evaluateConditionBlock(
      validateConditionBlock({ StringNotEquals: { 'iam:ClientApp': 'blocked' } }).block,
      { 'iam:ClientApp': {} as unknown as string },
    ),
    'failed',
  );
  assert.equal(
    evaluateConditionBlock(
      validateConditionBlock({ StringNotLike: { 'iam:ClientApp': 'bad-*' } }).block,
      { 'iam:ClientApp': {} as unknown as string },
    ),
    'failed',
  );

  // Valid non-matching values still pass negated operators
  assert.equal(
    evaluateConditionBlock(
      validateConditionBlock({ NotIpAddress: { 'aws:SourceIp': '10.0.0.0/8' } }).block,
      { 'aws:SourceIp': '192.0.2.1' },
    ),
    'matched',
  );
  assert.equal(
    evaluateConditionBlock(
      validateConditionBlock({ NumericNotEquals: { 'iam:SpendTodayUsd': 5 } }).block,
      { 'iam:SpendTodayUsd': 4 },
    ),
    'matched',
  );

  // Object.prototype keys against plain {} context must return 'missing', NEVER read Object.prototype functions
  for (const protoKey of ['toString', 'constructor', 'valueOf', 'hasOwnProperty'] as const) {
    for (const block of [
      { StringNotEquals: { [protoKey]: 'x' } },
      { StringNotLike: { [protoKey]: 'x*' } },
      { NumericNotEquals: { [protoKey]: 1 } },
      { NotIpAddress: { [protoKey]: '10.0.0.0/8' } },
    ]) {
      const validated = validateConditionBlock(block);
      assert.deepEqual(validated.errors, []);
      assert.equal(evaluateConditionBlock(validated.block, {}), 'missing');
    }
  }
});

test('wildcard pattern matching is linear-time (ReDoS-safe) and IPv6 parser rejects malformed forms', () => {
  const evilPattern = `${'*a'.repeat(24)}*b`;
  const evilValue = `${'a'.repeat(48)}c`;
  const start = performance.now();
  assert.equal(matchesPattern(evilPattern, evilValue), false);
  assert.equal(
    matchesPattern(
      `arn:iamrouter::user/\${iam:username}/${evilPattern}`,
      `arn:iamrouter::user/alice/${evilValue}`,
      'alice',
    ),
    false,
  );
  const likeBlock = validateConditionBlock({ StringLike: { 'iam:tag': evilPattern } }).block;
  assert.equal(evaluateConditionBlock(likeBlock, { 'iam:tag': evilValue }), 'failed');
  const elapsedMs = performance.now() - start;
  assert.ok(elapsedMs < 200, `Expected linear-time glob matching, took ${elapsedMs}ms`);

  // Malformed IPv6 forms must be rejected
  assert.equal(parseCidr('1:2:3:4:5:6:7:8::/128'), undefined);
  assert.equal(parseCidr('::1:2:3:4:5:6:7:8/128'), undefined);
  assert.equal(parseCidr('1.2.3.4::1/128'), undefined);
  assert.equal(parseCidr('::1.2.3.4:5/128'), undefined);
  // Valid IPv4-mapped IPv6 forms still pass
  assert.ok(parseCidr('::ffff:192.0.2.128/128'));
  assert.ok(parseCidr('2001:db8::192.0.2.1/128'));
});

test('evaluateAnyAllowed fails fast on Explicit Deny across alias action/resource checks', () => {
  const statements = parsePolicyDocument({
    Version: POLICY_DOCUMENT_VERSION,
    Statement: [
      { Sid: 'AllowAll', Effect: 'Allow', Action: '*', Resource: '*' },
      { Sid: 'DenyIamWrite', Effect: 'Deny', Action: 'iam:Write', Resource: '*' },
    ],
  }).statements;

  const decision = evaluateAnyAllowed({
    principalActive: true,
    principalId: 'human:ops',
    statements,
    checks: [
      { action: 'iam:Manage', resource: 'arn:iamrouter::iam/settings' },
      { action: 'iam:Write', resource: 'arn:iamrouter::iam/settings' },
    ],
  });
  assert.deepEqual(decision, { effect: 'Deny', reason: 'explicit-deny' });
});
