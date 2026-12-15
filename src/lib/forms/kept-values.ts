/**
 * React resets a form after its action finishes, so a failed save would
 * clear what the user typed. Forms that save through `useActionState` wrap
 * their action with `keepValuesOnError`: a result with an error carries the
 * submitted text back as `values`, and each field reads its default from it
 * with `keptValue`, so the reset puts the typed text back.
 *
 * File inputs and password fields are never kept.
 */
export type KeptValues = Readonly<Record<string, string>>;

export type FormActionState = { error?: string };

export type WithKeptValues<S extends FormActionState> = S & {
  values?: KeptValues;
};

/** Fields whose value must not be put back into the page after a failure. */
const NEVER_KEPT = new Set(["password"]);

export const keptValuesFrom = (formData: FormData): KeptValues => {
  const values: Record<string, string> = {};
  for (const [name, value] of formData.entries()) {
    // Next adds hidden `$ACTION_…` fields to forms sent before the page's scripts run.
    if (typeof value !== "string" || name.startsWith("$ACTION") || NEVER_KEPT.has(name)) {
      continue;
    }
    if (!(name in values)) values[name] = value;
  }
  return values;
};

export const SAVE_FAILED_MESSAGE =
  "The save did not go through. Check your connection and try again.";

/** True for the errors Next uses to redirect or show a not-found page, which must not be caught. */
const isNavigationSignal = (error: unknown): boolean => {
  if (typeof error !== "object" || error === null || !("digest" in error)) return false;
  const digest = (error as { digest: unknown }).digest;
  return (
    typeof digest === "string" &&
    (digest.startsWith("NEXT_REDIRECT") || digest.startsWith("NEXT_HTTP_ERROR_FALLBACK"))
  );
};

export const keepValuesOnError = <S extends FormActionState>(
  action: (prev: S, formData: FormData) => Promise<S>,
) =>
  async (prev: WithKeptValues<S>, formData: FormData): Promise<WithKeptValues<S>> => {
    // The kept text is for this page only; the server never needs it back.
    const { values: _previous, ...prevState } = prev;
    void _previous;
    let next: S;
    try {
      next = await action(prevState as S, formData);
    } catch (error) {
      if (isNavigationSignal(error)) throw error;
      // Nothing from the earlier answer, such as `invalid` or `success`, is true of this one.
      return { error: SAVE_FAILED_MESSAGE, values: keptValuesFrom(formData) } as WithKeptValues<S>;
    }
    return next.error ? { ...next, values: keptValuesFrom(formData) } : next;
  };

/**
 * The text to show in a field: what was typed before a failed save, else the
 * field's usual default. With no default it is undefined, so the field renders
 * with no value at all, as it did before.
 */
export function keptValue(state: { values?: KeptValues }, name: string): string | undefined;
export function keptValue(state: { values?: KeptValues }, name: string, fallback: string): string;
export function keptValue(
  state: { values?: KeptValues },
  name: string,
  fallback?: string,
): string | undefined {
  return state.values?.[name] ?? fallback;
}
