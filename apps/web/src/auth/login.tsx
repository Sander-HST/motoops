import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useAuth } from "./provider";
import { Button } from "../components/ui/button";

export function LoginPage() {
  const { adapter, status, error, signIn, session } = useAuth();
  const navigate = useNavigate();
  const [email, setEmail] = useState("");

  useEffect(() => {
    if (status === "authenticated") void navigate({ to: "/" });
  }, [navigate, status]);

  return (
    <section className="mx-auto max-w-lg rounded-xl border border-[#d6dfd7] bg-white p-8">
      <p className="text-xs font-bold uppercase tracking-[0.18em] text-[#a64c21]">
        Your workshop
      </p>
      <h1 className="mt-3 text-3xl font-bold tracking-tight">Sign in</h1>
      <p className="mt-3 leading-relaxed text-[#526257]">
        Sign in to access your private motorcycle workshop.
      </p>
      {status === "expired" && (
        <p
          role="alert"
          className="mt-5 rounded-md bg-[#fff4ec] p-3 text-sm text-[#7b3518]"
        >
          Your session expired. Please sign in again.
        </p>
      )}
      {status === "error" && error && (
        <p
          role="alert"
          className="mt-5 rounded-md bg-[#fff4ec] p-3 text-sm text-[#7b3518]"
        >
          {error}
        </p>
      )}
      {status === "authenticated" && (
        <p role="status" className="mt-5 text-sm text-[#526257]">
          Signed in{session?.user.email ? ` as ${session.user.email}` : ""}.
        </p>
      )}
      {adapter.mode === "local" ? (
        <form
          className="mt-6 grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void signIn(email);
          }}
        >
          <label className="grid gap-2 text-sm font-semibold" htmlFor="email">
            Email address
            <input
              id="email"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              className="min-h-11 rounded-md border border-[#b8c5bb] px-3 font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#ce662f]"
            />
          </label>
          <Button type="submit" disabled={status === "loading"}>
            Use local development login
          </Button>
          <p className="text-xs leading-relaxed text-[#66766b]">
            Development only. This local identity is not accepted as a
            production credential.
          </p>
        </form>
      ) : adapter.mode === "cognito" ? (
        <Button
          className="mt-6 w-full"
          onClick={() => void signIn()}
          disabled={status === "loading"}
        >
          Continue with Cognito
        </Button>
      ) : (
        !error && (
          <p
            role="alert"
            className="mt-5 rounded-md bg-[#fff4ec] p-3 text-sm text-[#7b3518]"
          >
            Authentication is not configured for this environment.
          </p>
        )
      )}
    </section>
  );
}
