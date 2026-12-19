"use client";

import { HintSettings } from "@/components/product/SessionHints";
import type { FormEvent } from "react";
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useSession } from "next-auth/react";
import { useRouter } from "next/navigation";
import { AvatarUploader } from "@/components/ui/AvatarUploader";
import { GoogleConnection } from "@/components/GoogleSignIn";
import { ArrowLeft } from "@phosphor-icons/react";
import { AppShell } from "@/components/app/AppShell";
import { ErrorText } from "@/components/product/Primitives";
import { AccountLoading } from "@/components/product/AccountPage";
import "./settings.css";
import { deleteAccountAvatar, uploadAccountAvatar } from "@/lib/avatarClient";
import { getCurrentAppPath, withCallbackUrl } from "@/lib/authCallback";
import { normalizeNameLookupKey } from "@/lib/quickAccess";
import { PlayerGender } from "@/types/enums";

interface CurrentUserSettingsPayload {
  user: {
    id: string;
    name: string;
    avatarUrl: string | null;
    isClaimed: boolean;
    isQuickAccess: boolean;
    selfNameChangedAt: string | null;
    canRenameName: boolean;
    gender: PlayerGender;
    googleConnection?: "available" | "connected";
  };
}

function formatTimestamp(value: string | null) {
  if (!value) {
    return "";
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return "";
  }

  return date.toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
}

async function safeJson(response: Response) {
  const text = await response.text();
  try {
    return text ? JSON.parse(text) : {};
  } catch {
    return { error: "Invalid server response" };
  }
}

function getResponseError(payload: unknown, fallback: string) {
  if (
    typeof payload === "object" &&
    payload !== null &&
    "error" in payload &&
    typeof (payload as { error?: unknown }).error === "string"
  ) {
    return (payload as { error: string }).error;
  }

  return fallback;
}

export default function SettingsPage() {
  const { status, update } = useSession();
  const router = useRouter();
  const [user, setUser] = useState<CurrentUserSettingsPayload["user"] | null>(
    null
  );
  const [draftName, setDraftName] = useState("");
  const [loading, setLoading] = useState(true);
  const [pageError, setPageError] = useState("");
  const [nameError, setNameError] = useState("");
  const [successMessage, setSuccessMessage] = useState("");
  const [savingName, setSavingName] = useState(false);
  const [savingGender, setSavingGender] = useState(false);
  const [genderError, setGenderError] = useState("");

  useEffect(() => {
    if (status === "unauthenticated") {
      router.replace(
        withCallbackUrl("/signin", getCurrentAppPath(window.location))
      );
    }
  }, [router, status]);

  useEffect(() => {
    if (status !== "authenticated") {
      return;
    }

    let cancelled = false;

    void (async () => {
      try {
        setLoading(true);
        setPageError("");

        const response = await fetch("/api/user/me");
        const payload = (await safeJson(response)) as Partial<CurrentUserSettingsPayload>;

        if (!response.ok || !payload.user) {
          throw new Error(getResponseError(payload, "Failed to load settings"));
        }

        if (!cancelled) {
          setUser(payload.user);
          setDraftName(payload.user.name);
        }
      } catch (error) {
        if (!cancelled) {
          setPageError(
            error instanceof Error ? error.message : "Failed to load settings"
          );
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [status]);

  const isFullAccount = !!user && user.isClaimed && !user.isQuickAccess;
  const trimmedDraftName = draftName.trim();
  const hasNameChange = !!user && trimmedDraftName !== user.name;
  const renameUsedLabel = useMemo(
    () => formatTimestamp(user?.selfNameChangedAt ?? null),
    [user?.selfNameChangedAt]
  );

  const handleSaveName = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();

    if (!user) {
      return;
    }

    setPageError("");
    setSuccessMessage("");
    setNameError("");

    if (!isFullAccount) {
      setNameError("Only full accounts can change account names.");
      return;
    }

    if (!normalizeNameLookupKey(trimmedDraftName)) {
      setNameError("Account name must include letters or numbers.");
      return;
    }

    if (!hasNameChange) {
      setSuccessMessage("Your account name is already up to date.");
      return;
    }

    setSavingName(true);

    try {
      const response = await fetch("/api/user/me", {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          name: trimmedDraftName,
        }),
      });
      const payload = (await safeJson(response)) as Partial<CurrentUserSettingsPayload>;

      if (!response.ok || !payload.user) {
        throw new Error(getResponseError(payload, "Failed to update account name"));
      }

      const updatedUser = payload.user;
      setUser((current) => ({ ...updatedUser, googleConnection: current?.googleConnection }));
      setDraftName(payload.user.name);
      setSuccessMessage("Account name updated.");

      try {
        await update({ name: payload.user.name });
      } catch {
        // The database state is already updated; failing to refresh the client
        // session should not surface as a hard error to the player.
      }

      router.refresh();
    } catch (error) {
      setNameError(
        error instanceof Error ? error.message : "Failed to update account name"
      );
    } finally {
      setSavingName(false);
    }
  };

  const handleUploadAvatar = async (file: File) => {
    if (!user) {
      throw new Error("Settings are still loading.");
    }

    const response = await uploadAccountAvatar(file);
    setUser((current) =>
      current
        ? {
            ...current,
            avatarUrl: response.avatarUrl,
          }
        : current
    );
    setSuccessMessage("Profile photo updated.");
    setPageError("");
    router.refresh();
  };

  const handleSaveGender = async (gender: PlayerGender) => {
    if (!user || savingGender) return;

    setPageError("");
    setSuccessMessage("");
    setGenderError("");
    setSavingGender(true);
    try {
      const response = await fetch("/api/user/me", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ gender }),
      });
      const payload = (await safeJson(response)) as Partial<CurrentUserSettingsPayload>;
      if (!response.ok || !payload.user) {
        throw new Error(getResponseError(payload, "Failed to update gender"));
      }

      const updatedUser = payload.user;
      setUser((current) => ({ ...updatedUser, googleConnection: current?.googleConnection }));
      setSuccessMessage("Account gender updated.");
      router.refresh();
    } catch (error) {
      setGenderError(
        error instanceof Error ? error.message : "Failed to update gender"
      );
    } finally {
      setSavingGender(false);
    }
  };

  const handleRemoveAvatar = async () => {
    if (!user) {
      throw new Error("Settings are still loading.");
    }

    await deleteAccountAvatar();
    setUser((current) =>
      current
        ? {
            ...current,
            avatarUrl: null,
          }
        : current
    );
    setSuccessMessage("Profile photo removed.");
    setPageError("");
    router.refresh();
  };

  if (status === "loading" || loading) {
    return <AccountLoading>Loading settings…</AccountLoading>;
  }

  return (
    <AppShell ready>
      <div className="pc-app">
        <header className="pc-header">
          <Link className="icon-button" href="/" aria-label="Back"><ArrowLeft size={23} /></Link>
          <h1>Account settings</h1>
          <span className="icon-button" aria-hidden="true" />
        </header>
        <main className="pc-scroll">
          <div className="account-page">
            <ErrorText error={pageError} />
            {successMessage && <p role="status" className="account-saved">{successMessage}</p>}
            {user && (!isFullAccount ? (
              <section>
                <h2>Settings require a full account</h2>
                <Link href="/" className="secondary">Return home</Link>
              </section>
            ) : (
              <>
                <section aria-label="Account photo">
                  <AvatarUploader name={user.name} avatarUrl={user.avatarUrl}
                    onUpload={handleUploadAvatar} onRemove={handleRemoveAvatar} />
                  <p className="muted">These settings do not change your sporting profiles. Sporting profile photos are managed on each Player profile.</p>
                </section>
                <form onSubmit={handleSaveName}>
                  <label className="field-label" htmlFor="account-name">
                    <span>Account name {!user.canRenameName && <small>Rename used</small>}</span>
                    <input id="account-name" type="text" value={draftName} maxLength={80}
                      disabled={!user.canRenameName || savingName}
                      onChange={event => {
                        setDraftName(event.target.value);
                        setNameError("");
                        setSuccessMessage("");
                      }} />
                  </label>
                  <p className="muted">
                    {user.canRenameName ? "You can only change your account name once."
                      : renameUsedLabel ? `Your one-time rename was used on ${renameUsedLabel}.`
                      : "Your one-time rename has already been used."}
                  </p>
                  <ErrorText error={nameError} />
                  {user.canRenameName && <button className="primary full" type="submit"
                    disabled={savingName || !normalizeNameLookupKey(trimmedDraftName) || !hasNameChange}>
                    {savingName ? "Saving…" : "Save account name"}
                  </button>}
                </form>
                <section aria-labelledby="account-gender-title">
                  <h2 id="account-gender-title">
                    Account gender {user.gender === PlayerGender.UNSPECIFIED && <small>Required</small>}
                  </h2>
                  <div className="account-gender">
                    {[PlayerGender.MALE, PlayerGender.FEMALE].map(gender =>
                      <button key={gender} type="button" aria-pressed={user.gender === gender}
                        disabled={savingGender} onClick={() => void handleSaveGender(gender)}>
                        {gender === PlayerGender.FEMALE ? "Female" : "Male"}
                      </button>
                    )}
                  </div>
                  <ErrorText error={genderError} />
                </section>
                {user.googleConnection && <section>
                  <h2>Sign-in methods</h2>
                  <GoogleConnection connected={user.googleConnection === "connected"} />
                </section>}
                <section>
                  <h2>On this device</h2>
                  <HintSettings userId={user.id} />
                </section>
              </>
            ))}
          </div>
        </main>
      </div>
    </AppShell>
  );
}
