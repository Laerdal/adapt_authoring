import { describe, it, expect } from "vitest";
import { buildFormItems } from "./formItems";

describe("buildFormItems", () => {
  it("builds a checkbox as a single-option multi-select", () => {
    const [item] = buildFormItems([{ control: "Checkbox", label: "Agree", placeholder: "I agree" }]);
    expect(item._inputType).toBe("options");
    expect(item._inputTypeChoice).toEqual({ options: [{ label: "I agree" }], _isMultiSelect: true });
  });
  it("builds a dropdown as a non-multi-select", () => {
    const [item] = buildFormItems([{ control: "Dropdown", label: "Pick" }]);
    expect((item._inputTypeChoice as { _isMultiSelect: boolean })._isMultiSelect).toBe(false);
  });
  it("nests placeholders per input type and slugifies names", () => {
    const items = buildFormItems([
      { control: "Single-line text", label: "First Name", placeholder: "x", mandatory: true },
      { control: "Multi-line text", label: "" },
    ]);
    expect(items[0]).toMatchObject({ _name: "first-name", _isRequired: true, _inputTypeText: { _placeholder: "x" } });
    expect(items[1]).toMatchObject({ _name: "field-2", _inputType: "textarea" });
  });
});
