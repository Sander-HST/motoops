import { Button } from "./ui/button";

export function LoadingState() {
  return (
    <div
      role="status"
      className="rounded-xl border border-[#d6dfd7] bg-white p-8"
    >
      Loading your workshop…
    </div>
  );
}

export function ErrorState({ retry }: { retry: () => void }) {
  return (
    <div
      role="alert"
      className="rounded-xl border border-[#d6dfd7] bg-white p-8"
    >
      <h1 className="text-xl font-bold">Something went wrong</h1>
      <p className="mt-2 text-[#526257]">
        We couldn’t load this page. Please try again.
      </p>
      <Button className="mt-5" variant="outline" onClick={retry}>
        Try again
      </Button>
    </div>
  );
}
