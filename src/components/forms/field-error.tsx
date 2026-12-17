import { fieldErrorId, type FieldErrors } from "@/lib/forms/field-errors";

type FieldErrorProps = {
  state: { fieldErrors?: FieldErrors };
  formId: string;
  field: string;
};

/** What is wrong with one field after a refused save, shown under the field. */
export const FieldError = ({ state, formId, field }: FieldErrorProps) => {
  const message = state.fieldErrors?.[field];
  if (!message) return null;
  return (
    // Hidden from the label's name, which would repeat it; the field reads it as its description.
    <span
      id={fieldErrorId(formId, field)}
      aria-hidden="true"
      className="text-sm font-normal text-red-700"
    >
      {message}
    </span>
  );
};
