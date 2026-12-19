"use client";

import { AccountPage } from "@/components/product/AccountPage";
import styles from "@/components/product/AccountPage.module.css";
import Link from "next/link";
import { useState } from "react";
import { FlashMessage } from "@/components/ui/chrome";

const GENERIC_SUCCESS_MESSAGE =
  "If that email belongs to a claimed account, we've sent a reset link.";

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState("");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [loading, setLoading] = useState(false);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError("");
    setSuccess("");
    setLoading(true);

    try {
      const response = await fetch("/api/auth/forgot-password", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ email }),
      });

      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        setError(
          typeof data.error === "string"
            ? data.error
            : "Failed to send reset email"
        );
        return;
      }

      setSuccess(
        typeof data.message === "string"
          ? data.message
          : GENERIC_SUCCESS_MESSAGE
      );
    } catch {
      setError("Failed to send reset email");
    } finally {
      setLoading(false);
    }
  };

  return (
    <AccountPage title="Forgot password" eyebrow="Account recovery">
      <p className={styles.description}>Enter your email to request a reset link. If you signed up with Google, use Google to sign in.</p>
      <div className={styles.messages}>
        {error ? <FlashMessage tone="error">{error}</FlashMessage> : null}
        {success ? (
          <FlashMessage tone="success">{success}</FlashMessage>
        ) : null}
      </div>

      <form onSubmit={handleSubmit} className={styles.form}>
        <label className={styles.fieldLabel}>
          <span>Email</span>
          <input
            type="email"
            autoComplete="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            className={styles.field}
            required
          />
        </label>

        <button
          type="submit"
          disabled={loading}
          className={styles.primaryButton}
        >
          {loading ? "Sending..." : "Email reset link"}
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
