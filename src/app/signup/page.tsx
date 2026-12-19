"use client";

import { AccountPage, AccountLoading } from "@/components/product/AccountPage";
import styles from "@/components/product/AccountPage.module.css";
import Link from "next/link";
import { Suspense, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { DisclosureSummary } from "@/components/product/DisclosureSummary";
import "@/components/product/product.css";

import { FlashMessage } from "@/components/ui/chrome";
import { GoogleSignInButton } from "@/components/GoogleSignIn";
import { getSafeCallbackUrl, isClubInvitationCallback, withCallbackUrl } from "@/lib/authCallback";
import { PlayerGender } from "@/types/enums";

type SignupField = "name" | "gender" | "email" | "password" | "confirmPassword";

interface SignupError {
  message: string;
  field?: SignupField;
}

function SignupForm() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [name, setName] = useState("");
  const [gender, setGender] = useState<PlayerGender | "">("");
  const [error, setError] = useState<SignupError | null>(null);
  const [loading, setLoading] = useState(false);
  const router = useRouter();
  const searchParams = useSearchParams();
  const callbackUrl = getSafeCallbackUrl(
    searchParams.get("callbackUrl"),
    ""
  );
  const isClubInvite = isClubInvitationCallback(callbackUrl);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const genderRef = useRef<HTMLSelectElement | null>(null);
  const emailRef = useRef<HTMLInputElement | null>(null);
  const passwordRef = useRef<HTMLInputElement | null>(null);
  const confirmPasswordRef = useRef<HTMLInputElement | null>(null);
  const genericErrorRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!error) return;

    const fieldRefs: Record<
      SignupField,
      React.RefObject<HTMLInputElement | HTMLSelectElement | null>
    > = {
      name: nameRef,
      gender: genderRef,
      email: emailRef,
      password: passwordRef,
      confirmPassword: confirmPasswordRef,
    };
    (error.field ? fieldRefs[error.field].current : genericErrorRef.current)?.focus();
  }, [error]);

  const safeJson = async (response: Response) => {
    const text = await response.text();
    try {
      return text ? JSON.parse(text) : {};
    } catch {
      return { error: "Invalid server response" };
    }
  };

  const clearErrorFor = (field: SignupField) => {
    setError((current) =>
      !current || (current.field && current.field !== field) ? current : null
    );
  };

  const validate = (): SignupError | null => {
    if (!name.trim()) {
      return { message: "Enter your display name", field: "name" };
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      return { message: "Enter a valid email address", field: "email" };
    }
    if (![PlayerGender.MALE, PlayerGender.FEMALE].includes(gender as PlayerGender)) {
      return {
        message: "Choose your gender for Mixed pairing",
        field: "gender",
      };
    }
    if (password.length < 8) {
      return {
        message: "Password must be at least 8 characters",
        field: "password",
      };
    }
    if (password !== confirmPassword) {
      return {
        message: "Passwords do not match",
        field: "confirmPassword",
      };
    }
    return null;
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (loading) return;

    const validationError = validate();
    if (validationError) {
      setError(validationError);
      return;
    }

    setError(null);
    setLoading(true);

    try {
      const response = await fetch("/api/auth/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: email.trim(),
          password,
          name: name.trim(),
          gender,
        }),
      });

      const data = await safeJson(response);
      if (!response.ok) {
        const message =
          typeof data.error === "string" ? data.error : "Signup failed";
        const loweredMessage = message.toLowerCase();
        setError({
          message,
          field: loweredMessage.includes("email")
            ? "email"
            : loweredMessage.includes("password")
              ? "password"
              : undefined,
        });
        return;
      }

      const params = new URLSearchParams({ registered: "true" });
      if (callbackUrl) params.set("callbackUrl", callbackUrl);
      router.push(`/signin?${params.toString()}`);
    } catch {
      setError({ message: "Something went wrong. Please try again." });
    } finally {
      setLoading(false);
    }
  };

  return (
    <AccountPage title="Create account" eyebrow={isClubInvite ? "Club invitation" : "Account access"}>
      {error && !error.field ? (
        <div ref={genericErrorRef} tabIndex={-1} className={styles.messages}>
          <FlashMessage id="signup-error" tone="error">
            {error.message}
          </FlashMessage>
        </div>
      ) : null}

      <form
        onSubmit={handleSubmit}
        noValidate
        aria-busy={loading}
        className={styles.form}
      >
        <label className={styles.fieldLabel}>
          <span>Display name</span>
          <input
            ref={nameRef}
            type="text"
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              clearErrorFor("name");
            }}
            className={styles.field}
            autoComplete="nickname"
            disabled={loading}
            aria-invalid={error?.field === "name" || undefined}
            aria-describedby={error?.field === "name" ? "signup-error" : undefined}
            required
          />
        </label>
        {error?.field === "name" && <p id="signup-error" role="alert" className="signup-field-error">{error.message}</p>}

        <label className={styles.fieldLabel}>
          <span>Email</span>
          <input
            ref={emailRef}
            type="email"
            value={email}
            onChange={(event) => {
              setEmail(event.target.value);
              clearErrorFor("email");
            }}
            className={styles.field}
            autoComplete="email"
            disabled={loading}
            aria-invalid={error?.field === "email" || undefined}
            aria-describedby={error?.field === "email" ? "signup-error" : undefined}
            required
          />
        </label>
        {error?.field === "email" && <p id="signup-error" role="alert" className="signup-field-error">{error.message}</p>}

        <label className={styles.fieldLabel}>
          <span>Gender</span>
          <select
            ref={genderRef}
            value={gender}
            onChange={(event) => {
              setGender(event.target.value as PlayerGender | "");
              clearErrorFor("gender");
            }}
            className={styles.field}
            disabled={loading}
            aria-invalid={error?.field === "gender" || undefined}
            aria-describedby={`signup-gender-help${
              error?.field === "gender" ? " signup-error" : ""
            }`}
            required
          >
            <option value="">Choose gender</option>
            <option value={PlayerGender.MALE}>Male</option>
            <option value={PlayerGender.FEMALE}>Female</option>
          </select>
          <span id="signup-gender-help" className={styles.help}>
            Used for mixed pairs.
          </span>
        </label>
        {error?.field === "gender" && <p id="signup-error" role="alert" className="signup-field-error">{error.message}</p>}

        <label className={styles.fieldLabel}>
          <span>Password</span>
          <input
            ref={passwordRef}
            type="password"
            value={password}
            onChange={(event) => {
              setPassword(event.target.value);
              setError((current) =>
                current?.field === "password" ||
                current?.field === "confirmPassword"
                  ? null
                  : current
              );
            }}
            className={styles.field}
            autoComplete="new-password"
            disabled={loading}
            minLength={8}
            aria-invalid={error?.field === "password" || undefined}
            aria-describedby={`signup-password-help${
              error?.field === "password" ? " signup-error" : ""
            }`}
            required
          />
          <span id="signup-password-help" className={styles.help}>
            Use at least 8 characters.
          </span>
        </label>
        {error?.field === "password" && <p id="signup-error" role="alert" className="signup-field-error">{error.message}</p>}

        <label className={styles.fieldLabel}>
          <span>Confirm password</span>
          <input
            ref={confirmPasswordRef}
            type="password"
            value={confirmPassword}
            onChange={(event) => {
              setConfirmPassword(event.target.value);
              clearErrorFor("confirmPassword");
            }}
            className={styles.field}
            autoComplete="new-password"
            disabled={loading}
            minLength={8}
            aria-invalid={error?.field === "confirmPassword" || undefined}
            aria-describedby={
              error?.field === "confirmPassword" ? "signup-error" : undefined
            }
            required
          />
        </label>
        {error?.field === "confirmPassword" && <p id="signup-error" role="alert" className="signup-field-error">{error.message}</p>}

        <button
          type="submit"
          disabled={loading}
          className={styles.primaryButton}
        >
          {loading ? "Creating account..." : "Create account"}
        </button>
      </form>

      <div className="mt-4 empty:hidden">
        <GoogleSignInButton callbackUrl={callbackUrl} disabled={loading} />
      </div>

      <details className="signup-profile-help"><DisclosureSummary>Already in a club?</DisclosureSummary><p>After signing up, join your club and request your existing player profile. Admin approval keeps its ratings and results connected to you.</p></details>
      <p className={styles.footer}>
        Already have an account?{" "}
        <Link
          href={withCallbackUrl("/signin", callbackUrl)}
          className={styles.link}
        >
          Sign in
        </Link>
      </p>
    </AccountPage>
  );
}

export default function SignupPage() {
  return (
    <Suspense fallback={<AccountLoading>Loading signup…</AccountLoading>}>
      <SignupForm />
    </Suspense>
  );
}
