import type { CatalogField } from "@ringkeeper/catalog";

/** The fields to show now: one that belongs to a tick box is left out until that's ticked. */
export function shownFields(fields: CatalogField[], value: (id: string) => string | undefined): CatalogField[] {
  return fields.filter((f) => !f.onlyWith || value(f.onlyWith) === "on");
}
