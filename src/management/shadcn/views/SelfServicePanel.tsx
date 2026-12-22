import { useEffect, useRef } from 'react';
import type { DashboardDocument, DashboardNode } from '../../builtin-management-dashboard.ts';
import type { CatalogRequest } from '../../catalog-client.ts';
import { mountSelfServicePanel } from '../../self-service-panel.ts';
import { createSelfServicePanelRequest } from '../../self-service-request.ts';
import { useI18n } from '../lib/preferences.tsx';

export function SelfServicePanel({
  mode,
  request,
  canWrite,
  onUnauthenticated,
}: {
  readonly mode: 'models' | 'routing' | 'playground';
  readonly request: CatalogRequest;
  readonly canWrite: boolean;
  readonly onUnauthenticated: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const { locale } = useI18n();
  useEffect(() => {
    if (!root.current) return;
    const abort = new AbortController();
    const controller = mountSelfServicePanel({
      root: root.current as unknown as DashboardNode,
      document: document as unknown as DashboardDocument,
      mode,
      canWrite,
      locale,
      unauthorized: onUnauthenticated,
      copy: (text) => navigator.clipboard.writeText(text),
      request: createSelfServicePanelRequest(request, abort.signal),
    });
    return () => {
      abort.abort();
      controller.dispose();
    };
  }, [mode, request, canWrite, locale, onUnauthenticated]);
  return <div ref={root} className="flex flex-col gap-4 mb-6" />;
}
