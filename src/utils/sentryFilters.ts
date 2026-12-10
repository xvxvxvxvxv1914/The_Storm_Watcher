// What main.tsx keeps out of Sentry, and which route a report takes there.
// Pure functions, apart from main.tsx, so the rules have tests.

/** The browser state the noise rules read; a parameter so tests can set it. */
export interface PageState {
  /** navigator.webdriver: the browser is being driven by automation. */
  automated: boolean;
  /** Google Translate, or Chrome's built-in translation, has rewritten the page. */
  machineTranslated: boolean;
}

export function currentPageState(): PageState {
  const html = document.documentElement.classList;
  return {
    automated: navigator.webdriver === true,
    machineTranslated: html.contains('translated-ltr') || html.contains('translated-rtl'),
  };
}

/**
 * The name and message of an Error, or of the plain object supabase-js returns
 * in place of one: `{ message: 'TypeError: Failed to fetch', details, hint,
 * code }`. logError and logWarning send that object as extra.err, and the
 * pulse alone had 69 of them in Sentry (JAVASCRIPT-REACT-1J, Aug–Dec 2026).
 */
function errorLike(reason: unknown): { name: string; message: string } | null {
  if (reason instanceof Error) return { name: reason.name, message: reason.message };
  if (typeof reason !== 'object' || reason === null) return null;
  const { message } = reason as { message?: unknown };
  if (typeof message !== 'string') return null;
  const named = /^(\w+Error): ([\s\S]*)$/.exec(message);
  return named ? { name: named[1], message: named[2] } : { name: '', message };
}

/** True for a report that says nothing about this app's code. */
export function isNoise(reason: unknown, page: PageState): boolean {
  // An automated browser is a monitor or a scraper, not a visitor. One has
  // loaded /iss every two hours since 2026-11-12 in a browser without WebGL;
  // its two errors per visit were 162 of the ~190 reports Sentry accepted in
  // the 30 days to 2026-12-10.
  if (page.automated) return true;
  const err = errorLike(reason);
  if (!err) return false;

  // Plain network failures: the visitor is offline, or an upstream source
  // (NOAA, GFZ) hiccupped. Chrome and Edge say 'Failed to fetch', Safari
  // 'Load failed', Firefox 'NetworkError when attempting to fetch resource.';
  // Sentry may append the host in parentheses, hence prefixes.
  if (
    err.name === 'AbortError'
    || err.message.startsWith('Failed to fetch')
    || err.message.startsWith('Load failed')
    || err.message.startsWith('NetworkError when attempting to fetch resource')
  ) {
    return true;
  }

  // The device cannot give three.js a WebGL context. Both globes already show
  // their fallback for this, so there is nothing left to fix.
  if (err.message === 'Error creating WebGL context.') return true;

  // Machine translation replaces the text nodes React rendered, and React then
  // fails to remove or insert around nodes it can no longer find. Dropped only
  // while the page is translated: anywhere else this is a real bug.
  if (
    page.machineTranslated
    && err.name === 'NotFoundError'
    && /'(removeChild|insertBefore)' on 'Node'/.test(err.message)
  ) {
    return true;
  }

  return false;
}

/** The parts of a Sentry envelope read here: [headers, [[item header, payload], …]]. */
type EnvelopeLike = readonly [unknown, ReadonlyArray<readonly [{ type?: string }, ...unknown[]]>];

/** A session replay's envelope: its event or a recording segment. */
export function isReplayEnvelope(envelope: EnvelopeLike): boolean {
  return envelope[1].some(([item]) => item.type === 'replay_event' || item.type === 'replay_recording');
}

/**
 * Sentry's own envelope endpoint for a DSN, authenticated in the query string
 * the way the SDK does it when no tunnel is set.
 * `https://KEY@o1.ingest.de.sentry.io/42` → `https://o1.ingest.de.sentry.io/api/42/envelope/?sentry_version=7&sentry_key=KEY`
 */
export function directEnvelopeUrl(dsn: string): string {
  const url = new URL(dsn);
  const segments = url.pathname.split('/').filter(Boolean);
  const projectId = segments.pop();
  const prefix = segments.map((s) => `/${s}`).join('');
  return `${url.protocol}//${url.host}${prefix}/api/${projectId}/envelope/?sentry_version=7&sentry_key=${encodeURIComponent(url.username)}`;
}
