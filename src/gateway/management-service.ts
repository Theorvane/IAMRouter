import { readEnvAlias } from './env-alias.ts';
import { type OwnedGatewayProcessOptions, runOwnedGatewayProcess } from './gateway-service.ts';
import {
  type PostgresSsoManagementRuntimePorts,
  startPostgresSsoManagementGateway,
} from './postgres-gateway-runtime.ts';

export type ManagementBootstrapPorts = Omit<
  PostgresSsoManagementRuntimePorts,
  'host' | 'port' | 'now' | 'newRequestId'
>;
type ManagementServiceOptions = Omit<
  OwnedGatewayProcessOptions<ManagementBootstrapPorts>,
  'factoryName' | 'validatePorts' | 'start'
> & {
  readonly start?: OwnedGatewayProcessOptions<ManagementBootstrapPorts>['start'];
};

function isManagementBootstrap(value: unknown): value is ManagementBootstrapPorts {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const input = value as Record<string, unknown>;
  return (
    typeof input.openConnection === 'function' &&
    typeof input.issuer === 'string' &&
    input.issuer.length > 0 &&
    typeof input.audience === 'string' &&
    input.audience.length > 0 &&
    typeof input.jwks === 'object' &&
    input.jwks !== null &&
    !Array.isArray(input.jwks)
  );
}

/** Explicit separate management process; never auto-started by inference. */
export function runManagementService(options: ManagementServiceOptions): Promise<void> {
  const env = options.env;
  return runOwnedGatewayProcess({
    ...options,
    env: {
      IAMROUTER_BOOTSTRAP_MODULE: readEnvAlias(env, 'MANAGEMENT_BOOTSTRAP_MODULE'),
      IAMROUTER_HOST: readEnvAlias(env, 'MANAGEMENT_HOST'),
      IAMROUTER_PORT: readEnvAlias(env, 'MANAGEMENT_PORT') ?? '8081',
      IAMROUTER_SHUTDOWN_MS: readEnvAlias(env, 'MANAGEMENT_SHUTDOWN_MS'),
    },
    factoryName: 'createManagementPorts',
    validatePorts: isManagementBootstrap,
    start: options.start ?? startPostgresSsoManagementGateway,
  });
}
