// A setting that's one tick box ("Allow sending"), in the forms that add and edit a tool.
import type { CatalogField } from "@ringkeeper/catalog";

export function TickField(props: { field: CatalogField; on: boolean; onChange: (on: boolean) => void }) {
  return (
    <fieldset className="choice access one">
      <label>
        <input type="checkbox" checked={props.on} onChange={(e) => props.onChange(e.target.checked)} />
        <span>
          {props.field.label}
          {props.field.help && <span className="hint">{props.field.help}</span>}
        </span>
      </label>
    </fieldset>
  );
}
