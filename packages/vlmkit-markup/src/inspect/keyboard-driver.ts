import type { Page } from "playwright";

export interface KeyboardDriver {
  /** Press a key or chord, focusing the selector first when one is supplied. */
  press: (key: string, selector?: string) => Promise<void>;
}

export function playwrightKeyboardDriver(page: Page): KeyboardDriver {
  return {
    async press(key, selector) {
      if (selector) await page.press(selector, key, { timeout: 5000 });
      else await page.keyboard.press(key);
    },
  };
}
