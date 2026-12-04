import { KindMarker } from "./KindMarker";
import { KIND_MARKERS, KIND_ORDER, STATUS_BADGES, STATUS_ORDER } from "./label-tables.ts";
import { StatusBadge } from "./StatusBadge";
import "./labels.css";

export interface LegendProps {
  /** Lets other views link to the legend (Requirement 20.8). */
  readonly id?: string;
}

export function Legend({ id = "legend" }: LegendProps) {
  return (
    <details id={id} className="legend">
      <summary>Legend: content labels and audit statuses</summary>
      <h3>Content labels</h3>
      <ul>
        {KIND_ORDER.map((kind) => (
          <li key={kind}>
            <KindMarker kind={kind} /> {KIND_MARKERS[kind].description}
          </li>
        ))}
      </ul>
      <h3>Audit statuses</h3>
      <p>
        The audit is an automated check. A Verified status is not a guarantee that a claim is true.
      </p>
      <ul>
        {STATUS_ORDER.map((status) => (
          <li key={status}>
            <StatusBadge status={status} /> {STATUS_BADGES[status].description}
          </li>
        ))}
      </ul>
    </details>
  );
}
