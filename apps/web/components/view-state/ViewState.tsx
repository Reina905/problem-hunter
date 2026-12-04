import type { ReactNode } from "react";
import type { ClientError } from "../../lib/client-error";
import { Skeleton, type SkeletonVariant } from "./Skeleton";

export interface ViewStateAction {
  readonly label: string;
  readonly href: string;
}

export type ViewStateProps =
  | {
      readonly state: "loading";
      /** Accessible name of the busy region, for example "Loading results". */
      readonly label: string;
      /** Skeleton that reserves the space of the expected content. */
      readonly skeleton?: ReactNode;
      /** Shape of the default skeleton when `skeleton` is not given. Defaults to `page`. */
      readonly variant?: SkeletonVariant;
      readonly count?: number;
    }
  | {
      readonly state: "empty";
      readonly title: string;
      /** Explanation of why there is nothing to show. */
      readonly explanation: string;
      /** The next step the user can take. */
      readonly next: ViewStateAction;
    }
  | {
      readonly state: "error";
      /** Only the kind and fixed message are used; no server text is ever shown. */
      readonly error: ClientError;
      /** Called once per activation of the retry control. */
      readonly onRetry: () => void;
    }
  | {
      readonly state: "unavailable";
      readonly title: string;
      readonly explanation: string;
      readonly next?: ViewStateAction;
      /** Adds the link to Home, for the shared not-found message (Requirement 31.3). */
      readonly home?: boolean;
    };

const NOT_FOUND_MESSAGE = "We could not find that, or you do not have access to it.";

function Links({ extra }: { readonly extra: ViewStateAction }) {
  return (
    <p>
      <a href={extra.href}>{extra.label}</a>
    </p>
  );
}

/**
 * The four states of a data view (Requirement 31). The success state is the
 * caller's own content, rendered when none of these applies.
 */
export function ViewState(props: ViewStateProps) {
  switch (props.state) {
    case "loading":
      return (
        <div
          role="status"
          aria-busy="true"
          aria-label={props.label}
          className="view-state view-state-loading"
        >
          {props.skeleton ?? (
            <Skeleton
              variant={props.variant ?? "page"}
              {...(props.count === undefined ? {} : { count: props.count })}
            />
          )}
          <span className="visually-hidden">{props.label}</span>
        </div>
      );
    case "empty":
      return (
        <section className="view-state view-state-empty" aria-label={props.title}>
          <h2>{props.title}</h2>
          <p>{props.explanation}</p>
          <Links extra={props.next} />
        </section>
      );
    case "unavailable":
      return (
        <section className="view-state view-state-unavailable" aria-label={props.title}>
          <h2>{props.title}</h2>
          <p>{props.explanation}</p>
          {props.home === true || props.next ? (
            <p>
              {props.home === true ? <a href="/">Go to Home</a> : null}
              {props.home === true && props.next ? " " : null}
              {props.next ? <a href={props.next.href}>{props.next.label}</a> : null}
            </p>
          ) : null}
        </section>
      );
    case "error": {
      const { error, onRetry } = props;
      // One message for both kinds, so nothing reveals whether a session exists (31.3).
      const hidesExistence = error.kind === "not_found" || error.kind === "authentication";
      const message = hidesExistence ? NOT_FOUND_MESSAGE : error.message;
      return (
        <section role="alert" className="view-state view-state-error" data-error-kind={error.kind}>
          <p>{message}</p>
          <button type="button" onClick={onRetry}>
            Try again
          </button>
          {hidesExistence ? (
            <p>
              <a href="/">Go to Home</a> <a href="/discover">Discover a problem</a>
            </p>
          ) : null}
        </section>
      );
    }
  }
}
