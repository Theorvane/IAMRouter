import { validateConditionBlock } from '../policy/conditions.ts';
import { evaluate, type Statement } from '../policy/evaluate.ts';
import type { PolicyVersion } from '../policy/evaluate-attachments.ts';

export type TokenManagementExpiry = number | 'never';
export type TokenManagementLifetimeMode = 'finite' | 'never';

export interface TokenManagementActor {
  readonly id: string;
  readonly active: boolean;
  readonly statements: readonly Statement[];
  readonly policyVersions: readonly PolicyVersion[];
}

export interface TokenManagementAuditEvent {
  readonly kind: 'token-management-allowed' | 'token-management-denied';
  readonly operation: 'issue' | 'revoke';
  readonly requestId: string;
  readonly actorId: string;
  readonly targetPrincipalId: string | null;
  readonly credentialId?: string;
  readonly lifetimeMode?: TokenManagementLifetimeMode;
  readonly policyVersions: readonly PolicyVersion[];
}

export class TokenManagementDenied extends Error {
  constructor() {
    super('Token management denied');
    this.name = 'TokenManagementDenied';
  }
}

export class TokenManagementUnavailable extends Error {
  constructor() {
    super('Token management unavailable');
    this.name = 'TokenManagementUnavailable';
  }
}

export class InvalidTokenManagementInput extends Error {
  constructor() {
    super('Invalid token management input');
    this.name = 'InvalidTokenManagementInput';
  }
}

export class InvalidTokenManagementLifetime extends Error {
  constructor() {
    super('Invalid token management lifetime');
    this.name = 'InvalidTokenManagementLifetime';
  }
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 256;
}

function completeArray(value: unknown, valid: (entry: unknown) => boolean): boolean {
  if (!Array.isArray(value)) return false;
  for (let index = 0; index < value.length; index++) {
    if (!Object.hasOwn(value, index) || !valid(value[index])) return false;
  }
  return true;
}

function validExpiry(value: unknown): value is TokenManagementExpiry {
  return (
    value === 'never' || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
  );
}

function expiryMode(expiresAt: TokenManagementExpiry): TokenManagementLifetimeMode {
  return expiresAt === 'never' ? 'never' : 'finite';
}

function validActor(value: unknown): value is TokenManagementActor {
  if (typeof value !== 'object' || value === null) return false;
  const actor = value as Record<string, unknown>;
  return (
    validId(actor.id) &&
    typeof actor.active === 'boolean' &&
    completeArray(
      actor.statements,
      (statement: unknown) =>
        typeof statement === 'object' &&
        statement !== null &&
        'effect' in statement &&
        (statement.effect === 'Allow' || statement.effect === 'Deny') &&
        'actions' in statement &&
        completeArray(statement.actions, (action: unknown) => typeof action === 'string') &&
        'resources' in statement &&
        completeArray(statement.resources, (resource: unknown) => typeof resource === 'string') &&
        (!('condition' in statement) ||
          statement.condition === undefined ||
          validateConditionBlock(statement.condition).errors.length === 0),
    ) &&
    completeArray(
      actor.policyVersions,
      (policy: unknown) =>
        typeof policy === 'object' &&
        policy !== null &&
        'id' in policy &&
        validId(policy.id) &&
        'version' in policy &&
        validId(policy.version),
    )
  );
}

function snapshotActor(actor: TokenManagementActor): TokenManagementActor {
  return Object.freeze({
    id: actor.id,
    active: actor.active,
    statements: Object.freeze(
      actor.statements.map((statement) => {
        const validatedCondition =
          statement.condition === undefined
            ? undefined
            : validateConditionBlock(statement.condition).block;
        return Object.freeze({
          ...(statement.sid === undefined ? {} : { sid: statement.sid }),
          effect: statement.effect,
          actions: Object.freeze([...statement.actions]),
          resources: Object.freeze([...statement.resources]),
          ...(validatedCondition === undefined ? {} : { condition: validatedCondition }),
        });
      }),
    ),
    policyVersions: Object.freeze(
      actor.policyVersions.map((policy) =>
        Object.freeze({
          id: policy.id,
          version: policy.version,
        }),
      ),
    ),
  });
}

/** A trusted caller supplies authenticated actor context; it never comes from the request body. */
export function createTokenManagementCoordinator(ports: {
  readonly findOwner: (credentialId: string) => Promise<string | undefined>;
  readonly issueToken: (input: {
    readonly principalId: string;
    readonly actorId: string;
    readonly requestId: string;
    readonly expiresAt: TokenManagementExpiry;
  }) => Promise<{ readonly credentialId: string; readonly token: string }>;
  readonly revokeToken: (input: {
    readonly credentialId: string;
    readonly actorId: string;
    readonly requestId: string;
  }) => Promise<boolean>;
  readonly writeAudit: (event: TokenManagementAuditEvent) => Promise<void>;
}) {
  async function audit(event: TokenManagementAuditEvent): Promise<void> {
    try {
      await ports.writeAudit(Object.freeze(event));
    } catch {
      throw new TokenManagementUnavailable();
    }
  }

  async function decide(
    actor: TokenManagementActor,
    requestId: string,
    operation: 'issue' | 'revoke',
    targetPrincipalId: string | null,
    lifetimeMode: TokenManagementLifetimeMode | undefined,
    credentialId?: string,
  ): Promise<void> {
    let allowed = false;
    if (targetPrincipalId !== null) {
      const adminDecision = evaluate({
        principalActive: actor.active,
        principalId: actor.id,
        action: 'iam:Manage',
        resource: `principal:${targetPrincipalId}`,
        statements: actor.statements,
      });
      if (adminDecision.effect === 'Allow') {
        allowed = true;
      } else if (adminDecision.reason !== 'explicit-deny' && targetPrincipalId === actor.id) {
        const selfArn = evaluate({
          principalActive: actor.active,
          principalId: actor.id,
          action: 'token:ManageSelf',
          resource: `arn:iamrouter::user/${actor.id}`,
          statements: actor.statements,
        });
        const selfLegacy = evaluate({
          principalActive: actor.active,
          principalId: actor.id,
          action: 'token:ManageSelf',
          resource: `principal:${actor.id}`,
          statements: actor.statements,
        });
        allowed =
          selfArn.reason !== 'explicit-deny' &&
          selfLegacy.reason !== 'explicit-deny' &&
          (selfArn.effect === 'Allow' || selfLegacy.effect === 'Allow');
      }
    }
    await audit({
      kind: allowed ? 'token-management-allowed' : 'token-management-denied',
      operation,
      requestId,
      actorId: actor.id,
      targetPrincipalId,
      ...(credentialId === undefined ? {} : { credentialId }),
      ...(lifetimeMode === undefined ? {} : { lifetimeMode }),
      policyVersions: actor.policyVersions,
    });
    if (!allowed) throw new TokenManagementDenied();
  }

  return {
    async issue(input: {
      readonly actor: TokenManagementActor;
      readonly requestId: string;
      readonly principalId: string;
      readonly expiresAt: TokenManagementExpiry;
    }) {
      if (
        !validActor(input.actor) ||
        !validId(input.requestId) ||
        !validId(input.principalId) ||
        !validExpiry(input.expiresAt)
      ) {
        throw new InvalidTokenManagementInput();
      }
      const actor = snapshotActor(input.actor);
      const { requestId, principalId, expiresAt } = input;
      const lifetimeMode = expiryMode(expiresAt);
      await decide(actor, requestId, 'issue', principalId, lifetimeMode);
      try {
        return await ports.issueToken({
          principalId,
          actorId: actor.id,
          requestId,
          expiresAt,
        });
      } catch (error) {
        if (error instanceof InvalidTokenManagementLifetime) {
          throw new InvalidTokenManagementLifetime();
        }
        if (error instanceof InvalidTokenManagementInput) {
          throw new InvalidTokenManagementInput();
        }
        throw new TokenManagementUnavailable();
      }
    },
    async revoke(input: {
      readonly actor: TokenManagementActor;
      readonly requestId: string;
      readonly credentialId: string;
    }): Promise<boolean> {
      if (!validActor(input.actor) || !validId(input.requestId) || !validId(input.credentialId)) {
        throw new InvalidTokenManagementInput();
      }
      const actor = snapshotActor(input.actor);
      const { requestId, credentialId } = input;
      let owner: string | undefined;
      if (actor.active) {
        try {
          owner = await ports.findOwner(credentialId);
        } catch {
          throw new TokenManagementUnavailable();
        }
        if (owner !== undefined && !validId(owner)) throw new TokenManagementUnavailable();
      }
      await decide(actor, requestId, 'revoke', owner ?? null, undefined, credentialId);
      try {
        return await ports.revokeToken({
          credentialId,
          actorId: actor.id,
          requestId,
        });
      } catch {
        throw new TokenManagementUnavailable();
      }
    },
  };
}
