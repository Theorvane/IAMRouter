/**
 * Playground layout shared by the built-in stylesheet and the workspace build.
 * Colours come only from the design tokens both stylesheets define.
 */
export const playgroundStylesheet = `
/* ---------- Playground chat ---------- */
.pg {
  container: pg / inline-size;
  height: var(--pg-height, 100vh);
  height: var(--pg-height, 100dvh);
  min-height: 460px;
  min-width: 0;
  color: var(--ds-ink);
  background-color: var(--ds-surface);
  font-size: 14px;
  line-height: 1.55;
}
.pg * { box-sizing: border-box; }
.pg [hidden] { display: none; }
.pg p, .pg h2, .pg h3, .pg ul, .pg ol { margin: 0; }
.pg-frame {
  position: relative;
  display: flex;
  height: 100%;
  min-width: 0;
}
.pg-main { display: flex; flex: 1; flex-direction: column; min-width: 0; }
.pg-side, .pg-settings {
  flex: none;
  width: 240px;
  min-height: 0;
  background-color: var(--ds-surface-rail);
}
.pg-side { border-right: 1px solid var(--ds-line); }
.pg-settings { width: 288px; border-left: 1px solid var(--ds-line); }
.pg-pane { display: flex; flex-direction: column; gap: 14px; height: 100%; padding: 12px; overflow-y: auto; }
.pg-pane-head { display: flex; align-items: center; justify-content: space-between; min-height: 32px; }
.pg-pane-title, .pg-title { font-size: 14px; font-weight: 600; letter-spacing: 0; }
.pg-pane-note { margin-top: auto; padding-top: 8px; }
.pg-strip { display: none; flex-direction: column; align-items: center; gap: 6px; padding: 12px 4px; }
.pg-strip[data-customized] .pg-btn::after {
  content: "";
  position: absolute;
  top: 5px;
  right: 5px;
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background-color: var(--ds-brand);
}
.pg[data-conversations="closed"] .pg-side, .pg[data-settings="closed"] .pg-settings { width: 44px; }
.pg[data-conversations="closed"] .pg-side .pg-strip,
.pg[data-settings="closed"] .pg-settings .pg-strip { display: flex; }
.pg[data-conversations="closed"] .pg-side .pg-pane,
.pg[data-settings="closed"] .pg-settings .pg-pane { display: none; }
.pg-bar, .pg-backdrop, .pg .pg-btn-compact { display: none; }

.pg-muted { color: var(--ds-ink-muted); font-size: 12px; line-height: 1.5; }
.pg-code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; overflow-wrap: anywhere; }
.pg-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.pg-icon {
  flex: none;
  width: 16px;
  height: 16px;
  fill: none;
  stroke: currentColor;
  stroke-width: 1.8;
  stroke-linecap: round;
  stroke-linejoin: round;
}

.pg-btn {
  position: relative;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  min-height: 32px;
  padding: 0 10px;
  border: 1px solid transparent;
  border-radius: 6px;
  color: var(--ds-ink);
  background-color: transparent;
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  cursor: pointer;
}
.pg-btn:hover { background-color: var(--ds-surface-track); }
.pg-btn:focus-visible, .pg-field:focus-visible, .pg-range:focus-visible, .pg summary:focus-visible,
.pg a:focus-visible, .pg-thread:focus-visible, .pg pre:focus-visible, .pg-table:focus-visible {
  outline: 2px solid var(--tv-ring);
  outline-offset: 1px;
}
.pg-thread:focus-visible { outline-offset: -2px; }
.pg-btn-icon { width: 32px; padding: 0; color: var(--ds-ink-muted); }
.pg-btn-outline, .pg-btn-select { border-color: var(--tv-fg-muted); background-color: var(--ds-surface); }
.pg-btn-primary, .pg-btn-primary:hover { color: var(--ds-ink-inverse); background-color: var(--ds-brand); }
.pg-btn-primary:hover { background-color: var(--ds-brand-strong); }
.pg-btn-danger, .pg-btn-danger:hover { color: var(--ds-danger); background-color: var(--ds-danger-soft); }
.pg-btn-ghost { min-height: 28px; padding: 0 8px; color: var(--ds-ink-muted); font-size: 12px; }
.pg-btn-ghost[aria-expanded="true"] .pg-icon { transform: rotate(180deg); }
.pg-btn-link { min-height: 0; padding: 0; border: 0; color: var(--ds-ink-muted); font-size: 12px; text-align: left; }
.pg-btn-link:hover { color: var(--ds-ink); background-color: transparent; text-decoration: underline; }
.pg-btn-select { flex-direction: row-reverse; justify-content: space-between; width: 100%; }
.pg-btn-select span, .pg-btn-row span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pg-btn-row { flex: 1; justify-content: flex-start; min-width: 0; font-weight: 400; }
.pg-btn-row:hover { background-color: transparent; }
.pg-btn-switch, .pg-btn-switch:hover {
  width: 32px;
  min-height: 18px;
  height: 18px;
  border-radius: 9px;
  background-color: var(--tv-fg-muted);
}
.pg-btn-switch::before {
  content: "";
  position: absolute;
  top: 1px;
  left: 1px;
  width: 14px;
  height: 14px;
  border-radius: 50%;
  background-color: var(--ds-surface);
}
.pg-btn-switch[aria-checked="true"] { background-color: var(--ds-brand); }
.pg-btn-switch[aria-checked="true"]::before { left: 15px; }

.pg-field {
  width: 100%;
  min-height: 34px;
  padding: 7px 10px;
  border: 1px solid var(--tv-fg-muted);
  border-radius: 6px;
  color: var(--ds-ink);
  background-color: var(--ds-surface);
  font: inherit;
  font-size: 13px;
}
textarea.pg-field { resize: vertical; }
.pg-field[aria-invalid="true"] { border-color: var(--ds-danger); }
.pg ::placeholder { color: var(--ds-ink-muted); opacity: 1; }
.pg-range { width: 100%; margin: 4px 0 0; accent-color: var(--ds-brand); }

.pg-conversations { display: flex; flex-direction: column; gap: 2px; padding: 0; list-style: none; }
.pg-conversation { display: flex; align-items: center; border-radius: 6px; }
.pg-conversation:hover, .pg-conversation:has([aria-current]) { background-color: var(--ds-surface-track); }
.pg-conversation [aria-current] { font-weight: 600; }
.pg-conversation .pg-btn-icon { width: 28px; opacity: 0; }
.pg-conversation:hover .pg-btn-icon, .pg-conversation:focus-within .pg-btn-icon { opacity: 1; }
.pg-conversation[data-armed] .pg-btn-danger { flex: none; }

.pg-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 48px;
  padding: 0 16px;
  border-bottom: 1px solid var(--ds-line);
}
.pg-title { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pg-head .pg-btn { flex: none; }
.pg-thread { flex: 1; min-height: 0; overflow-y: auto; }
.pg-column {
  display: flex;
  flex-direction: column;
  gap: 24px;
  max-width: 768px;
  min-height: 100%;
  margin: 0 auto;
  padding: 24px 16px;
}
.pg-state {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  max-width: 420px;
  margin: auto;
  padding: 24px 0;
  text-align: center;
}
.pg-state > .pg-icon { width: 28px; height: 28px; margin-bottom: 4px; color: var(--ds-ink-muted); }
.pg-state-title { font-size: 16px; font-weight: 600; }
.pg-state .pg-muted { font-size: 13px; }
.pg-state .pg-btn { margin-top: 8px; }

.pg-turn { min-width: 0; }
.pg-user { display: flex; flex-direction: column; align-items: flex-end; gap: 6px; }
.pg-bubble {
  max-width: 85%;
  padding: 9px 14px;
  border-radius: 14px 14px 4px 14px;
  background-color: var(--ds-surface-track);
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.pg-attached { max-width: 100%; margin-bottom: 8px; border: 1px solid var(--ds-line); border-radius: 6px; }
.pg-user .pg-attached { max-width: 85%; margin: 0; }
.pg-attached summary { padding: 6px 10px; color: var(--ds-ink-muted); font-size: 12px; cursor: pointer; }
.pg-attached pre {
  max-height: 240px;
  margin: 0;
  padding: 10px;
  border-top: 1px solid var(--ds-line);
  font-size: 12px;
  overflow: auto;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.pg-answer, .pg-error, .pg-stopped { display: flex; flex-direction: column; gap: 6px; }
.pg-error { padding: 12px 14px; border-radius: 8px; background-color: var(--ds-danger-soft); }
.pg-error > strong { color: var(--ds-danger); }
.pg-error .pg-muted, .pg-error .pg-btn-ghost, .pg-error .pg-meta { color: var(--ds-ink); }
.pg-meta { display: flex; flex-wrap: wrap; color: var(--ds-ink-muted); font-size: 12px; overflow-wrap: anywhere; }
.pg-meta > span:not(:last-child)::after { content: "\\00b7"; margin: 0 6px; }
.pg-turn-actions { display: flex; flex-wrap: wrap; gap: 2px; margin-left: -8px; }
.pg-note { color: var(--ds-ink-muted); font-size: 13px; }
.pg-details { display: flex; flex-direction: column; gap: 8px; padding-top: 8px; border-top: 1px solid var(--ds-line); }
.pg-attempts { display: flex; flex-direction: column; gap: 6px; padding: 0 0 0 22px; font-size: 13px; }
.pg-attempts strong { display: block; font-weight: 600; overflow-wrap: anywhere; }
.pg-attempt > span { display: block; }
.pg-attempt[data-status="failed"] > strong + span { color: var(--ds-danger); }
.pg-attempt[data-status="succeeded"] > strong + span { color: var(--ds-success); }
.pg-wait { display: flex; align-items: center; gap: 8px; color: var(--ds-ink-muted); font-size: 13px; }
.pg-elapsed { font-variant-numeric: tabular-nums; }
.pg-dots { display: inline-flex; gap: 3px; }
.pg-dots i {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background-color: var(--ds-brand);
  animation: pg-pulse 1.2s ease-in-out infinite;
}
.pg-dots i:nth-child(2) { animation-delay: 0.15s; }
.pg-dots i:nth-child(3) { animation-delay: 0.3s; }
@keyframes pg-pulse { 0%, 80%, 100% { opacity: 0.25; } 40% { opacity: 1; } }
@media (prefers-reduced-motion: reduce) { .pg-dots i { animation: none; } }

.pg-markdown { display: flex; flex-direction: column; gap: 12px; overflow-wrap: anywhere; }
.pg-markdown p, .pg-markdown li, .pg-markdown blockquote { white-space: pre-wrap; }
.pg-markdown h3 { font-size: 18px; font-weight: 650; }
.pg-markdown h4 { margin: 0; font-size: 16px; font-weight: 650; }
.pg-markdown h5, .pg-markdown h6 { margin: 0; font-size: 14px; font-weight: 650; }
.pg-markdown ul, .pg-markdown ol { padding-left: 24px; }
.pg-markdown ul { list-style: disc; }
.pg-markdown ol { list-style: decimal; }
.pg-markdown li + li, .pg-markdown li > ul, .pg-markdown li > ol { margin-top: 4px; }
.pg-markdown blockquote { margin: 0; padding-left: 14px; border-left: 2px solid var(--ds-line-strong); color: var(--ds-ink-muted); }
.pg-markdown hr { width: 100%; margin: 4px 0; border: 0; border-top: 1px solid var(--ds-line); }
.pg-markdown a { color: var(--ds-brand); text-decoration: underline; }
.pg-markdown code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; font-size: 0.9em; }
.pg-markdown :not(pre) > code { padding: 1px 5px; border-radius: 4px; background-color: var(--ds-surface-track); }
.pg-markdown pre {
  margin: 0;
  padding: 12px 14px;
  border: 1px solid var(--ds-line);
  border-radius: 8px;
  background-color: var(--ds-surface-sunken);
  color: var(--ds-ink);
  overflow-x: auto;
  overflow-wrap: normal;
  white-space: pre;
}
.pg-table { overflow-x: auto; }
.pg-table table { border-collapse: collapse; font-size: 13px; }
.pg-table th, .pg-table td { padding: 6px 12px; border: 1px solid var(--ds-line); text-align: left; overflow-wrap: normal; }
.pg-table th { background-color: var(--ds-surface-sunken); font-weight: 600; }

.pg-composer { width: 100%; max-width: 768px; margin: 0 auto; padding: 0 16px 12px; }
.pg-composer:empty { display: none; }
.pg-notices:not(:empty) { margin-bottom: 8px; padding: 8px 12px; border-radius: 6px; background-color: var(--ds-danger-soft); }
.pg-notices .pg-note { color: var(--ds-danger); }
.pg-notices .pg-btn { margin-top: 6px; }
.pg-box { padding: 8px; border: 1px solid var(--tv-fg-muted); border-radius: 12px; background-color: var(--ds-surface); }
.pg-box:focus-within { border-color: var(--ds-brand); }
.pg-box[data-drag] { border-style: dashed; border-color: var(--ds-brand); background-color: var(--ds-brand-soft); }
.pg-input {
  display: block;
  width: 100%;
  min-height: 48px;
  max-height: 200px;
  padding: 4px 6px;
  border: 0;
  outline: 0;
  color: var(--ds-ink);
  background-color: transparent;
  font: inherit;
  field-sizing: content;
  resize: none;
}
.pg-box > textarea.pg-input:focus-visible { outline: none; }
.pg-box:has(> textarea.pg-input:focus-visible) { outline: 2px solid var(--tv-ring); outline-offset: 1px; }
.pg-box-row { position: relative; }
.pg-actions { display: flex; align-items: center; justify-content: space-between; }
.pg-files { display: flex; flex-wrap: wrap; gap: 6px; }
.pg-files:not(:empty) { padding: 2px 4px 6px; }
.pg-file {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 100%;
  padding-left: 8px;
  border-radius: 6px;
  background-color: var(--ds-surface-track);
  font-size: 12px;
}
.pg-file > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pg-file .pg-btn { width: 26px; min-height: 26px; }
.pg-hint { display: flex; flex-wrap: wrap; gap: 2px 12px; padding: 8px 4px 0; color: var(--ds-ink-muted); font-size: 12px; }

.pg-setting { display: flex; flex-direction: column; gap: 6px; }
.pg-setting-row { display: flex; align-items: center; gap: 8px; }
.pg-setting-row .pg-label { flex: 1; }
.pg-label { font-size: 13px; font-weight: 600; }
.pg-api { padding-top: 12px; border-top: 1px solid var(--ds-line); }
.pg-api-pre {
  max-width: 100%;
  margin: 0;
  padding: 8px 10px;
  border: 1px solid var(--ds-line);
  border-radius: 6px;
  background-color: var(--ds-surface-sunken);
  color: var(--ds-ink);
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
  font-size: 12px;
  line-height: 1.45;
  overflow-x: auto;
  overflow-wrap: anywhere;
  white-space: pre-wrap;
}
.pg-picker { position: relative; }
.pg-popover {
  position: absolute;
  z-index: 5;
  top: calc(100% + 4px);
  right: 0;
  left: 0;
  padding: 6px;
  border: 1px solid var(--tv-fg-muted);
  border-radius: 8px;
  background-color: var(--ds-surface);
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.14);
}
.pg-options { max-height: 300px; margin-top: 6px; overflow-y: auto; }
.pg-options .pg-muted { overflow-wrap: anywhere; }
.pg-option-group { padding: 6px 8px 2px; color: var(--ds-ink-muted); font-size: 11px; font-weight: 600; }
.pg-option { padding: 6px 8px; border-radius: 6px; font-size: 13px; cursor: pointer; }
.pg-option > span { display: block; overflow-wrap: anywhere; }
.pg-option:hover, .pg-option[data-active] { background-color: var(--ds-surface-track); }
.pg-option[aria-selected="true"] > span:first-child { color: var(--ds-brand); font-weight: 600; }

@container pg (max-width: 860px) {
  .pg-frame { flex-direction: column; }
  .pg-main { min-height: 0; }
  .pg-bar {
    display: flex;
    flex: none;
    justify-content: space-between;
    padding: 6px 8px;
    border-bottom: 1px solid var(--ds-line);
    background-color: var(--ds-surface-rail);
  }
  .pg .pg-side, .pg .pg-settings { display: none; }
  .pg[data-pane="conversations"] .pg-side, .pg[data-pane="settings"] .pg-settings {
    position: absolute;
    z-index: 4;
    top: 0;
    bottom: 0;
    display: block;
    width: min(320px, 88%);
  }
  .pg[data-pane="conversations"] .pg-side { left: 0; }
  .pg[data-pane="settings"] .pg-settings { right: 0; }
  .pg .pg-side .pg-strip, .pg .pg-settings .pg-strip, .pg .pg-btn-wide { display: none; }
  .pg .pg-side .pg-pane, .pg .pg-settings .pg-pane { display: flex; }
  .pg .pg-btn-compact { display: inline-flex; }
  .pg:not([data-pane="none"]) .pg-backdrop {
    position: absolute;
    z-index: 3;
    inset: 0;
    display: block;
    background-color: rgba(0, 0, 0, 0.4);
  }
  .pg-conversation .pg-btn-icon { opacity: 1; }
  .pg-btn { min-height: 36px; }
  .pg-btn-icon { width: 36px; }
  .pg-btn-switch, .pg-btn-switch:hover { width: 32px; min-height: 18px; }
  .pg-btn-link { min-height: 24px; }
  .pg-field, .pg-input { font-size: 16px; }
}
@media (hover: none) { .pg-conversation .pg-btn-icon { opacity: 1; } }
`;
