import { useEffect, useRef } from 'react';
import { PROVIDER_CATALOG } from '../../../providers/provider-catalog.ts';
import type { DashboardDocument, DashboardNode } from '../../builtin-management-dashboard.ts';
import type { CatalogRequest } from '../../catalog-client.ts';
import { mountModelRouterPanel } from '../../model-router-panel.ts';
import {
  type createProviderDiscoverySession,
  mountSelfServicePanel,
} from '../../self-service-panel.ts';
import { createSelfServicePanelRequest } from '../../self-service-request.ts';
import { useI18n } from '../lib/preferences.tsx';

export function SelfServicePanel({
  mode,
  request,
  canWrite,
  onUnauthenticated,
  discoverySession,
}: {
  readonly mode: 'models' | 'routing' | 'playground';
  readonly request: CatalogRequest;
  readonly canWrite: boolean;
  readonly onUnauthenticated: () => void;
  readonly discoverySession: ReturnType<typeof createProviderDiscoverySession>;
}) {
  const root = useRef<HTMLDivElement>(null);
  const { locale } = useI18n();
  useEffect(() => {
    if (!root.current) return;
    const abort = new AbortController();
    const shared = {
      root: root.current as unknown as DashboardNode,
      document: document as unknown as DashboardDocument,
      canWrite,
      locale,
      providerCatalog: PROVIDER_CATALOG,
      unauthorized: onUnauthenticated,
      copy: (text: string) => navigator.clipboard.writeText(text),
      request: createSelfServicePanelRequest(request, abort.signal),
    };
    const controller =
      mode === 'playground'
        ? mountSelfServicePanel({ ...shared, mode, discoverySession })
        : mountModelRouterPanel({ ...shared, mode });
    return () => {
      abort.abort();
      controller.dispose();
    };
  }, [mode, request, canWrite, locale, onUnauthenticated, discoverySession]);
  return <div ref={root} className="flex flex-col gap-4 mb-6" />;
}
