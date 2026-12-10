import { createElement } from 'react';
import { render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryStorage, installStorageFallback } from './storageFallback';
import { ThemeProvider, useTheme } from '../contexts/ThemeContext';

function blocked(): PropertyDescriptor {
  return {
    get() { throw new DOMException('Access is denied for this document.', 'SecurityError'); },
    configurable: true,
  };
}

describe('installStorageFallback', () => {
  it('replaces an area whose getter throws and leaves a readable one alone', () => {
    const session = createMemoryStorage();
    const target = {};
    Object.defineProperty(target, 'localStorage', blocked());
    Object.defineProperty(target, 'sessionStorage', { value: session, configurable: true });

    expect(installStorageFallback(target)).toEqual(['localStorage']);

    const local = (target as { localStorage: Storage }).localStorage;
    local.setItem('theme', 'light');
    expect(local.getItem('theme')).toBe('light');
    expect(local.length).toBe(1);
    expect(local.key(0)).toBe('theme');
    local.removeItem('theme');
    expect(local.getItem('theme')).toBeNull();
    expect((target as { sessionStorage: Storage }).sessionStorage).toBe(session);
  });

  it('replaces a missing or null area (WebView with DOM storage off)', () => {
    const target = { localStorage: null };
    expect(installStorageFallback(target)).toEqual(['localStorage', 'sessionStorage']);
    expect((target as unknown as { localStorage: Storage }).localStorage.getItem('x')).toBeNull();
  });

  it('changes nothing when storage works', () => {
    const local = createMemoryStorage();
    local.setItem('kept', '1');
    const target = { localStorage: local, sessionStorage: createMemoryStorage() };
    expect(installStorageFallback(target)).toEqual([]);
    expect(target.localStorage).toBe(local);
    expect(target.localStorage.getItem('kept')).toBe('1');
  });

  it('does not throw when a blocked area cannot be redefined', () => {
    const target = {};
    Object.defineProperty(target, 'localStorage', { ...blocked(), configurable: false });
    Object.defineProperty(target, 'sessionStorage', { value: createMemoryStorage() });
    expect(installStorageFallback(target)).toEqual([]);
  });
});

// The crash Sentry recorded (JAVASCRIPT-REACT-2F): ThemeProvider reads
// localStorage in its first render, above every ErrorBoundary.
describe('ThemeProvider with storage blocked', () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');

  afterEach(() => {
    if (original) Object.defineProperty(globalThis, 'localStorage', original);
    document.documentElement.classList.remove('light');
  });

  function Probe() {
    const { theme } = useTheme();
    return createElement('span', null, `theme:${theme}`);
  }

  it('throws without the fallback', () => {
    Object.defineProperty(globalThis, 'localStorage', blocked());
    expect(() => render(createElement(ThemeProvider, null, createElement(Probe)))).toThrow(/Access is denied/);
  });

  it('renders once the fallback is installed', () => {
    Object.defineProperty(globalThis, 'localStorage', blocked());
    expect(installStorageFallback(globalThis)).toEqual(['localStorage']);
    const { getByText } = render(createElement(ThemeProvider, null, createElement(Probe)));
    expect(getByText(/^theme:(dark|light)$/)).toBeInTheDocument();
  });
});
