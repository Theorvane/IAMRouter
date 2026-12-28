/** Models and Routing & Fallback styles, appended to both console stylesheets. Tokens only. */
export const modelRouterPanelStylesheet = `
.mr {
  display: flex;
  flex-direction: column;
  gap: 16px;
  min-width: 0;
  margin-bottom: 24px;
  color: var(--ds-ink);
  font-size: 14px;
  line-height: 1.45;
}
.mr *, .mr *::before { box-sizing: border-box; }
.mr p, .mr h2, .mr h3, .mr ul, .mr ol { margin: 0; padding: 0; }
.mr ul, .mr ol { list-style: none; }
.mr .mr-hidden, .mr .mr-notice:empty { display: none; }
.mr-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
  white-space: nowrap;
}
.mr-header, .mr-issues-head, .mr-card-head, .mr-group-head, .mr-row, .mr-actions, .mr-row-actions,
.mr-id, .mr-callout, .mr-lead {
  display: flex;
  align-items: center;
  gap: 8px;
}
.mr-header { align-items: flex-start; gap: 16px; }
.mr-main { display: flex; flex-direction: column; flex: 1 1 0; min-width: 0; }
.mr-title { font-size: 18px; font-weight: 600; line-height: 1.3; }
.mr-sub, .mr-meta, .mr-hint, .mr-field-label { color: var(--ds-ink-muted); font-size: 13px; }
.mr-name { font-weight: 500; overflow-wrap: anywhere; }
.mr-meta { overflow-wrap: anywhere; }
.mr-actions, .mr-row-actions, .mr-id, .mr-callout { flex-wrap: wrap; }
.mr-row-actions { flex: none; justify-content: flex-end; }

.mr-btn, .mr-icon, .mr-tab, .mr-segment, .mr-handle, .mr-disclosure-head {
  font: inherit;
  color: var(--ds-ink);
  background: var(--ds-surface);
  border: 1px solid var(--tv-fg-muted);
  border-radius: 8px;
  cursor: pointer;
}
.mr-btn { min-height: 36px; padding: 6px 14px; font-weight: 500; white-space: nowrap; }
.mr-btn-small { min-height: 32px; padding: 4px 10px; font-size: 13px; }
.mr-btn:hover:not(:disabled), .mr-icon:hover:not(:disabled), .mr-tab:hover:not(:disabled) {
  background: var(--ds-surface-track);
}
.mr-btn-primary { background: var(--ds-brand); border-color: var(--ds-brand); color: var(--ds-ink-inverse); }
.mr-btn-primary:hover:not(:disabled) { background: var(--ds-brand-strong); }
.mr-btn-quiet { border-color: transparent; background: transparent; color: var(--ds-ink-muted); }
.mr-btn-quiet:hover:not(:disabled) { color: var(--ds-ink); }
.mr-btn-danger { color: var(--ds-danger); }
.mr button:disabled, .mr input:disabled, .mr select:disabled { opacity: 0.5; cursor: not-allowed; }
.mr button:focus-visible, .mr input:focus-visible, .mr select:focus-visible {
  outline: 2px solid var(--tv-ring);
  outline-offset: 2px;
}
.mr-icon { width: 32px; height: 32px; padding: 0; border-color: transparent; background: transparent; color: var(--ds-ink-muted); }

.mr-switch {
  position: relative;
  flex: none;
  width: 40px;
  height: 24px;
  padding: 0;
  border: 0;
  border-radius: 12px;
  background: var(--tv-fg-muted);
  cursor: pointer;
}
.mr-switch[aria-checked="true"] { background: var(--ds-brand); }
.mr-switch-thumb {
  position: absolute;
  top: 3px;
  left: 3px;
  width: 18px;
  height: 18px;
  border-radius: 9px;
  background: var(--ds-surface);
  transition: transform 0.12s ease;
}
.mr-switch[aria-checked="true"] .mr-switch-thumb { transform: translateX(16px); }
/* Larger touch target without changing the visual size. */
.mr-switch::before { content: ""; position: absolute; inset: -10px -4px; }

.mr-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.mr-input {
  width: 100%;
  min-height: 36px;
  padding: 6px 10px;
  font: inherit;
  color: var(--ds-ink);
  background: var(--ds-surface);
  border: 1px solid var(--tv-fg-muted);
  border-radius: 8px;
}
.mr-check { display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-width: 24px; min-height: 32px; cursor: pointer; }
.mr-check input { width: 16px; height: 16px; margin: 0; accent-color: var(--ds-brand); }
.mr-settings > .mr-check { align-self: flex-start; }
.mr-check-text { justify-content: flex-start; font-size: 13px; color: var(--ds-ink-muted); }
.mr-toolbar { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 12px; }
.mr-toolbar > .mr-field { flex: 0 1 200px; }
.mr-toolbar > .mr-search { flex: 1 1 240px; }
.mr-segments { display: inline-flex; flex-wrap: wrap; gap: 2px; align-self: flex-start; padding: 2px; border-radius: 10px; background: var(--ds-surface-track); }
.mr-toolbar > .mr-segments { align-self: flex-end; }
.mr-segment { min-height: 32px; padding: 4px 12px; border-color: transparent; background: transparent; color: var(--ds-ink-muted); }
.mr-segment[aria-pressed="true"] { background: var(--tv-accent-soft); border-color: var(--tv-accent); color: var(--tv-accent-soft-fg); font-weight: 500; }

.mr-group, .mr-card, .mr-issues, .mr-disclosure {
  border: 1px solid var(--ds-line);
  border-radius: 12px;
  background: var(--ds-surface);
}
.mr-groups { display: flex; flex-direction: column; gap: 12px; }
.mr-model-table-scroll { max-width: 100%; overflow-x: auto; border: 1px solid var(--ds-line); border-radius: 12px; background: var(--ds-surface); }
.mr-model-table { width: 100%; min-width: 720px; border-collapse: collapse; text-align: left; }
.mr-model-table caption { text-align: left; padding: 12px 16px; font-weight: 600; }
.mr-model-table th, .mr-model-table td { padding: 10px 12px; vertical-align: middle; border-top: 1px solid var(--ds-line-soft); }
.mr-model-table thead { background: var(--ds-surface-track); }
.mr-model-table th { font-size: 12px; color: var(--ds-ink-muted); }
.mr-model-table .mr-model-name { min-width: 200px; overflow-wrap: anywhere; }
.mr-model-name > .mr-name, .mr-model-name > .mr-meta { display: block; }
.mr-model-row[data-state="selected"] { background: var(--ds-brand-soft); }
.mr-model-table .mr-settings { padding: 8px; }
.mr-group-head { padding: 8px 16px; border-bottom: 1px solid var(--ds-line-soft); }
.mr-group-title { font-size: 14px; font-weight: 600; }
.mr-group-head .mr-sub { margin-left: auto; }
.mr-item + .mr-item { border-top: 1px solid var(--ds-line-soft); }
.mr-row { padding: 8px 16px; min-height: 52px; }
.mr-show { width: 100%; border-radius: 0 0 12px 12px; border-top: 1px solid var(--ds-line-soft); }
.mr-chips { display: flex; flex-wrap: wrap; gap: 4px; }
.mr-chips:empty { display: none; }
.mr-chip { margin-top: 4px; padding: 1px 8px; border-radius: 6px; font-size: 12px; background: var(--ds-surface-track); color: var(--ds-ink-muted); }
.mr-chip-modality { background: var(--ds-brand-soft); color: var(--tv-accent-soft-fg); font-weight: 500; }
.mr-chip-purpose { background: var(--ds-brand-soft); color: var(--tv-accent-soft-fg); font-weight: 600; white-space: normal; overflow-wrap: anywhere; }
.mr-chip-health { font-weight: 500; }
.mr-chip-health-ok { background: var(--ds-success-soft); color: var(--ds-success); }
.mr-chip-health-not_found, .mr-chip-health-unauthorized { background: var(--ds-danger-soft); color: var(--ds-danger); }
.mr-chip-health-rate_limited, .mr-chip-health-error { background: var(--ds-warning-soft); color: var(--ds-warning); }
.mr-chip-health-non_chat, .mr-chip-health-unverified { background: var(--ds-surface-track); color: var(--ds-ink-muted); }
.mr-meta-warn { color: var(--ds-danger); }
.mr-chip-warn { background: var(--ds-warning-soft); color: var(--ds-warning); }
.mr-settings { padding: 0 16px 12px 48px; }
.mr-settings { display: flex; flex-direction: column; gap: 12px; padding-top: 4px; padding-bottom: 16px; }
.mr-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 12px; align-items: start; }
.mr-code { padding: 2px 6px; border-radius: 6px; background: var(--ds-surface-track); font-size: 13px; overflow-wrap: anywhere; }
.mr-empty { padding: 20px 16px; color: var(--ds-ink-muted); text-align: center; }

.mr-issues-head { padding: 10px 16px; }
.mr-issues-head > .mr-main { min-width: 0; }
.mr-issues-head .mr-actions { flex: 0 0 auto; }
.mr-issues-warn { border-color: var(--ds-warning); }
.mr-issues-reasons {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
  margin-top: 6px;
}
.mr-issue-reason, .mr-issue-all {
  max-width: 100%;
  min-width: 0;
  height: auto;
  white-space: normal;
  text-align: left;
  overflow-wrap: anywhere;
}
.mr-issue-reason[aria-pressed="true"], .mr-issue-all[aria-pressed="true"] {
  background: var(--tv-accent-soft);
  border-color: var(--tv-accent);
  color: var(--tv-accent-soft-fg);
  font-weight: 600;
}
.mr-issues .mr-chip { margin-top: 0; }
.mr-account-id { overflow-wrap: anywhere; }
.mr-issues .mr-list { border-top: 1px solid var(--ds-line-soft); }
.mr-notice { padding: 10px 16px; border-radius: 8px; background: var(--ds-surface-track); }
.mr-notice-ok { background: var(--ds-success-soft); color: var(--ds-success); }
.mr-notice-bad { background: var(--ds-danger-soft); color: var(--ds-danger); }
.mr-callout { justify-content: space-between; padding: 8px 16px; border-radius: 8px; background: var(--ds-warning-soft); color: var(--ds-warning); }
.mr-incompatible { flex-direction: column; align-items: flex-start; }
.mr-incompatible > .mr-list { width: 100%; border: 1px solid var(--ds-line); border-radius: 8px; }
.mr-dialog-backdrop {
  position: fixed;
  inset: 0;
  z-index: 40;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 16px;
  background-color: rgba(15, 14, 20, 0.56);
}
.mr-dialog {
  width: 100%;
  max-width: 480px;
  max-height: calc(100vh - 32px);
  overflow-y: auto;
  padding: 18px 20px;
  display: flex;
  flex-direction: column;
  gap: 14px;
  border: 1px solid var(--ds-line);
  border-radius: 12px;
  background: var(--ds-surface);
  color: var(--ds-ink);
  box-shadow: 0 20px 50px rgba(0, 0, 0, 0.25);
}
.mr-dialog .mr-actions { justify-content: flex-end; }
:root[data-theme="dark"] .mr-dialog-backdrop { background-color: rgba(0, 0, 0, 0.72); }
.mr-row-actions { max-width: 100%; }
.mr-bulk, .mr-save {
  position: sticky;
  bottom: 8px;
  z-index: 2;
  padding: 10px 16px;
  border: 1px solid var(--ds-brand-line);
  border-radius: 12px;
  background: var(--ds-surface);
}
.mr-save { display: flex; align-items: center; gap: 8px; }
.mr-bulk { display: flex; flex-direction: column; gap: 10px; max-height: 70vh; overflow-y: auto; }
.mr-bulk > .mr-main { flex: none; gap: 4px; }
.mr-outcome { display: flex; align-items: flex-start; gap: 8px; padding: 8px 12px; border-radius: 8px; background: var(--ds-surface-track); }
.mr-outcome.mr-notice-ok { background: var(--ds-success-soft); }
.mr-outcome.mr-notice-bad { background: var(--ds-danger-soft); }
.mr-used { max-height: 96px; overflow-y: auto; overflow-wrap: anywhere; font-size: 13px; }
.mr .mr-warn { padding: 8px 12px; border-radius: 8px; background: var(--ds-warning-soft); color: var(--ds-warning); }

.mr-more { display: flex; flex-direction: column; gap: 8px; }
.mr-disclosure-head { width: 100%; min-height: 44px; padding: 8px 16px; border: 0; background: transparent; text-align: left; font-weight: 500; }
.mr-disclosure-head::before { content: "+"; display: inline-block; width: 18px; color: var(--ds-ink-muted); }
.mr-disclosure-head[aria-expanded="true"]::before { content: "\\2212"; }
.mr-disclosure-body { display: flex; flex-direction: column; align-items: flex-start; gap: 12px; padding: 4px 16px 16px; }
.mr-disclosure-body > .mr-grid, .mr-disclosure-body > .mr-list, .mr-disclosure-body > .mr-field { width: 100%; }
.mr-disclosure-body > .mr-list { max-height: 320px; overflow-y: auto; border: 1px solid var(--ds-line-soft); border-radius: 8px; }

.mr-tabs { display: flex; flex-wrap: wrap; gap: 8px; }
.mr-tab { min-height: 36px; padding: 6px 14px; }
.mr-tab[aria-pressed="true"] { border-color: var(--ds-brand); background: var(--ds-brand-soft); color: var(--tv-accent-soft-fg); font-weight: 600; }
.mr-tab-new { border-style: dashed; color: var(--ds-ink-muted); }
.mr-card { display: flex; flex-direction: column; gap: 16px; padding: 16px; }
.mr-card-head { flex-wrap: wrap; align-items: flex-end; gap: 16px; }
.mr-card-head > .mr-field { flex: 1 1 200px; }
.mr-card-head > .mr-id { min-height: 36px; }
.mr-explain { max-width: 72ch; color: var(--ds-ink-muted); }
.mr-card > .mr-list { border: 1px solid var(--ds-line); border-radius: 8px; }
.mr-card > .mr-list .mr-row, .mr-unranked .mr-row { padding: 8px 12px; }
.mr-unranked { display: flex; flex-direction: column; gap: 8px; }
.mr-unranked > .mr-main, .mr-unranked > .mr-field { flex: none; }
.mr-unranked > .mr-list { border: 1px dashed var(--ds-line); border-radius: 8px; }
.mr-offer-name { overflow-wrap: anywhere; font-weight: 500; }
.mr-lead { flex: none; gap: 4px; }
.mr-rank { min-width: 24px; font-size: 16px; font-weight: 600; font-variant-numeric: tabular-nums; text-align: center; }
.mr-rank-off { color: var(--ds-ink-subtle); }
.mr-handle { width: 32px; height: 36px; padding: 0; border-color: transparent; background: transparent; color: var(--ds-ink-muted); cursor: grab; touch-action: none; user-select: none; }
.mr-dragging { opacity: 0.5; background: var(--ds-surface-track); }
.mr-drop-before { box-shadow: inset 0 3px 0 var(--ds-brand); }
.mr-drop-after { box-shadow: inset 0 -3px 0 var(--ds-brand); }
.mr-weight { width: 84px; }
.mr-weight .mr-field-label { display: none; }

@media (max-width: 640px) {
  .mr-btn, .mr-tab, .mr-segment, .mr-input { min-height: 44px; }
  .mr-input { font-size: 16px; }
  .mr-btn-small { min-height: 36px; }
  .mr-icon, .mr-handle { width: 40px; height: 36px; }
  .mr-toolbar > .mr-field { flex: 1 1 100%; }
  .mr-row, .mr-card > .mr-list .mr-row { flex-wrap: wrap; gap: 4px 8px; padding: 8px 12px; }
  .mr-row > .mr-main { flex: 1 1 calc(100% - 40px); }
  .mr-row > .mr-row-actions { width: 100%; }
  .mr-row.mr-offer { flex-wrap: nowrap; }
  .mr-offer > .mr-main { flex: 1 1 0; }
  .mr-entry > .mr-main { flex: 1 1 calc(100% - 90px); }
  .mr-issues-head { flex-wrap: wrap; }
  .mr-issues-head > .mr-main { flex: 1 1 100%; }
  .mr-settings { padding-left: 12px; padding-right: 12px; }
  .mr-card { padding: 12px; }
  .mr-group-head { padding: 8px 12px; }
}
@media (prefers-reduced-motion: reduce) { .mr-switch-thumb { transition: none; } }
`;
