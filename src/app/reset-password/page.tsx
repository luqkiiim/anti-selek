"use client";

import { AccountPage, AccountLoading } from "@/components/product/AccountPage";
import styles from "@/components/product/AccountPage.module.css";
import Link from "next/link";
import { Suspense, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { FlashMessage } from "@/components/ui/chrome";

function ResetPasswordForm() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const token = searchParams.get("token") ?? "";

  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  const missingToken = token.trim().length === 0;

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");

    if (missingToken) {
      setError("Reset link is invalid or expired");
      return;
    }
    if (password !== confirmPassword) {
      setError("Passwords do not match");
      return;
    }

    setLoading(true);

    try {
      const response = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          token,
          password,
        }),
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(
          typeof data.error === "string"
            ? data.error
            : "Failed to reset password"
        );
        return;
      }

      router.push("/signin?passwordReset=true");
      router.refresh();
    } catch {
      setError("Failed to reset password");
    } finally {
      setLoading(false);
    }
  };

  return (
    <AccountPage title="Reset password" eyebrow="Account recovery">
      <p className={styles.description}>Use at least 8 characters. This changes your password for all clubs.</p>
      <div className={styles.messages}>
        {missingToken ? (
          <FlashMessage tone="error">
            Reset link is invalid or expired
          </FlashMessage>
        ) : null}
        {error ? <FlashMessage tone="error">{error}</FlashMessage> : null}
      </div>

      <form onSubmit={handleSubmit} className={styles.form}>
        <label className={styles.fieldLabel}>
          <span>New password</span>
          <input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            className={styles.field}
            minLength={8}
            autoComplete="new-password"
            required
          />
        </label>

        <label className={styles.fieldLabel}>
          <span>Confirm password</span>
          <input
            type="password"
            value={confirmPassword}
            onChange={(event) => setConfirmPassword(event.target.value)}
            className={styles.field}
            minLength={8}
            autoComplete="new-password"
            required
          />
        </label>

        <button
          type="submit"
          disabled={loading || missingToken}
          className={styles.primaryButton}
        >
          {loading ? "Saving..." : "Save new password"}
        </button>
      </form>

      <p className={styles.footer}>
        <Link
          href="/signin"
          className={styles.link}
        >
          Back to sign in
        </Link>
      </p>
    </AccountPage>
  );
}

export default function ResetPasswordPage() {
  return (
    <Suspense fallback={<AccountLoading>Loading password reset…</AccountLoading>}>
      <ResetPasswordForm />
    </Suspense>
  );
}
