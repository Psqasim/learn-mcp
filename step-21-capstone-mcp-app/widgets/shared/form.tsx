// The library's form parts (step 19): a labelled control, a group of controls,
// the list of what still needs fixing and the one button that sends. They hold
// no state: the screen using them decides what a value means and what is sent.
import type { ReactNode } from "react";
import "./form.css";

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}

export function FieldGroup({ title, disabled, children }: { title: string; disabled?: boolean; children: ReactNode }) {
  return (
    <fieldset disabled={disabled}>
      <legend>{title}</legend>
      {children}
    </fieldset>
  );
}

// What stops the form being sent, then what the server answered.
export function FormProblems({ problems, message }: { problems: string[]; message: string | null }) {
  return (
    <>
      {problems.length > 0 && (
        <ul className="problems" aria-live="polite">
          {problems.map((problem) => (
            <li key={problem}>{problem}</li>
          ))}
        </ul>
      )}
      {message && (
        <p role="alert" className="error">
          {message}
        </p>
      )}
    </>
  );
}

export function SubmitButton({ disabled, children }: { disabled: boolean; children: ReactNode }) {
  return (
    <button type="submit" className="primary" disabled={disabled}>
      {children}
    </button>
  );
}
