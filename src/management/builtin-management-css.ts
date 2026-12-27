import { modelRouterPanelStylesheet } from './model-router-panel-css.ts';
import { playgroundStylesheet } from './playground-css.ts';
import { paletteStylesheet } from './theme/assets.ts';

/** Built-in /management stylesheet; colours follow the owner's presentation deck (#1182). */
const baseStylesheet = `
:root {
  --tv-bg: #fafafa;
  --tv-surface: #ffffff;
  --tv-surface-elevated: #f4f4f6;
  --tv-border: #e4e5e9;
  --tv-border-strong: #cfd1d8;
  --tv-fg: #141416;
  --tv-fg-muted: #5a5c66;
  --tv-accent: #c8135b;
  --tv-accent-hover: #b00f50;
  --tv-accent-fg: #ffffff;
  --tv-accent-mark: #ea1c6f;
  --tv-accent-soft: #fff0f6;
  --tv-accent-soft-fg: #b00f50;
  --tv-accent-soft-border: #ffb8d5;
  --tv-ring: #ea1c6f;
  --tv-success: #157038;
  --tv-warning: #9a4a06;
  --tv-danger: #b91c1c;
  --tv-info: #1d4ed8;
  --tv-success-soft: #eefbf3;
  --tv-warning-soft: #fef6e7;
  --tv-danger-soft: #fef2f2;
  --tv-info-soft: #eff6ff;
  /* Theorvane Signal Magenta/Pink v2.0.0 colour bridge. Geometry stays unchanged. */
  --tv-obsidian-925: #141416;
  /* Colour tokens (#1182, neutral light/dark surfaces #1186): same --ds-* names and values as
     src/management/shadcn/ds/tokens.css. Neutral white/zinc surfaces with Signal Magenta/Pink strictly for highlights. */
  --ds-brand: var(--tv-accent);
  --ds-brand-strong: var(--tv-accent-hover);
  --ds-brand-soft: var(--tv-accent-soft);
  --ds-brand-line: var(--tv-accent-soft-border);
  --ds-brand-bright: var(--tv-accent-mark);

  /* Handoff brand mark: rails and dot. For the mark only. */
  --ds-mark-ink: #141416;
  --ds-mark-dot: #ea1c6f;
  --ds-ink: var(--tv-fg);
  --ds-ink-muted: var(--tv-fg-muted);
  --ds-ink-subtle: var(--tv-fg-muted);
  --ds-ink-inverse: var(--tv-accent-fg);
  --ds-surface-stage: var(--tv-obsidian-925);
  --ds-surface: var(--tv-surface);
  --ds-surface-rail: var(--tv-bg);
  --ds-surface-sunken: var(--tv-bg);
  --ds-surface-track: var(--tv-surface-elevated);
  --ds-line: var(--tv-border);
  --ds-line-soft: var(--tv-surface-elevated);
  --ds-line-strong: var(--tv-border-strong);
  --ds-success: var(--tv-success);
  --ds-success-soft: var(--tv-success-soft);
  --ds-warning: var(--tv-warning);
  --ds-warning-soft: var(--tv-warning-soft);
  --ds-danger: var(--tv-danger);
  --ds-danger-soft: var(--tv-danger-soft);
  --ds-info: var(--tv-info);
  --ds-info-soft: var(--tv-info-soft);

  /* Palette: crisp neutral light canvas in light mode, matching neutral dark mode. */
  --bg-canvas: var(--tv-bg);
  --bg-glow: rgba(24, 24, 27, 0.05);
  --bg-card: var(--tv-surface);
  --border-card: var(--tv-border);
  --shadow-card-sm: rgba(24, 24, 27, 0.04);
  --shadow-card-lg: rgba(24, 24, 27, 0.06);

  --bg-panel: var(--tv-surface-elevated);
  --border-panel: var(--tv-border);
  --border-panel-inner: var(--tv-border);
  --border-field: var(--tv-fg-muted);
  --shadow-panel: rgba(24, 24, 27, 0.03);

  --ink-primary: var(--tv-fg);
  --ink-input: var(--tv-fg);
  --ink-status: var(--tv-fg);
  --ink-muted: var(--tv-fg-muted);
  --ink-placeholder: var(--tv-fg-muted);
  --ink-subtle: var(--tv-fg-muted);

  --line-tick: var(--tv-accent-mark);
  --line-rule: var(--tv-border);
  --focus-ring: var(--tv-ring);

  --state-pass-bg: var(--tv-success-soft);
  --state-pass-text: var(--tv-success);
  --state-pass-border: var(--tv-success);

  --state-err-bg: var(--tv-danger-soft);
  --state-err-text: var(--tv-danger);
  --state-err-border: var(--tv-danger);

  /* Typography (strict CSP: system fonts only) */
  --font-sans: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;

  /* Radii */
  --radius-card: 12px;
  --radius-panel: 10px;
  --radius-input: 8px;
  --radius-pill: 9999px;
}

*, *::before, *::after {
  box-sizing: border-box;
}

html, body {
  margin: 0;
  padding: 0;
  min-height: 100%;
  background-color: var(--bg-canvas);
  color: var(--ink-primary);
  font-family: var(--font-sans);
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
}

body {
  position: relative;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: space-between;
  min-height: 100vh;
  overflow-x: hidden;
}

/* Canvas diagonal hairline glows */
.canvas-glows {
  position: fixed;
  inset: 0;
  pointer-events: none;
  overflow: hidden;
  z-index: 0;
}

.canvas-glows::before,
.canvas-glows::after {
  content: "";
  position: absolute;
  width: 150vmax;
  height: 46vmax;
  border-radius: 50%;
  border: 1px solid var(--bg-glow);
  box-shadow: 0 0 60px 1px var(--bg-glow);
}

.canvas-glows::before {
  top: -26vmax;
  left: -32vmax;
  transform: rotate(-18deg);
}

.canvas-glows::after {
  bottom: -26vmax;
  right: -32vmax;
  transform: rotate(-18deg);
}

/* Main stage */
.stage {
  position: relative;
  z-index: 1;
  width: 100%;
  display: flex;
  justify-content: center;
  padding: 96px 16px 80px;
  flex: 1 0 auto;
  align-items: flex-start;
}

/* Card */
.card {
  width: 100%;
  max-width: 480px;
  background-color: var(--bg-card);
  border: 1px solid var(--border-card);
  border-radius: var(--radius-card);
  padding: 28px 24px 24px;
  box-shadow: 0 2px 6px var(--shadow-card-sm), 0 12px 32px var(--shadow-card-lg);
  animation: cardShadowSettle 300ms cubic-bezier(0.22, 1, 0.36, 1) both;
}

@keyframes cardShadowSettle {
  from {
    box-shadow: 0 0 0 transparent, 0 0 0 transparent;
  }
  to {
    box-shadow: 0 2px 6px var(--shadow-card-sm), 0 12px 32px var(--shadow-card-lg);
  }
}

/* Header */
.brand-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
}

.brand-lockup {
  display: inline-flex;
  align-items: center;
  gap: 12px;
}

.emblem {
  width: 36px;
  height: 36px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.emblem svg {
  width: 100%;
  height: 100%;
  display: block;
}

.emblem-rings {
  transform-origin: 12px 12px;
  animation: emblemLock 500ms cubic-bezier(0.4, 0, 0.2, 1) both;
}

@keyframes emblemLock {
  from { transform: rotate(-90deg); }
  to { transform: rotate(0deg); }
}

.wordmark {
  font-size: 20px;
  line-height: 24px;
  font-weight: 700;
  letter-spacing: -0.5px;
  color: var(--ink-primary);
}

.route-pill {
  font-family: var(--font-mono);
  font-size: 10px;
  line-height: 12px;
  letter-spacing: 0.4px;
  color: var(--ink-subtle);
  background-color: var(--bg-panel);
  border: 1px solid var(--border-panel);
  border-radius: var(--radius-pill);
  padding: 4px 8px;
}

.header-copy {
  animation: headerFade 250ms ease-out 100ms both;
}

@keyframes headerFade {
  from { opacity: 0; }
  to { opacity: 1; }
}

.title {
  margin: 22px 0 0;
  font-size: 18px;
  line-height: 24px;
  font-weight: 700;
  letter-spacing: -0.2px;
  color: var(--ink-primary);
}

.description {
  margin: 10px 0 0;
  max-width: 390px;
  font-size: 13px;
  line-height: 19px;
  font-weight: 400;
  color: var(--ink-muted);
}

/* Interactive body entrance */
.auth-body {
  animation: bodyRise 350ms cubic-bezier(0.22, 1, 0.36, 1) 250ms both;
}

@keyframes bodyRise {
  from {
    opacity: 0;
    transform: translateY(8px);
  }
  to {
    opacity: 1;
    transform: translateY(0);
  }
}

/* Segmented Tabs */
.tabs {
  position: relative;
  display: grid;
  grid-template-columns: 1fr 1fr;
  margin-top: 22px;
  height: 32px;
  padding: 3px;
  background-color: var(--bg-card);
  border: 1px solid var(--border-panel);
  border-radius: var(--radius-pill);
}

.tab-indicator {
  position: absolute;
  top: 3px;
  left: 3px;
  width: calc(50% - 3px);
  height: calc(100% - 6px);
  background-color: var(--ink-primary);
  border-radius: var(--radius-pill);
  transition: transform 200ms cubic-bezier(0.22, 1, 0.36, 1);
  pointer-events: none;
}

.tabs[data-active="sso"] .tab-indicator {
  transform: translateX(100%);
}

.tab-btn {
  position: relative;
  z-index: 1;
  appearance: none;
  border: none;
  background: transparent;
  border-radius: var(--radius-pill);
  font-family: var(--font-sans);
  font-size: 12px;
  line-height: 16px;
  font-weight: 400;
  color: var(--ink-primary);
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  padding: 0 8px;
  transition: color 150ms ease;
}

.tab-btn[aria-selected="true"] {
  font-weight: 700;
  color: #ffffff;
}

.tab-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background-color: var(--ink-placeholder);
  flex-shrink: 0;
}

.tab-dot.is-ready {
  background-color: var(--state-pass-border);
}

.tab-btn[aria-selected="true"] .tab-dot {
  background-color: #ffffff;
}

/* Form panel with corner ticks */
.form-panel {
  position: relative;
  margin-top: 16px;
  background-color: var(--bg-panel);
  border: 1px solid var(--border-panel);
  border-top-color: var(--border-panel-inner);
  border-radius: var(--radius-panel);
  padding: 12px 14px 14px;
  box-shadow: 0 1px 2px var(--shadow-panel);
}

/* Four 6px corner ticks */
.tick {
  position: absolute;
  width: 6px;
  height: 6px;
  pointer-events: none;
}
.tick-tl { top: -1px; left: -1px; border-top: 1px solid var(--line-tick); border-left: 1px solid var(--line-tick); border-top-left-radius: 2px; }
.tick-tr { top: -1px; right: -1px; border-top: 1px solid var(--line-tick); border-right: 1px solid var(--line-tick); border-top-right-radius: 2px; }
.tick-bl { bottom: -1px; left: -1px; border-bottom: 1px solid var(--line-tick); border-left: 1px solid var(--line-tick); border-bottom-left-radius: 2px; }
.tick-br { bottom: -1px; right: -1px; border-bottom: 1px solid var(--line-tick); border-right: 1px solid var(--line-tick); border-bottom-right-radius: 2px; }

/* Panel badges */
.badge-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-bottom: 10px;
}

.badge {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 10px;
  line-height: 12px;
  font-weight: 400;
  text-transform: uppercase;
  letter-spacing: 0.5px;
  border-radius: var(--radius-pill);
  padding: 5px 8px;
}

.badge-secure {
  background-color: var(--bg-card);
  color: var(--ink-subtle);
  border: 1px solid var(--border-panel-inner);
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.03);
}

.badge-pass {
  background-color: var(--state-pass-bg);
  color: var(--state-pass-text);
  border: 1px solid var(--state-pass-border);
}

.badge-muted {
  background-color: var(--bg-card);
  color: var(--ink-placeholder);
  border: 1px solid var(--border-field);
}

.badge-error {
  background-color: var(--state-err-bg);
  color: var(--state-err-text);
  border: 1px solid var(--state-err-border);
  flex-shrink: 0;
}

/* Form fields */
.field-group {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.field {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.field-label {
  font-size: 12px;
  line-height: 16px;
  font-weight: 400;
  color: var(--ink-primary);
}

.input-wrap {
  position: relative;
  display: flex;
  align-items: center;
}

.input {
  width: 100%;
  height: 40px;
  background-color: var(--bg-card);
  border: 1px solid var(--border-field);
  border-radius: var(--radius-input);
  padding: 0 12px;
  font-family: var(--font-sans);
  font-size: 12px;
  line-height: 16px;
  color: var(--ink-input);
  transition: border-color 120ms ease;
}

.input.has-toggle {
  padding-right: 40px;
}

.input::placeholder {
  font-size: 11px;
  line-height: 14px;
  color: var(--ink-placeholder);
}

.input:hover {
  border-color: #bbbbbb;
}

.pw-toggle {
  position: absolute;
  right: 7px;
  width: 26px;
  height: 26px;
  border: none;
  background: transparent;
  border-radius: 4px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--ink-primary);
  cursor: pointer;
  transition: color 120ms ease, background-color 120ms ease;
}

.pw-toggle:hover {
  color: #000000;
  background-color: var(--bg-panel);
}

/* Status feedback area inside panel */
.status-area {
  margin-top: 14px;
  padding-top: 10px;
  border-top: 1px solid var(--line-rule);
  min-height: 30px;
  display: flex;
  align-items: center;
  gap: 8px;
}

.status-msg {
  font-size: 12px;
  line-height: 16px;
  color: var(--state-err-text);
}

.status-msg.is-info {
  color: var(--ink-muted);
}

.status-msg.is-success {
  color: var(--state-pass-text);
}

.status-area.is-empty {
  min-height: 22px;
}

.field-hint {
  font-size: 11px;
  line-height: 14px;
  color: var(--ink-muted);
}

.bootstrap-banner {
  margin-top: 12px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 10px 12px;
  background-color: var(--bg-panel);
  border: 1px solid var(--border-panel);
  border-radius: var(--radius-panel);
}

.bootstrap-banner-copy {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.bootstrap-banner-title {
  font-size: 12px;
  line-height: 16px;
  font-weight: 700;
  color: var(--ink-primary);
}

.bootstrap-banner-sub {
  font-family: var(--font-mono);
  font-size: 10px;
  line-height: 14px;
  color: var(--ink-muted);
}

#bootstrap-signup-form .form-panel {
  margin-top: 12px;
  padding: 10px 14px 12px;
}

#bootstrap-signup-form .badge-row {
  margin-bottom: 8px;
}

#bootstrap-signup-form .field-group {
  gap: 8px;
}

#bootstrap-signup-form .field {
  gap: 4px;
}

#bootstrap-signup-form .input {
  height: 36px;
}

#bootstrap-signup-form .status-area {
  margin-top: 10px;
  padding-top: 8px;
}

#bootstrap-signup-form .status-area.is-empty {
  min-height: 10px;
}

#bootstrap-signup-form .btn-primary {
  margin-top: 10px;
  height: 38px;
}

#bootstrap-signup-form .btn-secondary {
  margin-top: 8px;
  height: 36px;
}

/* SSO Panel Content */
.sso-box {
  padding: 6px 0 2px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.sso-provider-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  background-color: var(--bg-card);
  border: 1px solid var(--border-field);
  border-radius: var(--radius-input);
  padding: 10px 12px;
}

.sso-provider-title {
  font-size: 12px;
  line-height: 16px;
  font-weight: 700;
  color: var(--ink-primary);
}

.sso-provider-sub {
  font-family: var(--font-mono);
  font-size: 10px;
  line-height: 14px;
  color: var(--ink-muted);
  margin-top: 2px;
}

.sso-guidance {
  margin: 0;
  font-size: 12px;
  line-height: 17px;
  color: var(--ink-muted);
}

.sso-guidance code {
  font-family: var(--font-mono);
  font-size: 11px;
  color: var(--ink-primary);
  background-color: var(--bg-card);
  border: 1px solid var(--border-panel);
  border-radius: 4px;
  padding: 1px 4px;
}

.sso-state-switch {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 10px;
  margin-top: 4px;
  border-top: 1px solid var(--line-rule);
}

.sso-state-label {
  font-family: var(--font-mono);
  font-size: 10px;
  line-height: 12px;
  letter-spacing: 0.4px;
  text-transform: uppercase;
  color: var(--ink-muted);
}

.inline-switch-btn {
  appearance: none;
  background: var(--bg-card);
  border: 1px solid var(--border-panel);
  border-radius: var(--radius-pill);
  padding: 4px 10px;
  font-family: var(--font-sans);
  font-size: 11px;
  line-height: 14px;
  color: var(--ink-primary);
  cursor: pointer;
  transition: border-color 120ms ease, background-color 120ms ease;
}

.inline-switch-btn:hover {
  border-color: var(--ink-primary);
}

/* Primary Button */
.btn-primary {
  margin-top: 12px;
  width: 100%;
  height: 42px;
  border: 1px solid var(--ink-primary);
  border-radius: var(--radius-pill);
  background-color: var(--ink-primary);
  color: #ffffff;
  font-family: var(--font-sans);
  font-size: 12px;
  line-height: 16px;
  font-weight: 400;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  transition: transform 100ms ease, background-color 120ms ease, opacity 120ms ease;
}

.btn-primary:hover:not(:disabled) {
  background-color: #1f1f1f;
}

.btn-primary:active:not(:disabled) {
  transform: scale(0.98);
}

.btn-primary:disabled {
  background-color: var(--bg-panel);
  border-color: var(--border-panel);
  color: var(--ink-placeholder);
  cursor: not-allowed;
}

.btn-secondary {
  margin-top: 12px;
  width: 100%;
  height: 40px;
  border: 1px solid var(--border-panel);
  border-radius: var(--radius-pill);
  background-color: var(--bg-card);
  color: var(--ink-primary);
  font-family: var(--font-sans);
  font-size: 12px;
  line-height: 16px;
  font-weight: 700;
  cursor: pointer;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  transition: border-color 120ms ease, transform 100ms ease;
}

.btn-secondary:hover {
  border-color: var(--tv-fg-muted);
}

.btn-secondary:active {
  transform: scale(0.98);
}

/* Help & Footer */
.help-block {
  margin-top: 14px;
  padding: 0 12px;
  font-size: 13px;
  line-height: 19px;
  color: var(--ink-muted);
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.help-block p {
  margin: 0;
}

.help-link {
  color: var(--ink-primary);
  text-decoration: underline;
  text-underline-offset: 2px;
}

.footer-action {
  margin-top: 18px;
  display: flex;
  justify-content: center;
}

.request-link {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  font-size: 12px;
  line-height: 16px;
  color: var(--ink-primary);
  text-decoration: none;
  padding: 4px 8px;
  border-radius: 4px;
}

.request-link-text {
  border-bottom: 1px solid var(--ink-primary);
  padding-bottom: 2px;
}

.request-link svg {
  transition: transform 150ms ease;
}

.request-link:hover svg {
  transform: translateX(2px);
}

/* Post-login Summary Shell */
.principal-header {
  margin-top: 18px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 14px;
  background-color: var(--bg-panel);
  border: 1px solid var(--border-panel);
  border-radius: var(--radius-panel);
}

.principal-id {
  font-size: 13px;
  line-height: 18px;
  font-weight: 700;
  color: var(--ink-primary);
}

.principal-meta {
  font-family: var(--font-mono);
  font-size: 10px;
  line-height: 14px;
  color: var(--ink-muted);
  margin-top: 2px;
}

.models-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.model-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  background-color: var(--bg-card);
  border: 1px solid var(--border-field);
  border-radius: var(--radius-input);
  padding: 10px 12px;
}

.model-name {
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 16px;
  font-weight: 700;
  color: var(--ink-primary);
}

.model-route {
  font-size: 11px;
  line-height: 14px;
  color: var(--ink-muted);
  margin-top: 2px;
}

/* Focus rings */
:root body :focus-visible {
  outline: 2px solid var(--focus-ring);
  box-shadow: 0 0 0 5px var(--tv-accent);
  outline-offset: 2px;
  transition: outline-color 120ms ease;
}

/* Bottom Status Line */
.status-bar {
  position: sticky;
  bottom: 0;
  z-index: 5;
  width: 100%;
  padding: 8px 18px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-family: var(--font-mono);
  font-size: 9.5px;
  line-height: 12px;
  text-transform: uppercase;
  letter-spacing: 0.4px;
  color: var(--ink-muted);
  background: var(--tv-bg);
  border-top: 1px solid var(--tv-border);
}

.status-item {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  white-space: nowrap;
  animation: statusCut 1ms steps(1, end) both;
}

.status-item:nth-child(1) { animation-delay: 0ms; }
.status-item:nth-child(2) { animation-delay: 60ms; color: var(--ink-subtle); }
.status-item:nth-child(3) { animation-delay: 120ms; }

@keyframes statusCut {
  from { opacity: 0; }
  to { opacity: 1; }
}

.status-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background-color: var(--ink-status);
  flex-shrink: 0;
}

.status-item:nth-child(2) .status-dot {
  background-color: var(--ink-subtle);
}

.view-switcher {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.status-link-btn {
  appearance: none;
  border: none;
  background: transparent;
  padding: 2px 4px;
  font-family: var(--font-mono);
  font-size: 9px;
  line-height: 12px;
  letter-spacing: 0.4px;
  text-transform: uppercase;
  color: var(--ink-status);
  cursor: pointer;
  text-decoration: underline;
  text-underline-offset: 2px;
}

.is-hidden {
  display: none !important;
}

/* ---------- v4 Modern Management Console (post-login, strict CSP) ---------- */
.console {
  --v4-ink: var(--tv-fg);
  --v4-mut: var(--tv-fg-muted);
  --v4-line: var(--tv-border);
  --v4-line-soft: var(--tv-surface-elevated);
  --v4-soft: var(--tv-surface-elevated);
  --v4-acc: var(--tv-accent);
  --v4-accbg: var(--tv-accent-soft);
  --v4-ok: var(--tv-success);
  --v4-okbg: var(--tv-success-soft);
  --v4-warn: var(--tv-warning);
  --v4-warnbg: var(--tv-warning-soft);
  --v4-bad: var(--tv-danger);
  --v4-badbg: var(--tv-danger-soft);
  --v4-vio: var(--tv-info);
  --v4-viobg: var(--tv-info-soft);
  position: relative;
  z-index: 1;
  width: 100%;
  flex: 1 0 auto;
  padding: 0;
  background-color: #ffffff;
  color: var(--v4-ink);
  font-size: 13.5px;
  line-height: 1.55;
}

.console > .status-area {
  max-width: 1320px;
  margin: 12px auto 0;
  padding: 0 24px;
}

.console-shell {
  display: grid;
  grid-template-columns: 228px minmax(0, 1fr);
  min-height: calc(100vh - 38px);
  width: 100%;
  align-items: stretch;
}

.console-rail {
  position: sticky;
  top: 0;
  height: calc(100vh - 38px);
  display: flex;
  flex-direction: column;
  gap: 10px;
  background-color: var(--tv-bg);
  border-right: 1px solid var(--v4-line);
  padding: 14px 10px 12px;
  overflow-y: auto;
}

.console-brand {
  display: flex;
  align-items: center;
  gap: 9px;
  padding: 4px 8px 10px;
  border-bottom: 1px solid var(--v4-line-soft);
}

.console-brand .emblem {
  width: 28px;
  height: 28px;
}

.console-brand .emblem svg {
  width: 28px;
  height: 28px;
}

.console-brand .wordmark {
  font-size: 15.5px;
  line-height: 20px;
  font-weight: 700;
  letter-spacing: -0.02em;
  color: var(--v4-ink);
}

.console-nav {
  display: flex;
  flex-direction: column;
  gap: 2px;
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
}

.console-nav-group {
  margin: 11px 8px 3px;
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.03em;
  text-transform: uppercase;
  color: var(--v4-mut);
}

.console-nav-group:first-child {
  margin-top: 4px;
}

.console-nav-btn {
  appearance: none;
  display: flex;
  align-items: center;
  gap: 9px;
  width: 100%;
  border: 0;
  background: transparent;
  border-radius: 7px;
  padding: 7px 9px;
  text-align: left;
  font-family: var(--font-sans);
  font-size: 13.5px;
  line-height: 1.4;
  font-weight: 500;
  color: var(--tv-fg-muted);
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}

.console-nav-btn svg {
  flex: none;
  color: var(--tv-fg-muted);
  transition: color 120ms ease;
}

.console-nav-btn:hover {
  background-color: var(--tv-surface-elevated);
  color: var(--v4-ink);
}

.console-nav-btn[aria-current="page"] {
  background-color: var(--tv-accent-soft);
  color: var(--tv-accent-soft-fg);
  box-shadow: inset 0 0 0 1px var(--tv-accent);
}

.console-nav-btn[aria-current="page"] svg {
  color: var(--v4-acc);
}

.console-user-foot {
  margin-top: auto;
  border-top: 1px solid var(--v4-line);
  padding: 11px 6px 2px;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.console-user-row {
  display: flex;
  align-items: center;
  gap: 9px;
  min-width: 0;
}

.console-avatar {
  width: 28px;
  height: 28px;
  border-radius: 50%;
  background-color: var(--tv-fg);
  color: #ffffff;
  display: inline-grid;
  place-items: center;
  font-weight: 650;
  font-size: 12.5px;
  flex: none;
}

.console-user-meta {
  display: flex;
  flex-direction: column;
  min-width: 0;
  flex: 1 1 auto;
}

.console-principal {
  font-size: 12.5px;
  font-weight: 650;
  color: var(--v4-ink);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.console-rail-foot {
  margin: 0;
  padding: 0 2px;
  font-size: 10.5px;
  line-height: 14px;
  color: var(--v4-mut);
}

.console-main {
  display: flex;
  flex-direction: column;
  min-width: 0;
  background-color: #ffffff;
}

.console-topbar {
  position: sticky;
  top: 0;
  z-index: 4;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
  flex-wrap: wrap;
  background-color: rgba(255, 255, 255, 0.94);
  backdrop-filter: blur(8px);
  border-bottom: 1px solid var(--v4-line);
  padding: 10px 26px;
  min-height: 54px;
}

.console-heading {
  min-width: 0;
}

.console-title-row {
  display: flex;
  align-items: center;
  gap: 9px;
  flex-wrap: wrap;
}

.console-title {
  margin: 0;
  font-size: 19px;
  line-height: 1.3;
  font-weight: 680;
  letter-spacing: -0.015em;
  color: var(--v4-ink);
}

.console-subtitle {
  margin: 2px 0 0;
  font-size: 12.5px;
  line-height: 1.45;
  color: var(--v4-mut);
}

.console-identity {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.v4-env {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 1px solid var(--v4-line);
  border-radius: 6px;
  padding: 3px 9px;
  font-size: 12px;
  font-weight: 600;
  color: var(--v4-ink);
  background: #ffffff;
  white-space: nowrap;
}

.v4-dot {
  display: inline-block;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: var(--tv-fg-muted);
  flex: none;
}

.v4-dot.ok { background: #1c8a4b; }
.v4-dot.warn { background: #d98a1c; }
.v4-dot.bad { background: #c5352c; }

.console .route-pill {
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 1.4;
  letter-spacing: 0;
  color: var(--v4-mut);
  background-color: var(--v4-soft);
  border: 1px solid var(--v4-line);
  border-radius: 6px;
  padding: 2px 8px;
}

.console .btn-primary,
.console .btn-secondary {
  border-radius: 7px;
  font-size: 13px;
  font-weight: 600;
  line-height: 1.4;
  height: auto;
  padding: 6px 12px;
  box-shadow: 0 1px 1px rgba(20, 24, 36, 0.04);
}

.console .btn-primary {
  background-color: var(--tv-accent);
  border-color: var(--tv-accent);
  color: #ffffff;
}

.console .btn-primary:hover:not(:disabled) {
  background-color: var(--tv-accent-hover);
  border-color: var(--tv-accent-hover);
}

.console .btn-secondary {
  background-color: #ffffff;
  border-color: var(--tv-fg-muted);
  color: var(--v4-ink);
}

.console .btn-secondary:hover:not(:disabled) {
  background-color: var(--tv-surface-elevated);
  border-color: var(--tv-fg-muted);
}

.console .btn-danger {
  background-color: #b3261e;
  border: 1px solid #b3261e;
  color: #ffffff;
  border-radius: 7px;
  padding: 6px 12px;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}

.console .btn-danger:hover:not(:disabled) {
  background-color: #8f1d17;
}

.btn-secondary.btn-compact,
.btn-primary.btn-compact {
  margin-top: 0;
  width: auto;
  height: auto;
  min-height: 32px;
  padding: 5px 12px;
}

.console .inline-switch-btn {
  border-radius: 7px;
  border: 1px solid var(--tv-border-strong);
  background: #ffffff;
  color: var(--v4-ink);
  font-size: 12.5px;
  font-weight: 600;
  padding: 4px 10px;
  box-shadow: 0 1px 1px rgba(20, 24, 36, 0.03);
}

.console .inline-switch-btn:hover:not(:disabled) {
  background: var(--tv-surface-elevated);
  border-color: var(--tv-fg-muted);
}

.console .inline-switch-btn.is-danger {
  color: var(--v4-bad);
  border-color: #f0c2be;
  background: #fff9f8;
}

.console .inline-switch-btn.is-danger:hover:not(:disabled) {
  background: var(--v4-badbg);
  border-color: #d88f8a;
}

.console .input {
  height: 34px;
  border: 1px solid var(--tv-border-strong);
  border-radius: var(--radius-input);
  padding: 5px 10px;
  font-size: 13px;
  line-height: 1.45;
  color: var(--v4-ink);
  background: #ffffff;
}

.console .input:hover {
  border-color: var(--tv-fg-muted);
}

.console .field-label {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--v4-ink);
}

.console .field-hint {
  font-size: 12px;
  color: var(--v4-mut);
}

.console .form-panel {
  margin-top: 0;
  background-color: var(--v4-soft);
  border: 1px solid var(--v4-line);
  border-radius: var(--radius-panel);
  padding: 13px 15px;
  box-shadow: none;
}

.console .tick {
  display: none;
}

.console .badge {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 11.5px;
  line-height: 1.45;
  font-weight: 600;
  text-transform: none;
  letter-spacing: 0;
  border-radius: 5px;
  padding: 2px 8px;
  border: 0;
  box-shadow: none;
  white-space: nowrap;
}

.console .badge-pass {
  background-color: var(--v4-okbg);
  color: var(--v4-ok);
}

.console .badge-error {
  background-color: var(--v4-badbg);
  color: var(--v4-bad);
}

.console .badge-secure {
  background-color: var(--v4-accbg);
  color: var(--tv-accent-soft-fg);
}

.console .badge-muted {
  background-color: var(--tv-surface-elevated);
  color: var(--tv-fg-muted);
}

.console .badge-warn {
  background-color: var(--v4-warnbg);
  color: var(--v4-warn);
}

.console .badge-vio {
  background-color: var(--v4-viobg);
  color: var(--v4-vio);
}

.console .badge-dashed {
  background-color: var(--v4-soft);
  color: var(--v4-mut);
  border: 1px dashed var(--tv-border-strong);
}

.console-content {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
  padding: 20px 26px 56px;
  max-width: 1360px;
  width: 100%;
}

.mono {
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}

.dash-muted {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--v4-mut);
}

.dash-card {
  background-color: #ffffff;
  border: 1px solid var(--v4-line);
  border-radius: 10px;
  padding: 16px 18px;
  box-shadow: none;
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.dash-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.dash-card-title {
  margin: 0;
  font-size: 14.5px;
  line-height: 1.4;
  font-weight: 660;
  color: var(--v4-ink);
}

.dash-card-tag {
  font-family: var(--font-mono);
  font-size: 10.5px;
  line-height: 1.3;
  letter-spacing: 0.03em;
  text-transform: uppercase;
  color: var(--v4-mut);
  background: var(--v4-soft);
  border: 1px solid var(--v4-line);
  border-radius: 5px;
  padding: 2px 7px;
  white-space: nowrap;
}

.dash-subhead {
  margin: 4px 0 0;
  font-size: 13px;
  line-height: 1.4;
  font-weight: 650;
  color: var(--v4-ink);
}

.dash-badges,
.dash-strip,
.dash-actions,
.dash-flags {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.dash-card > .form-panel,
.dash-grid-2 .form-panel {
  margin-top: 0;
}

.dash-kpis {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  border: 1px solid var(--v4-line);
  border-radius: 10px;
  overflow: hidden;
  background: #ffffff;
  gap: 0;
}

.dash-kpi {
  background-color: #ffffff;
  border: 0;
  border-left: 1px solid var(--v4-line);
  border-radius: 0;
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.dash-kpi:first-child {
  border-left: 0;
}

.dash-card .dash-kpi {
  background-color: var(--v4-soft);
  border: 1px solid var(--v4-line);
  border-radius: 8px;
}

.dash-kpi-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 6px;
}

.dash-kpi-label {
  font-size: 12.5px;
  line-height: 1.4;
  color: var(--v4-mut);
  font-weight: 500;
}

.dash-kpi-value {
  margin: 2px 0;
  font-size: 22px;
  line-height: 1.3;
  font-weight: 670;
  letter-spacing: -0.02em;
  font-variant-numeric: tabular-nums;
  color: var(--v4-ink);
}

.dash-kpi-line {
  margin: 0;
  font-size: 12px;
  line-height: 1.45;
  color: #3f4652;
  overflow-wrap: anywhere;
}

.dash-kpi-foot {
  margin: 2px 0 0;
  font-family: var(--font-mono);
  font-size: 10px;
  line-height: 1.35;
  color: var(--v4-mut);
}

.dash-track-empty {
  height: 7px;
  margin: 6px 0 4px;
  border: 1px dashed var(--tv-border-strong);
  border-radius: 4px;
}

.dash-bar-frame {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.dash-bar-meta {
  display: flex;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  color: var(--v4-mut);
}

.dash-bar {
  display: block;
  width: 100%;
  height: 10px;
}

.seg-empty { fill: var(--v4-line-soft); }
.seg-1, .swatch-1 { fill: var(--tv-accent); background-color: var(--tv-accent); }
.seg-2, .swatch-2 { fill: #d9662b; background-color: #d9662b; }
.seg-3, .swatch-3 { fill: #158a6b; background-color: #158a6b; }
.seg-4, .swatch-4 { fill: #d98a1c; background-color: #d98a1c; }
.seg-5, .swatch-5 { fill: var(--tv-fg); background-color: var(--tv-fg); }
.seg-6, .swatch-6 { fill: #1c8a4b; background-color: #1c8a4b; }
.seg-7, .swatch-7 { fill: #3b76d6; background-color: #3b76d6; }
.seg-8, .swatch-8 { fill: #c5352c; background-color: #c5352c; }
.seg-other, .swatch-other { fill: #9aa2b0; background-color: #9aa2b0; }
.seg:hover { opacity: 0.85; }

.dash-legend {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 6px 24px;
}

.dash-legend-item {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  font-size: 12.5px;
  line-height: 1.45;
}

.swatch {
  width: 9px;
  height: 9px;
  border-radius: 2px;
  flex-shrink: 0;
}

.dash-legend-label {
  color: var(--v4-ink);
  font-weight: 500;
}

.dash-legend-value {
  margin-left: auto;
  color: var(--v4-mut);
  white-space: nowrap;
}

.dash-grid-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
  align-items: start;
}

.dash-mini-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
}

.dash-mini-row {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 12px;
  padding: 9px 0;
  border-bottom: 1px solid var(--v4-line-soft);
}

.dash-mini-row:last-child {
  border-bottom: none;
}

.dash-state,
.dash-notice {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px 14px;
  border: 1px solid var(--v4-line);
  border-radius: 9px;
  background-color: var(--v4-soft);
}

.dash-state.is-error,
.dash-notice.is-error {
  border-color: #f3c4c0;
  background-color: #fdeceb;
  color: #86201a;
}

.dash-notice.is-pass {
  border-color: #b7e4c7;
  background-color: #eaf6ee;
  color: #0f5530;
}

.dash-notice.is-info {
  border-color: #c5d6f7;
  background-color: var(--v4-accbg);
  color: #4d2390;
}

.dash-state-text {
  font-size: 13px;
  line-height: 1.5;
  color: inherit;
}

.dash-table-wrap {
  width: 100%;
  overflow-x: auto;
  border: 1px solid var(--v4-line);
  border-radius: 9px;
  background: #ffffff;
}

.dash-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 13px;
  line-height: 1.5;
}

.dash-table th {
  text-align: left;
  font-family: var(--font-sans);
  font-size: 12px;
  font-weight: 600;
  letter-spacing: 0;
  text-transform: none;
  color: var(--v4-mut);
  background-color: var(--tv-bg);
  padding: 8px 13px;
  border-bottom: 1px solid var(--v4-line);
  white-space: nowrap;
}

.dash-table td {
  padding: 9px 13px;
  border-bottom: 1px solid var(--v4-line-soft);
  vertical-align: middle;
}

.dash-table tbody tr:hover {
  background-color: var(--tv-bg);
}

.dash-table td .dash-actions {
  flex-wrap: nowrap;
}

.dash-table td .mono {
  white-space: nowrap;
  overflow-wrap: normal;
}

.dash-form > button {
  align-self: flex-start;
  width: auto;
  padding: 6px 14px;
}

.dash-form > .inline-switch-btn {
  padding: 5px 12px;
}

.dash-table tbody tr:last-child td {
  border-bottom: none;
}

.dash-dl {
  margin: 0;
  display: flex;
  flex-direction: column;
}

.dash-dl-row {
  display: grid;
  grid-template-columns: minmax(140px, 220px) minmax(0, 1fr);
  gap: 12px;
  padding: 8px 0;
  border-bottom: 1px solid var(--v4-line-soft);
}

.dash-dl-row:last-child {
  border-bottom: none;
}

.dash-dl dt {
  font-size: 12.5px;
  line-height: 1.5;
  color: var(--v4-mut);
}

.dash-dl dd {
  margin: 0;
  font-size: 13px;
  line-height: 1.5;
  min-width: 0;
  font-weight: 500;
}

.dash-pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  background: var(--tv-bg);
  border: 1px solid var(--v4-line);
  border-radius: 8px;
  padding: 10px 12px;
  margin: 0;
}

.dash-filter-row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: 10px;
}

.dash-filters .dash-actions,
.dash-filters-form .dash-actions {
  margin-top: 10px;
}

.dash-filters .btn-primary.btn-compact {
  margin-top: 0;
}

.link-btn {
  appearance: none;
  border: none;
  background: transparent;
  padding: 0;
  color: var(--v4-acc);
  font-weight: 600;
  text-decoration: none;
  cursor: pointer;
  text-align: left;
}

.link-btn:hover {
  text-decoration: underline;
  text-underline-offset: 3px;
}

.pill-btn {
  appearance: none;
  border: 1px solid var(--tv-border-strong);
  background: #ffffff;
  border-radius: 14px;
  padding: 3px 11px;
  font-family: var(--font-sans);
  font-size: 12px;
  font-weight: 550;
  line-height: 1.4;
  color: var(--v4-ink);
  cursor: pointer;
}

.pill-btn:hover {
  border-color: var(--tv-fg-muted);
}

.pill-btn.is-active {
  background-color: var(--v4-accbg);
  border-color: var(--tv-accent-soft-border);
  color: #4d2390;
  font-weight: 650;
}

.dash-provider-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 12px;
}

.dash-routing-readonly { min-inline-size: 0; border: 0; margin: 0; padding: 0; }
.dash-provider-grid .form-panel,
.dash-route.form-panel,
.dash-editor.form-panel {
  margin-top: 0;
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.dash-prio-input {
  width: 84px;
  height: 30px;
  padding: 0 8px;
  font-family: var(--font-mono);
}

.dash-provider-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.dash-inline-form,
.dash-form {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.dash-inline-form {
  flex-direction: row;
  align-items: flex-end;
}

.dash-inline-form .field {
  flex: 1;
}

.dash-textarea {
  height: auto;
  min-height: 140px;
  padding: 10px 12px;
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.55;
  resize: vertical;
}

.dash-confirm {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.dash-confirm.is-danger {
  border-color: #f0c2be;
  background-color: #fdeceb;
}

.dash-confirm-text {
  margin: 0;
  font-size: 13px;
  line-height: 1.5;
}

.dash-secret {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border: 1px solid #b7e4c7;
  border-radius: 9px;
  background-color: #eaf6ee;
}

.dash-secret-label {
  margin: 0;
  font-size: 12.5px;
  line-height: 1.5;
  color: #0f5530;
}

.dash-secret-value,
.dash-code {
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
  word-break: break-all;
}

.dash-tabs {
  margin-top: 0;
  max-width: 260px;
}

/* ---------- v4 Overview Quota Progress & IAM Console Craft ---------- */
.dash-progress {
  appearance: none;
  -webkit-appearance: none;
  width: 100%;
  height: 7px;
  border: 0;
  border-radius: 4px;
  background: var(--tv-border);
  overflow: hidden;
  display: block;
}
.dash-progress::-webkit-progress-bar {
  background: var(--tv-border);
  border-radius: 4px;
}
.dash-progress::-webkit-progress-value {
  background: var(--tv-accent);
  border-radius: 4px;
}
.dash-progress.is-warn::-webkit-progress-value {
  background: #d98a1c;
}
.dash-progress.is-danger::-webkit-progress-value {
  background: #c5352c;
}
.dash-progress::-moz-progress-bar {
  background: var(--tv-accent);
  border-radius: 4px;
}
.dash-quota-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 12px;
}
.dash-quota-tile {
  background: #ffffff;
  border: 1px solid var(--v4-line);
  border-radius: 9px;
  padding: 12px 14px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.dash-quota-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 12.5px;
  font-weight: 600;
}

/* v4 IAM Underline Subtabs */
.iam-subtabs {
  display: flex;
  flex-wrap: nowrap;
  overflow-x: auto;
  gap: 2px;
  border-bottom: 1px solid var(--v4-line);
  padding-bottom: 0;
  margin-bottom: 4px;
}
.iam-subtab {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  border: 0;
  border-bottom: 2px solid transparent;
  margin-bottom: -1px;
  background: transparent;
  color: var(--v4-mut);
  border-radius: 0;
  padding: 8px 13px;
  font-size: 13.5px;
  font-weight: 600;
  white-space: nowrap;
  cursor: pointer;
  transition: color 120ms ease, border-color 120ms ease;
}
.iam-subtab:hover {
  color: var(--v4-ink);
}
.iam-subtab[aria-selected="true"] {
  background: transparent;
  color: var(--v4-ink);
  border-bottom-color: var(--v4-ink);
}

/* v4 2-column & 3-column layouts */
.v4-g21 {
  display: grid;
  grid-template-columns: minmax(0, 1.85fr) minmax(290px, 1fr);
  gap: 14px;
  align-items: start;
}
.v4-g12 {
  display: grid;
  grid-template-columns: minmax(290px, 1fr) minmax(0, 1.85fr);
  gap: 14px;
  align-items: start;
}
.v4-col {
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
}
.v4-how {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 14px;
  background: var(--v4-soft);
  border: 1px solid var(--v4-line);
  border-radius: 10px;
  padding: 14px 16px;
}
.v4-how-step {
  display: flex;
  gap: 10px;
  align-items: flex-start;
}
.v4-how-num {
  font-size: 14px;
  font-weight: 700;
  color: var(--v4-acc);
  flex: none;
}
.v4-how-title {
  display: block;
  font-size: 13px;
  font-weight: 650;
  color: var(--v4-ink);
}
.v4-how-desc {
  display: block;
  font-size: 12.5px;
  color: var(--v4-mut);
  margin-top: 2px;
}

/* v4 Segmented switch (Visual Builder / JSON Editor, Allow / Deny) */
.v4-seg {
  display: inline-flex;
  background: var(--tv-surface-elevated);
  border-radius: 8px;
  padding: 3px;
  gap: 2px;
}
.v4-seg-btn {
  border: 0;
  background: transparent;
  border-radius: 6px;
  padding: 4px 12px;
  font-size: 12.5px;
  font-weight: 600;
  color: #52525b;
  white-space: nowrap;
  cursor: pointer;
}
.v4-seg-btn[aria-pressed="true"] {
  background: #ffffff;
  color: var(--v4-ink);
  box-shadow: 0 1px 3px rgba(0, 0, 0, 0.12);
}
.v4-seg-btn.is-allow[aria-pressed="true"] {
  background: #dff3e6;
  color: #0f6234;
}
.v4-seg-btn.is-deny[aria-pressed="true"] {
  background: #fbdcd9;
  color: #a5221b;
}

/* v4 Composed Allow / Deny breakdown */
.v4-cmpw {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}
.v4-cmp {
  border-radius: 9px;
  padding: 11px 13px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}
.v4-cmp.is-deny {
  background: #fdf2f1;
  border: 1px solid #f5d2cf;
}
.v4-cmp.is-allow {
  background: #eff8f2;
  border: 1px solid #ccead5;
}
.v4-cmp-head {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 8px;
  font-size: 13px;
  font-weight: 650;
}
.v4-cmp-sub {
  font-size: 11.5px;
  font-weight: 450;
  color: var(--v4-mut);
}
.v4-cmp-item {
  display: flex;
  flex-direction: column;
  gap: 1px;
  padding-top: 6px;
  border-top: 1px solid rgba(20, 24, 36, 0.06);
}
.v4-cmp-item-title {
  font-size: 12.5px;
  font-weight: 600;
  color: var(--v4-ink);
}
.v4-cmp-item-meta {
  font-size: 11.5px;
  color: var(--v4-mut);
  font-family: var(--font-mono);
}

/* v4 Searchable Multi-Policy Picker */
.v4-picker {
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.v4-picker-bar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  align-items: center;
}
.v4-picker-search {
  flex: 1 1 200px;
}
.v4-picker-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  max-height: 360px;
  overflow-y: auto;
}
.v4-pkl-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  border: 1px solid var(--v4-line);
  border-radius: 8px;
  padding: 9px 12px;
  background: #ffffff;
}
.v4-pkl-row.is-attached {
  border-color: var(--tv-accent-soft-border);
  background: #faf7fe;
}
.v4-pkl-info {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  flex: 1 1 auto;
}
.v4-pkl-top {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
}
.v4-pkl-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  align-items: center;
  font-size: 12px;
  color: var(--v4-mut);
}

/* v4 Policy Builder Statement Cards & Action/Resource/Condition Rows */
.iam-stmt-card {
  border: 1px solid var(--v4-line);
  border-radius: 9px;
  padding: 13px 14px;
  background: #ffffff;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.iam-stmt-card.is-deny {
  border-left: 3px solid #c5352c;
}
.iam-stmt-card.is-allow {
  border-left: 3px solid #1c8a4b;
}
.v4-stc-head {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}
.v4-stc-sid {
  flex: 1 1 180px;
  font-weight: 600;
}
.v4-sr {
  display: grid;
  grid-template-columns: 84px minmax(0, 1fr);
  gap: 10px;
  align-items: start;
  padding-top: 6px;
  border-top: 1px solid var(--v4-line-soft);
}
.v4-sr-label {
  font-size: 12px;
  font-weight: 650;
  color: var(--v4-mut);
  padding-top: 4px;
}
.v4-sr-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}
.v4-action-drawer {
  border: 1px solid var(--v4-line);
  border-radius: 8px;
  background: var(--v4-soft);
  padding: 10px 12px;
  display: flex;
  flex-direction: column;
  gap: 9px;
}
.v4-cat-group {
  display: flex;
  flex-direction: column;
  gap: 5px;
}
.v4-cat-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  font-size: 11.5px;
  font-weight: 650;
  color: var(--v4-mut);
}
.v4-chip-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 5px;
}
.v4-action-chip {
  appearance: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  border: 1px solid var(--tv-border-strong);
  background: #ffffff;
  color: var(--v4-ink);
  border-radius: 6px;
  padding: 3px 8px;
  font-size: 12px;
  cursor: pointer;
}
.v4-action-chip:hover {
  border-color: var(--tv-fg-muted);
}
.v4-action-chip.is-selected {
  border-color: var(--tv-accent);
  background: var(--v4-accbg);
  color: #4d2390;
  font-weight: 600;
}
.v4-cnd-row {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  align-items: center;
  background: var(--v4-soft);
  border: 1px solid var(--v4-line);
  border-radius: 8px;
  padding: 6px 8px;
}
.v4-cnd-row .input {
  height: 30px;
  padding: 3px 8px;
  font-size: 12px;
  width: auto;
  flex: 1 1 130px;
}
.v4-blk {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
  align-items: center;
  border: 1px dashed var(--tv-border-strong);
  border-radius: 9px;
  padding: 10px 13px;
  background: var(--tv-bg);
}
.v4-blk-title {
  font-size: 12.5px;
  font-weight: 650;
  color: var(--v4-ink);
  margin-right: 4px;
}
.v4-tpl-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(230px, 1fr));
  gap: 10px;
}
.v4-tpl-card {
  border: 1px solid var(--v4-line);
  border-radius: 9px;
  padding: 11px 13px;
  background: #ffffff;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.v4-tpl-card:hover {
  border-color: var(--tv-fg-muted);
}
.v4-pubbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  background: var(--tv-accent);
  color: #ffffff;
  border-radius: 10px;
  padding: 11px 14px;
}
.v4-pubbar-sub {
  display: block;
  color: rgba(255, 255, 255, 0.88);
  font-size: 12px;
  margin-top: 2px;
}
.v4-pubbar .inline-switch-btn {
  background: transparent;
  border-color: rgba(255, 255, 255, 0.35);
  color: #ffffff;
}
.v4-pubbar .inline-switch-btn:hover:not(:disabled) {
  color: var(--tv-accent-fg);
  background: var(--tv-accent-hover);
  border-color: rgba(255, 255, 255, 0.6);
}
.v4-pubbar .btn-primary {
  background: #ffffff;
  border-color: #ffffff;
  color: var(--tv-fg);
}
.v4-pubbar .btn-primary:hover:not(:disabled) {
  background: var(--tv-surface-elevated);
  border-color: var(--tv-surface-elevated);
}

/* v4 JSON Editor */
.iam-json-editor {
  width: 100%;
  min-height: 300px;
  font-family: var(--font-mono);
  font-size: 12.5px;
  line-height: 1.6;
  padding: 12px 14px;
  border: 1px solid var(--v4-line);
  border-radius: 8px;
  background: var(--tv-surface-elevated);
  color: var(--tv-fg);
  resize: vertical;
  tab-size: 2;
}

/* v4 Policy Simulator */
.v4-pre {
  display: flex;
  flex-wrap: wrap;
  gap: 7px;
}
.iam-verdict {
  border-radius: 10px;
  padding: 14px 16px;
  border: 1px solid transparent;
  display: flex;
  flex-direction: column;
  gap: 4px;
}
.iam-verdict.is-allow {
  background: #e4f4ea;
  border-color: #a9dec0;
  color: #0d5229;
}
.iam-verdict.is-deny {
  background: #fce4e2;
  border-color: #f3bab5;
  color: #861c16;
}
.iam-verdict.is-implicit {
  background: var(--tv-surface-elevated);
  border-color: var(--tv-fg-muted);
  color: var(--tv-fg-muted);
}
.v4-evs {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 8px;
  list-style: none;
  padding: 0;
  margin: 0;
}
.v4-evs li {
  border-top: 3px solid var(--tv-border);
  padding: 7px 2px 0;
  color: var(--tv-fg-muted);
}
.v4-evs li strong {
  display: block;
  font-size: 12.5px;
}
.v4-evs li span {
  font-size: 12px;
}
.v4-evs li.is-done {
  border-color: var(--tv-fg-muted);
  color: var(--v4-ink);
}
.v4-evs li.is-stop-ok {
  border-color: #1c8a4b;
  color: #0d5229;
}
.v4-evs li.is-stop-bad {
  border-color: #c5352c;
  color: #861c16;
}
.v4-evs li.is-stop-mut {
  border-color: var(--tv-fg-muted);
  color: var(--v4-ink);
}
.v4-tr1 {
  border: 1px solid var(--v4-line);
  border-radius: 9px;
  overflow: hidden;
  background: #ffffff;
}
.v4-tr1.is-deciding {
  border-color: var(--tv-fg-muted);
  box-shadow: 0 0 0 1px var(--tv-fg-muted);
}
.v4-trh {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
  background: var(--tv-bg);
  padding: 8px 12px;
  border-bottom: 1px solid var(--v4-line-soft);
}
.v4-tr-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 8px 12px;
  border-bottom: 1px solid var(--v4-line-soft);
}
.v4-tr-row:last-child {
  border-bottom: 0;
}

.iam-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.iam-chip {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  padding: 3px 8px;
  border-radius: 6px;
  font-size: 12px;
  font-family: var(--font-mono);
  background: #ffffff;
  border: 1px solid var(--tv-border-strong);
  color: var(--v4-ink);
}
.iam-chip-rm {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--tv-fg-muted);
  padding: 0 3px;
  border-radius: 4px;
  font-size: 13px;
  line-height: 1;
  cursor: pointer;
}
.iam-chip-rm:hover {
  background: var(--tv-border);
  color: var(--v4-ink);
}

/* ---------- Deck colour layer (#1182, neutral light/dark #1186) ----------
   Applies only the colour palette. Component geometry (radius, border widths,
   shadows, spacing and type scale) keeps the console's standard values. */
.canvas-glows::before,
.canvas-glows::after {
  border-color: rgba(24, 24, 27, 0.08);
  box-shadow: 0 0 90px 2px color-mix(in srgb, var(--tv-accent-mark) 16%, transparent);
}

.wordmark,
.title,
.field-label {
  color: var(--ds-ink);
}

.description,
.help-block {
  color: var(--ds-ink-muted);
}

.tab-indicator {
  background-color: var(--ds-brand);
}

/* Keep "Standard Authentication" on one line in the 390px login tab. */
.tab-btn {
  white-space: nowrap;
}

.route-pill,
.badge-secure,
.console .route-pill,
.dash-card-tag {
  color: var(--tv-accent-soft-fg);
  background-color: var(--ds-brand-soft);
  border-color: var(--ds-brand-line);
}

.input:hover {
  border-color: var(--tv-accent);
}

.input:focus,
.console .input:focus {
  border-color: var(--ds-brand);
}

.btn-primary,
.console .btn-primary {
  color: var(--tv-accent-fg);
  border-color: var(--ds-brand);
  background-color: var(--ds-brand);
}

.btn-primary:hover:not(:disabled),
.console .btn-primary:hover:not(:disabled) {
  background-color: var(--ds-brand-strong);
  border-color: var(--ds-brand-strong);
}

.btn-secondary {
  border-color: var(--tv-fg-muted);
  color: var(--ds-ink);
}

.btn-secondary:hover,
.console .btn-secondary:hover:not(:disabled),
.console .inline-switch-btn:hover:not(:disabled) {
  border-color: var(--tv-fg-muted);
  color: var(--ds-brand);
}

.bootstrap-banner {
  border-color: var(--ds-brand-line);
  background-color: var(--ds-brand-soft);
}

.help-link,
.request-link {
  color: var(--ds-brand);
}

.request-link-text {
  border-bottom-color: var(--ds-brand);
}

.sso-guidance code {
  background-color: var(--ds-brand-soft);
  color: var(--ds-brand-strong);
}

/* Shared status line in the deck's ink colour */
.status-bar {
  background: var(--tv-surface-elevated);
  color: var(--tv-fg-muted);
}

.status-item:nth-child(2) {
  color: var(--tv-fg-muted);
}

.status-dot {
  background-color: var(--tv-accent);
}

.status-item:nth-child(2) .status-dot {
  background-color: var(--tv-fg-muted);
}

.status-link-btn {
  color: #ffffff;
}

/* Console shell */
.console {
  --v4-acc: var(--ds-brand);
  --v4-accbg: var(--tv-accent-soft);
}

.console-rail {
  background-color: var(--ds-surface-rail);
  border-right-color: var(--ds-line);
}

.console-nav-group {
  color: var(--ds-ink-muted);
}

.dash-subhead,
.v4-how-num {
  color: var(--ds-brand);
}

/* Hidden test hooks stay hidden even on elements with a display rule. */
[hidden] {
  display: none !important;
}

/* Stock rounded corners on the login panel: no square corner ticks. */
.tick {
  display: none;
}

.console-nav-btn:hover {
  background-color: var(--ds-surface-track);
}

.console-nav-btn[aria-current="page"] {
  background-color: var(--tv-accent-soft);
  color: var(--tv-accent-soft-fg);
  box-shadow: inset 0 0 0 1px var(--tv-accent);
}

.console-avatar {
  background-color: var(--ds-brand);
  color: var(--tv-accent-fg);
}

.console-topbar {
  border-bottom-color: var(--ds-line);
}

.console-title,
.dash-card-title,
.dash-kpi-value {
  color: var(--ds-ink);
}

.console-subtitle {
  color: var(--ds-ink-muted);
}

.console .form-panel {
  background-color: var(--ds-surface-rail);
  border-color: var(--ds-line);
}

.dash-card,
.dash-table td,
.iam-stmt-card,
.v4-tpl-card {
  border-color: var(--ds-line);
}

.dash-table tbody tr:hover {
  background-color: var(--ds-surface-rail);
}

.dash-notice {
  border-color: var(--ds-line);
  background-color: var(--ds-surface-track);
}

.dash-notice.is-error {
  border-color: #f0c4bf;
  background-color: var(--ds-danger-soft);
}

.dash-notice.is-pass {
  border-color: #b9dcc2;
  background-color: var(--ds-success-soft);
}

.dash-progress,
.dash-progress::-webkit-progress-bar {
  background: var(--ds-surface-track);
}

.dash-progress::-webkit-progress-value {
  background: var(--ds-brand);
}

.dash-progress::-moz-progress-bar {
  background: var(--ds-brand);
}

.iam-subtab[aria-selected="true"] {
  color: var(--ds-ink);
  border-bottom-color: var(--ds-brand);
}

.v4-seg {
  background: var(--ds-brand-soft);
}

.v4-tpl-card:hover,
.v4-action-chip:hover {
  border-color: var(--ds-brand);
}

.v4-action-chip.is-selected,
.pill-btn.is-active {
  background-color: var(--ds-brand-soft);
  border-color: var(--ds-brand);
  color: var(--ds-brand-strong);
}

.v4-pubbar {
  background: var(--ds-brand);
}

/* ---------- Type and surface hierarchy (#1182) ----------
   Clear steps from page title to section title, key figures, body text and
   captions. The canvas is set apart from white cards. Geometry is unchanged. */
.card,
.console {
  word-break: keep-all;
  overflow-wrap: break-word;
}

.title {
  font-size: 22px;
  line-height: 1.3;
  font-weight: 700;
  letter-spacing: -0.02em;
}

.description {
  font-size: 13.5px;
  line-height: 1.55;
}

.console-main {
  background-color: var(--ds-surface-sunken);
}

.console-content {
  gap: 24px;
}

.console-title {
  font-size: 22px;
  font-weight: 700;
  letter-spacing: -0.02em;
}

.console-subtitle {
  font-size: 13px;
  line-height: 1.5;
}

.dash-card-title {
  font-size: 15.5px;
  font-weight: 650;
  letter-spacing: -0.01em;
}

.dash-kpi-label {
  font-size: 11px;
  font-weight: 600;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--ds-ink-muted);
}

.dash-kpi-value {
  font-family: var(--font-sans);
  font-size: 26px;
  font-weight: 700;
  letter-spacing: -0.025em;
}

.dash-table th {
  font-size: 11px;
  letter-spacing: 0.05em;
  text-transform: uppercase;
  color: var(--ds-ink-muted);
  background-color: var(--ds-surface-rail);
}

.dash-table td {
  font-variant-numeric: tabular-nums;
}

@media (max-width: 1100px) {
  .dash-kpis {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .dash-kpi:nth-child(3) {
    border-left: 0;
  }
  .dash-kpi:nth-child(n + 3) {
    border-top: 1px solid var(--v4-line);
  }
  .dash-grid-2,
  .v4-g21,
  .v4-g12 {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 820px) {
  .console-shell {
    grid-template-columns: minmax(0, 1fr);
    min-height: auto;
  }
  .console-rail {
    position: static;
    height: auto;
    border-right: 0;
    border-bottom: 1px solid var(--v4-line);
    padding: 10px 12px;
  }
  .console-nav {
    flex-direction: row;
    overflow-x: auto;
    gap: 4px;
  }
  .console-nav-group {
    display: none;
  }
  .console-nav-btn {
    width: auto;
    white-space: nowrap;
    padding: 6px 10px;
  }
  .console-user-foot {
    border-top: 1px solid var(--v4-line-soft);
    padding-top: 8px;
    flex-direction: row;
    align-items: center;
    justify-content: space-between;
  }
  .console-topbar {
    padding: 10px 14px;
  }
  .console-content {
    padding: 16px 14px 36px;
  }
  .v4-how,
  .v4-cmpw {
    grid-template-columns: minmax(0, 1fr);
  }
  .v4-evs {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
  .v4-sr {
    grid-template-columns: minmax(0, 1fr);
    gap: 5px;
  }
  .dash-dl-row {
    grid-template-columns: minmax(0, 1fr);
    gap: 2px;
  }
}

@media (max-width: 700px) {
  .stage {
    padding: 24px 16px;
  }
  .card {
    max-width: 440px;
  }
  .status-bar {
    flex-wrap: wrap;
    justify-content: center;
    gap: 12px;
    padding: 12px 12px 20px;
    font-size: 8px;
  }
}

@media (max-width: 420px) {
  .card {
    padding: 22px 18px 20px;
  }
  .description {
    font-size: 12px;
    line-height: 18px;
  }
  .form-panel {
    padding: 12px 10px;
  }
  .input {
    height: 38px;
  }
  .footer-action {
    margin-top: 16px;
  }
  .dash-kpis {
    grid-template-columns: minmax(0, 1fr);
  }
  .dash-kpi {
    border-left: 0;
    border-top: 1px solid var(--v4-line);
  }
  .dash-kpi:first-child {
    border-top: 0;
  }
}

/* Subtle Login language switcher & Settings preference cards */
.brand-right {
  display: inline-flex;
  align-items: center;
  gap: 8px;
}

.login-lang-switch {
  display: inline-flex;
  align-items: center;
  border: 1px solid var(--border-panel);
  border-radius: var(--radius-input);
  background-color: var(--bg-panel);
  padding: 2px;
  gap: 2px;
}

.login-lang-btn {
  appearance: none;
  border: 0;
  background: transparent;
  color: var(--ink-muted);
  font-family: var(--font-sans);
  font-size: 11px;
  font-weight: 500;
  line-height: 16px;
  padding: 3px 7px;
  border-radius: 4px;
  cursor: pointer;
  transition: background-color 120ms ease, color 120ms ease;
}

.login-lang-btn:hover {
  color: var(--ink-primary);
}

.login-lang-btn[aria-pressed="true"] {
  background-color: var(--bg-card);
  color: var(--ink-primary);
  font-weight: 600;
  box-shadow: 0 1px 2px var(--shadow-card-sm);
}

.settings-option-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
  gap: 10px;
}

.settings-option-card {
  appearance: none;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 4px;
  text-align: left;
  padding: 12px 14px;
  border-radius: 9px;
  border: 1px solid var(--v4-line);
  background-color: var(--v4-soft);
  color: var(--v4-ink);
  font-family: var(--font-sans);
  cursor: pointer;
  transition: border-color 120ms ease, background-color 120ms ease, box-shadow 120ms ease;
}

.settings-option-card:hover {
  border-color: var(--v4-acc);
}

.settings-option-card[aria-pressed="true"] {
  border-color: var(--v4-acc);
  background-color: var(--v4-accbg);
  box-shadow: 0 0 0 1px var(--v4-acc);
}

.settings-option-title {
  font-size: 13.5px;
  font-weight: 650;
  color: var(--v4-ink);
}

.settings-option-desc {
  font-size: 12px;
  line-height: 1.4;
  color: var(--v4-mut);
}

/* Phase 1 Multi-Stage Routing Pipeline & Playground Waterfall */
.dash-pipe {
  display: flex;
  align-items: stretch;
  gap: 12px;
  overflow-x: auto;
  padding: 14px;
  border: 1px solid var(--v4-line);
  border-radius: 10px;
  background: #f9fafb;
  margin-bottom: 12px;
}

.dash-stage-lane {
  flex: 0 0 220px;
  background: #f0f2f6;
  border: 1px solid #dde1e9;
  border-radius: 9px;
  padding: 9px;
  display: flex;
  flex-direction: column;
  gap: 7px;
}

.dash-stage-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12.5px;
  font-weight: 650;
  color: var(--v4-ink);
}

.dash-stage-card {
  background: #ffffff;
  border: 1px solid #d9dde6;
  border-radius: 8px;
  padding: 8px 10px;
  display: grid;
  gap: 4px;
  font-size: 12.5px;
}

.dash-seg {
  display: inline-flex;
  background: #e9ecf1;
  border-radius: 8px;
  padding: 3px;
  gap: 2px;
}

.dash-seg button {
  border: 0;
  background: transparent;
  border-radius: 6px;
  padding: 4px 10px;
  font-size: 12.5px;
  font-weight: 600;
  color: #4a5260;
  cursor: pointer;
}

.dash-seg button[aria-pressed="true"] {
  background: #ffffff;
  color: #16181d;
  box-shadow: 0 1px 2px rgba(20, 24, 36, 0.14);
}

/* ---------- Finalized Overview Usage Bar & Remaining Quota List (v6) ---------- */
.ov-card-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}

.ov-card-sub {
  margin: 2px 0 0;
  font-size: 12.5px;
  color: var(--ds-ink-muted);
}

.ov-controls {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.ov-stacked-wrap {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.ov-stacked-track {
  width: 100%;
  height: 14px;
  border-radius: 999px;
  overflow: hidden;
  background-color: var(--ds-surface-track);
}

.ov-stacked-track .dash-bar {
  height: 14px;
}

.ov-legend-grid {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(195px, 1fr));
  gap: 10px 12px;
}

.ov-leg-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 8px 10px;
  border-radius: 8px;
  background-color: var(--ds-surface-track);
  border: 1px solid var(--ds-line);
  min-width: 0;
}

.ov-leg-left {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.ov-leg-name {
  font-weight: 600;
  font-size: 12.5px;
  color: var(--ds-ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.ov-tier-pill {
  font-size: 10px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid var(--ds-line);
  color: var(--ds-ink-muted);
  background-color: var(--ds-surface);
  white-space: nowrap;
}

.ov-tier-pill.is-free {
  color: var(--ds-brand);
  background-color: var(--ds-brand-soft);
  border-color: transparent;
}

.ov-leg-val {
  font-variant-numeric: tabular-nums;
  font-size: 12px;
  font-weight: 600;
  color: var(--ds-ink-muted);
  white-space: nowrap;
}

.ov-leg-val strong {
  color: var(--ds-ink);
}

/* v5 Remaining Quota horizontal bar-list (no nested rectangular cards) */
.quota-bar-list {
  display: flex;
  flex-direction: column;
}

.quota-bar-row {
  display: grid;
  grid-template-columns: minmax(175px, 1.35fr) minmax(130px, 2fr) minmax(150px, auto);
  align-items: center;
  gap: 14px;
  padding: 11px 0;
  border-bottom: 1px solid var(--ds-line-soft);
}

.quota-bar-row:first-child {
  padding-top: 2px;
}

.quota-bar-row:last-child {
  border-bottom: 0;
  padding-bottom: 2px;
}

.quota-row-label {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.quota-row-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-weight: 600;
  font-size: 13px;
  color: var(--ds-ink);
  flex-wrap: wrap;
}

.quota-row-meta {
  font-size: 11.5px;
  color: var(--ds-ink-muted);
  font-family: var(--font-mono);
}

.quota-status {
  font-size: 10.5px;
  font-weight: 700;
  padding: 1px 7px;
  border-radius: 999px;
  white-space: nowrap;
}

.quota-status.is-ok {
  background-color: rgba(16, 185, 129, 0.14);
  color: #065f46;
}

.quota-status.is-warn {
  background-color: rgba(245, 158, 11, 0.16);
  color: #92400e;
}

.quota-status.is-out {
  background-color: rgba(244, 63, 94, 0.16);
  color: #9f1239;
}

.quota-track-wrap {
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.quota-track {
  width: 100%;
  height: 8px;
  border-radius: 999px;
  background-color: var(--ds-surface-track);
  overflow: hidden;
}

.quota-track-svg {
  display: block;
  width: 100%;
  height: 8px;
}

.quota-fill.is-ok { fill: #10b981; }
.quota-fill.is-warn { fill: #f59e0b; }
.quota-fill.is-out { fill: #f43f5e; }

.quota-reset-note {
  font-size: 11.5px;
  color: var(--ds-ink-muted);
}

.quota-num {
  font-variant-numeric: tabular-nums;
  font-size: 12.5px;
  font-weight: 700;
  text-align: right;
  white-space: nowrap;
}

.quota-num.is-ok { color: #065f46; }
.quota-num.is-warn { color: #92400e; }
.quota-num.is-out { color: #9f1239; }

.quota-num-sub {
  display: block;
  font-weight: 500;
  font-size: 11.5px;
  color: var(--ds-ink-muted);
}

/* Native provider catalog quick-connect grid */
.prov-catalog-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(235px, 1fr));
  gap: 10px;
}

.prov-catalog-card {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 11px 12px;
  border-radius: 9px;
  border: 1px solid var(--ds-line);
  background-color: var(--ds-surface);
}

.prov-catalog-card.is-selected {
  border-color: var(--ds-brand);
  box-shadow: 0 0 0 1px var(--ds-brand);
}

.prov-catalog-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.prov-catalog-name {
  font-weight: 600;
  font-size: 13px;
  color: var(--ds-ink);
}

.prov-catalog-meta {
  font-size: 11.5px;
  color: var(--ds-ink-muted);
}

.prov-catalog-foot {
  margin-top: auto;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 4px;
}

.prov-onboard-box {
  padding: 11px 13px;
  border-radius: 9px;
  border: 1px solid var(--ds-line);
  background-color: var(--ds-surface-track);
  display: flex;
  flex-direction: column;
  gap: 6px;
  font-size: 12.5px;
  color: var(--ds-ink);
}

.prov-portal-link {
  color: var(--ds-brand);
  font-weight: 600;
  text-decoration: none;
  font-size: 12px;
}

.prov-portal-link:hover {
  text-decoration: underline;
}

/* List-first /providers toolbar, compact toggle switch, inline settings row, and modals (#1186) */
.prov-toolbar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
}

.prov-toolbar-left {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 10px;
  flex: 1 1 360px;
  min-width: 0;
}

.prov-search-input {
  flex: 1 1 220px;
  max-width: 340px;
  min-width: 180px;
}

.prov-toolbar-actions {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.prov-toolbar-meta {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.prov-primary-cell {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.prov-primary-title {
  display: flex;
  align-items: center;
  gap: 6px;
  flex-wrap: wrap;
  font-weight: 600;
  font-size: 13px;
  color: var(--ds-ink);
}

.prov-primary-sub {
  font-family: var(--font-mono);
  font-size: 11.5px;
  color: var(--ds-ink-muted);
  overflow-wrap: anywhere;
}

.prov-switch-wrap {
  display: inline-flex;
  align-items: center;
  gap: 7px;
}

.prov-switch {
  position: relative;
  display: inline-flex;
  align-items: center;
  width: 34px;
  height: 20px;
  padding: 2px;
  border: 1px solid var(--ds-line);
  border-radius: 999px;
  background-color: var(--ds-surface-track);
  cursor: pointer;
  transition: background-color 140ms ease, border-color 140ms ease;
  flex: none;
}

.prov-switch[aria-checked="true"] {
  background-color: var(--ds-brand);
  border-color: var(--ds-brand);
}

.prov-switch-thumb {
  display: block;
  width: 14px;
  height: 14px;
  border-radius: 999px;
  background-color: var(--ds-surface);
  transition: transform 140ms ease;
  transform: translateX(0);
}

.prov-switch[aria-checked="true"] .prov-switch-thumb {
  transform: translateX(14px);
}

.prov-switch-label {
  font-size: 11.5px;
  color: var(--ds-ink-muted);
  white-space: nowrap;
}

.prov-settings-row > td {
  padding: 0;
  background-color: var(--ds-surface-sunken);
}

.prov-settings-panel {
  padding: 14px 16px;
  border-top: 1px solid var(--ds-line);
  display: flex;
  flex-direction: column;
  gap: 14px;
}

.prov-settings-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
}

.prov-settings-title {
  margin: 0;
  font-size: 13.5px;
  font-weight: 650;
  color: var(--ds-ink);
}

.prov-settings-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 14px;
}

.prov-settings-section {
  background-color: var(--ds-surface);
  border: 1px solid var(--ds-line);
  border-radius: 9px;
  padding: 13px 14px;
  display: flex;
  flex-direction: column;
  gap: 11px;
}

.prov-settings-section.is-focused {
  border-color: var(--ds-brand);
}

.prov-section-heading {
  margin: 0;
  font-size: 12.5px;
  font-weight: 650;
  color: var(--ds-ink);
}

.prov-quota-row {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 8px;
}

.prov-readonly-box {
  padding: 7px 10px;
  border-radius: var(--radius-input);
  border: 1px solid var(--ds-line);
  background-color: var(--ds-surface-sunken);
  font-family: var(--font-mono);
  font-size: 12px;
  color: var(--ds-ink-muted);
  overflow-wrap: anywhere;
}

.prov-delete-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  padding: 10px 12px;
  border-radius: 8px;
  border: 1px solid var(--ds-line);
  background-color: var(--ds-surface);
}

.prov-delete-bar.is-confirming {
  border-color: var(--v4-bad);
  background-color: var(--v4-badbg);
}

.prov-modal-backdrop {
  position: fixed;
  inset: 0;
  z-index: 40;
  background-color: rgba(15, 14, 20, 0.56);
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 18px;
}

.prov-modal {
  width: 100%;
  max-width: 780px;
  max-height: calc(100vh - 36px);
  overflow-y: auto;
  border-radius: 12px;
  border: 1px solid var(--ds-line);
  background-color: var(--ds-surface);
  color: var(--ds-ink);
  padding: 18px 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  box-shadow: 0 20px 50px rgba(0, 0, 0, 0.25);
}

.prov-modal.is-compact {
  max-width: 560px;
}

.prov-modal-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.prov-modal-title {
  margin: 0;
  font-size: 16px;
  font-weight: 680;
  color: var(--ds-ink);
}

.prov-modal-sub {
  margin: 3px 0 0;
  font-size: 12.5px;
  color: var(--ds-ink-muted);
}

.prov-modal-catalog-list {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(220px, 1fr));
  gap: 9px;
  max-height: 420px;
  overflow-y: auto;
  padding-right: 2px;
}

@media (max-width: 900px) {
  .prov-settings-grid {
    grid-template-columns: 1fr;
  }
  .prov-quota-row {
    grid-template-columns: 1fr;
  }
}

@media (max-width: 640px) {
  .quota-bar-row {
    grid-template-columns: 1fr auto;
    gap: 8px;
  }
  .quota-bar-row .quota-track-wrap {
    grid-column: 1 / -1;
    order: 3;
  }
}

.dash-jev-config-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.dash-form-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 12px;
}

@media (max-width: 720px) {
  .dash-form-grid {
    grid-template-columns: 1fr;
  }
}

.dash-checkbox-row {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  font-size: 13px;
  font-weight: 500;
  color: var(--ds-ink);
  cursor: pointer;
}

.dash-checkbox-row input[type="checkbox"] {
  width: 16px;
  height: 16px;
  accent-color: var(--ds-brand);
  cursor: pointer;
}

/* ---------- Overview v2 (#1194): KPI strip, single usage/free-quota hero, pulse cards ---------- */
.ov2 {
  --ov2-canvas: var(--tv-bg);
  --ov2-card: #ffffff;
  --ov2-sunken: var(--tv-surface-elevated);
  --ov2-border: var(--tv-border);
  --ov2-border-strong: var(--tv-border-strong);
  --ov2-text: var(--tv-fg);
  --ov2-muted: var(--tv-fg-muted);
  --ov2-accent: var(--tv-accent);
  --ov2-accent-hover: var(--tv-accent-hover);
  --ov2-accent-soft: var(--tv-accent-soft);
  --ov2-accent-text: var(--tv-accent-soft-fg);
  --ov2-ok-bg: var(--tv-success-soft);
  --ov2-ok-text: var(--tv-success);
  --ov2-warn-bg: var(--tv-warning-soft);
  --ov2-warn-text: var(--tv-warning);
  --ov2-danger-bg: var(--tv-danger-soft);
  --ov2-danger-text: var(--tv-danger);
  --ov2-track: var(--tv-border);
  --ov2-c1: var(--tv-accent);
  --ov2-c2: #2563eb;
  --ov2-c3: #0d9488;
  --ov2-c4: #d97706;
  --ov2-c5: #64748b;
  --ov2-bar-warn: #f59e0b;
  --ov2-bar-danger: #ef4444;
  display: flex;
  flex-direction: column;
  gap: 16px;
  color: var(--ov2-text);
  min-width: 0;
}
.ov2-toolbar {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 12px;
  flex-wrap: wrap;
}
.ov2-toolbar-actions { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.ov2-btn {
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  padding: 6px 12px;
  border-radius: 8px;
  border: 1px solid var(--ov2-border);
  background: var(--ov2-card);
  color: var(--ov2-text);
  cursor: pointer;
}
.ov2-btn:hover { background: var(--ov2-sunken); border-color: var(--ov2-border-strong); }
.ov2-btn.is-primary { background: var(--ov2-accent); border-color: var(--ov2-accent); color: var(--tv-accent-fg); }
.ov2-btn.is-primary:hover { background: var(--ov2-accent-hover); border-color: var(--ov2-accent-hover); }
.ov2-btn:focus-visible, .ov2-seg-btn:focus-visible, .ov2-fpill:focus-visible, .ov2-link:focus-visible {
  outline: 2px solid var(--tv-ring);
  outline-offset: 2px;
}
.ov2-kpis { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 12px; }
.ov2-card {
  background: var(--ov2-card);
  border: 1px solid var(--ov2-border);
  border-radius: 10px;
  padding: 16px;
  min-width: 0;
}
.ov2-kpi {
  background: var(--ov2-card);
  border: 1px solid var(--ov2-border);
  border-radius: 10px;
  padding: 14px 16px;
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}
.ov2-kpi-label {
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.05em;
  color: var(--ov2-muted);
}
.ov2-kpi-row { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.ov2-kpi-val {
  font-size: 22px;
  font-weight: 700;
  font-variant-numeric: tabular-nums;
  letter-spacing: -0.02em;
  color: var(--ov2-text);
}
.ov2-kpi-meta { margin: 0; font-size: 12px; color: var(--ov2-muted); font-variant-numeric: tabular-nums; }
.ov2-pill {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  font-weight: 600;
  padding: 2px 8px;
  border-radius: 999px;
  white-space: nowrap;
}
.ov2-pill.is-ok { background: var(--ov2-ok-bg); color: var(--ov2-ok-text); }
.ov2-pill.is-warn { background: var(--ov2-warn-bg); color: var(--ov2-warn-text); }
.ov2-pill.is-danger { background: var(--ov2-danger-bg); color: var(--ov2-danger-text); }
.ov2-pill.is-accent { background: var(--ov2-accent-soft); color: var(--ov2-accent-text); }
.ov2-pill.is-muted { background: var(--ov2-sunken); color: var(--ov2-muted); }
.ov2-dot { width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.ov2-section-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 14px;
}
.ov2-section-titles { min-width: 0; }
.ov2-title-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.ov2-section-title { margin: 0; font-size: 15px; font-weight: 600; color: var(--ov2-text); }
.ov2-section-sub { margin: 2px 0 0; font-size: 12px; color: var(--ov2-muted); }
.ov2-segmented {
  display: inline-flex;
  padding: 3px;
  gap: 2px;
  border-radius: 8px;
  background: var(--ov2-sunken);
  border: 1px solid var(--ov2-border);
}
.ov2-seg-btn {
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  padding: 4px 10px;
  border-radius: 6px;
  border: none;
  background: transparent;
  color: var(--ov2-muted);
  cursor: pointer;
}
.ov2-seg-btn.is-active {
  background: var(--ov2-card);
  color: var(--ov2-text);
  font-weight: 600;
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.06);
}
.ov2-usage { display: flex; flex-direction: column; gap: 8px; }
.ov2-usage-summary {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
}
.ov2-usage-big { display: flex; align-items: baseline; gap: 6px; flex-wrap: wrap; }
.ov2-usage-big strong { font-size: 20px; font-weight: 700; font-variant-numeric: tabular-nums; color: var(--ov2-text); }
.ov2-usage-caption { font-size: 13px; font-weight: 500; color: var(--ov2-muted); }
.ov2-usage-right { font-size: 12px; color: var(--ov2-muted); font-variant-numeric: tabular-nums; }
.ov2-track { width: 100%; height: 14px; border-radius: 7px; background: var(--ov2-track); overflow: hidden; }
.ov2-track.is-empty { border: 1px dashed var(--ov2-border-strong); background: transparent; }
.ov2-bar { display: block; width: 100%; height: 14px; }
.ov2-seg-1 { fill: var(--ov2-c1); background-color: var(--ov2-c1); }
.ov2-seg-2 { fill: var(--ov2-c2); background-color: var(--ov2-c2); }
.ov2-seg-3 { fill: var(--ov2-c3); background-color: var(--ov2-c3); }
.ov2-seg-4 { fill: var(--ov2-c4); background-color: var(--ov2-c4); }
.ov2-seg-other { fill: var(--ov2-c5); background-color: var(--ov2-c5); }
.ov2-legend {
  list-style: none;
  margin: 2px 0 0;
  padding: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 8px 14px;
  font-size: 12px;
  color: var(--ov2-muted);
  font-variant-numeric: tabular-nums;
}
.ov2-legend-item { display: inline-flex; align-items: center; gap: 6px; }
.ov2-swatch { width: 8px; height: 8px; border-radius: 2px; display: inline-block; }
.ov2-swatch-remaining { background-color: var(--ov2-track); border: 1px solid var(--ov2-border-strong); }
.ov2-legend-val { color: var(--ov2-text); font-weight: 600; }
.ov2-tier {
  font-size: 10px;
  font-weight: 600;
  padding: 1px 6px;
  border-radius: 999px;
  border: 1px solid var(--ov2-border);
  color: var(--ov2-muted);
}
.ov2-tier.is-free { border-color: transparent; background: var(--ov2-accent-soft); color: var(--ov2-accent-text); }
.ov2-hero-divider { height: 1px; background: var(--ov2-border); margin: 18px 0 14px; }
.ov2-quota-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  flex-wrap: wrap;
  margin-bottom: 12px;
}
.ov2-quota-title { margin: 0; font-size: 13px; font-weight: 600; color: var(--ov2-text); }
.ov2-fpills { display: flex; gap: 6px; flex-wrap: wrap; }
.ov2-fpill {
  font: inherit;
  font-size: 11px;
  font-weight: 500;
  padding: 4px 10px;
  border-radius: 999px;
  border: 1px solid var(--ov2-border);
  background: var(--ov2-card);
  color: var(--ov2-muted);
  cursor: pointer;
}
.ov2-fpill.is-active {
  border-color: var(--ov2-accent);
  background: var(--ov2-accent-soft);
  color: var(--ov2-accent-text);
  font-weight: 600;
}
.ov2-qlist { display: flex; flex-direction: column; gap: 10px; }
.ov2-qrow {
  display: grid;
  grid-template-columns: minmax(140px, 165px) minmax(0, 1fr) minmax(110px, 125px) minmax(76px, auto);
  align-items: center;
  gap: 12px;
  padding: 8px 10px;
  border-radius: 8px;
  background: var(--ov2-sunken);
}
.ov2-qname-col { display: flex; flex-direction: column; min-width: 0; }
.ov2-qname { font-size: 13px; font-weight: 600; color: var(--ov2-text); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.ov2-qreset { font-size: 11px; color: var(--ov2-muted); margin-top: 1px; }
.ov2-qtrack { height: 8px; border-radius: 4px; background: var(--ov2-track); overflow: hidden; }
.ov2-qbar { display: block; width: 100%; height: 8px; }
.ov2-qfill.is-ok { fill: var(--ov2-accent); }
.ov2-qfill.is-near { fill: var(--ov2-bar-warn); }
.ov2-qfill.is-out { fill: var(--ov2-bar-danger); }
.ov2-qnums {
  display: flex;
  flex-direction: column;
  text-align: right;
  font-size: 12px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  color: var(--ov2-text);
}
.ov2-qnums-sub { font-size: 11px; font-weight: 400; color: var(--ov2-muted); }
.ov2-qstatus { text-align: right; }
.ov2-pulse { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px; }
.ov2-pulse .ov2-section-head { margin-bottom: 10px; }
.ov2-mini-wrap { display: flex; flex-direction: column; gap: 8px; }
.ov2-mini-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.ov2-mini {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 10px;
  border-radius: 8px;
  border: 1px solid var(--ov2-border);
  background: var(--ov2-card);
  font-size: 12px;
}
.ov2-mini-text { display: flex; flex-direction: column; min-width: 0; }
.ov2-mini-main { font-weight: 600; color: var(--ov2-text); }
.ov2-mini-sub { font-size: 11px; color: var(--ov2-muted); margin-top: 2px; overflow-wrap: anywhere; }
.ov2-link {
  font: inherit;
  font-size: 12px;
  font-weight: 500;
  color: var(--ov2-accent-text);
  background: none;
  border: none;
  padding: 2px 0;
  cursor: pointer;
}
.ov2-link:hover { text-decoration: underline; text-underline-offset: 2px; }
.ov2-empty, .ov2-note { margin: 0; font-size: 12px; color: var(--ov2-muted); }
.ov2-note { margin-top: 8px; }
@media (max-width: 960px) {
  .ov2-kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 720px) {
  .ov2-pulse { grid-template-columns: 1fr; }
  .ov2-qrow { grid-template-columns: minmax(0, 1fr) auto; gap: 6px; }
  .ov2-qtrack { grid-column: 1 / -1; }
}
@media (max-width: 480px) {
  .ov2-kpis { grid-template-columns: 1fr; }
}

input.input, select.input, textarea.input, .console .input { border-color: var(--tv-fg-muted); }

/* ---------- High-contrast Dark Theme (Login + v4 Console) ---------- */
:root[data-theme="dark"] {
  --tv-bg: #111114;
  --tv-surface: #18181c;
  --tv-surface-elevated: #1e1f25;
  --tv-border: #2b2d35;
  --tv-border-strong: #383a44;
  --tv-fg: #f4f4f6;
  --tv-fg-muted: #9a9ca6;
  --tv-accent: #ff4d94;
  --tv-accent-hover: #ff6ea8;
  --tv-accent-fg: #141416;
  --tv-accent-mark: #ff4d94;
  --tv-accent-soft: #2a121d;
  --tv-accent-soft-fg: #ff8ab8;
  --tv-accent-soft-border: #7a0a37;
  --tv-ring: #ff4d94;
  --tv-success: #4ade80;
  --tv-warning: #fbbf24;
  --tv-danger: #f87171;
  --tv-info: #60a5fa;
  --tv-success-soft: #18181c;
  --tv-warning-soft: #18181c;
  --tv-danger-soft: #18181c;
  --tv-info-soft: #18181c;
  color-scheme: dark;
  /* Deck colour tokens, dark values (same names as src/management/shadcn/ds/tokens.css). */
  --ds-brand: var(--tv-accent);
  --ds-brand-strong: var(--tv-accent-hover);
  --ds-brand-soft: var(--tv-accent-soft);
  --ds-brand-line: var(--tv-accent-soft-border);
  --ds-brand-bright: var(--tv-accent-mark);

  /* Handoff brand mark: rails and dot. For the mark only. */
  --ds-mark-ink: #ffffff;
  --ds-mark-dot: #ff4d94;
  --ds-ink: var(--tv-fg);
  --ds-ink-muted: var(--tv-fg-muted);
  --ds-ink-subtle: var(--tv-fg-muted);
  --ds-ink-inverse: var(--tv-accent-fg);
  --ds-surface-stage: var(--tv-obsidian-925);
  --ds-surface: var(--tv-surface);
  --ds-surface-rail: var(--tv-bg);
  --ds-surface-sunken: var(--tv-bg);
  --ds-surface-track: var(--tv-surface-elevated);
  --ds-line: var(--tv-border);
  --ds-line-soft: var(--tv-surface-elevated);
  --ds-line-strong: var(--tv-border-strong);
  --ds-success: var(--tv-success);
  --ds-success-soft: var(--tv-success-soft);
  --ds-warning: var(--tv-warning);
  --ds-warning-soft: var(--tv-warning-soft);
  --ds-danger: var(--tv-danger);
  --ds-danger-soft: var(--tv-danger-soft);
  --ds-info: var(--tv-info);
  --ds-info-soft: var(--tv-info-soft);
  --bg-canvas: var(--tv-bg);
  --bg-glow: color-mix(in srgb, var(--tv-accent-mark) 8%, transparent);
  --bg-card: var(--tv-surface);
  --border-card: var(--tv-border);
  --shadow-card-sm: rgba(0, 0, 0, 0.35);
  --shadow-card-lg: rgba(0, 0, 0, 0.55);

  --bg-panel: var(--tv-surface-elevated);
  --border-panel: var(--tv-border);
  --border-panel-inner: var(--tv-border);
  --border-field: var(--tv-fg-muted);
  --shadow-panel: rgba(0, 0, 0, 0.28);

  --ink-primary: var(--tv-fg);
  --ink-input: var(--tv-fg);
  --ink-status: var(--tv-fg);
  --ink-muted: var(--tv-fg-muted);
  --ink-placeholder: var(--tv-fg-muted);
  --ink-subtle: var(--tv-fg-muted);

  --line-tick: var(--tv-accent-mark);
  --line-rule: var(--tv-border);
  --focus-ring: var(--tv-ring);

  --state-pass-bg: var(--tv-success-soft);
  --state-pass-text: var(--tv-success);
  --state-pass-border: var(--tv-success);

  --state-err-bg: var(--tv-danger-soft);
  --state-err-text: var(--tv-danger);
  --state-err-border: var(--tv-danger);
}

:root[data-theme="dark"] .route-pill,
:root[data-theme="dark"] .tabs,
:root[data-theme="dark"] .sso-box,
:root[data-theme="dark"] .bootstrap-banner {
  background-color: var(--tv-surface-elevated);
  border-color: var(--tv-border);
  color: var(--tv-fg);
}

:root[data-theme="dark"] .route-pill,
:root[data-theme="dark"] .bootstrap-banner {
  background-color: var(--tv-accent-soft);
  border-color: var(--tv-accent-soft-border);
  color: var(--tv-accent-soft-fg);
}

:root[data-theme="dark"] .tab-indicator {
  background-color: #28282b;
  border-color: #3e3e41;
}

:root[data-theme="dark"] .tab-btn {
  color: var(--tv-fg-muted);
}

:root[data-theme="dark"] .tab-btn[aria-selected="true"] {
  color: var(--tv-fg);
}

:root[data-theme="dark"] .input,
:root[data-theme="dark"] select.input,
:root[data-theme="dark"] textarea.input {
  background-color: var(--tv-bg);
  border-color: var(--tv-fg-muted);
  color: var(--tv-fg);
}

:root[data-theme="dark"] .input { border-color: var(--tv-fg-muted); }

:root[data-theme="dark"] .input:focus,
:root[data-theme="dark"] select.input:focus,
:root[data-theme="dark"] textarea.input:focus {
  border-color: var(--tv-accent);
}

:root[data-theme="dark"] .btn-primary {
  background-color: var(--tv-accent);
  border-color: var(--tv-accent);
  color: var(--tv-accent-fg);
}

:root[data-theme="dark"] .btn-primary:hover:not(:disabled) {
  background-color: var(--tv-accent-hover);
  border-color: var(--tv-accent);
}

:root[data-theme="dark"] .btn-secondary,
:root[data-theme="dark"] .inline-switch-btn,
:root[data-theme="dark"] .pill-btn {
  background-color: #202023;
  border-color: var(--tv-fg-muted);
  color: var(--tv-fg);
}

:root[data-theme="dark"] .btn-secondary:hover:not(:disabled),
:root[data-theme="dark"] .inline-switch-btn:hover:not(:disabled),
:root[data-theme="dark"] .pill-btn:hover:not(:disabled) {
  background-color: #2b2b2e;
  border-color: var(--tv-fg-muted);
  color: #ffffff;
}

:root[data-theme="dark"] .pill-btn.is-active {
  background-color: #3a2a5e;
  border-color: var(--tv-accent);
  color: #ece3fd;
}

:root[data-theme="dark"] .inline-switch-btn.is-danger {
  background-color: #2c1417;
  border-color: #7f1d1d;
  color: #fca5a5;
}

:root[data-theme="dark"] .inline-switch-btn.is-danger:hover:not(:disabled) {
  background-color: #3f181d;
  border-color: #ef4444;
  color: #fecaca;
}

:root[data-theme="dark"] .badge-secure {
  background-color: var(--tv-accent-soft);
  border-color: var(--tv-accent-soft-border);
  color: var(--tv-accent-soft-fg);
}

:root[data-theme="dark"] .badge-muted {
  background-color: var(--tv-surface-elevated);
  border-color: #3a3a3d;
  color: var(--tv-fg-muted);
}

:root[data-theme="dark"] .badge-dashed {
  background-color: #1c1c1f;
  border-color: var(--tv-fg-muted);
  color: var(--tv-fg-muted);
}

:root[data-theme="dark"] .badge-pass {
  background-color: #102a1d;
  border-color: #1f6f43;
  color: #86efac;
}

:root[data-theme="dark"] .badge-error {
  background-color: #2e1518;
  border-color: #991b1b;
  color: #fca5a5;
}

:root[data-theme="dark"] .badge-warn {
  background-color: #2e2108;
  border-color: #92400e;
  color: #fde68a;
}

:root[data-theme="dark"] .badge-vio {
  background-color: var(--tv-accent-soft);
  color: var(--tv-accent-soft-fg);
  box-shadow: inset 0 0 0 1px var(--tv-accent);
  border-color: var(--tv-accent-soft-border);
}

:root[data-theme="dark"] .status-bar {
  background-color: var(--tv-bg);
  border-top-color: #1f1f23;
  color: var(--tv-fg-muted);
}

:root[data-theme="dark"] .console {
  --v4-ink: var(--tv-fg);
  --v4-mut: var(--tv-fg-muted);
  --v4-line: var(--tv-border);
  --v4-line-soft: var(--tv-surface-elevated);
  --v4-soft: var(--tv-surface-elevated);
  --v4-acc: var(--tv-accent);
  --v4-accbg: var(--tv-accent-soft);
  --v4-ok: var(--tv-success);
  --v4-okbg: var(--tv-success-soft);
  --v4-warn: var(--tv-warning);
  --v4-warnbg: var(--tv-warning-soft);
  --v4-bad: var(--tv-danger);
  --v4-badbg: var(--tv-danger-soft);
  --v4-vio: var(--tv-info);
  --v4-viobg: var(--tv-info-soft);
  background-color: var(--tv-bg);
  color: var(--v4-ink);
}

:root[data-theme="dark"] .console-main {
  background-color: var(--tv-bg);
}

:root[data-theme="dark"] .console-rail {
  background-color: var(--tv-bg);
  border-color: var(--v4-line);
}

:root[data-theme="dark"] .console-nav-btn {
  color: var(--tv-fg-muted);
}

:root[data-theme="dark"] .console-nav-btn svg {
  color: var(--tv-fg-muted);
}

:root[data-theme="dark"] .console-nav-btn:hover {
  background-color: #212124;
  color: var(--tv-fg);
}

:root[data-theme="dark"] .console-nav-btn[aria-current="page"] {
  background-color: var(--tv-accent-soft);
  color: var(--tv-accent-soft-fg);
  box-shadow: inset 0 0 0 1px var(--tv-accent);
}

:root[data-theme="dark"] .console-nav-btn[aria-current="page"] svg {
  color: var(--tv-accent);
}

:root[data-theme="dark"] .console-topbar {
  background-color: rgba(13, 13, 16, 0.94);
  border-bottom-color: var(--v4-line);
}

:root[data-theme="dark"] .v4-env,
:root[data-theme="dark"] .dash-card,
:root[data-theme="dark"] .dash-kpis,
:root[data-theme="dark"] .dash-quota-tile,
:root[data-theme="dark"] .dash-bar-frame,
:root[data-theme="dark"] .dash-legend-item,
:root[data-theme="dark"] .v4-picker,
:root[data-theme="dark"] .v4-pkl-row,
:root[data-theme="dark"] .v4-cmp,
:root[data-theme="dark"] .v4-cmp-item,
:root[data-theme="dark"] .v4-how-step,
:root[data-theme="dark"] .v4-tpl-card,
:root[data-theme="dark"] .v4-tr1,
:root[data-theme="dark"] .v4-pubbar,
:root[data-theme="dark"] .iam-stmt-card,
:root[data-theme="dark"] .iam-chip,
:root[data-theme="dark"] .dash-stage-card {
  background-color: var(--tv-surface);
  border-color: var(--v4-line);
  color: var(--v4-ink);
}

:root[data-theme="dark"] .dash-pipe {
  background-color: var(--tv-bg);
  border-color: var(--v4-line);
}

:root[data-theme="dark"] .dash-stage-lane {
  background-color: #17171b;
  border-color: var(--v4-line);
}

:root[data-theme="dark"] .dash-seg {
  background-color: var(--tv-bg);
  border: 1px solid var(--v4-line);
}

:root[data-theme="dark"] .dash-seg button {
  color: var(--tv-fg-muted);
}

:root[data-theme="dark"] .dash-seg button[aria-pressed="true"] {
  background-color: #1f1f23;
  color: var(--tv-fg);
}

:root[data-theme="dark"] .v4-trh,
:root[data-theme="dark"] .v4-action-drawer,
:root[data-theme="dark"] .v4-blk,
:root[data-theme="dark"] .dash-table thead th,
:root[data-theme="dark"] .dash-state,
:root[data-theme="dark"] .dash-notice.is-info,
:root[data-theme="dark"] .dash-confirm {
  background-color: #17171b;
  border-color: var(--v4-line);
  color: var(--v4-ink);
}

:root[data-theme="dark"] .dash-notice.is-pass {
  background-color: #102a1d;
  border-color: #1f6f43;
  color: #bbf7d0;
}

:root[data-theme="dark"] .dash-notice.is-error,
:root[data-theme="dark"] .dash-state.is-error,
:root[data-theme="dark"] .dash-confirm.is-danger {
  background-color: #2e1518;
  border-color: #991b1b;
  color: #fecaca;
}

:root[data-theme="dark"] .dash-table tbody tr:hover {
  background-color: #1f1f22;
}

:root[data-theme="dark"] .dash-table td,
:root[data-theme="dark"] .dash-table th {
  border-color: var(--v4-line-soft);
  color: var(--v4-ink);
}

:root[data-theme="dark"] .dash-card-tag,
:root[data-theme="dark"] .dash-muted,
:root[data-theme="dark"] .dash-kpi-label,
:root[data-theme="dark"] .dash-kpi-line,
:root[data-theme="dark"] .dash-kpi-foot,
:root[data-theme="dark"] .field-hint {
  color: var(--tv-fg-muted);
}

:root[data-theme="dark"] .link-btn {
  color: var(--tv-accent);
}

:root[data-theme="dark"] .iam-json-editor,
:root[data-theme="dark"] .dash-pre,
:root[data-theme="dark"] .dash-code {
  background-color: #0b0b0d;
  border-color: var(--tv-border);
  color: var(--tv-fg);
}

:root[data-theme="dark"] .dash-kpi,
:root[data-theme="dark"] .dash-table-wrap {
  background-color: var(--ds-surface);
  color: var(--ds-ink);
}

:root[data-theme="dark"] .dash-kpis {
  background-color: var(--ds-surface);
  border-color: var(--ds-line);
}

:root[data-theme="dark"] .iam-chip-rm:hover {
  background-color: var(--ds-surface-track);
  color: var(--ds-ink);
}

:root[data-theme="dark"] .v4-seg {
  background-color: var(--tv-bg);
  border-color: var(--v4-line);
}

:root[data-theme="dark"] .v4-seg-btn {
  color: var(--tv-fg-muted);
}

:root[data-theme="dark"] .v4-seg-btn[aria-pressed="true"] {
  background-color: #1f1f23;
  color: var(--tv-fg);
}

:root[data-theme="dark"] .v4-seg-btn.is-allow[aria-pressed="true"] {
  background-color: #102a1d;
  color: #86efac;
}

:root[data-theme="dark"] .v4-seg-btn.is-deny[aria-pressed="true"] {
  background-color: #311417;
  color: #fca5a5;
}

:root[data-theme="dark"] .v4-action-chip {
  background-color: var(--tv-surface);
  border-color: var(--tv-fg-muted);
  color: var(--tv-fg-muted);
}

:root[data-theme="dark"] .v4-action-chip.is-selected {
  background-color: var(--tv-accent-soft);
  border-color: var(--tv-accent);
  color: #ece3fd;
}

:root[data-theme="dark"] .iam-subtabs {
  border-bottom-color: var(--v4-line);
}

:root[data-theme="dark"] .iam-subtab {
  color: var(--tv-fg-muted);
}

:root[data-theme="dark"] .iam-subtab[aria-selected="true"] {
  color: var(--tv-fg);
  border-bottom-color: var(--tv-accent);
}

:root[data-theme="dark"] .iam-verdict.is-allow {
  background-color: #102a1d;
  border-color: #1f6f43;
  color: #86efac;
}

:root[data-theme="dark"] .iam-verdict.is-deny {
  background-color: #311417;
  border-color: #991b1b;
  color: #fca5a5;
}

:root[data-theme="dark"] .iam-verdict.is-implicit {
  background-color: var(--tv-surface-elevated);
  border-color: var(--tv-fg-muted);
  color: var(--tv-fg-muted);
}

:root[data-theme="dark"] .v4-evs li {
  background-color: var(--tv-surface);
  border-color: var(--v4-line);
  color: var(--tv-fg-muted);
}

:root[data-theme="dark"] .v4-evs li.is-stop-ok {
  background-color: #102a1d;
  border-color: #1f6f43;
  color: #86efac;
}

:root[data-theme="dark"] .v4-evs li.is-stop-bad {
  background-color: #311417;
  border-color: #991b1b;
  color: #fca5a5;
}

:root[data-theme="dark"] .dash-secret {
  background-color: #0b0b0d;
  border-color: var(--tv-fg-muted);
  color: var(--tv-fg);
}

:root[data-theme="dark"] .ov-stacked-track,
:root[data-theme="dark"] .quota-track,
:root[data-theme="dark"] .ov-leg-item,
:root[data-theme="dark"] .prov-onboard-box {
  background-color: #1b1b20;
  border-color: var(--tv-border);
}

:root[data-theme="dark"] .ov-tier-pill {
  background-color: var(--tv-surface);
  border-color: var(--tv-border);
  color: var(--tv-fg-muted);
}

:root[data-theme="dark"] .ov-tier-pill.is-free {
  background-color: var(--tv-accent-soft);
  color: var(--tv-accent-hover);
  border-color: transparent;
}

:root[data-theme="dark"] .quota-bar-row {
  border-bottom-color: rgba(255, 255, 255, 0.06);
}

:root[data-theme="dark"] .quota-status.is-ok,
:root[data-theme="dark"] .quota-num.is-ok {
  color: #6ee7b7;
}

:root[data-theme="dark"] .quota-status.is-warn,
:root[data-theme="dark"] .quota-num.is-warn {
  color: #fcd34d;
}

:root[data-theme="dark"] .quota-status.is-out,
:root[data-theme="dark"] .quota-num.is-out {
  color: #fda4af;
}

:root[data-theme="dark"] .prov-catalog-card {
  background-color: var(--tv-surface);
  border-color: var(--tv-border);
}

:root[data-theme="dark"] .prov-catalog-card.is-selected {
  border-color: var(--ds-brand);
}

:root[data-theme="dark"] .prov-settings-row > td {
  background-color: #101014;
}

:root[data-theme="dark"] .prov-settings-section,
:root[data-theme="dark"] .prov-delete-bar,
:root[data-theme="dark"] .prov-modal {
  background-color: var(--tv-surface);
  border-color: var(--v4-line);
  color: var(--v4-ink);
}

:root[data-theme="dark"] .prov-delete-bar.is-confirming {
  background-color: #2e1518;
  border-color: #991b1b;
  color: #fecaca;
}

:root[data-theme="dark"] .prov-readonly-box {
  background-color: var(--tv-bg);
  border-color: var(--v4-line);
  color: var(--tv-fg-muted);
}

:root[data-theme="dark"] .prov-switch {
  background-color: var(--tv-border);
  border-color: var(--tv-fg-muted);
}

:root[data-theme="dark"] .prov-switch[aria-checked="true"] {
  background-color: var(--ds-brand);
  border-color: var(--ds-brand);
}

:root[data-theme="dark"] .prov-switch-thumb {
  background-color: var(--tv-bg);
}

:root[data-theme="dark"] .dash-checkbox-row {
  color: var(--tv-fg);
}

:root[data-theme="dark"] .prov-modal-backdrop {
  background-color: rgba(0, 0, 0, 0.72);
}

:root[data-theme="dark"] .ov2 {
  --ov2-canvas: var(--tv-bg);
  --ov2-card: var(--tv-surface);
  --ov2-sunken: var(--tv-surface-elevated);
  --ov2-border: var(--tv-border);
  --ov2-border-strong: var(--tv-border-strong);
  --ov2-text: var(--tv-fg);
  --ov2-muted: var(--tv-fg-muted);
  --ov2-accent: var(--tv-accent);
  --ov2-accent-hover: var(--tv-accent-hover);
  --ov2-accent-soft: var(--tv-accent-soft);
  --ov2-accent-text: var(--tv-accent-soft-fg);
  --ov2-ok-bg: var(--tv-success-soft);
  --ov2-ok-text: var(--tv-success);
  --ov2-warn-bg: var(--tv-warning-soft);
  --ov2-warn-text: var(--tv-warning);
  --ov2-danger-bg: var(--tv-danger-soft);
  --ov2-danger-text: var(--tv-danger);
  --ov2-track: var(--tv-border);
  --ov2-c1: var(--tv-accent);
  --ov2-c2: #3b82f6;
  --ov2-c3: #14b8a6;
  --ov2-c4: #f59e0b;
  --ov2-c5: var(--tv-fg-muted);
}

:root[data-theme="dark"] .ov2-seg-btn.is-active {
  box-shadow: 0 1px 2px rgba(0, 0, 0, 0.4);
}

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after {
    animation-duration: 0.01ms !important;
    animation-delay: 0ms !important;
    transition-duration: 0.01ms !important;
  }
  :focus-visible {
    transition: outline-color 120ms ease !important;
  }
}
`;

/** The chat fills whatever the page title leaves of the window, and scrolls inside itself. */
const playgroundFrame = `
.console-main:has(> .console-content[data-view="playground"]) {
  display: flex;
  flex-direction: column;
  height: 100vh;
  height: 100dvh;
}
.console-content[data-view="playground"] {
  --pg-height: 100%;
  display: block;
  flex: 1;
  max-width: none;
  min-height: 0;
  margin: 0;
  padding: 0;
}
`;

const DARK_SECTION_MARKER = '/* ---------- High-contrast Dark Theme';

/**
 * /management.js is deferred, so data-theme is unset on first paint. Until it is set,
 * apply the dark rules when the system prefers dark, so a dark-theme user never sees a
 * white login card. An explicit data-theme (light or dark) then takes over.
 */
function systemDarkFallback(css: string): string {
  const start = css.indexOf(DARK_SECTION_MARKER);
  if (start < 0) throw new Error('built-in stylesheet is missing its dark theme section');
  const dark = css.slice(start).replaceAll(':root[data-theme="dark"]', ':root:not([data-theme])');
  return `\n@media (prefers-color-scheme: dark) {\n${dark}}\n`;
}

/** Built-in /management stylesheet, served as /management.css. */
export const managementStylesheet =
  baseStylesheet +
  playgroundStylesheet +
  playgroundFrame +
  systemDarkFallback(baseStylesheet) +
  modelRouterPanelStylesheet +
  paletteStylesheet +
  `
.appearance-controls { display:grid; grid-template-columns:1fr 1fr; gap:8px 12px; margin:16px 0; }
.appearance-controls label { color:var(--tv-fg-muted); font-size:12px; }
.appearance-controls label:nth-of-type(2) { grid-column:2; grid-row:1; }
.appearance-controls select { min-width:0; min-height:44px; padding:8px; color:var(--tv-fg); background:var(--tv-surface); border:1px solid var(--tv-fg-muted); border-radius:6px; }
.appearance-controls :focus-visible { outline:2px solid var(--tv-accent); outline-offset:3px; }
.canvas-glows { display:none; }
.card, .dash-card { box-shadow:none; animation:none; }
.settings-option-card { min-height:44px; }
:root[data-palette] .dash-notice.is-info { color:var(--tv-info); background:var(--tv-info-soft); border-color:var(--tv-info); }
`;
