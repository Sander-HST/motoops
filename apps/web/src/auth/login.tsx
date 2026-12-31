import { useEffect, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useAuth } from "./provider";
import { Button } from "../components/ui/button";

export function LoginPage() {
  const { adapter, status, error, signIn, session } = useAuth();
  const navigate = useNavigate();
  const [subject, setSubject] = useState("");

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
          Signed in{session?.subject ? ` as ${session.subject}` : ""}.
        </p>
      )}
      {import.meta.env.DEV && adapter.mode === "mock" ? (
        <form
          className="mt-6 grid gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            void signIn(subject);
          }}
        >
          <label className="grid gap-2 text-sm font-semibold" htmlFor="subject">
            Development user
            <input
              id="subject"
              type="text"
              autoComplete="off"
              required
              pattern="[-A-Za-z0-9_]{1,64}"
              value={subject}
              onChange={(event) => setSubject(event.target.value)}
              className="min-h-11 rounded-md border border-[#b8c5bb] px-3 font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#ce662f]"
            />
          </label>
          <Button type="submit" disabled={status === "loading"}>
            Sign in with local mock user
          </Button>
          <p className="text-xs leading-relaxed text-[#66766b]">
            Local development only. This value selects an isolated synthetic
            user; it is not an authentication credential.
          </p>
        </form>
      ) : adapter.mode === "oidc" ? (
        <div className="mt-6 grid gap-3">
          <Button
            type="button"
            disabled={status === "loading"}
            onClick={() => void signIn(adapter.consumeReturnTo())}
          >
            Continue with Cognito
          </Button>
          <p className="text-xs leading-relaxed text-[#66766b]">
            You will be redirected to your configured identity provider.
          </p>
        </div>
      ) : status !== "error" ? (
        <p
          role="alert"
          className="mt-5 rounded-md bg-[#fff4ec] p-3 text-sm text-[#7b3518]"
        >
          {error || "Production sign-in configuration is missing or invalid."}
        </p>
      ) : null}
    </section>
  );
}
