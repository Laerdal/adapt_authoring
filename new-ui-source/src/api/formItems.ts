// Single source of truth for Laerdal Form `_items[]` built from storyboard form
// fields. Used by BOTH Generate (storyboardGeneration.ts) and Save
// (adaptAuthoring.ts saveStoryboardToCourse) — they previously carried two
// copies, and the Save copy dropped `_isMultiSelect`, turning a Checkbox back
// into a radio control on every Save (ADAPT-3976 review).

export interface StoryboardFormField {
  control?: string;
  label?: string;
  mandatory?: boolean;
  placeholder?: string;
}

// Backend accepts these `_inputType` values:
// text|textarea|email|url|range|hidden|tel|options|number.
export function formInputTypeFor(control: string): string {
  switch ((control || "").toLowerCase()) {
    case "multi-line text":
      return "textarea";
    case "number":
      return "number";
    case "dropdown":
    case "checkbox":
      // No boolean type on the backend; a checkbox is a single-option
      // multi-select so the field persists and validates.
      return "options";
    case "single-line text":
    default:
      return "text";
  }
}

function slugify(s: string, i: number): string {
  return (
    (s || `field-${i + 1}`)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || `field-${i + 1}`
  );
}

export function buildFormItems(fields: StoryboardFormField[] | undefined): Array<Record<string, unknown>> {
  return (Array.isArray(fields) ? fields : []).map((f, i) => {
    const control = f?.control || "";
    const _inputType = formInputTypeFor(control);
    const item: Record<string, unknown> = {
      _inputType,
      _label: f?.label || "",
      _name: slugify(f?.label || "", i),
      _isRequired: !!f?.mandatory,
    };
    // The installed adapt-laerdal-form schema nests placeholder/options per
    // input type (`_inputTypeText._placeholder`, `_inputTypeChoice.options`,
    // …) rather than on the item itself.
    if (_inputType === "text") item._inputTypeText = { _placeholder: f?.placeholder || "" };
    else if (_inputType === "textarea") item._inputTypeTextArea = { _placeholder: f?.placeholder || "" };
    else if (_inputType === "number") item._inputTypeNumber = { _placeholder: f?.placeholder || "" };
    else if (_inputType === "options") {
      const isCheckbox = control.toLowerCase() === "checkbox";
      // The form template renders type="checkbox" only when `_isMultiSelect`
      // is true; otherwise it falls back to radio.
      item._inputTypeChoice = {
        options: isCheckbox ? [{ label: f?.placeholder || "Yes" }] : [],
        _isMultiSelect: isCheckbox,
      };
    }
    return item;
  });
}
