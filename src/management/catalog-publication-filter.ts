import type { CatalogModel } from './catalog-client.ts';

export type PublicationField = 'parameter';
function labels(model: CatalogModel, field: PublicationField): readonly string[] {
  if (field === 'parameter') return model.supported_parameters ?? [];
  return [];
}
/** Only the already-authorized publication; exact future labels are not normalized. */
export function publicationOptions(
  models: readonly CatalogModel[],
  field: PublicationField,
): readonly string[] {
  return [...new Set(models.flatMap((model) => [...labels(model, field)]))].sort();
}
export function matchesPublication(
  model: CatalogModel,
  selection: Readonly<Record<PublicationField, string>>,
): boolean {
  return (['parameter'] as const).every(
    (field) => selection[field] === '' || labels(model, field).includes(selection[field]),
  );
}
