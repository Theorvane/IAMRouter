import type { BuiltinManagementBootstrapPorts } from '../src/gateway/builtin-management-runtime.ts';

let prepared: BuiltinManagementBootstrapPorts | undefined;

/** Process-local handoff, never a serialized evidence or caller-supplied flag. */
export function prepareOfflineManagementPorts(ports: BuiltinManagementBootstrapPorts): void {
  if (prepared) throw new Error('Offline launch unavailable');
  prepared = ports;
}

export function createBuiltinManagementPorts(): BuiltinManagementBootstrapPorts {
  if (!prepared) throw new Error('Offline launch unavailable');
  const ports = prepared;
  prepared = undefined;
  return ports;
}
