import { useId } from "react";
import { Eye, EyeSlash } from "@phosphor-icons/react";
import "./admission.css";

export function ClubCodeField({ value, error, visible, onToggle, onChange, creating = false }: {
  value: string;
  error: string;
  visible: boolean;
  onToggle: () => void;
  onChange: (value: string) => void;
  creating?: boolean;
}) {
  const id = useId();
  return <div className="admission-code-field">
    <label className="field-label" htmlFor={id}>Club join code</label>
    <div className="admission-code-input">
      <input id={id} type={visible ? "text" : "password"} value={value} maxLength={100}
        autoComplete={creating ? "new-password" : "off"} autoCapitalize="none" spellCheck={false}
        required={creating} minLength={creating ? 4 : undefined} placeholder={creating ? "At least 4 characters" : undefined}
        aria-invalid={!!error} aria-describedby={error ? `${id}-error` : undefined}
        onChange={event => onChange(event.target.value)} />
      <button type="button" className="icon-button" aria-label={visible ? "Hide code" : "Show code"} onClick={onToggle}>
        {visible ? <EyeSlash size={21} /> : <Eye size={21} />}
      </button>
    </div>
    {error && <span id={`${id}-error`} role="alert">{error}</span>}
  </div>;
}
