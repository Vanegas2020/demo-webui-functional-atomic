import type { Locator, Page } from '@playwright/test';

/**
 * Locator resolution helpers.
 * Priority: testid > role > label > text > css
 */
export function resolveLocator(
  page: Page,
  options: {
    testId?: string;
    role?: 'button' | 'link' | 'textbox' | 'heading' | 'checkbox' | 'radio' | 'combobox' | 'listitem';
    name?: string;
    label?: string;
    text?: string;
    css?: string;
  } = {}
): Locator {
  const { testId, role, name, label, text, css } = options;

  if (testId) return page.getByTestId(testId);
  if (role && name) return page.getByRole(role, { name });
  if (label) return page.getByLabel(label);
  if (text) return page.getByText(text);
  if (css) return page.locator(css);

  throw new Error('Unable to resolve locator: provide at least one locator strategy.');
}
