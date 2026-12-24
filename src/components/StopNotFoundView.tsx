import { useStoredPreference } from "../hooks/stored-preference";
import type { RecentStop } from "../lib/recent-stops";
import { savedStops as savedStopsPreference } from "../lib/saved-stops";
import { navigateTo, routePaths } from "../routing";
import { network } from "../networks/network";
import { StopSearch } from "./StopSearch";

/**
 * A stop is the one level with nothing beneath it, so it is the only genuine dead end. A provider
 * read that failed is not that dead end: nothing was learned about the stop, so the view says so
 * and offers the read again rather than claiming the stop does not exist.
 */
export function StopNotFoundView({
  isFailed,
  onRetry,
  searchInputRef,
  recentStops,
}: {
  isFailed: boolean;
  onRetry: () => void;
  searchInputRef?: React.Ref<HTMLInputElement>;
  recentStops?: readonly RecentStop[];
}) {
  const savedStops = useStoredPreference(savedStopsPreference);
  return (
    <section className="stop-not-found-view">
      {isFailed ? (
        <>
          <h1>Haltestelle nicht erreichbar</h1>
          <p>
            Diese Haltestelle ließ sich gerade nicht vom {network.operator.name}-Feed lesen — ob es
            sie gibt, ist damit nicht gesagt. Ein erneuter Versuch kann helfen.
          </p>
          <div className="stop-not-found-view-actions">
            <button onClick={onRetry}>Erneut versuchen</button>
            <button
              className="stop-not-found-view-secondary"
              onClick={() => navigateTo(routePaths.home())}
            >
              Zur Startseite
            </button>
          </div>
        </>
      ) : (
        <>
          <h1>Haltestelle nicht gefunden</h1>
          <p>Zu dieser Adresse gibt es keine Haltestelle.</p>
          <StopSearch inputRef={searchInputRef} recentStops={recentStops} savedStops={savedStops} />
          <button
            className="stop-not-found-view-secondary"
            onClick={() => navigateTo(routePaths.home())}
          >
            Zur Startseite
          </button>
        </>
      )}
    </section>
  );
}
