/**
 * Reads an IAMRouter environment variable with backward-compatible fallback to the legacy
 * OPENGRANTER_* name when the primary IAMROUTER_* variable is unset. Explicit empty strings
 * on the primary variable are preserved so fail-closed flags never fall back to legacy values.
 */
export function readEnvAlias(env: NodeJS.ProcessEnv, suffix: string): string | undefined {
  const primary = env[`IAMROUTER_${suffix}`];
  return primary !== undefined ? primary : env[`OPENGRANTER_${suffix}`];
}
