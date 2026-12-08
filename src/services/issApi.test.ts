import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { logWarning } from '../utils/logger';

vi.mock('../utils/logger', () => ({ logWarning: vi.fn() }));

const primary = 'https://api.wheretheiss.at/v1/satellites/25544/tles';
const fallback = 'https://tle.ivanstanojevic.me/api/tle/25544';
const tle = {
  line1: '1 25544U 98067A   26341.90668910  .00009063  00000+0  16780-3 0  9997',
  line2: '2 25544  51.6297 160.3464 0007272 105.5746 254.6046 15.49777349598681',
};
const observer = [42.7, 23.3] as const;
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  fetchMock.mockReset();
  vi.setSystemTime(new Date('2026-12-08T19:58:00Z'));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('ISS pass predictions', () => {
  it('uses the working ISS provider and caches its successful forecast', async () => {
    fetchMock.mockResolvedValueOnce(Response.json(tle));
    const { getIssPasses } = await import('./issApi');

    const passes = await getIssPasses(...observer);

    expect(passes).toHaveLength(5);
    expect(await getIssPasses(...observer)).toEqual(passes);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([primary]);
    expect(logWarning).not.toHaveBeenCalled();
  });

  it.each([
    ['HTTP 508', () => new Response(null, { status: 508 })],
    ['the wrong satellite', () => Response.json({ ...tle, line2: tle.line2.replace('25544', '99999') })],
    ['outdated elements', () => Response.json({ ...tle, line1: '1 25544U 98067A   26330.90668910  .00009063  00000+0  16780-3 0  9995' })],
  ] as const)('uses the fallback when the primary returns %s', async (_reason, primaryResponse) => {
    fetchMock.mockResolvedValueOnce(primaryResponse()).mockResolvedValueOnce(Response.json(tle));
    const { getIssPasses } = await import('./issApi');

    expect(await getIssPasses(...observer)).toHaveLength(5);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([primary, fallback]);
    expect(logWarning).not.toHaveBeenCalled();
  });

  it('reports both providers down and allows the next request to recover', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 508 }))
      .mockResolvedValueOnce(Response.json(tle));
    const { getIssPasses } = await import('./issApi');

    await expect(getIssPasses(...observer)).rejects.toThrow('ISS orbital elements unavailable from all providers');
    expect(logWarning).toHaveBeenCalledExactlyOnceWith(
      'Error fetching ISS passes:',
      expect.objectContaining({
        errors: [
          expect.objectContaining({ message: expect.stringMatching(/HTTP 503/) }),
          expect.objectContaining({ message: expect.stringMatching(/HTTP 508/) }),
        ],
      }),
    );
    expect(await getIssPasses(...observer)).toHaveLength(5);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([primary, fallback, primary]);
  });
});
