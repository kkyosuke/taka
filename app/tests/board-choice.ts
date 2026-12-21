import { expect, type Locator } from "@playwright/test";

// Use the same visible popup whether a test starts at a label or a form field.
export async function chooseOption(control: Locator, choice: string | { label: string }) {
  const trigger = await control.evaluate(el => el.tagName === "SELECT")
    ? control.locator("xpath=following-sibling::*[1]").getByRole("combobox")
    : control;
  await expect(trigger).toHaveAttribute("aria-haspopup", "listbox");
  await trigger.click();
  const list = trigger.locator("..").getByRole("listbox");
  const option = typeof choice === "string"
    ? list.locator('[role="option"][data-value=' + JSON.stringify(choice) + ']')
    : list.getByRole("option", {name:choice.label,exact:true});
  await option.click();
  await expect(trigger).toHaveAttribute("aria-expanded","false");
}
