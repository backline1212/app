import { Link } from "react-router-dom";
import { PlusIcon } from "../../../components/icons";
import { AllClearArt, EmptyArt } from "../../../components/illustrations";

/** An empty ticket list: a large centred scene, what it means, and where to go next. */
export function TicketsEmpty({ slug, narrowed, title, text, onShowAll, canCreate, onNew }: {
  slug: string;
  /** Filters are hiding the tickets, rather than there being none. */
  narrowed: boolean;
  title: string;
  text: string;
  onShowAll?: () => void;
  canCreate: boolean;
  onNew: () => void;
}) {
  const next = [
    { to: `/w/${slug}/tickets?view=all&assignee=unassigned&open=1`, title: "Pick up a ticket", detail: "Open tickets that have no owner" },
    { to: `/w/${slug}`, title: "Share a review link", detail: "Clients comment without an account" },
    { to: `/w/${slug}/activity`, title: "See what changed", detail: "Recent comments and status moves" },
  ];
  return (
    <div className="bl-allclear">
      {narrowed ? <span className="bl-allclear-small"><EmptyArt kind="search" /></span> : <AllClearArt />}
      <h2>{title}</h2>
      <p>{text}</p>
      <div className="bl-allclear-actions">
        {onShowAll && (
          <button type="button" className="bl-quiet" onClick={onShowAll}>
            {narrowed ? "Clear filters" : "Show everyone's tickets"}
          </button>
        )}
        <button type="button" className="bl-button" disabled={!canCreate} title={canCreate ? "Create a team ticket" : "Needs editor access on an active project"} onClick={onNew}>
          <PlusIcon width={14} height={14} /> New ticket
        </button>
      </div>
      {!narrowed && (
        <nav className="bl-allclear-next" aria-label="What to do next">
          {next.map((item) => (
            <Link key={item.title} to={item.to}>
              <strong>{item.title}<i aria-hidden="true">→</i></strong>
              <small>{item.detail}</small>
            </Link>
          ))}
        </nav>
      )}
    </div>
  );
}
