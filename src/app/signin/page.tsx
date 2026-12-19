"use client";

import { AccountPage, AccountLoading } from "@/components/product/AccountPage";
import styles from "@/components/product/AccountPage.module.css";
import Link from "next/link";
import { Suspense, useState } from "react";
import { signIn, useSession } from "next-auth/react";
import { useRouter, useSearchParams } from "next/navigation";

import { GoogleSignInButton } from "@/components/GoogleSignIn";
import { FlashMessage } from "@/components/ui/chrome";
import { getSafeCallbackUrl, isClubInvitationCallback, withCallbackUrl } from "@/lib/authCallback";

const googleErrors = new Map([
  ["password-only", "Use your Anti Selek password to sign in."],
  ["paused", "New Google signups and connections are paused. Sign in with your password or create an account with email."],
  ["failed", "Google sign-in couldn’t finish. Try again."],
]);

function SigninForm() {
  const { status: sessionStatus } = useSession();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const router = useRouter();
  const searchParams = useSearchParams();
  const registered = searchParams.get("registered");
  const passwordReset = searchParams.get("passwordReset");
  const googleError = googleErrors.get(searchParams.get("google") ?? "")
    || (searchParams.has("error") ? "Sign-in couldn’t finish. Try again." : "");
  const callbackUrl = getSafeCallbackUrl(
    searchParams.get("callbackUrl"),
    ""
  );
  const signupHref = withCallbackUrl("/signup", callbackUrl);
  const isClubInvite = isClubInvitationCallback(callbackUrl);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (loading || sessionStatus === "loading") return;

    setError("");
    setLoading(true);

    try {
      const result = await signIn("credentials", {
        email,
        password,
        redirect: false,
      });

      if (result?.error) {
        setError("Invalid email or password");
        return;
      }

      router.replace(callbackUrl || "/");
      router.refresh();
    } catch {
      setError("Something went wrong. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <AccountPage
      eyebrow={isClubInvite ? "Club invitation" : "Account access"}
      title={isClubInvite ? "Sign in to continue" : "Welcome back"}
    >
      {registered || passwordReset || error || googleError ? (
        <div className={styles.messages}>
          {registered ? (
            <FlashMessage tone="success">
              {isClubInvite ? "Account created. Sign in to continue to your club invite." : "Account created. Please sign in."}
            </FlashMessage>
          ) : null}
          {passwordReset ? (
            <FlashMessage tone="success">
              Password updated. Sign in with your new password.
            </FlashMessage>
          ) : null}
          {error || googleError ? (
            <FlashMessage id="signin-error" tone="error">
              {error || googleError}
            </FlashMessage>
          ) : null}
        </div>
      ) : null}

      <form
        onSubmit={handleSubmit}
        aria-busy={loading || sessionStatus === "loading"}
        className={styles.form}
      >
        <label className={styles.fieldLabel}>
          <span>Email</span>
          <input
            type="email"
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
              setError("");
            }}
            className={styles.field}
            autoComplete="email"
            disabled={loading || sessionStatus === "loading"}
            required
          />
        </label>

        <label className={styles.fieldLabel}>
          <span>Password</span>
          <input
            type="password"
            value={password}
            onChange={(event) => {
              setPassword(event.target.value);
              setError("");
            }}
            className={styles.field}
            autoComplete="current-password"
            disabled={loading || sessionStatus === "loading"}
            required
          />
        </label>

        <div className={styles.forgotRow}>
          <Link href="/forgot-password" className={styles.link}>
            Forgot password?
          </Link>
        </div>

        <button
          type="submit"
          disabled={loading || sessionStatus === "loading"}
          className={styles.primaryButton}
        >
          {loading ? "Signing in..." : "Sign in"}
        </button>
        <GoogleSignInButton callbackUrl={callbackUrl} disabled={loading || sessionStatus === "loading"} />
      </form>

      <p className={styles.footer}>
        <span>Don&apos;t have an account?</span>
        <Link href={signupHref} className={styles.link}>
          {isClubInvite ? "Create an account" : "Sign up"}
        </Link>
      </p>
    </AccountPage>
  );
}

export default function SigninPage() {
  return (
    <Suspense fallback={<AccountLoading>Loading sign in…</AccountLoading>}>
      <SigninForm />
    </Suspense>
  );
}
