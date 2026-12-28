// Drive the house Select (components/ui/Select.jsx) in a test. `field` is the combobox; what is
// picked reads from its data-value attribute (a button has no toHaveValue).
import { fireEvent, screen, within } from '@testing-library/react';

// Opens the field and returns its list.
export function openSelect(field) {
  if (field.getAttribute('aria-expanded') !== 'true') fireEvent.click(field);
  return document.getElementById(field.getAttribute('aria-controls')) || screen.getByRole('listbox');
}

// The values a field offers, in order; the list is closed again.
export function optionValues(field) {
  const values = within(openSelect(field)).getAllByRole('option').map((o) => o.dataset.value);
  fireEvent.click(field);
  return values;
}

// Like user.selectOptions on a native select: `choice` is the option's value or its label.
export async function chooseOption(user, field, choice) {
  const options = within(openSelect(field)).getAllByRole('option');
  const option = options.find((o) => o.dataset.value === String(choice)) || options.find((o) => o.textContent === choice);
  if (!option) throw new Error(`No option "${choice}". Offered: ${options.map((o) => o.dataset.value).join(', ')}`);
  await user.click(option);
}
