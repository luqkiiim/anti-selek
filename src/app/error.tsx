"use client";

import { RetryPage } from "@/components/product/RetryPage";

export default function Error({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return <RetryPage retry={reset} />;
}
