"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { serverErrorTitle } from "@/shared/server-error";
import ServerErrorView from "./error-view";

// Never render raw exception messages or stack traces; only pass the opaque Next.js digest.
export default function AppError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();

  function retry() {
    startTransition(() => {
      router.refresh();
      reset();
    });
  }

  return (
    <>
      <title>{serverErrorTitle}</title>
      <meta name="robots" content="noindex, nofollow" />
      <ServerErrorView
        digest={error?.digest}
        pending={pending}
        onRetry={retry}
      />
    </>
  );
}
