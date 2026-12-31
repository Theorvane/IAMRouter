import { useEffect, useRef } from 'react';
import { PROVIDER_CATALOG } from '../../../providers/provider-catalog.ts';
import type { DashboardDocument, DashboardNode } from '../../builtin-management-dashboard.ts';
import type { CatalogRequest } from '../../catalog-client.ts';
import { type AccountIssue, mountModelRouterPanel } from '../../model-router-panel.ts';
import { createSelfServicePanelRequest } from '../../self-service-request.ts';
import { useI18n } from '../lib/preferences.tsx';

export function SelfServicePanel({
  mode,
  request,
  canWrite,
  onNavigate,
  onAccountIssues,
  onUnauthenticated,
}: {
  readonly mode: 'models' | 'routing';
  readonly request: CatalogRequest;
  readonly canWrite: boolean;
  /** Must be stable between renders; left out when Routing is not open to the principal. */
  readonly onNavigate?: ((view: 'routing') => void) | undefined;
  /** Must be stable between renders; receives sanitized Models account issues. */
  readonly onAccountIssues?: ((issues: readonly AccountIssue[]) => void) | undefined;
  readonly onUnauthenticated: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const { locale, tDynamic } = useI18n();
  useEffect(() => {
    if (!root.current) return;
    const abort = new AbortController();
    const controller = mountModelRouterPanel({
      root: root.current as unknown as DashboardNode,
      document: document as unknown as DashboardDocument,
      mode,
      canWrite,
      locale,
      translate: tDynamic,
      providerCatalog: PROVIDER_CATALOG,
      unauthorized: onUnauthenticated,
      ...(onNavigate ? { openRouting: () => onNavigate('routing') } : {}),
      ...(onAccountIssues ? { onAccountIssues } : {}),
      copy: (text: string) => navigator.clipboard.writeText(text),
      request: createSelfServicePanelRequest(request, abort.signal),
    });
    return () => {
      abort.abort();
      controller.dispose();
    };
  }, [mode, request, canWrite, locale, tDynamic, onNavigate, onAccountIssues, onUnauthenticated]);
  return <div ref={root} className="flex flex-col gap-4 mb-6" />;
}
