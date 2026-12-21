/** Run against the real route editor after choosing Jev, not its connection form. */
export function assertRoutingJevTimeoutBoundary(document: { getElementById(id: string): unknown }) {
  const field = document.getElementById('routing.settings.jevTimeout');
  if (!field || typeof field !== 'object' || !('max' in field))
    throw new Error('Route Jev timeout input is missing');
  if (field.max !== '3000')
    throw new Error(`Route Jev timeout maximum must match server: expected 3000, got ${field.max}`);
  return { maximum: 3000 };
}
