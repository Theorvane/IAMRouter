import type { UsageRecord } from '../usage/record-usage.ts';
import type { CatalogElement } from './catalog-view.ts';

/** Counts from validated ledger rows in the current page. */
export function summarizeUsageOutcomes(records: readonly UsageRecord[]) {
  const requestIds = new Set<string>();
  const outcomes = { succeeded: 0, failed: 0, unknown: 0 };
  for (const record of records) {
    requestIds.add(record.requestId);
    outcomes[record.outcome] += 1;
  }
  return { requests: requestIds.size, ...outcomes };
}

type Amount = { units: bigint; scale: number };

// Inputs are validated ledger decimal strings. Never round money through Number.
function totals(records: readonly UsageRecord[], key: 'estimatedCost' | 'upstreamBilledCost') {
  const currencies = new Map<string, Amount>();
  for (const record of records) {
    const cost = record[key];
    if (!cost) continue;
    const [whole, fraction = ''] = cost.amountDecimal.split('.');
    const units = BigInt(whole + fraction);
    const previous = currencies.get(cost.currency) ?? { units: 0n, scale: 0 };
    const scale = Math.max(previous.scale, fraction.length);
    currencies.set(cost.currency, {
      units:
        previous.units * 10n ** BigInt(scale - previous.scale) +
        units * 10n ** BigInt(scale - fraction.length),
      scale,
    });
  }
  return (
    [...currencies.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([currency, { units, scale }]) => {
        const digits = units.toString().padStart(scale + 1, '0');
        const decimal =
          scale === 0
            ? digits
            : `${digits.slice(0, -scale)}.${digits.slice(-scale)}`
                .replace(/0+$/u, '')
                .replace(/\.$/u, '');
        return `${decimal} ${currency}`;
      })
      .join('; ') || 'Unknown'
  );
}

/** Summary of already authorized, validated current-page rows only.
 * Duplicates stay included; no currency conversion or reconciliation is inferred.
 * The owning ready render controls the lifetime of these nodes and their rows.
 */
export function renderUsagePageSummary(
  document: CatalogElement['ownerDocument'],
  records: readonly UsageRecord[],
): CatalogElement {
  const el = (tag: string, text?: string, className?: string) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className !== undefined) node.setAttribute('class', className);
    return node;
  };
  const section = el('section', undefined, 'og-card');
  section.setAttribute('aria-label', 'Current page cost summary');
  const head = el('div', undefined, 'og-card-header');
  head.append(el('h2', 'Current page only — not an invoice or all-pages total', 'og-card-title'));
  const grid = el('div', undefined, 'og-kpi-grid');

  const estimated = records.filter((row) => row.estimatedCost !== null).length;
  const reported = records.filter((row) => row.upstreamBilledCost !== null).length;

  const tile = (label: string, lines: readonly string[]) => {
    const card = el('article', undefined, 'og-kpi-card');
    card.append(el('p', label, 'og-kpi-label'));
    for (const line of lines) card.append(el('p', line, 'og-kpi-line'));
    return card;
  };

  const outcomes = summarizeUsageOutcomes(records);
  grid.append(
    tile('Estimated cost', [
      `Estimated totals: ${totals(records, 'estimatedCost')}`,
      `Estimated cost coverage: ${estimated} of ${records.length} records`,
    ]),
    tile('Reported cost', [
      `Reported totals: ${totals(records, 'upstreamBilledCost')}`,
      `Reported cost coverage: ${reported} of ${records.length} records`,
    ]),
    tile('Usage availability', [
      `Records: ${records.length}`,
      ...(['reported', 'partial', 'missing', 'invalid'] as const).map(
        (state) =>
          `${state.charAt(0).toUpperCase()}${state.slice(1)} usage: ${records.filter((row) => row.usage.status === state).length}`,
      ),
    ]),
    tile('Recorded outcomes', [
      `Distinct requests: ${outcomes.requests}`,
      `Attempts succeeded: ${outcomes.succeeded}`,
      `Attempts failed: ${outcomes.failed}`,
      `Attempts unknown: ${outcomes.unknown}`,
    ]),
    tile('Accounting flags', [
      `Possibly billed: ${records.filter((row) => row.possiblyBilled).length}`,
      `Possible duplicates: ${records.filter((row) => row.possibleDuplicate).length} (included, not deduplicated)`,
    ]),
  );

  section.append(head, grid);
  return section;
}
