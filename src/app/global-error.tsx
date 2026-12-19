"use client";

import "@fontsource/nunito-sans/400.css";
import "@fontsource/nunito-sans/800.css";
import { RetryPage } from "@/components/product/RetryPage";

export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body style={{ margin: 0 }}>
        <RetryPage retry={reset} />
      </body>
    </html>
  );
}
