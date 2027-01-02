import { useCallback, useEffect, useRef, useState } from "react";
import { useAuth } from "./auth/provider";
import {
  GraphQLRequestError,
  graphqlClient,
  StaleSessionError,
} from "./graphql/client";
import { MotorcyclesListOperation } from "./graphql/operations";
import type { MotorcyclesListQuery } from "./graphql/generated";
import { Button } from "./components/ui/button";

const pageSize = 100;

export function Garage() {
  const { session, status } = useAuth();
  const sessionId = session?.sessionId ?? null;
  const currentSessionId = useRef(sessionId);
  currentSessionId.current = sessionId;
  const [motorcycles, setMotorcycles] = useState<
    MotorcyclesListQuery["motorcyclesList"] | null
  >(null);
  const [dataSessionId, setDataSessionId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);

  const loadMotorcycles = useCallback(
    async (cursor: string | null = null) => {
      const requestSessionId = sessionId;
      setLoading(true);
      setError(null);
      try {
        const result = await graphqlClient.request(MotorcyclesListOperation, {
          cursor,
          limit: pageSize,
        });
        if (currentSessionId.current !== requestSessionId) return;
        setDataSessionId(requestSessionId);
        setMotorcycles((previous) =>
          cursor
            ? [...(previous ?? []), ...result.motorcyclesList]
            : result.motorcyclesList,
        );
        setNextCursor(
          result.motorcyclesList.length === pageSize
            ? (result.motorcyclesList.at(-1)?.cursor ?? null)
            : null,
        );
      } catch (cause) {
        if (
          currentSessionId.current !== requestSessionId ||
          cause instanceof StaleSessionError
        ) {
          return;
        }
        setError(
          cause instanceof GraphQLRequestError
            ? cause.message
            : "Unable to load your motorcycles.",
        );
      } finally {
        if (currentSessionId.current === requestSessionId) {
          setLoading(false);
        }
      }
    },
    [sessionId],
  );

  useEffect(() => {
    setDataSessionId(sessionId);
    setMotorcycles(null);
    setNextCursor(null);
    if (status !== "authenticated" || !sessionId) {
      setLoading(true);
      return;
    }
    void loadMotorcycles();
  }, [loadMotorcycles, sessionId, status]);

  const visibleMotorcycles = dataSessionId === sessionId ? motorcycles : null;

  return (
    <section>
      <p className="text-xs font-bold uppercase tracking-[0.18em] text-[#a64c21]">
        Your workshop
      </p>
      <h1 className="mt-3 text-4xl font-bold tracking-tight">My garage</h1>
      <div className="mt-8 rounded-xl border border-[#d6dfd7] bg-white p-8">
        {loading && !visibleMotorcycles ? (
          <p role="status" className="text-[#526257]">
            Loading your motorcycles…
          </p>
        ) : null}
        {visibleMotorcycles?.length ? (
          <ul aria-label="Your motorcycles" className="grid gap-3">
            {visibleMotorcycles.map((motorcycle) => (
              <li
                key={motorcycle.id}
                className="rounded-lg border border-[#d6dfd7] p-4 font-semibold"
              >
                {motorcycle.name}
              </li>
            ))}
          </ul>
        ) : visibleMotorcycles && !loading && !error ? (
          <p className="text-[#526257]">
            No motorcycles yet. Your garage is ready when you are.
          </p>
        ) : null}
        {error ? (
          <div role="alert">
            <p className="text-[#7b3518]">{error}</p>
            <Button
              className="mt-4"
              variant="outline"
              onClick={() => void loadMotorcycles(nextCursor)}
            >
              Try again
            </Button>
          </div>
        ) : nextCursor ? (
          <Button
            className="mt-4"
            variant="outline"
            disabled={loading}
            onClick={() => void loadMotorcycles(nextCursor)}
          >
            {loading ? "Loading…" : "Load more"}
          </Button>
        ) : null}
      </div>
    </section>
  );
}
