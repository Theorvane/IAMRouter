import {
  isValidBootstrapSignupPort,
  isValidJevChoiceBootstrapPort,
  isValidJevConfigBootstrapPort,
  isValidProviderAccountsBootstrapPort,
  isValidWriterPort,
} from './builtin-management-bootstrap-config.ts';
import { managementOrigin } from './builtin-management-http.ts';
import {
  type BuiltinManagementBootstrapPorts,
  startBuiltinManagementRuntime,
} from './builtin-management-runtime.ts';
import { validateBuiltinManagementSsoConfiguration } from './builtin-management-sso-config.ts';
import { readEnvAlias } from './env-alias.ts';
import type { OwnedGatewayProcessOptions } from './gateway-service.ts';
import { runOwnedGatewayProcess } from './gateway-service.ts';
import { runManagementService } from './management-service.ts';

export function managementAuthMode(env: NodeJS.ProcessEnv): 'builtin' | 'oidc' {
  const mode = readEnvAlias(env, 'MANAGEMENT_AUTH_MODE') ?? 'builtin';
  if (mode !== 'builtin' && mode !== 'oidc') throw new Error('Invalid management auth mode');
  return mode;
}

type Options = Omit<
  OwnedGatewayProcessOptions<BuiltinManagementBootstrapPorts>,
  'factoryName' | 'validatePorts' | 'start'
> & {
  readonly builtin?: () => Promise<void>;
  readonly oidc?: () => Promise<void>;
};
export function validBuiltinManagementPorts(
  value: unknown,
): value is BuiltinManagementBootstrapPorts {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = value as Record<string, unknown>;
  try {
    if (
      typeof row.openConnection !== 'function' ||
      (row.readHealth !== undefined && typeof row.readHealth !== 'function') ||
      typeof row.origin !== 'string' ||
      managementOrigin(row.origin) !== row.origin ||
      (row.routingQualityEnforcementEnabled !== undefined &&
        typeof row.routingQualityEnforcementEnabled !== 'boolean') ||
      (row.bootstrapSignup !== undefined && !isValidBootstrapSignupPort(row.bootstrapSignup)) ||
      (row.tokenWrites !== undefined && !isValidWriterPort(row.tokenWrites)) ||
      (row.routingWrites !== undefined && !isValidWriterPort(row.routingWrites, true)) ||
      (row.providerAccounts !== undefined &&
        !isValidProviderAccountsBootstrapPort(row.providerAccounts)) ||
      (row.jevChoice !== undefined && !isValidJevChoiceBootstrapPort(row.jevChoice)) ||
      (row.jevConfig !== undefined && !isValidJevConfigBootstrapPort(row.jevConfig))
    )
      return false;
    if (row.sso !== undefined) {
      validateBuiltinManagementSsoConfiguration(row.sso, row.origin);
    }
    return true;
  } catch {
    return false;
  }
}
/** Opt-in executable only. Existing public, management bearer and standalone SSO processes are unchanged. */
export async function runPrivateManagementService(options: Options): Promise<void> {
  let mode: 'builtin' | 'oidc';
  try {
    mode = managementAuthMode(options.env);
  } catch {
    options.report('Management configuration invalid');
    options.exit(1);
    return;
  }
  try {
    if (mode === 'oidc') {
      options.report('Management authentication: Bearer API');
      await (options.oidc ?? (() => runManagementService(options)))();
      return;
    }
    await (
      options.builtin ??
      (() =>
        runOwnedGatewayProcess({
          ...options,
          env: {
            IAMROUTER_BOOTSTRAP_MODULE: readEnvAlias(options.env, 'MANAGEMENT_BOOTSTRAP_MODULE'),
            IAMROUTER_HOST: readEnvAlias(options.env, 'MANAGEMENT_HOST') ?? '127.0.0.1',
            IAMROUTER_PORT: readEnvAlias(options.env, 'MANAGEMENT_PORT') ?? '8082',
            IAMROUTER_SHUTDOWN_MS: readEnvAlias(options.env, 'MANAGEMENT_SHUTDOWN_MS'),
          },
          factoryName: 'createBuiltinManagementPorts',
          validatePorts: validBuiltinManagementPorts,
          start: startBuiltinManagementRuntime,
        }))
    )();
  } catch {
    options.report('Management startup unavailable');
    options.exit(1);
  }
}
