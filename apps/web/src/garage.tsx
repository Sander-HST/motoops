import { useCallback, useEffect, useState } from "react";
import { GraphQLRequestError, graphqlClient } from "./graphql/client";
import { MotorcyclesListOperation } from "./graphql/operations";
import type { MotorcyclesListQuery } from "./graphql/generated";
import { Button } from "./components/ui/button";

export function Garage() {
  const [motorcycles, setMotorcycles] = useState<
    MotorcyclesListQuery["motorcyclesList"] | null
  >(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadMotorcycles = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await graphqlClient.request(MotorcyclesListOperation, {});
      setMotorcycles(result.motorcyclesList);
    } catch (cause) {
      setError(
        cause instanceof GraphQLRequestError
          ? cause.message
          : "Unable to load your motorcycles.",
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadMotorcycles();
  }, [loadMotorcycles]);

  return (
    <section>
      <p className="text-xs font-bold uppercase tracking-[0.18em] text-[#a64c21]">
        Your workshop
      </p>
      <h1 className="mt-3 text-4xl font-bold tracking-tight">My garage</h1>
      <div className="mt-8 rounded-xl border border-[#d6dfd7] bg-white p-8">
        {loading ? (
          <p role="status" className="text-[#526257]">
            Loading your motorcycles…
          </p>
        ) : error ? (
          <div role="alert">
            <p className="text-[#7b3518]">{error}</p>
            <Button
              className="mt-4"
              variant="outline"
              onClick={loadMotorcycles}
            >
              Try again
            </Button>
          </div>
        ) : motorcycles?.length ? (
          <ul aria-label="Your motorcycles" className="grid gap-3">
            {motorcycles.map((motorcycle) => (
              <li
                key={motorcycle.id}
                className="rounded-lg border border-[#d6dfd7] p-4 font-semibold"
              >
                {motorcycle.name}
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-[#526257]">
            No motorcycles yet. Your garage is ready when you are.
          </p>
        )}
      </div>
    </section>
  );
}
