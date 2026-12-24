import type { CatalogRequest } from './catalog-client.ts';
import type { CatalogElement } from './catalog-view.ts';
import {
  type ConfigurationDisplay,
  createOwnedConfiguration,
  type RegistrationConfiguration,
  type RegistrationRegistry,
  readRegistrationRegistry,
  registrationDisplay,
} from './owned-configuration-client.ts';

/** Ephemeral approved choices only; no credential entry, persistence or provider calls. */
export function mountConfigurationRegistration(
  root: CatalogElement,
  request: CatalogRequest,
  actions: {
    saved(revision: number, configuration: ConfigurationDisplay): void;
    denied(state: 'denied' | 'unauthenticated'): void;
    cancel(): void;
  },
  source?: { readonly revision: number; readonly configuration: ConfigurationDisplay },
) {
  // Only the already bounded display projection crosses from the saved viewer.
  let seed = source ? structuredClone(source.configuration) : undefined;
  let sourceRevision = source?.revision;
  source = undefined;
  let stopped = false;
  let epoch = 0;
  let pending: AbortController | undefined;
  let registry: RegistrationRegistry | undefined;
  let routes: RegistrationConfiguration['routes'][number][] = [];
  const priorities = new Map<string, string>();
  let clearFields = () => {};
  const element = (tag: string, text?: string) => {
    const node = root.ownerDocument.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  };
  function render(message: string, error = false) {
    if (stopped) return;
    clearFields();
    clearFields = () => {};
    const turn = ++epoch;
    const section = element('section');
    section.setAttribute('class', 'og-cfg-panel og-cfg-card');
    section.setAttribute('aria-label', 'Create approved configuration revision');
    section.setAttribute('aria-busy', String(!!pending));
    const title = element('h2', 'Create new saved revision');
    const status = element('p', message);
    status.setAttribute('role', error ? 'alert' : 'status');
    status.setAttribute('tabindex', '-1');
    status.setAttribute('id', 'og-cfg-registration-status');
    section.append(
      title,
      status,
      element(
        'p',
        'This is a complete replacement configuration, not a patch. Omitted routes will be absent from the new revision. Saving appends an immutable revision and does not publish or activate it. Runtime readiness: unknown.',
      ),
    );
    if (sourceRevision !== undefined)
      section.append(
        element(
          'p',
          `Source revision: ${sourceRevision}. Jev prompt-sharing consent reset; all copied routes start private, disabled and research-only. This label is not saved.`,
        ),
      );
    const active = () => !stopped && !pending && epoch === turn;
    const button = (label: string, run: () => void) => {
      const node = element('button', label);
      node.setAttribute('type', 'button');
      node.setAttribute('class', 'og-cfg-button');
      if (pending) node.setAttribute('disabled', '');
      node.addEventListener('click', () => {
        if (active()) run();
      });
      return node;
    };
    if (registry) {
      section.append(
        element(
          'p',
          `Approved registry snapshot: ${registry.version}. The server revalidates current approvals on save and publication. Credential references are used internally and never displayed.`,
        ),
      );
      const label = element('label', 'Approved route alias');
      const aliases = [...new Set(registry.mappings.map((mapping) => mapping.alias))].filter(
        (alias) => !routes.some((route) => route.alias === alias),
      );
      const select = element('select');
      select.setAttribute('class', 'og-cfg-input');
      for (const alias of aliases) {
        const option = element('option', alias);
        option.setAttribute('value', alias);
        select.append(option);
      }
      select.value = aliases[0] ?? '';
      if (pending) select.setAttribute('disabled', '');
      label.append(select);
      section.append(label);
      section.append(
        element(
          'p',
          'Adding a route includes its approved destinations. Review and remove unwanted candidates before saving; at least one candidate must remain per route.',
        ),
      );
      section.append(
        button('Add approved route', () => {
          if (!registry || !aliases.includes(select.value ?? '')) return;
          const alias = select.value ?? '';
          const mappings = registry.mappings.filter((mapping) => mapping.alias === alias);
          if (routes.length >= 128 || mappings.length > 1024) {
            render(
              'This route exceeds the editor limit of 1024 candidates or 128 routes. Select a smaller approved route; registry provisioning is separate.',
              true,
            );
            return;
          }
          let routeId = alias;
          for (let suffix = 1; routes.some((route) => route.id === routeId); suffix++)
            routeId = `route-${suffix}`;
          routes.push({
            id: routeId,
            alias,
            strategy: 'administrator-priority',
            candidates: mappings.map((mapping, index) => ({
              id: `candidate-${index + 1}`,
              transportProviderId: mapping.transportProviderId,
              providerId: mapping.providerId,
              upstreamModelId: mapping.upstreamModelId,
              providerSlug: mapping.providerSlug,
              priority: 0,
            })),
            research: { enabled: false, environment: 'research', sharePrompt: false },
          });
          render('Approved route added. Review priorities and consent before saving.');
        }),
      );
      if (!registry.mappings.length)
        section.append(
          element('p', 'No approved mappings available. Registry provisioning is separate.'),
        );
      const fields: CatalogElement[] = [];
      for (const route of routes) {
        const card = element('fieldset');
        card.setAttribute('class', 'og-cfg-route');
        card.append(
          element('legend', `Route ${route.id}: ${route.alias}`),
          element(
            'p',
            'Administrator priority: lower safe integer wins; equal priorities use candidate ID in ascending code-unit order. IDs remain stable when priorities change.',
          ),
        );
        for (const candidate of route.candidates) {
          const label = element('label');
          label.setAttribute('class', 'og-cfg-meta-pair');
          label.append(
            element(
              'span',
              `${candidate.id}: ${candidate.transportProviderId} → ${candidate.providerId} / ${candidate.upstreamModelId}${candidate.providerSlug ? ` (${candidate.providerSlug})` : ''}. Priority`,
            ),
          );
          const key = JSON.stringify([route.id, candidate.id]);
          const input = element('input');
          input.setAttribute('type', 'text');
          input.setAttribute('inputmode', 'numeric');
          input.setAttribute('class', 'og-cfg-input');
          input.setAttribute('maxlength', '17');
          input.setAttribute('aria-describedby', 'og-cfg-registration-status');
          input.value = priorities.get(key) ?? String(candidate.priority);
          if (pending) input.setAttribute('disabled', '');
          fields.push(input);
          input.addEventListener('input', () => {
            if (!active()) return;
            const value = input.value ?? '';
            priorities.set(key, value.slice(0, 256));
            const priority = Number(value);
            if (!/^-?(0|[1-9][0-9]*)$/u.test(value) || !Number.isSafeInteger(priority)) {
              input.setAttribute('aria-invalid', 'true');
              return;
            }
            input.setAttribute('aria-invalid', 'false');
            routes = routes.map((row) =>
              row.id === route.id
                ? {
                    ...row,
                    candidates: row.candidates.map((item) =>
                      item.id === candidate.id ? { ...item, priority } : item,
                    ),
                  }
                : row,
            );
          });
          label.append(input);
          card.append(label);
          card.append(
            button(`Remove candidate ${candidate.id} from ${route.id}`, () => {
              const current = routes.find((row) => row.id === route.id);
              if (!current || current.candidates.length < 2) {
                render(
                  'A route requires at least one approved candidate. Remove the route instead.',
                  true,
                );
                return;
              }
              priorities.delete(key);
              routes = routes.map((row) =>
                row.id === route.id
                  ? {
                      ...row,
                      candidates: row.candidates.filter((item) => item.id !== candidate.id),
                    }
                  : row,
              );
              render('Candidate removed locally. Remaining candidate IDs are unchanged.');
            }),
          );
        }
        const jev = element('button', 'Jev disabled — research-only');
        jev.setAttribute('type', 'button');
        jev.setAttribute('disabled', '');
        card.append(jev);
        card.append(
          element(
            'p',
            `Prompt-sharing consent: ${route.research.sharePrompt ? 'recorded' : 'not given'}. Consent is separate from Jev enablement and content auditing, grants no production/license authorization and sends no prompts.`,
          ),
        );
        card.append(
          button(
            route.research.sharePrompt
              ? 'Withdraw prompt-sharing consent'
              : 'Record prompt-sharing consent',
            () => {
              routes = routes.map((row) =>
                row.id === route.id
                  ? {
                      ...row,
                      research: { ...row.research, sharePrompt: !row.research.sharePrompt },
                    }
                  : row,
              );
              render('Prompt-sharing consent changed locally. No prompts sent.');
            },
          ),
        );
        card.append(
          button(`Remove route ${route.id}`, () => {
            for (const candidate of route.candidates)
              priorities.delete(JSON.stringify([route.id, candidate.id]));
            routes = routes.filter((row) => row.id !== route.id);
            render('Route removed locally.');
          }),
        );
        section.append(card);
      }
      clearFields = () => {
        select.value = '';
        for (const field of fields) field.value = '';
      };
      section.append(
        button('Save new revision', () => {
          if (!registry || !routes.length) {
            render('Add at least one approved route before saving.', true);
            return;
          }
          if (
            fields.some(
              (field) =>
                !/^-?(0|[1-9][0-9]*)$/u.test(field.value ?? '') ||
                !Number.isSafeInteger(Number(field.value)),
            )
          ) {
            status.textContent = 'Enter a safe integer priority for every candidate.';
            status.setAttribute('role', 'alert');
            for (const field of fields)
              if (
                !/^-?(0|[1-9][0-9]*)$/u.test(field.value ?? '') ||
                !Number.isSafeInteger(Number(field.value))
              )
                field.setAttribute('aria-invalid', 'true');
            status.focus();
            return;
          }
          let fieldIndex = 0;
          const configuredRoutes = routes.map((route) => ({
            ...route,
            candidates: route.candidates.map((candidate) => ({
              ...candidate,
              priority: Number(fields[fieldIndex++]?.value),
            })),
          }));
          const configuration: RegistrationConfiguration = {
            schemaVersion: 1,
            providers: registry.providers.filter(
              (provider) =>
                copiedProviderIds.has(provider.id) ||
                routes.some((route) =>
                  route.candidates.some(
                    (candidate) => candidate.transportProviderId === provider.id,
                  ),
                ),
            ),
            routes: configuredRoutes,
          };
          const display = registrationDisplay(configuration);
          const controller = new AbortController();
          pending = controller;
          sourceRevision = undefined;
          copiedProviderIds.clear();
          registry = undefined;
          routes = [];
          priorities.clear();
          render('Saving new revision… Do not resubmit.');
          void createOwnedConfiguration(request, configuration, controller.signal).then(
            (result) => {
              if (stopped || pending !== controller) return;
              pending = undefined;
              if (result.state === 'ready') {
                actions.saved(result.data.revision, display);
                return;
              }
              if (result.state === 'denied' || result.state === 'unauthenticated') {
                actions.denied(result.state);
                return;
              }
              render(
                'Save not confirmed. Current approval, permission, validation or required audit may have changed. An unavailable acknowledgement may still have committed a revision. Do not blindly retry; obtain the saved revision through your approved administration workflow. Choices and draft cleared.',
                true,
              );
            },
          );
        }),
      );
    }
    section.append(button('Cancel registration', actions.cancel));
    root.replaceChildren(section);
    if (!pending) status.focus();
  }
  pending = new AbortController();
  const copiedProviderIds = new Set<string>();
  const controller = pending;
  render('Loading approved registry choices…');
  void readRegistrationRegistry(request, controller.signal).then((result) => {
    if (stopped || pending !== controller) return;
    pending = undefined;
    if (result.state === 'ready') {
      if (seed) {
        const fresh = result.data;
        const approved =
          seed.providers.every((provider) =>
            fresh.providers.some(
              (current) =>
                current.id === provider.id &&
                current.kind === provider.kind &&
                current.origin === provider.origin,
            ),
          ) &&
          seed.routes.every((route) =>
            route.candidates.every((candidate) =>
              fresh.mappings.some(
                (mapping) =>
                  mapping.alias === route.alias &&
                  mapping.transportProviderId === candidate.transportProviderId &&
                  mapping.providerId === candidate.providerId &&
                  mapping.upstreamModelId === candidate.upstreamModelId &&
                  mapping.providerSlug === candidate.providerSlug,
              ),
            ),
          );
        if (!approved) {
          seed = undefined;
          sourceRevision = undefined;
          render(
            'Copy blocked: source destinations no longer match current approvals. No draft or choices retained. Cancel and refresh, or create a blank revision.',
            true,
          );
          return;
        }
        for (const provider of seed.providers) copiedProviderIds.add(provider.id);
        routes = seed.routes.map((route) => ({
          id: route.id,
          alias: route.alias,
          strategy: 'administrator-priority',
          candidates: route.candidates.map((candidate) => ({ ...candidate })),
          research: { enabled: false, environment: 'research', sharePrompt: false },
        }));
        seed = undefined;
      }
      registry = result.data;
      render('Select approved routes. All routes start with private, disabled research settings.');
      return;
    }
    const copying = sourceRevision !== undefined;
    seed = undefined;
    sourceRevision = undefined;
    if (result.state === 'denied' || result.state === 'unauthenticated') {
      actions.denied(result.state);
      return;
    }
    render(
      copying
        ? 'Copy blocked: approved registry unavailable or invalid. No choices or draft retained. Cancel and refresh before trying again.'
        : 'Approved registry unavailable. No choices or draft retained. Cancel and refresh before trying again.',
      true,
    );
  });
  return {
    dispose() {
      stopped = true;
      ++epoch;
      pending?.abort();
      pending = undefined;
      registry = undefined;
      seed = undefined;
      sourceRevision = undefined;
      copiedProviderIds.clear();
      routes = [];
      priorities.clear();
      clearFields();
      root.replaceChildren();
    },
  };
}
