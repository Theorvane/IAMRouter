import { createNodeRequestServer } from '../gateway/node-request-server.ts';
import { BRAND_ICON_LINKS, BRAND_ICONS } from './brand-icons.ts';
import { themePrepaintScript } from './theme/assets.ts';

export interface ManagementBrowserHttpOptions {
  /** Trusted, bundled PUBLIC JavaScript build artifact; never credentials or user HTML.
   * Own its versioning/build separately. This server neither bundles nor authenticates it.
   */
  readonly javascript: string;
  /** Optional trusted, compiled PUBLIC stylesheet served at /management/app.css.
   * Defaults to the built-in fixed stylesheet when omitted.
   */
  readonly stylesheet?: string;
  /** Existing application boundary, with its own fresh authentication and IAM.
   * Receives non-static requests unchanged; no SSO-to-proxy authority is inferred.
   */
  readonly application: (request: Request) => Promise<Response>;
}

const document = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>IAMRouter management</title>${BRAND_ICON_LINKS}<script src="/management-theme.js"></script><link rel="stylesheet" href="/management/app.css"></head><body><main id="app"><h1>IAMRouter management</h1><p role="status" aria-live="polite">Loading application. Sign-in and permission checks are required before private data can be shown.</p></main><noscript>JavaScript is required for this management application.</noscript><script type="module" src="/management/app.js"></script></body></html>`;

// Fixed public presentation only; no values from requests or model metadata.
// Strict CSP style-src 'self': zero @import, zero external fonts/images/URLs, zero inline styles.
const stylesheet = [
  ':root {',
  '  --og-font-sans: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;',
  '  --og-font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;',
  '  --og-bg: #fafafa;',
  '  --og-card: #ffffff;',
  '  --og-muted: #f4f4f5;',
  '  --og-hover: #e4e4e7;',
  '  --og-fg: #18181b;',
  '  --og-fg-secondary: #3f3f46;',
  '  --og-fg-muted: #52525b;',
  '  --og-border: #e4e4e7;',
  '  --og-border-strong: #71717a;',
  '  --og-primary: #18181b;',
  '  --og-primary-hover: #27272a;',
  '  --og-primary-fg: #fafafa;',
  '  --og-focus: #1d4ed8;',
  '  --og-info-bg: #eff6ff;',
  '  --og-info-fg: #1e3a8a;',
  '  --og-info-border: #bfdbfe;',
  '  --og-info-accent: #1d4ed8;',
  '  --og-success-bg: #ecfdf5;',
  '  --og-success-fg: #065f46;',
  '  --og-success-border: #a7f3d0;',
  '  --og-warn-bg: #fffbeb;',
  '  --og-warn-fg: #78350f;',
  '  --og-warn-border: #fcd34d;',
  '  --og-warn-accent: #b45309;',
  '  --og-danger-bg: #fef2f2;',
  '  --og-danger-fg: #7f1d1d;',
  '  --og-danger-border: #fecaca;',
  '  --og-danger-accent: #b91c1c;',
  '  --og-danger-btn: #991b1b;',
  '  --og-danger-btn-hover: #7f1d1d;',
  '  --og-direct-bg: #e0f2fe;',
  '  --og-direct-fg: #0c4a6e;',
  '  --og-direct-border: #7dd3fc;',
  '  --og-router-bg: #ede9fe;',
  '  --og-router-fg: #4c1d95;',
  '  --og-router-border: #c4b5fd;',
  '  --og-radius-sm: 0.25rem;',
  '  --og-radius-md: 0.375rem;',
  '  --og-radius-lg: 0.5rem;',
  '  --og-radius-xl: 0.75rem;',
  '  --og-radius-2xl: 1rem;',
  '  --og-radius-pill: 9999px;',
  '}',
  '*, *::before, *::after { box-sizing: border-box; }',
  'html, body { margin: 0; padding: 0; max-width: 100%; min-height: 100vh; }',
  'dd { margin: 0; }',
  'body { font-family: var(--og-font-sans); font-size: 0.9375rem; line-height: 1.5; color: var(--og-fg); background: var(--og-bg); -webkit-font-smoothing: antialiased; }',
  '#app { width: 100%; min-height: 100vh; margin: 0 auto; padding: 0; min-width: 0; max-width: 100%; display: flex; flex-direction: column; }',
  '.og-tabular { font-variant-numeric: tabular-nums; }',
  '.management-model-description { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; }',
  '#app button, #app input, #app select { font-family: inherit; min-height: 44px; border-radius: var(--og-radius-lg); max-width: 100%; }',
  '#app button { min-width: 44px; padding: 0.5rem 0.875rem; font-size: 0.875rem; font-weight: 600; line-height: 1.25; background: var(--og-card); color: var(--og-fg); border: 1px solid var(--og-border-strong); cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 0.5rem; text-align: center; }',
  '#app button:hover:not(:disabled) { background: var(--og-muted); }',
  '#app button:disabled, #app input:disabled, #app select:disabled { background: var(--og-muted); color: var(--og-fg-muted); border-color: var(--og-border); cursor: not-allowed; }',
  '#app input, #app select { font-size: 0.9375rem; line-height: 1.4; padding: 0.5rem 0.75rem; background: var(--og-card); color: var(--og-fg); border: 1px solid var(--og-border-strong); width: 100%; }',
  '#app input[aria-invalid="true"] { border-color: var(--og-danger-accent); background: var(--og-danger-bg); }',
  '#app :focus-visible, #app [tabindex="-1"]:focus { outline: 3px solid var(--og-focus); outline-offset: 2px; }',
  '#app button.og-btn-primary, #app button.og-cfg-button-primary { background: var(--og-primary); color: var(--og-primary-fg); border-color: var(--og-primary); }',
  '#app button.og-btn-primary:hover:not(:disabled), #app button.og-cfg-button-primary:hover:not(:disabled) { background: var(--og-primary-hover); border-color: var(--og-primary-hover); }',
  '#app button.og-btn-danger, #app button.og-cfg-button-danger { background: var(--og-danger-btn); color: #ffffff; border-color: var(--og-danger-btn); }',
  '#app button.og-btn-danger:hover:not(:disabled), #app button.og-cfg-button-danger:hover:not(:disabled) { background: var(--og-danger-btn-hover); border-color: var(--og-danger-btn-hover); }',
  /* Preview banner */
  '.og-preview-bar { background: var(--og-warn-bg); color: var(--og-warn-fg); border-bottom: 1px solid var(--og-warn-border); width: 100%; }',
  '.og-preview-bar-inner { width: 100%; max-width: 72rem; margin: 0 auto; padding: 0.625rem 1rem; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.5rem; font-size: 0.8125rem; }',
  '.og-preview-bar-text { margin: 0; }',
  '.og-preview-bar-title { font-weight: 700; letter-spacing: 0.02em; margin-right: 0.5rem; }',
  /* Unified sticky topbar shell */
  '.og-ops-shell { display: flex; flex-direction: column; min-height: 100vh; width: 100%; min-width: 0; max-width: 100%; }',
  '.og-topbar { position: sticky; top: 0; z-index: 30; background: var(--og-card); border-bottom: 1px solid var(--og-border); width: 100%; }',
  '.og-topbar-inner { width: 100%; max-width: 72rem; margin: 0 auto; padding: 0.75rem 1rem; display: flex; flex-direction: column; gap: 0.75rem; }',
  '.og-topbar-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.75rem; }',
  '.og-brand { display: inline-flex; align-items: center; gap: 0.5rem; }',
  '.og-brand-mark { width: 1.25rem; height: 1.25rem; display: block; flex-shrink: 0; }',
  '.og-ops-title { margin: 0; font-size: 0.9375rem; font-weight: 700; letter-spacing: -0.02em; color: var(--og-fg); line-height: 1.25; }',
  '.og-ops-subtitle { margin: 0; font-size: 0.75rem; color: var(--og-fg-muted); }',
  '.og-ops-nav { display: flex; flex-wrap: wrap; gap: 0.5rem; align-items: stretch; }',
  '#app button.og-ops-nav-button { background: var(--og-muted); color: var(--og-fg-secondary); border: 1px solid var(--og-border); padding: 0.5rem 0.75rem; font-size: 0.875rem; font-weight: 500; flex: 1 1 auto; }',
  '#app button.og-ops-nav-button:hover:not(:disabled) { background: var(--og-hover); color: var(--og-fg); }',
  '#app button.og-ops-nav-button[aria-pressed="true"] { background: var(--og-primary); color: var(--og-primary-fg); border-color: var(--og-primary); font-weight: 600; }',
  '#app button.og-ops-nav-button[aria-pressed="true"]:hover:not(:disabled), #app button.og-ops-nav-button[aria-pressed="true"]:focus-visible:not(:disabled) { background: var(--og-primary-hover); color: var(--og-primary-fg); border-color: var(--og-primary-hover); }',
  '.og-page-wrap { width: 100%; max-width: 72rem; margin: 0 auto; padding: 1.25rem 1rem 2.5rem; display: flex; flex-direction: column; gap: 1.25rem; min-width: 0; }',
  '.og-ops-notice { margin: 0; padding: 0.625rem 0.875rem; font-size: 0.8125rem; color: var(--og-fg-secondary); background: var(--og-muted); border: 1px solid var(--og-border); border-radius: var(--og-radius-xl); overflow-wrap: anywhere; }',
  '.og-ops-content { min-width: 0; max-width: 100%; display: flex; flex-direction: column; gap: 1.25rem; }',
  /* Shared page & component primitives */
  '.og-page-section { width: 100%; max-width: 72rem; margin: 0 auto; padding: 1.25rem 1rem 2.5rem; display: flex; flex-direction: column; gap: 1.25rem; min-width: 0; }',
  '.og-ops-content .og-page-section { padding: 0; max-width: 100%; margin: 0; }',
  '.og-page-section *, .og-ops-content * { min-width: 0; overflow-wrap: anywhere; }',
  '.og-page-header { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 0.875rem 1rem; padding-bottom: 1rem; border-bottom: 1px solid var(--og-border); }',
  '.og-page-header-copy { display: flex; flex-direction: column; gap: 0.25rem; flex: 1 1 16rem; }',
  '.og-page-title { margin: 0; font-size: 1.5rem; font-weight: 600; letter-spacing: -0.025em; line-height: 1.25; color: var(--og-fg); }',
  '.og-page-desc { margin: 0; font-size: 0.875rem; color: var(--og-fg-muted); }',
  '.og-page-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; }',
  '.og-card { background: var(--og-card); border: 1px solid var(--og-border); border-radius: var(--og-radius-2xl); padding: 1.125rem; display: flex; flex-direction: column; gap: 1rem; }',
  '.og-card form { display: flex; flex-direction: column; gap: 0.75rem; }',
  '.og-card-header { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.75rem; padding-bottom: 0.75rem; border-bottom: 1px solid var(--og-border); }',
  '.og-card-title { margin: 0; font-size: 1rem; font-weight: 600; letter-spacing: -0.01em; color: var(--og-fg); }',
  '.og-two-col { display: grid; grid-template-columns: 1fr; gap: 1rem; }',
  '.og-kpi-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(13.5rem, 100%), 1fr)); gap: 0.875rem; }',
  '.og-kpi-card { background: var(--og-card); border: 1px solid var(--og-border); border-radius: var(--og-radius-xl); padding: 0.9375rem 1.0625rem; display: flex; flex-direction: column; gap: 0.3125rem; }',
  '.og-kpi-label { margin: 0; font-size: 0.75rem; font-weight: 600; color: var(--og-fg-muted); }',
  '.og-kpi-value { margin: 0; font-size: 1.1875rem; font-weight: 600; color: var(--og-fg); letter-spacing: -0.02em; font-variant-numeric: tabular-nums; }',
  '.og-kpi-line { margin: 0; font-size: 0.8125rem; color: var(--og-fg-secondary); font-variant-numeric: tabular-nums; }',
  '.og-segmented { display: inline-flex; flex-wrap: wrap; gap: 0.5rem; padding: 0.25rem; background: var(--og-muted); border: 1px solid var(--og-border); border-radius: var(--og-radius-lg); width: fit-content; }',
  '#app button.og-segment { background: transparent; border: 1px solid transparent; color: var(--og-fg-muted); font-weight: 500; }',
  '#app button.og-segment[aria-pressed="true"] { background: var(--og-card); color: var(--og-fg); border-color: var(--og-border-strong); font-weight: 600; }',
  '.og-filter-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(13rem, 100%), 1fr)); gap: 0.75rem; }',
  '.og-field { display: flex; flex-direction: column; gap: 0.375rem; font-size: 0.8125rem; font-weight: 600; color: var(--og-fg-secondary); }',
  '.og-action-row { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; }',
  '.og-record-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.75rem; }',
  '.og-record-item { background: var(--og-bg); border: 1px solid var(--og-border); border-radius: var(--og-radius-xl); padding: 0.875rem 1rem; display: flex; flex-direction: column; gap: 0.625rem; }',
  '.og-model-item { flex-direction: row; flex-wrap: wrap; align-items: center; gap: 0.625rem 0.75rem; }',
  '.og-model-head-meta { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.5rem; flex: 1 1 12rem; }',
  '.og-model-item > .management-model-description, .og-model-item > .og-meta-grid { flex: 1 0 100%; }',
  '.og-record-top { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.5rem; }',
  '.og-record-id-group { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; }',
  '.og-code, .og-cfg-code { font-family: var(--og-font-mono); font-size: 0.8125rem; background: var(--og-muted); color: var(--og-fg); padding: 0.125rem 0.4375rem; border-radius: var(--og-radius-sm); border: 1px solid var(--og-border); width: fit-content; max-width: 100%; }',
  '.og-meta-grid, .og-cfg-meta-list { margin: 0; display: grid; grid-template-columns: repeat(auto-fit, minmax(min(11rem, 100%), 1fr)); gap: 0.5rem 1rem; font-size: 0.875rem; }',
  '.og-meta-pair, .og-cfg-meta-pair { display: flex; flex-direction: column; gap: 0.125rem; }',
  '.og-meta-term, .og-cfg-meta-term { margin: 0; font-size: 0.75rem; font-weight: 600; color: var(--og-fg-muted); }',
  '.og-meta-value, .og-cfg-meta-value { margin: 0; color: var(--og-fg); font-variant-numeric: tabular-nums; }',
  '.og-details { border-top: 1px solid var(--og-border); padding-top: 0.375rem; }',
  '.og-details summary { cursor: pointer; font-size: 0.875rem; font-weight: 600; color: var(--og-fg); min-height: 44px; display: flex; align-items: center; }',
  '.og-pre { margin: 0; padding: 0.75rem; background: var(--og-muted); border: 1px solid var(--og-border); border-radius: var(--og-radius-lg); font-family: var(--og-font-mono); font-size: 0.8125rem; white-space: pre-wrap; word-break: break-all; }',
  '.og-secret-reveal { margin: 0; padding: 0.75rem 0.875rem; background: var(--og-fg); color: #fafafa; border-radius: var(--og-radius-lg); font-family: var(--og-font-mono); font-size: 0.8125rem; white-space: pre-wrap; word-break: break-all; }',
  '.og-no-data-track { display: inline-flex; align-items: center; gap: 0.375rem; font-size: 0.75rem; color: var(--og-fg-muted); }',
  '.og-no-data-bar { width: 2.25rem; height: 0.375rem; border-radius: var(--og-radius-pill); border: 1px dashed var(--og-border-strong); display: inline-block; }',
  '.og-badge { display: inline-flex; align-items: center; padding: 0.1875rem 0.5625rem; border-radius: var(--og-radius-pill); font-size: 0.75rem; font-weight: 600; line-height: 1.3; width: fit-content; max-width: 100%; }',
  '.og-badge-neutral { background: var(--og-muted); color: var(--og-fg-secondary); border: 1px solid var(--og-border); }',
  '.og-badge-success, .og-cfg-badge-published { background: var(--og-success-bg); color: var(--og-success-fg); border: 1px solid var(--og-success-border); }',
  '.og-badge-warn, .og-cfg-badge-saved { background: var(--og-warn-bg); color: var(--og-warn-fg); border: 1px solid var(--og-warn-border); }',
  '.og-badge-danger { background: var(--og-danger-bg); color: var(--og-danger-fg); border: 1px solid var(--og-danger-border); }',
  '.og-badge-direct, .og-cfg-badge-direct { background: var(--og-direct-bg); color: var(--og-direct-fg); border: 1px solid var(--og-direct-border); }',
  '.og-badge-router, .og-cfg-badge-openrouter { background: var(--og-router-bg); color: var(--og-router-fg); border: 1px solid var(--og-router-border); }',
  '.og-banner { margin: 0; padding: 0.75rem 1rem; border-radius: var(--og-radius-xl); font-size: 0.875rem; font-weight: 500; }',
  '.og-banner-info, .og-cfg-banner-status { background: var(--og-info-bg); color: var(--og-info-fg); border: 1px solid var(--og-info-border); border-left: 4px solid var(--og-info-accent); }',
  '.og-banner-warn, .og-cfg-banner-warning { background: var(--og-warn-bg); color: var(--og-warn-fg); border: 1px solid var(--og-warn-border); border-left: 4px solid var(--og-warn-accent); font-weight: 600; }',
  '.og-banner-danger, .og-cfg-banner-alert { background: var(--og-danger-bg); color: var(--og-danger-fg); border: 1px solid var(--og-danger-border); border-left: 4px solid var(--og-danger-accent); }',
  '.og-banner-neutral { background: var(--og-muted); color: var(--og-fg-secondary); border: 1px solid var(--og-border); border-left: 4px solid var(--og-border-strong); }',
  '.og-muted, .og-cfg-muted { margin: 0; font-size: 0.8125rem; color: var(--og-fg-muted); }',
  '.og-empty-card { background: var(--og-card); border: 1px dashed var(--og-border-strong); border-radius: var(--og-radius-2xl); padding: 2rem 1.25rem; text-align: center; display: flex; flex-direction: column; align-items: center; gap: 0.75rem; }',
  '.og-boundary-card { width: min(28rem, calc(100% - 2rem)); margin: 3rem auto; background: var(--og-card); border: 1px solid var(--og-border); border-top: 3px solid var(--og-border-strong); border-radius: var(--og-radius-2xl); padding: 1.75rem; display: flex; flex-direction: column; gap: 0.75rem; }',
  '.og-boundary-denied, .og-boundary-expired, .og-boundary-unavailable { border-top-color: var(--og-danger-accent); }',
  '.og-boundary-loading, .og-boundary-unauthenticated { border-top-color: var(--og-info-accent); }',
  '.og-boundary-card h1 { margin: 0; font-size: 1.375rem; font-weight: 600; letter-spacing: -0.02em; color: var(--og-fg); }',
  '.og-boundary-card p { margin: 0; font-size: 0.9375rem; color: var(--og-fg-secondary); }',
  /* Harmonized .og-cfg-* rules (pure CSS — zero edits to owned-configuration-panel/registration while PR #1039 is open) */
  '.og-cfg-panel, .og-cfg-panel * { min-width: 0; max-width: 100%; overflow-wrap: anywhere; word-break: break-word; }',
  '.og-cfg-panel { display: flex; flex-direction: column; gap: 1rem; width: 100%; }',
  '.og-cfg-header { display: flex; flex-direction: column; gap: 0.5rem; }',
  '.og-cfg-title { margin: 0; font-size: 1.125rem; line-height: 1.35; font-weight: 600; color: var(--og-fg); }',
  '.og-cfg-readiness-strip { margin: 0; padding: 0.75rem 1rem; font-size: 0.875rem; font-weight: 600; color: var(--og-fg); background: var(--og-muted); border: 1px solid var(--og-border); border-left: 4px solid var(--og-border-strong); border-radius: var(--og-radius-xl); }',
  '.og-cfg-banner { margin: 0; padding: 0.75rem 1rem; border-radius: var(--og-radius-xl); font-weight: 500; font-size: 0.875rem; }',
  '.og-cfg-card { background: var(--og-card); border: 1px solid var(--og-border); border-radius: var(--og-radius-2xl); padding: 1.125rem; display: flex; flex-direction: column; gap: 0.875rem; }',
  '.og-cfg-toolbar { display: flex; flex-direction: column; gap: 0.875rem; }',
  '.og-cfg-pub-row { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.75rem; }',
  '.og-cfg-pub-summary { margin: 0; font-weight: 600; color: var(--og-fg); font-variant-numeric: tabular-nums; }',
  '.og-cfg-lookup { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 0.75rem; }',
  '.og-cfg-field { display: flex; flex-direction: column; gap: 0.375rem; flex: 1 1 12rem; min-width: 0; }',
  '.og-cfg-field-label { font-size: 0.8125rem; font-weight: 600; color: var(--og-fg-secondary); }',
  '.og-cfg-input { width: 100%; }',
  '.og-cfg-field-error { margin: 0; font-size: 0.8125rem; font-weight: 600; color: var(--og-danger-fg); }',
  '.og-cfg-revision-header { display: flex; flex-wrap: wrap; align-items: flex-start; justify-content: space-between; gap: 0.75rem; padding-bottom: 0.75rem; border-bottom: 1px solid var(--og-border); }',
  '.og-cfg-revision-meta { display: flex; flex-direction: column; gap: 0.375rem; }',
  '.og-cfg-subheading { margin: 0; font-size: 1rem; font-weight: 600; line-height: 1.35; color: var(--og-fg); }',
  '.og-cfg-section-heading { margin: 0.25rem 0 0; font-size: 0.9375rem; font-weight: 600; line-height: 1.35; color: var(--og-fg-secondary); }',
  '.og-cfg-badge { display: inline-flex; align-items: center; padding: 0.1875rem 0.5625rem; border-radius: var(--og-radius-pill); font-size: 0.75rem; font-weight: 600; width: fit-content; max-width: 100%; }',
  '.og-cfg-noop-note { margin: 0; font-size: 0.8125rem; font-weight: 600; color: var(--og-success-fg); background: var(--og-success-bg); border: 1px solid var(--og-success-border); border-radius: var(--og-radius-lg); padding: 0.4375rem 0.75rem; }',
  '.og-cfg-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 0.5rem; }',
  '.og-cfg-item { padding: 0.875rem; background: var(--og-bg); border: 1px solid var(--og-border); border-radius: var(--og-radius-xl); display: flex; flex-direction: column; gap: 0.5rem; }',
  '.og-cfg-item-header { display: flex; flex-wrap: wrap; align-items: center; gap: 0.5rem; }',
  '.og-cfg-route { padding-top: 0.75rem; border-top: 1px solid var(--og-border); display: flex; flex-direction: column; gap: 0.625rem; }',
  '.og-cfg-boundaries { background: var(--og-muted); border: 1px solid var(--og-border); border-radius: var(--og-radius-xl); padding: 0.875rem 1rem; display: flex; flex-direction: column; gap: 0.5rem; font-size: 0.8125rem; color: var(--og-fg-secondary); }',
  '.og-cfg-boundaries p { margin: 0; }',
  '.og-cfg-confirm-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 0.75rem 1rem; padding-top: 0.75rem; border-top: 1px solid var(--og-border); }',
  /* Responsive desktop refinements */
  '@media (min-width: 48rem) {',
  '  #app button, #app input, #app select, .og-details summary { min-height: 36px; }',
  '  .og-preview-bar-inner { padding: 0.5rem 1.5rem; }',
  '  .og-topbar-inner { flex-direction: row; align-items: center; justify-content: space-between; padding: 0 1.5rem; min-height: 54px; gap: 1.25rem; }',
  '  .og-ops-nav { flex-wrap: nowrap; gap: 0.5rem; align-items: stretch; }',
  '  #app button.og-ops-nav-button { background: transparent; border: none; border-radius: 0; border-bottom: 2px solid transparent; color: var(--og-fg-muted); padding: 0.875rem 0.625rem; flex: none; }',
  '  #app button.og-ops-nav-button:hover:not(:disabled) { background: transparent; color: var(--og-fg); }',
  '  #app button.og-ops-nav-button[aria-pressed="true"] { background: transparent; color: var(--og-fg); border-bottom-color: var(--og-fg); }',
  '  #app button.og-ops-nav-button[aria-pressed="true"]:hover:not(:disabled), #app button.og-ops-nav-button[aria-pressed="true"]:focus-visible:not(:disabled) { background: transparent; color: var(--og-fg); border-color: transparent; border-bottom-color: var(--og-fg); }',
  '  .og-page-wrap, .og-page-section { padding: 1.75rem 1.5rem 3rem; }',
  '  .og-ops-content .og-page-section { padding: 0; }',
  '  .og-two-col { grid-template-columns: repeat(2, minmax(0, 1fr)); }',
  '}',
].join('\n');

const policy =
  "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; object-src 'none'; img-src 'self'";

/** Optional static HTTP entry only. The shell is public and contains no identity/data.
 * There is deliberately no SPA fallback, filesystem resolution, cookie or token bridge.
 */
export function createManagementBrowserHandler(options: ManagementBrowserHttpOptions) {
  const { javascript, application, stylesheet: customStylesheet = stylesheet } = options;
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    const prepaint = url.pathname === '/management-theme.js';
    const script = url.pathname === '/management/app.js';
    const style = url.pathname === '/management/app.css';
    const icon = BRAND_ICONS.get(url.pathname);
    if (
      !prepaint &&
      !script &&
      !style &&
      !icon &&
      url.pathname !== '/management' &&
      url.pathname !== '/management/'
    )
      return application(request);

    const headers = new Headers({
      'cache-control': 'no-store',
      'content-security-policy': policy,
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'referrer-policy': 'no-referrer',
      'permissions-policy': 'camera=(), microphone=(), geolocation=()',
      'content-type': 'text/plain; charset=utf-8',
    });
    function respond(body: string | Uint8Array<ArrayBuffer>, status: number) {
      return new Response(request.method === 'HEAD' ? null : body, { status, headers });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      headers.set('allow', 'GET, HEAD');
      return respond('Method not allowed', 405);
    }
    // Node drops GET/HEAD bodies before Fetch adaptation: inspect framing as well.
    const length = request.headers.get('content-length');
    if (
      url.search ||
      request.body !== null ||
      request.headers.has('transfer-encoding') ||
      (length !== null && length !== '0')
    )
      return respond('Invalid request', 400);
    headers.set(
      'content-type',
      script || prepaint
        ? 'text/javascript; charset=utf-8'
        : style
          ? 'text/css; charset=utf-8'
          : (icon?.contentType ?? 'text/html; charset=utf-8'),
    );
    return respond(
      prepaint
        ? themePrepaintScript
        : script
          ? javascript
          : style
            ? customStylesheet
            : (icon?.body ?? document),
      200,
    );
  };
}

/** Caller owns bind address/TLS/ingress/lifetime; this never starts a listener itself. */
export function createManagementBrowserServer(options: ManagementBrowserHttpOptions) {
  return createNodeRequestServer(createManagementBrowserHandler(options));
}
