import { afterEach, describe, expect, it, vi } from 'vitest';
import { currentPageState, directEnvelopeUrl, isNoise, isReplayEnvelope, type PageState } from './sentryFilters';

const visitor: PageState = { automated: false, machineTranslated: false };

function named(name: string, message: string): Error {
  const err = new Error(message);
  err.name = name;
  return err;
}

describe('isNoise', () => {
  it('drops every report from an automated browser, whatever it is', () => {
    const page = { ...visitor, automated: true };
    expect(isNoise(new TypeError('Cannot read properties of undefined'), page)).toBe(true);
    expect(isNoise('a string reason', page)).toBe(true);
  });

  it("drops each browser's wording of a plain network failure, with or without the host Sentry appends", () => {
    for (const message of [
      'Failed to fetch',
      'Failed to fetch (services.swpc.noaa.gov)',
      'Load failed',
      'Load failed (kp.gfz.de)',
      'NetworkError when attempting to fetch resource.',
      'NetworkError when attempting to fetch resource. (services.swpc.noaa.gov)',
    ]) {
      expect(isNoise(new TypeError(message), visitor), message).toBe(true);
    }
    expect(isNoise(named('AbortError', 'The operation was aborted.'), visitor)).toBe(true);
  });

  it('reads the plain error objects supabase-js returns when the network fails', () => {
    // As JAVASCRIPT-REACT-1J recorded it (extra.err), stack shortened.
    const chrome = { code: '', details: 'TypeError: Failed to fetch\n    at db-vendor.js:23:22263', hint: '', message: 'TypeError: Failed to fetch' };
    expect(isNoise(chrome, visitor)).toBe(true);
    expect(isNoise({ ...chrome, message: 'TypeError: Load failed' }, visitor)).toBe(true);
    expect(isNoise({ ...chrome, message: 'TypeError: NetworkError when attempting to fetch resource.' }, visitor)).toBe(true);
    expect(isNoise({ ...chrome, message: 'AbortError: signal is aborted without reason' }, visitor)).toBe(true);
    // A real database error in the same shape still reports.
    expect(isNoise({ code: 'PGRST301', details: null, hint: null, message: 'JWT expired' }, visitor)).toBe(false);
    expect(isNoise({ code: '42501', details: null, hint: null, message: 'permission denied for table mood_entries' }, visitor)).toBe(false);
    expect(isNoise({ message: 42 }, visitor)).toBe(false);
    expect(isNoise(null, visitor)).toBe(false);
  });

  it('drops a missing WebGL context, which the globes already handle with a fallback', () => {
    expect(isNoise(new Error('Error creating WebGL context.'), visitor)).toBe(true);
  });

  it('drops the removeChild/insertBefore conflict only while the page is machine-translated', () => {
    const removeChild = named('NotFoundError', "Failed to execute 'removeChild' on 'Node': The node to be removed is not a child of this node.");
    const insertBefore = named('NotFoundError', "Failed to execute 'insertBefore' on 'Node': The node before which the new node is to be inserted is not a child of this node.");
    const translated = { ...visitor, machineTranslated: true };

    expect(isNoise(removeChild, translated)).toBe(true);
    expect(isNoise(insertBefore, translated)).toBe(true);
    expect(isNoise(removeChild, visitor)).toBe(false);
    expect(isNoise(insertBefore, visitor)).toBe(false);
  });

  it('keeps real errors, including ones that only mention the network or WebGL', () => {
    expect(isNoise(new TypeError("Cannot read properties of null (reading 'kp')"), visitor)).toBe(false);
    expect(isNoise(new Error('HTTP 508 from https://tle.ivanstanojevic.me/api/tle/25544'), visitor)).toBe(false);
    expect(isNoise(new Error('ISSGlobe texture load failed'), visitor)).toBe(false);
    expect(isNoise(new Error('Shader failed: Error creating WebGL context.'), visitor)).toBe(false);
    expect(isNoise('a string reason', visitor)).toBe(false);
    expect(isNoise(undefined, visitor)).toBe(false);
  });
});

describe('currentPageState', () => {
  afterEach(() => {
    document.documentElement.classList.remove('translated-ltr', 'translated-rtl');
  });

  it('reads the classes Google Translate puts on <html>', () => {
    expect(currentPageState().machineTranslated).toBe(false);
    document.documentElement.classList.add('translated-ltr');
    expect(currentPageState().machineTranslated).toBe(true);
    document.documentElement.classList.replace('translated-ltr', 'translated-rtl');
    expect(currentPageState().machineTranslated).toBe(true);
  });

  it('reads navigator.webdriver, the flag automated browsers set', () => {
    // happy-dom itself reports true, so each case sets it explicitly.
    const webdriver = vi.spyOn(navigator, 'webdriver', 'get');
    try {
      webdriver.mockReturnValue(false);
      expect(currentPageState().automated).toBe(false);
      webdriver.mockReturnValue(true);
      expect(currentPageState().automated).toBe(true);
    } finally {
      webdriver.mockRestore();
    }
  });
});

describe('isReplayEnvelope', () => {
  it('recognises both kinds of replay item and nothing else', () => {
    expect(isReplayEnvelope([{}, [[{ type: 'replay_event' }, {}], [{ type: 'replay_recording' }, '']]])).toBe(true);
    expect(isReplayEnvelope([{}, [[{ type: 'replay_recording' }, '']]])).toBe(true);
    expect(isReplayEnvelope([{}, [[{ type: 'event' }, {}]]])).toBe(false);
    expect(isReplayEnvelope([{}, [[{ type: 'transaction' }, {}], [{ type: 'client_report' }, {}]]])).toBe(false);
    expect(isReplayEnvelope([{}, []])).toBe(false);
  });
});

describe('directEnvelopeUrl', () => {
  it('builds the ingest URL the SDK would use for a sentry.io DSN', () => {
    expect(directEnvelopeUrl('https://publickey@o123.ingest.de.sentry.io/456'))
      .toBe('https://o123.ingest.de.sentry.io/api/456/envelope/?sentry_version=7&sentry_key=publickey');
  });

  it('keeps a path prefix (self-hosted Sentry under a sub-path)', () => {
    expect(directEnvelopeUrl('https://abc@sentry.example.com/sentry/7'))
      .toBe('https://sentry.example.com/sentry/api/7/envelope/?sentry_version=7&sentry_key=abc');
  });
});
