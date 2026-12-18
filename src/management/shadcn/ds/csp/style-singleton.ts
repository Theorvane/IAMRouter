/**
 * CSP-safe replacement for `react-style-singleton`, aliased in the workspace bundle (#1182).
 * The original injects a <style> element, which the management CSP (style-src 'self') blocks.
 * react-remove-scroll only uses it for the optional `inert` mode, which Radix does not enable,
 * so the sheet renders nothing.
 */
export function styleSingleton() {
  return function StyleSheet(_props: { readonly styles: string; readonly dynamic?: boolean }) {
    return null;
  };
}

export function styleHookSingleton() {
  return (_styles: string, _isDynamic?: boolean) => {};
}

export function stylesheetSingleton() {
  return { add: (_style: string) => {}, remove: () => {} };
}
