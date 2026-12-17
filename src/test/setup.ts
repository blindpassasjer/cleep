import '@testing-library/jest-dom/vitest';
import { cleanup } from '@testing-library/react';
import { afterEach } from 'vitest';

// globals are off, so Testing Library can't register its own auto-cleanup.
afterEach(() => {
  cleanup();
});

// jsdom implements neither of these; ChecklistEditor's FLIP animation (useFlipReorder) calls both.
if (!window.matchMedia) {
  window.matchMedia = (query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList;
}
if (!Element.prototype.animate) {
  Element.prototype.animate = (() => ({}) as Animation) as Element['animate'];
}
