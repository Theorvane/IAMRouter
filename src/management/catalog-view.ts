import { mountManagementBoundaryView } from './boundary-view.ts';
import {
  matchesPublication,
  type PublicationField,
  publicationOptions,
} from './catalog-publication-filter.ts';
import type { ManagementCatalogSnapshot } from './catalog-session.ts';
import { renderPublishedModelDetails } from './model-detail-view.ts';

const releaseView = new WeakMap<CatalogElement, () => void>();

export interface CatalogElement {
  textContent: string | null;
  value?: string;
  ownerDocument: { createElement(tag: string): CatalogElement };
  setAttribute(name: string, value: string): void;
  append(...nodes: CatalogElement[]): void;
  replaceChildren(...nodes: CatalogElement[]): void;
  addEventListener(
    type: string,
    listener: (event?: { preventDefault(): void; readonly key?: string }) => void,
  ): void;
  focus(): void;
}
export type CatalogViewState = ManagementCatalogSnapshot;
export interface CatalogActions {
  list(): void;
  detail(alias: string): void;
  retry?(): void;
}

/** Native buttons preserve keyboard activation; untrusted values enter textContent only. */
export function renderCatalogView(
  root: CatalogElement,
  value: CatalogViewState,
  actions: CatalogActions,
  moveFocus = false,
): void {
  releaseView.get(root)?.();
  releaseView.delete(root);
  let active = true;
  const controls: CatalogElement[] = [];
  releaseView.set(root, () => {
    active = false;
    for (const control of controls) control.value = '';
  });
  if (value.state === 'disposed') {
    root.replaceChildren();
    return;
  }
  const element = (tag: string, text?: string, className?: string) => {
    const node = root.ownerDocument.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className !== undefined) node.setAttribute('class', className);
    return node;
  };
  const button = (text: string, click: () => void, className?: string) => {
    const node = element('button', text, className);
    node.setAttribute('type', 'button');
    node.addEventListener('click', () => {
      if (active) click();
    });
    return node;
  };
  if (value.state === 'unauthenticated' || value.state === 'expired' || value.state === 'denied') {
    mountManagementBoundaryView(root, value.state);
    return;
  }
  const section = element('section', undefined, 'og-page-section');
  section.setAttribute('aria-label', 'Models available to your identity');
  const header = element('div', undefined, 'og-page-header');
  const headerCopy = element('div', undefined, 'og-page-header-copy');
  const title = element('h1', 'Models available to your identity', 'og-page-title');
  title.setAttribute('tabindex', '-1');
  headerCopy.append(
    title,
    element(
      'p',
      'Authorized model publication metadata. Informational only; not live provider capability, health, or permission to execute.',
      'og-page-desc',
    ),
  );
  header.append(headerCopy);
  section.append(header);

  if (
    value.state === 'loading' ||
    value.state === 'idle' ||
    value.state === 'unavailable' ||
    value.state === 'missing'
  ) {
    const isLoading = value.state === 'loading' || value.state === 'idle';
    const message = element(
      'p',
      isLoading
        ? 'Loading models…'
        : value.state === 'missing'
          ? 'Model not found.'
          : 'Model catalog unavailable. Try again later.',
      isLoading ? 'og-banner og-banner-info' : 'og-banner og-banner-danger',
    );
    message.setAttribute('role', isLoading ? 'status' : 'alert');
    section.append(message);
    if (!isLoading) {
      const actionRow = element('div', undefined, 'og-action-row');
      if (value.state === 'unavailable' && actions.retry)
        actionRow.append(button('Retry model lookup', actions.retry, 'og-btn-primary'));
      actionRow.append(button('Back to models', actions.list, 'og-btn-primary'));
      section.append(actionRow);
    }
  } else if (value.state === 'list' || value.state === 'empty') {
    const headerActions = element('div', undefined, 'og-page-actions');
    headerActions.append(button('Refresh models', actions.list, 'og-btn-primary'));
    header.append(headerActions);

    if (value.state !== 'list' || value.models.length === 0) {
      const emptyCard = element('div', undefined, 'og-empty-card');
      const empty = element('p', 'No models available to your identity.', 'og-card-title');
      empty.setAttribute('role', 'status');
      emptyCard.append(empty);
      section.append(emptyCard);
    } else {
      const filterCard = element('div', undefined, 'og-card');
      const filterGrid = element('div', undefined, 'og-filter-grid');

      const label = element('label', 'Search models', 'og-field');
      const search = element('input');
      search.setAttribute('type', 'search');
      search.setAttribute('placeholder', 'Model ID, publisher, name or description');
      label.append(search);
      controls.push(search);
      filterGrid.append(label);

      const selection: Record<PublicationField, string> = { parameter: '' };
      for (const [field, name] of [['parameter', 'Published supported parameter']] as const) {
        const wrapper = element('label', name, 'og-field');
        const select = element('select');
        select.setAttribute('aria-label', name);
        const all = element('option', 'Any (including unpublished)');
        all.setAttribute('value', '');
        select.append(all);
        for (const option of publicationOptions(value.models, field)) {
          const item = element('option', option);
          item.setAttribute('value', option);
          select.append(item);
        }
        select.value = '';
        select.addEventListener('change', () => {
          if (!active) return;
          selection[field] = select.value ?? '';
          filter();
        });
        controls.push(select);
        wrapper.append(select);
        filterGrid.append(wrapper);
      }

      const listCard = element('div', undefined, 'og-card');
      const list = element('ul', undefined, 'og-record-list');
      const status = element('p', undefined, 'og-muted');
      status.setAttribute('role', 'status');
      let generation = 0;
      const filter = () => {
        if (!active) return;
        const current = ++generation;
        const query = (search.value ?? '').trim().toLowerCase();
        const models = value.models.filter(
          (model) =>
            matchesPublication(model, selection) &&
            [model.id, model.owned_by, model.name, model.description].some((text) =>
              text?.toLowerCase().includes(query),
            ),
        );
        list.replaceChildren();
        for (const model of models) {
          const row = element('li', undefined, 'og-record-item og-model-item');
          const idButton = button(model.id, () => {
            if (generation === current) actions.detail(model.id);
          });
          const headerMeta = element('div', undefined, 'og-model-head-meta');
          if (model.name !== undefined) {
            headerMeta.append(element('p', model.name, 'og-card-title'));
          }
          const healthTrack = element('span', undefined, 'og-no-data-track');
          healthTrack.append(
            element('span', undefined, 'og-no-data-bar'),
            element('span', 'Live health: unknown'),
          );
          headerMeta.append(healthTrack);
          row.append(idButton, headerMeta);
          if (model.description !== undefined) {
            const description = element(
              'p',
              model.description === '' ? 'Empty description' : model.description,
              'management-model-description og-muted',
            );
            row.append(description);
          }
          const meta = element('dl', undefined, 'og-meta-grid');
          const addMeta = (term: string, textValue: string) => {
            const pair = element('div', undefined, 'og-meta-pair');
            pair.append(
              element('dt', term, 'og-meta-term'),
              element('dd', textValue, 'og-meta-value'),
            );
            meta.append(pair);
          };
          addMeta('Published by', model.owned_by);
          addMeta(
            'Context (tokens)',
            model.context_length === undefined
              ? 'Not published'
              : model.context_length === null
                ? 'Unknown'
                : String(model.context_length),
          );
          row.append(meta);
          list.append(row);
        }
        status.textContent = models.length
          ? `${models.length} models shown.`
          : 'No matching models.';
      };
      search.addEventListener('input', filter);
      filter();

      const filterActions = element('div', undefined, 'og-action-row');
      filterActions.append(
        button('Clear model filters', () => {
          search.value = '';
          selection.parameter = '';
          for (const control of controls) control.value = '';
          filter();
          search.focus();
        }),
        status,
      );
      filterCard.append(
        filterGrid,
        filterActions,
        element(
          'p',
          'Filters inspect this authorized publication only, not live provider capability or permission to execute.',
          'og-muted',
        ),
      );
      listCard.append(list);
      section.append(filterCard, listCard);
    }
  } else if (value.state === 'detail') {
    const headerActions = element('div', undefined, 'og-page-actions');
    headerActions.append(button('Back to models', actions.list));
    header.append(headerActions);
    const model = value.model;
    section.append(...renderPublishedModelDetails(root, model));
  }
  root.replaceChildren(section);
  if (moveFocus && value.state !== 'loading' && value.state !== 'idle') title.focus();
}
