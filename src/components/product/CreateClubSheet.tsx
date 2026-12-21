import { useId, useState } from "react";
import { validateCreateClubInput } from "@/components/dashboard/clubFormValidation";
import type { ClubFormField } from "@/components/dashboard/dashboardTypes";
import { api, ApiError, useAction } from "./api";
import { ClubCodeField } from "./ClubCodeField";
import { ErrorText, Sheet } from "./Primitives";

export function CreateClubSheet({ onClose, onCreated }: {
  onClose: () => void;
  onCreated: (club: { id: string; name: string }) => void;
}) {
  const nameId = useId();
  const [name, setName] = useState("");
  const [code, setCode] = useState<string | null>(null);
  const [visible, setVisible] = useState(false);
  const [errorField, setErrorField] = useState<ClubFormField>();
  const action = useAction();
  const validation = validateCreateClubInput(name, code ?? "");
  const nameError = validation?.field === "clubName" && name
    ? name.trim().length < 3 ? "Minimum 3 characters" : "Include a letter or number"
    : errorField === "clubName" ? action.error : "";
  const codeError = code && code.length < 4 ? "Minimum 4 characters" : errorField === "password" ? action.error : "";
  const disabled = action.busy || !!validation || code === "" || !!nameError || !!codeError;

  function clearError(field: ClubFormField) {
    if (!errorField || errorField === field) {
      setErrorField(undefined);
      action.setError("");
    }
  }

  async function createClub() {
    const clubName = name.trim();
    try {
      const result = await api<{ id: string }>("/api/clubs", "POST", {
        name: clubName, allowJoinRequests: true, ...(code !== null ? { password: code } : {}),
      });
      onCreated({ id: result.id, name: clubName });
    } catch (reason) {
      const details = reason instanceof ApiError ? reason.details : null;
      if (details && typeof details === "object" && "field" in details &&
          (details.field === "clubName" || details.field === "password")) {
        setErrorField(details.field);
      }
      throw reason;
    }
  }

  return <Sheet open title="Create club" busy={action.busy} fitVisualViewport onClose={onClose}>
    <form className="admission-form create-club-form" noValidate onSubmit={event => {
      event.preventDefault();
      if (!disabled) void action.run(createClub);
    }}>
      <div className="create-club-name">
        <label className="field-label" htmlFor={nameId}>Club name</label>
        <input id={nameId} value={name} required minLength={3} autoComplete="organization"
          placeholder="Enter club name" aria-invalid={!!nameError} aria-describedby={nameError ? `${nameId}-error` : undefined}
          onChange={event => { setName(event.target.value); clearError("clubName"); }} />
        {nameError && <span id={`${nameId}-error`} role="alert">{nameError}</span>}
      </div>
      <button type="button" role="switch" aria-checked={code !== null} className="toggle-row" onClick={() => {
        setVisible(false);
        setCode(code === null ? "" : null);
        clearError("password");
      }}>
        <strong>Require join code</strong>
        <span className={code !== null ? "switch on" : "switch"} />
      </button>
      {code !== null && <ClubCodeField creating value={code} error={codeError} visible={visible}
        onToggle={() => setVisible(!visible)} onChange={value => { setCode(value); clearError("password"); }} />}
      {!errorField && <ErrorText error={action.error} />}
      <button type="submit" className="primary" disabled={disabled} aria-busy={action.busy}>
        {action.busy ? "Creating…" : "Create club"}
      </button>
    </form>
  </Sheet>;
}
