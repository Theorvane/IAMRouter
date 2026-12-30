import { useEffect, useRef } from 'react';
import type { CatalogRequest } from '../../catalog-client.ts';
import type { TranslationKey } from '../../i18n/index.ts';
import {
  type createPlaygroundSession,
  mountPlaygroundPanel,
  type PlaygroundNavigation,
  type PlaygroundPanelEnv,
  parsePlaygroundMarkdown,
} from '../../playground-panel.ts';
import { createSelfServicePanelRequest } from '../../self-service-request.ts';
import { useI18n } from '../lib/preferences.tsx';

interface PlaygroundViewProps {
  readonly request: CatalogRequest;
  readonly session: ReturnType<typeof createPlaygroundSession>;
  readonly canSend: boolean;
  readonly enabled: boolean;
  readonly canOpen: (view: PlaygroundNavigation) => boolean;
  readonly onNavigate: (view: PlaygroundNavigation) => void;
  readonly onUnauthenticated: () => void;
}

/** Hosts the chat shared with the built-in console; the panel owns everything inside. */
export function PlaygroundView(props: PlaygroundViewProps) {
  const root = useRef<HTMLDivElement>(null);
  const { t, locale } = useI18n();
  // The panel outlives React renders, so it reads the current props through this ref.
  const latest = useRef({ ...props, t });
  latest.current = { ...props, t };
  const panel = useRef<ReturnType<typeof mountPlaygroundPanel>>(undefined);
  const { request, session, canSend, enabled } = props;

  useEffect(() => {
    if (!root.current) return;
    const abort = new AbortController();
    const controller = mountPlaygroundPanel({
      root: root.current as unknown as PlaygroundPanelEnv['root'],
      document: document as unknown as PlaygroundPanelEnv['document'],
      session,
      parseMarkdown: parsePlaygroundMarkdown,
      canSend,
      enabled,
      t: (key, vars) => latest.current.t(key as TranslationKey, vars),
      now: () => Date.now(),
      storage: {
        get: (key) => {
          try {
            return localStorage.getItem(key);
          } catch {
            return null;
          }
        },
        set: (key, value) => {
          try {
            localStorage.setItem(key, value);
          } catch {
            // Preferences are optional; private browsing may refuse storage.
          }
        },
        remove: (key) => {
          try {
            localStorage.removeItem(key);
          } catch {
            // Preferences are optional; private browsing may refuse storage.
          }
        },
      },
      origin: window.location.origin,
      copy: (text) => navigator.clipboard.writeText(text),
      navigate: (view) => latest.current.onNavigate(view),
      canOpen: (view) => latest.current.canOpen(view),
      unauthorized: () => latest.current.onUnauthenticated(),
      request: createSelfServicePanelRequest(request, abort.signal),
    });
    panel.current = controller;
    return () => {
      controller.dispose();
      abort.abort();
      panel.current = undefined;
    };
  }, [request, session, canSend, enabled]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a locale change repaints the labels.
  useEffect(() => {
    panel.current?.refresh();
  }, [locale]);

  return <div ref={root} />;
}
