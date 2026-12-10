/**
 * Keeps the app alive when the browser refuses web storage.
 *
 * With site data blocked (Chrome "Block all cookies" or a per-site block, some
 * in-app browsers and crawlers) merely *reading* `window.localStorage` throws a
 * SecurityError; an Android WebView with DOM storage off returns null instead.
 * The app reads storage in ~60 places, several of them during render. On
 * 2026-11-19 ThemeProvider's first render threw (Sentry JAVASCRIPT-REACT-2F,
 * with 2E for sessionStorage from the chunk-reload listener in main.tsx) and
 * the page never came up: ThemeProvider sits above every ErrorBoundary.
 *
 * Rather than wrap every call site, main.tsx imports this module first, so it
 * runs before any other module. Only an area that cannot be read is replaced,
 * with a Map-backed Storage: the visit works and nothing persists, which is
 * what the visitor chose by blocking storage. A readable area is never touched.
 * Measured in Chrome 2026-12-10: both areas are own, configurable accessors on
 * `window`, and a bare `localStorage` resolves to the replacement.
 */

export type StorageAreaName = 'localStorage' | 'sessionStorage';

const AREAS: readonly StorageAreaName[] = ['localStorage', 'sessionStorage'];

export function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() { return map.size; },
    key: (index: number) => [...map.keys()][index] ?? null,
    getItem: (key: string) => map.get(String(key)) ?? null,
    setItem: (key: string, value: string) => { map.set(String(key), String(value)); },
    removeItem: (key: string) => { map.delete(String(key)); },
    clear: () => { map.clear(); },
  };
}

function isUsable(target: object, name: StorageAreaName): boolean {
  try {
    const area = (target as Partial<Record<StorageAreaName, Storage | null>>)[name];
    if (!area) return false;
    area.getItem('tsw_storage_probe');
    return true;
  } catch {
    return false;
  }
}

/** Returns the areas it replaced: empty when storage works, the normal case. */
export function installStorageFallback(target: object = globalThis): StorageAreaName[] {
  const replaced: StorageAreaName[] = [];
  for (const name of AREAS) {
    if (isUsable(target, name)) continue;
    try {
      Object.defineProperty(target, name, {
        value: createMemoryStorage(),
        configurable: true,
        writable: true,
      });
      replaced.push(name);
    } catch {
      /* a non-configurable property cannot be replaced: nothing more to do */
    }
  }
  return replaced;
}

installStorageFallback();
