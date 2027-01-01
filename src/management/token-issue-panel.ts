import type { CatalogRequest } from './catalog-client.ts';
import type { CatalogElement } from './catalog-view.ts';
import {
  issueManagementToken,
  type TokenIssueExpiry,
  validIssuance,
} from './token-issue-client.ts';
import { parseUtcMilliseconds } from './utc-milliseconds-input.ts';

type LifetimePreset = '1d' | '7d' | '30d' | '90d' | 'custom' | 'never';
const presetDays: Record<'1d' | '7d' | '30d' | '90d', number> = {
  '1d': 1,
  '7d': 7,
  '30d': 30,
  '90d': 90,
};
const presets: readonly { readonly value: LifetimePreset; readonly label: string }[] = [
  { value: '1d', label: '1 day' },
  { value: '7d', label: '7 days (default)' },
  { value: '30d', label: '30 days' },
  { value: '90d', label: '90 days' },
  { value: 'custom', label: 'Custom expiry' },
  { value: 'never', label: 'Never expires' },
];
function isPreset(value: string | undefined): value is LifetimePreset {
  return presets.some((preset) => preset.value === value);
}

/** Caller MUST dispose on logout, expiry, or identity change. Clearing is not revocation. */
export function mountTokenIssuancePanel(
  root: CatalogElement,
  request: CatalogRequest,
  reviewRevocation?: (credentialId: string) => boolean,
  initialPrincipalId?: string,
) {
  let generation = 0;
  let stopped = false;
  let locked = false;
  let pending: AbortController | undefined;
  let clearSecrets = () => {};
  // Initial navigation data is not authority; consume once, never retain a default.
  let prefill =
    initialPrincipalId !== undefined && validIssuance(initialPrincipalId, 0)
      ? initialPrincipalId
      : '';
  initialPrincipalId = undefined;
  const element = (tag: string, text?: string, className?: string) => {
    const node = root.ownerDocument.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className !== undefined) node.setAttribute('class', className);
    return node;
  };
  const button = (label: string, action: () => void, className?: string) => {
    const node = element('button', label, className);
    node.setAttribute('type', 'button');
    node.addEventListener('click', action);
    return node;
  };
  function render(message = 'Issue a proxy token. The server enforces permission and lifetime.') {
    if (stopped) return;
    clearSecrets();
    clearSecrets = () => {};
    const turn = ++generation;
    const current = () => !stopped && !locked && !pending && generation === turn;
    const section = element('section', undefined, 'og-card');
    section.setAttribute('aria-label', 'Proxy-token issuance');
    const cardHead = element('div', undefined, 'og-card-header');
    cardHead.append(
      element('h2', 'Issue proxy token', 'og-card-title'),
      element('span', 'POST /management/v1/proxy-tokens', 'og-badge og-badge-neutral'),
    );
    const status = element('p', message, locked ? 'og-banner og-banner-danger' : 'og-muted');
    status.setAttribute('role', locked ? 'alert' : 'status');
    section.append(cardHead, status);
    if (!locked) {
      const fields = element('div', undefined, 'og-filter-grid');
      const principalLabel = element('label', 'Principal ID', 'og-field');
      const principal = element('input');
      principal.setAttribute('type', 'text');
      principal.setAttribute('autocomplete', 'off');
      principal.setAttribute('maxlength', '256');
      principal.value = prefill;
      prefill = '';
      const lifetimeLabel = element('label', 'Lifetime', 'og-field');
      const lifetime = element('select');
      lifetime.setAttribute('name', 'lifetime');
      for (const preset of presets) {
        const option = element('option', preset.label);
        option.setAttribute('value', preset.value);
        lifetime.append(option);
      }
      lifetime.value = '7d';
      lifetimeLabel.append(lifetime);
      const expiryLabel = element(
        'label',
        'Expiry (UTC ISO timestamp or integer Unix milliseconds)',
        'og-field',
      );
      const expiry = element('input');
      expiry.setAttribute('type', 'text');
      expiry.setAttribute('autocomplete', 'off');
      expiryLabel.append(expiry);
      clearSecrets = () => {
        principal.value = '';
        expiry.value = '';
        lifetime.value = '7d';
      };
      principalLabel.append(principal);
      fields.append(principalLabel, lifetimeLabel, expiryLabel);
      const actions = element('div', undefined, 'og-action-row');
      actions.append(
        button(
          'Review issuance',
          () => {
            if (!current()) return;
            const principalId = principal.value ?? '';
            const selected = lifetime.value;
            const preset: LifetimePreset = isPreset(selected) ? selected : '7d';
            let expiresAt: TokenIssueExpiry;
            if (preset === 'never') {
              expiresAt = 'never';
            } else if (preset === 'custom') {
              const parsed = parseUtcMilliseconds(expiry.value ?? '');
              if (parsed === undefined) {
                render(
                  'Enter a valid principal ID and expiry as an explicit UTC timestamp or integer Unix milliseconds.',
                );
                return;
              }
              expiresAt = parsed;
            } else {
              expiresAt = Date.now() + presetDays[preset] * 86_400_000;
            }
            if (!validIssuance(principalId, expiresAt)) {
              render(
                'Enter a valid principal ID and expiry as an explicit UTC timestamp or integer Unix milliseconds.',
              );
              return;
            }
            principal.value = '';
            expiry.value = '';
            const reviewTurn = ++generation;
            const active = () => !stopped && !locked && !pending && generation === reviewTurn;
            const confirm = button(
              'Confirm issuance',
              () => {
                if (!active()) return;
                const controller = new AbortController();
                pending = controller;
                ++generation;
                const waitCard = element('section', undefined, 'og-card');
                const waiting = element('p', 'Issuance in progress.', 'og-banner og-banner-info');
                waiting.setAttribute('role', 'status');
                waitCard.append(waiting);
                root.replaceChildren(waitCard);
                void issueManagementToken(request, principalId, expiresAt, controller.signal).then(
                  (result) => {
                    if (stopped || pending !== controller) return;
                    pending = undefined;
                    if (result.state === 'ready') {
                      const resultTurn = ++generation;
                      const credential = element('pre', result.credentialId, 'og-pre');
                      const secret = element('pre', result.token, 'og-secret-reveal');
                      clearSecrets = () => {
                        credential.textContent = '';
                        secret.textContent = '';
                      };
                      const clear = button(
                        'Clear issued token',
                        () => {
                          if (!stopped && generation === resultTurn)
                            render('Display cleared. This does not revoke the issued token.');
                        },
                        'og-btn-primary',
                      );
                      const handoff = reviewRevocation
                        ? button('Review issued token revocation', () => {
                            if (stopped || generation !== resultTurn) return;
                            // Clear both live and retained secret nodes BEFORE handing off.
                            render('Display cleared. This does not revoke the issued token.');
                            const handoffTurn = generation;
                            let accepted = false;
                            try {
                              accepted = reviewRevocation(result.credentialId) === true;
                            } catch {
                              // Host diagnostics must not expose private state.
                            }
                            if (!accepted && !stopped && generation === handoffTurn)
                              render(
                                'Display cleared. Revocation review unavailable. No revocation was submitted. Verify any pending mutation before trying again.',
                              );
                          })
                        : undefined;
                      const revealCard = element('section', undefined, 'og-card');
                      const actionRow = element('div', undefined, 'og-action-row');
                      actionRow.append(clear, ...(handoff ? [handoff] : []));
                      const lifetimeText =
                        expiresAt === 'never'
                          ? 'Lifetime: Never expires (valid until manually revoked).'
                          : `Lifetime expiry (Unix milliseconds): ${String(expiresAt)}.`;
                      revealCard.append(
                        element(
                          'p',
                          handoff
                            ? 'Reviewing revocation clears this displayed token and opens a separate confirmation. It does not revoke the token.'
                            : '',
                          'og-muted',
                        ),
                        element(
                          'p',
                          'Token issued. Save securely now; this panel cannot reveal it again after clearing.',
                          'og-banner og-banner-warn',
                        ),
                        element('p', lifetimeText, 'og-muted'),
                        element('h3', 'Credential ID', 'og-meta-term'),
                        credential,
                        element('h3', 'Bearer token (secret)', 'og-meta-term'),
                        secret,
                        actionRow,
                      );
                      root.replaceChildren(revealCard);
                      clear.focus();
                    } else if (result.state === 'unauthenticated' || result.state === 'denied') {
                      locked = true;
                      render(
                        result.state === 'unauthenticated'
                          ? 'Sign in again before managing tokens.'
                          : 'Token management access denied.',
                      );
                    } else {
                      render(
                        result.state === 'invalid_input'
                          ? 'Issuance rejected. Check principal ID, expiry and server lifetime rules.'
                          : 'Issuance outcome is unknown. A token may have been issued. Verify before submitting another request.',
                      );
                    }
                  },
                );
              },
              'og-btn-primary',
            );
            const reviewCard = element('section', undefined, 'og-card');
            const warningParts: string[] = [`Confirm issuance for principal ID: ${principalId};`];
            if (expiresAt === 'never') {
              warningParts.push(
                'Never expires — Valid until manually revoked. This token will not expire automatically.',
              );
            } else {
              const expiryDate = new Date(expiresAt);
              const utcExpiry = Number.isFinite(expiryDate.getTime())
                ? `UTC: ${expiryDate.toISOString()}; `
                : '';
              warningParts.push(`${utcExpiry}expiry (Unix milliseconds): ${expiresAt}.`);
            }
            warningParts.push('The bearer secret will be displayed once.');
            const warning = element('p', warningParts.join(' '), 'og-banner og-banner-warn');
            warning.setAttribute('role', 'alert');
            const confirmRow = element('div', undefined, 'og-action-row');
            confirmRow.append(
              button('Cancel', () => {
                if (active()) render();
              }),
              confirm,
            );
            reviewCard.append(warning, confirmRow);
            root.replaceChildren(reviewCard);
            confirm.focus();
          },
          'og-btn-primary',
        ),
      );
      section.append(fields, actions);
    }
    root.replaceChildren(section);
  }
  render();
  return {
    dispose() {
      stopped = true;
      ++generation;
      pending?.abort();
      pending = undefined;
      clearSecrets();
      clearSecrets = () => {};
      root.replaceChildren();
    },
  };
}
