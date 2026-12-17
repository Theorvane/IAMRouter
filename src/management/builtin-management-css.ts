/** Verbatim canonical Juice design stylesheet for built-in /management. */
export const managementStylesheet = `
:root {
  /* Palette */
  --bg-canvas: #f0f0f3;
  --bg-glow: rgba(228, 228, 232, 0.6);
  --bg-card: #ffffff;
  --border-card: #d9d9de;
  --shadow-card-sm: rgba(119, 125, 136, 0.05);
  --shadow-card-lg: rgba(119, 125, 136, 0.06);

  --bg-panel: #fafafd;
  --border-panel: #d1d1d7;
  --border-panel-inner: #ececf0;
  --border-field: #dddddd;
  --shadow-panel: rgba(119, 125, 136, 0.03);

  --ink-primary: #080808;
  --ink-input: #000000;
  --ink-status: #111111;
  --ink-muted: #777777;
  --ink-placeholder: #888888;
  --ink-subtle: #999999;

  --line-emblem: #555555;
  --line-tick: #444444;
  --line-rule: #333333;
  --focus-ring: #222222;

  --state-pass-bg: #e8f7ee;
  --state-pass-text: #173d2c;
  --state-pass-border: #3b8251;

  --state-err-bg: #faf8f8;
  --state-err-text: #8b3a3a;
  --state-err-border: #b44444;

  /* Typography (strict CSP: system fonts only) */
  --font-sans: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
  --font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace;

  /* Radii */
  --radius-card: 12px;
  --radius-panel: 8px;
  --radius-input: 6px;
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
  border-radius: 50%;
  background-color: var(--ink-primary);
  border: 1px solid var(--line-emblem);
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex-shrink: 0;
}

.emblem svg {
  width: 24px;
  height: 24px;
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
  border-color: var(--ink-primary);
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
:focus-visible {
  outline: 2px solid var(--focus-ring);
  outline-offset: 2px;
  transition: outline-color 120ms ease;
}

/* Bottom Status Line */
.status-bar {
  position: sticky;
  bottom: 0;
  z-index: 2;
  width: 100%;
  padding: 12px 16px 20px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  font-family: var(--font-mono);
  font-size: 9px;
  line-height: 12px;
  text-transform: uppercase;
  letter-spacing: 0.4px;
  color: var(--ink-status);
  background: linear-gradient(to top, var(--bg-canvas) 65%, transparent);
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

/* ---------- Unified admin dashboard (post-login) ---------- */
.console {
  position: relative;
  z-index: 1;
  width: 100%;
  flex: 1 0 auto;
  padding: 24px 24px 72px;
}

.console > .status-area {
  max-width: 1280px;
  margin: 0 auto 12px;
}

.console-shell {
  display: grid;
  grid-template-columns: 224px minmax(0, 1fr);
  gap: 20px;
  max-width: 1280px;
  margin: 0 auto;
  align-items: start;
}

.console-rail {
  position: sticky;
  top: 24px;
  display: flex;
  flex-direction: column;
  gap: 18px;
  background-color: var(--bg-card);
  border: 1px solid var(--border-card);
  border-radius: var(--radius-card);
  padding: 18px 12px;
  box-shadow: 0 2px 6px var(--shadow-card-sm), 0 12px 32px var(--shadow-card-lg);
}

.console-brand {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 0 6px;
}

.console-nav {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.console-nav-btn {
  appearance: none;
  border: 1px solid transparent;
  background: transparent;
  border-radius: var(--radius-pill);
  padding: 8px 12px;
  text-align: left;
  font-family: var(--font-sans);
  font-size: 12px;
  line-height: 16px;
  color: var(--ink-primary);
  cursor: pointer;
  transition: border-color 120ms ease, background-color 120ms ease;
}

.console-nav-btn:hover {
  border-color: var(--border-panel);
}

.console-nav-btn[aria-current="page"] {
  background-color: var(--ink-primary);
  border-color: var(--ink-primary);
  color: #ffffff;
  font-weight: 700;
}

.console-rail-foot {
  margin: 0;
  padding: 0 6px;
  font-size: 9px;
  line-height: 12px;
  letter-spacing: 0.4px;
  color: var(--ink-subtle);
}

.console-main {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}

.console-topbar {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 16px;
  flex-wrap: wrap;
  background-color: var(--bg-card);
  border: 1px solid var(--border-card);
  border-radius: var(--radius-card);
  padding: 18px 20px;
  box-shadow: 0 2px 6px var(--shadow-card-sm), 0 12px 32px var(--shadow-card-lg);
}

.console-title-row {
  display: flex;
  align-items: center;
  gap: 10px;
  flex-wrap: wrap;
}

.console-title {
  margin: 0;
  font-size: 18px;
  line-height: 24px;
  font-weight: 700;
  letter-spacing: -0.2px;
}

.console-subtitle {
  margin: 6px 0 0;
  font-size: 13px;
  line-height: 19px;
  color: var(--ink-muted);
}

.console-identity {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.console-principal {
  font-size: 12px;
  color: var(--ink-primary);
}

.btn-secondary.btn-compact,
.btn-primary.btn-compact {
  margin-top: 0;
  width: auto;
  height: 32px;
  padding: 0 14px;
}

.console-content {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
}

.mono {
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 16px;
  overflow-wrap: anywhere;
}

.dash-muted {
  margin: 0;
  font-size: 12px;
  line-height: 17px;
  color: var(--ink-muted);
}

.dash-card {
  background-color: var(--bg-card);
  border: 1px solid var(--border-card);
  border-radius: var(--radius-card);
  padding: 18px 20px 20px;
  box-shadow: 0 2px 6px var(--shadow-card-sm), 0 12px 32px var(--shadow-card-lg);
  min-width: 0;
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.dash-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.dash-card-title {
  margin: 0;
  font-size: 14px;
  line-height: 20px;
  font-weight: 700;
}

.dash-card-tag {
  font-family: var(--font-mono);
  font-size: 9px;
  line-height: 12px;
  letter-spacing: 0.4px;
  text-transform: uppercase;
  color: var(--ink-subtle);
  white-space: nowrap;
}

.dash-subhead {
  margin: 4px 0 0;
  font-size: 12px;
  line-height: 16px;
  font-weight: 700;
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

.badge-dashed {
  background-color: var(--bg-card);
  color: var(--ink-muted);
  border: 1px dashed var(--border-panel);
}

.dash-kpis {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 12px;
}

.dash-kpi {
  background-color: var(--bg-card);
  border: 1px solid var(--border-card);
  border-radius: var(--radius-panel);
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.dash-card .dash-kpi {
  background-color: var(--bg-panel);
  border-color: var(--border-panel-inner);
}

.dash-kpi-head {
  display: flex;
  justify-content: space-between;
  gap: 6px;
}

.dash-kpi-label {
  font-size: 11px;
  line-height: 14px;
  color: var(--ink-muted);
}

.dash-kpi-value {
  margin: 4px 0 2px;
  font-size: 18px;
  line-height: 24px;
  font-weight: 700;
  color: var(--ink-primary);
}

.dash-kpi-line {
  margin: 0;
  font-size: 12px;
  line-height: 17px;
  color: var(--ink-primary);
  overflow-wrap: anywhere;
}

.dash-kpi-foot {
  margin: 0;
  font-family: var(--font-mono);
  font-size: 9px;
  line-height: 13px;
  letter-spacing: 0.3px;
  text-transform: uppercase;
  color: var(--ink-subtle);
}

.dash-track-empty {
  height: 8px;
  margin: 6px 0 4px;
  border: 1px dashed var(--border-panel);
  border-radius: var(--radius-pill);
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
  color: var(--ink-muted);
}

.dash-bar {
  display: block;
  width: 100%;
  height: 12px;
}

.seg-empty { fill: var(--border-panel-inner); }
.seg-1, .swatch-1 { fill: #257de0; background-color: #257de0; }
.seg-2, .swatch-2 { fill: #f47230; background-color: #f47230; }
.seg-3, .swatch-3 { fill: #00b894; background-color: #00b894; }
.seg-4, .swatch-4 { fill: #f2a600; background-color: #f2a600; }
.seg-5, .swatch-5 { fill: #ee7fac; background-color: #ee7fac; }
.seg-6, .swatch-6 { fill: #008a17; background-color: #008a17; }
.seg-7, .swatch-7 { fill: #6a4ce2; background-color: #6a4ce2; }
.seg-8, .swatch-8 { fill: #ec4647; background-color: #ec4647; }
.seg-other, .swatch-other { fill: #9a9aa2; background-color: #9a9aa2; }
.seg:hover { opacity: 0.85; }

.dash-legend {
  list-style: none;
  margin: 0;
  padding: 0;
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(300px, 1fr));
  gap: 6px 24px;
}

.dash-legend-item {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  font-size: 12px;
  line-height: 16px;
}

.swatch {
  width: 10px;
  height: 10px;
  border-radius: 3px;
  flex-shrink: 0;
}

.dash-legend-label {
  color: var(--ink-primary);
}

.dash-legend-value {
  margin-left: auto;
  color: var(--ink-muted);
  white-space: nowrap;
}

.dash-grid-2 {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 16px;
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
  gap: 12px;
  padding: 8px 0;
  border-bottom: 1px solid var(--border-panel-inner);
}

.dash-mini-row:last-child {
  border-bottom: none;
}

.dash-state,
.dash-notice {
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 12px;
  border: 1px dashed var(--border-panel);
  border-radius: var(--radius-panel);
  background-color: var(--bg-panel);
}

.dash-state.is-error,
.dash-notice.is-error {
  border-style: solid;
  border-color: var(--state-err-border);
  background-color: var(--state-err-bg);
}

.dash-notice.is-pass {
  border-style: solid;
  border-color: var(--state-pass-border);
  background-color: var(--state-pass-bg);
}

.dash-notice.is-info {
  border-style: solid;
  border-color: var(--border-panel-inner);
}

.dash-state-text {
  font-size: 12px;
  line-height: 17px;
  color: var(--ink-primary);
}

.dash-table-wrap {
  width: 100%;
  overflow-x: auto;
  border: 1px solid var(--border-panel-inner);
  border-radius: var(--radius-panel);
}

.dash-table {
  width: 100%;
  border-collapse: collapse;
  font-size: 12px;
  line-height: 16px;
}

.dash-table th {
  text-align: left;
  font-family: var(--font-mono);
  font-size: 9px;
  font-weight: 400;
  letter-spacing: 0.4px;
  text-transform: uppercase;
  color: var(--ink-subtle);
  background-color: var(--bg-panel);
  padding: 8px 10px;
  border-bottom: 1px solid var(--border-panel-inner);
  white-space: nowrap;
}

.dash-table td {
  padding: 8px 10px;
  border-bottom: 1px solid var(--border-panel-inner);
  vertical-align: top;
}

.dash-table td .mono {
  white-space: nowrap;
  overflow-wrap: normal;
}

.dash-form > button {
  align-self: flex-start;
  width: auto;
  padding: 0 16px;
}

.dash-form > .inline-switch-btn {
  padding: 6px 14px;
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
  border-bottom: 1px solid var(--border-panel-inner);
}

.dash-dl-row:last-child {
  border-bottom: none;
}

.dash-dl dt {
  font-size: 12px;
  line-height: 16px;
  color: var(--ink-muted);
}

.dash-dl dd {
  margin: 0;
  font-size: 12px;
  line-height: 16px;
  min-width: 0;
}

.dash-pre {
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.dash-filter-row {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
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
  color: var(--ink-primary);
  text-decoration: underline;
  text-underline-offset: 2px;
  cursor: pointer;
  text-align: left;
}

.pill-btn {
  appearance: none;
  border: 1px solid var(--border-panel);
  background: var(--bg-card);
  border-radius: var(--radius-pill);
  padding: 4px 10px;
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 14px;
  color: var(--ink-primary);
  cursor: pointer;
}

.pill-btn.is-active {
  background-color: var(--ink-primary);
  border-color: var(--ink-primary);
  color: #ffffff;
}

.dash-provider-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(240px, 1fr));
  gap: 12px;
}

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
  font-size: 11px;
  line-height: 16px;
  resize: vertical;
}

.dash-confirm {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.dash-confirm.is-danger {
  border-color: var(--state-err-border);
  background-color: var(--state-err-bg);
}

.dash-confirm-text {
  margin: 0;
  font-size: 12px;
  line-height: 17px;
}

.dash-secret {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px;
  border: 1px solid var(--state-pass-border);
  border-radius: var(--radius-panel);
  background-color: var(--state-pass-bg);
}

.dash-secret-label {
  margin: 0;
  font-size: 12px;
  line-height: 17px;
  color: var(--state-pass-text);
}

.dash-secret-value,
.dash-code {
  font-family: var(--font-mono);
  font-size: 11px;
  line-height: 16px;
  overflow-wrap: anywhere;
  word-break: break-all;
}

.dash-tabs {
  margin-top: 0;
  max-width: 260px;
}

@media (max-width: 1100px) {
  .dash-kpis {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .dash-grid-2 {
    grid-template-columns: minmax(0, 1fr);
  }
}

@media (max-width: 820px) {
  .console {
    padding: 16px 12px 72px;
  }

  .console-shell {
    grid-template-columns: minmax(0, 1fr);
  }

  .console-rail {
    position: static;
  }

  .console-nav {
    flex-direction: row;
    flex-wrap: wrap;
  }

  .dash-kpis {
    grid-template-columns: minmax(0, 1fr);
  }

  .dash-dl-row {
    grid-template-columns: minmax(0, 1fr);
    gap: 2px;
  }
}

/* Responsive */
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
}

/* Overview Quota Progress & IAM Console Styles (zero inline styles, strict CSP) */
.dash-progress {
  appearance: none;
  -webkit-appearance: none;
  width: 100%;
  height: 8px;
  border: 1px solid var(--border-field);
  border-radius: 999px;
  background: var(--bg-panel);
  overflow: hidden;
  display: block;
}
.dash-progress::-webkit-progress-bar {
  background: var(--bg-panel);
  border-radius: 999px;
}
.dash-progress::-webkit-progress-value {
  background: #0f172a;
  border-radius: 999px;
}
.dash-progress.is-warn::-webkit-progress-value {
  background: #b45309;
}
.dash-progress.is-danger::-webkit-progress-value {
  background: #b91c1c;
}
.dash-progress::-moz-progress-bar {
  background: #0f172a;
  border-radius: 999px;
}
.dash-quota-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));
  gap: 12px;
}
.dash-quota-tile {
  background: var(--bg-card);
  border: 1px solid var(--border-field);
  border-radius: var(--radius-panel);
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
  font-size: 12px;
  font-weight: 600;
}
.iam-subtabs {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  border-bottom: 1px solid var(--border-panel);
  padding-bottom: 10px;
  margin-bottom: 12px;
}
.iam-subtab {
  border: 1px solid var(--border-field);
  background: var(--bg-panel);
  color: var(--ink-secondary);
  border-radius: var(--radius-input);
  padding: 6px 12px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.iam-subtab[aria-selected="true"] {
  background: #0f172a;
  color: #ffffff;
  border-color: #0f172a;
}
.iam-stmt-card {
  border: 1px solid var(--border-field);
  border-radius: var(--radius-panel);
  padding: 12px;
  background: var(--bg-card);
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin-bottom: 10px;
}
.iam-stmt-card.is-deny {
  border-left: 3px solid #b91c1c;
}
.iam-stmt-card.is-allow {
  border-left: 3px solid #15803d;
}
.iam-json-editor {
  width: 100%;
  min-height: 240px;
  font-family: var(--font-mono);
  font-size: 12px;
  line-height: 1.5;
  padding: 10px 12px;
  border: 1px solid var(--border-field);
  border-radius: var(--radius-input);
  background: #0f172a;
  color: #e2e8f0;
  resize: vertical;
}
.iam-verdict {
  border-radius: var(--radius-panel);
  padding: 12px 14px;
  border: 1px solid var(--border-field);
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin-bottom: 12px;
}
.iam-verdict.is-allow {
  background: #ecfdf5;
  border-color: #86efac;
  color: #14532d;
}
.iam-verdict.is-deny {
  background: #fef2f2;
  border-color: #fca5a5;
  color: #7f1d1d;
}
.iam-verdict.is-implicit {
  background: #f4f4f5;
  border-color: #d4d4d8;
  color: #27272a;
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
  padding: 2px 8px;
  border-radius: 999px;
  font-size: 11px;
  font-family: var(--font-mono);
  background: var(--bg-panel);
  border: 1px solid var(--border-field);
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
