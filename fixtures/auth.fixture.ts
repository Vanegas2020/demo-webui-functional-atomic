/**
 * Web_UI_Atomic-03-07-2026 - Authentication Fixture
 *
 * This fixture provides authenticated browser contexts and pages.
 * Use this to skip login steps in tests that require authentication.
 *
 * @see {@link https://playwright.dev/docs/auth|Authentication Guide}
 * @see {@link https://playwright.dev/docs/test-fixtures|Test Fixtures}
 */

import { test as base, Page, BrowserContext } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath } from 'url';
import 'dotenv/config';

/**
 * ESM compatibility: get __dirname equivalent
 */
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * Storage state file path for authenticated sessions
 */
const STORAGE_STATE_PATH = path.join(__dirname, '..', '.auth', 'user.json');

/**
 * Maximum age of the auth state file in milliseconds (default: 1 hour).
 * If the file is older than this, it will be regenerated.
 */
const AUTH_STATE_MAX_AGE_MS = 60 * 60 * 1000;

/**
 * Login URL — read from environment, fall back to detected login page URL
 */
const LOGIN_URL = process.env.LOGIN_URL || '/';

/**
 * Protected endpoint used to validate whether stored auth session is still valid.
 * If not set, defaults to root path on the same origin as LOGIN_URL.
 */
const AUTH_PROBE_PATH = process.env.AUTH_PROBE_PATH || '/';

/**
 * Build full probe URL using LOGIN_URL origin plus AUTH_PROBE_PATH.
 */
function getAuthProbeUrl(): string {
  try {
    const base = new URL(LOGIN_URL);
    return new URL(AUTH_PROBE_PATH, base.origin).toString();
  } catch {
    return LOGIN_URL;
  }
}

/**
 * Check if the auth state file is stale (older than max age)
 */
function isAuthStateStale(): boolean {
  try {
    if (!fs.existsSync(STORAGE_STATE_PATH)) return true;
    const stats = fs.statSync(STORAGE_STATE_PATH);
    const ageMs = Date.now() - stats.mtimeMs;
    return ageMs > AUTH_STATE_MAX_AGE_MS;
  } catch {
    return true;
  }
}

/**
 * Delete auth state file to force re-authentication
 */
function clearAuthState(): void {
  try {
    if (fs.existsSync(STORAGE_STATE_PATH)) {
      fs.unlinkSync(STORAGE_STATE_PATH);
    }
  } catch {
    // Ignore errors
  }
}

/**
 * Validate stored auth state by requesting a protected route.
 * 401/403 means the session is expired or invalid.
 */
async function hasValidStoredSession(browser: import('@playwright/test').Browser): Promise<boolean> {
  if (!fs.existsSync(STORAGE_STATE_PATH) || isAuthStateStale()) {
    return false;
  }

  let context: BrowserContext | null = null;
  try {
    context = await browser.newContext({ storageState: STORAGE_STATE_PATH });
    const response = await context.request.get(getAuthProbeUrl(), {
      failOnStatusCode: false,
      timeout: 10_000,
    });

    if (response.status() === 401 || response.status() === 403) {
      return false;
    }

    // Extra guard: if login form is visible with stored state, session is not valid.
    const page = await context.newPage();
    await page.goto(LOGIN_URL, { waitUntil: 'domcontentloaded', timeout: 10_000 });
    const loginVisible = await page.locator('[data-test="username"]')
      .first()
      .isVisible({ timeout: 2_000 })
      .catch(() => false);

    return !loginVisible;
  } catch {
    return false;
  } finally {
    if (context) {
      await context.close();
    }
  }
}

/**
 * Extended test fixtures with authentication
 */
type AuthFixtures = {
  /**
   * Authenticated page - automatically logged in
   */
  authenticatedPage: Page;

  /**
   * Authenticated context - reusable browser context with auth state
   */
  authenticatedContext: BrowserContext;
};

/**
 * Setup authentication storage state using direct page locators.
 * Does NOT depend on Page Object classes — uses selectors from recorded elements.
 *
 * @param page - Playwright page instance
 * @returns Promise that resolves when authentication is complete
 */
async function setupAuthState(page: Page): Promise<void> {
  const role = 'ADMIN';
  const usernameKey = `PLAYWRIGHT_USERNAME_${role}`;
  const passwordKey = `PLAYWRIGHT_PASSWORD_${role}`;

  // Backward-compatible fallback keys.
  const legacyUsernameKey = `TEST_USER_${role}_USERNAME`;
  const legacyPasswordKey = `TEST_USER_${role}_PASSWORD`;

  const username = process.env[usernameKey] || process.env[legacyUsernameKey] || '';
  const password = process.env[passwordKey] || process.env[legacyPasswordKey] || '';

  const missingKeys: string[] = [];
  if (!process.env[usernameKey] && !process.env[legacyUsernameKey]) {
    missingKeys.push(usernameKey);
  }
  if (!process.env[passwordKey] && !process.env[legacyPasswordKey]) {
    missingKeys.push(passwordKey);
  }

  if (!username || !password || missingKeys.length > 0) {
    console.warn(
      `[auth.fixture] Missing login credentials for role ${role}. ` +
      `Required environment variables: ${missingKeys.join(', ')}. ` +
      `Tests requiring authentication will fail. Set the variables and re-run.`
    );
    return; // graceful degradation — proceed without auth
  }

  // Navigate to login page
  await page.goto(LOGIN_URL, { waitUntil: 'domcontentloaded' });

  // Fill credentials using recorded element selectors
  await page.locator('[data-test="username"]').fill(username);
  await page.locator('[data-test="password"]').fill(password);
  await page.locator('[data-test="login-button"]').click();

  // Wait for navigation to complete after login
  await page.waitForLoadState('networkidle');

  // Ensure .auth directory exists
  const authDir = path.dirname(STORAGE_STATE_PATH);
  if (!fs.existsSync(authDir)) {
    fs.mkdirSync(authDir, { recursive: true });
  }

  // Save authentication state
  await page.context().storageState({ path: STORAGE_STATE_PATH });
}

/**
 * Extended test with authentication fixtures
 * Overrides the default 'page' fixture to provide an authenticated page
 */
export const test = base.extend<AuthFixtures>({
  /**
   * Override default page fixture with authenticated page
   * Automatically provides a page with authentication state loaded
   */
  page: async ({ browser }, use) => {
    // Check if auth state exists and is still valid against a protected route
    if (!(await hasValidStoredSession(browser))) {
      clearAuthState();
      const setupContext = await browser.newContext();
      const setupPage = await setupContext.newPage();

      try {
        await setupAuthState(setupPage);
      } finally {
        await setupContext.close();
      }
    }

    // Create context: use stored auth state if available, otherwise unauthenticated
    const hasAuthFile = fs.existsSync(STORAGE_STATE_PATH);
    const context = await browser.newContext(
      hasAuthFile ? { storageState: STORAGE_STATE_PATH } : {}
    );

    const page = await context.newPage();

    // Use the page in the test (authenticated if credentials were available)
    await use(page);

    // Cleanup
    await context.close();
  },

  /**
   * Authenticated page fixture (alias for page)
   * For explicit usage when you want to be clear about authentication
   */
  authenticatedPage: async ({ page }, use) => {
    // Just use the already-authenticated (or gracefully-degraded) page
    await use(page);
  },

  /**
   * Authenticated context fixture
   * Provides a reusable browser context with authentication
   */
  authenticatedContext: async ({ browser }, use) => {
    // Check if auth state exists and is still valid against a protected route
    if (!(await hasValidStoredSession(browser))) {
      clearAuthState();
      const setupContext = await browser.newContext();
      const setupPage = await setupContext.newPage();

      try {
        await setupAuthState(setupPage);
      } finally {
        await setupContext.close();
      }
    }

    // Create context: use stored auth state if available, otherwise unauthenticated
    const hasAuthFile = fs.existsSync(STORAGE_STATE_PATH);
    const context = await browser.newContext(
      hasAuthFile ? { storageState: STORAGE_STATE_PATH } : {}
    );

    // Use the authenticated context in the test
    await use(context);

    // Cleanup
    await context.close();
  },
});

/**
 * Re-export expect for convenience
 */
export { expect } from '@playwright/test';

/**
 * Helper function to clear all authentication states
 * Useful for test cleanup or resetting authentication
 */
export function clearAuthStates(): void {
  const authDir = path.join(__dirname, '..', '.auth');

  if (fs.existsSync(authDir)) {
    const files = fs.readdirSync(authDir);
    files.forEach(file => {
      const filePath = path.join(authDir, file);
      if (fs.statSync(filePath).isFile()) {
        fs.unlinkSync(filePath);
      }
    });
  }
}

/**
 * Helper function to check if user is authenticated
 * Can be used in tests to verify auth state
 *
 * @param page - Playwright page instance
 * @returns Promise resolving to true if authenticated
 */
export async function isAuthenticated(page: Page): Promise<boolean> {
  try {
    // Check if user is NOT on the login page (authenticated = redirected away from login)
    const currentUrl = page.url();
    const loginUrl = LOGIN_URL;
    return currentUrl !== loginUrl && !currentUrl.startsWith(loginUrl + '?');
  } catch (error) {
    return false;
  }
}
