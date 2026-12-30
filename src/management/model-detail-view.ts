import type { CatalogModel } from './catalog-client.ts';
import type { CatalogElement } from './catalog-view.ts';

/** Already-decoded publication only. No calculations, HTML, URLs or authority. */
export function renderPublishedModelDetails(root: CatalogElement, model: CatalogModel) {
  const element = (tag: string, text?: string, className?: string) => {
    const node = root.ownerDocument.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className !== undefined) node.setAttribute('class', className);
    return node;
  };
  const scalar = (value: string | number | null | undefined) =>
    value === undefined
      ? 'Not published'
      : value === null
        ? 'Unknown'
        : value === ''
          ? 'Empty'
          : String(value);
  const labels = (value: readonly string[] | undefined) =>
    value === undefined
      ? 'Not published'
      : value.length === 0
        ? 'None published'
        : value.join(', ');
  const rows: readonly (readonly [string, string])[] = [
    ['Model ID', model.id],
    ['Published by', model.owned_by],
    ['Created (Unix seconds)', String(model.created)],
    ['Name', scalar(model.name)],
    ['Description', scalar(model.description)],
    ['Context length (tokens)', scalar(model.context_length)],
    ['Supported parameters', labels(model.supported_parameters)],
    ['Provider context length (tokens)', scalar(model.top_provider?.context_length)],
    ['Provider maximum output (tokens)', scalar(model.top_provider?.max_completion_tokens)],
    ['Prompt base price (USD/token)', scalar(model.pricing?.prompt)],
    ['Completion base price (USD/token)', scalar(model.pricing?.completion)],
  ];
  const card = element('div', undefined, 'og-card');
  const details = element('dl', undefined, 'og-meta-grid');
  for (const [label, text] of rows) {
    const pair = element('div', undefined, 'og-meta-pair');
    const term = element('dt', label, 'og-meta-term');
    const value = element('dd', text);
    // Preserve exact class for Description so strict CSP & existing tests pass.
    value.setAttribute(
      'class',
      label === 'Description' ? 'management-model-description' : 'og-meta-value',
    );
    pair.append(term, value);
    details.append(pair);
  }
  const notices = element('div', undefined, 'og-banner og-banner-neutral');
  notices.append(
    element(
      'p',
      'Published metadata only; not effective routing limits or guaranteed capabilities.',
      'og-muted',
    ),
    element('p', 'Published base prices only; not estimated or billed request costs.', 'og-muted'),
  );
  card.append(notices, details);
  return [card];
}
