/**
 * CSP-safe replacement for `react-remove-scroll-bar`, aliased in the workspace bundle (#1182).
 * Radix modal layers (Dialog, modal Popover/Menu) lock page scroll through it; the original
 * writes an injected <style> element that style-src 'self' blocks. This version toggles the
 * `ds-scroll-locked` class (declared in ds/tokens.css) on <body> while any lock is mounted.
 */
import { useEffect } from 'react';

export {
  fullWidthClassName,
  noScrollbarsClassName,
  removedBarSizeVariable,
  zeroRightClassName,
} from './constants.ts';

const LOCK_CLASS = 'ds-scroll-locked';
let locks = 0;

export function RemoveScrollBar(_props: {
  readonly noRelative?: boolean;
  readonly noImportant?: boolean;
  readonly gapMode?: 'margin' | 'padding';
}) {
  useEffect(() => {
    locks += 1;
    document.body.classList.add(LOCK_CLASS);
    return () => {
      locks = Math.max(0, locks - 1);
      if (locks === 0) document.body.classList.remove(LOCK_CLASS);
    };
  }, []);
  return null;
}

export function getGapWidth(_gapMode?: 'margin' | 'padding') {
  return { left: 0, top: 0, right: 0, gap: 0 };
}
