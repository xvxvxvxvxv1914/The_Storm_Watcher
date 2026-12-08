import * as satellite from 'satellite.js';
import { logWarning } from '../utils/logger';
import { cached } from '../utils/apiCache';
import { fetchJson } from '../utils/fetchJson';

const TTL_TLE    = 6 * 60 * 60 * 1000;  // 6 h — orbital elements change slowly
const TTL_PASSES = 60 * 60 * 1000;       // 1 h
const DAY_MS = 24 * 60 * 60 * 1000;
const UNIX_EPOCH_JULIAN_DAY = 2_440_587.5;
const MAX_TLE_AGE_DAYS = 3;
const ISS_POSITION_URL = 'https://api.wheretheiss.at/v1/satellites/25544';
const TLE_PROVIDERS = [
  `${ISS_POSITION_URL}/tles`,
  'https://tle.ivanstanojevic.me/api/tle/25544',
];

type Tle = { line1: string; line2: string };

export interface IssPosition {
  latitude: number;
  longitude: number;
  altitude: number;
  velocity: number;
  visibility: string;
}

export interface IssPass {
  date: string;
  time: string;
  duration: number; // seconds
  maxElevation: number; // degrees
  timestamp: number;
}

export const getIssPosition = async (): Promise<IssPosition> => {
  try {
    const data = await fetchJson<IssPosition>(ISS_POSITION_URL);
    return {
      latitude: data.latitude,
      longitude: data.longitude,
      altitude: data.altitude,
      velocity: data.velocity,
      visibility: data.visibility,
    };
  } catch (error) {
    logWarning('Error fetching ISS position:', error);
    return { latitude: 0, longitude: 0, altitude: 0, velocity: 0, visibility: 'unknown' };
  }
};

// In the TLE checksum each digit counts as itself, each minus sign counts as 1,
// and all other characters count as 0.
function isValidTleLine(line: unknown, prefix: string): line is string {
  if (typeof line !== 'string' || line.length !== 69 || !line.startsWith(prefix) || !/\d$/.test(line)) return false;
  const checksum = (line.slice(0, -1).match(/[\d-]/g) ?? [])
    .reduce((sum, char) => sum + (char === '-' ? 1 : Number(char)), 0);
  return checksum % 10 === Number(line.at(-1));
}

async function fetchIssTle(url: string): Promise<Tle> {
  const data = await fetchJson<Partial<Tle> | null>(url, 6000);
  const line1 = data?.line1;
  const line2 = data?.line2;
  if (!isValidTleLine(line1, '1 25544') || !isValidTleLine(line2, '2 25544 ')) {
    throw new Error(`Invalid ISS orbital elements from ${url}`);
  }

  const satrec = satellite.twoline2satrec(line1, line2);
  const now = new Date();
  const ageDays = UNIX_EPOCH_JULIAN_DAY + now.getTime() / DAY_MS - satrec.jdsatepoch;
  // Allow for both caches so even the last forecast made from this TLE uses
  // elements within the age limit.
  const cacheDays = (TTL_TLE + TTL_PASSES) / DAY_MS;
  if (!(ageDays >= -1 && ageDays + cacheDays <= MAX_TLE_AGE_DAYS)) {
    throw new Error(`ISS orbital elements outside the freshness window from ${url}`);
  }

  const { position } = satellite.propagate(satrec, now);
  if (typeof position !== 'object' || ![position.x, position.y, position.z].every(Number.isFinite)) {
    throw new Error(`Unusable ISS orbital elements from ${url}`);
  }
  return { line1, line2 };
}

const getTle = (): Promise<Tle> =>
  cached('iss-tle', TTL_TLE, async () => {
    const errors: unknown[] = [];
    for (const url of TLE_PROVIDERS) {
      try {
        return await fetchIssTle(url);
      } catch (error) {
        errors.push(error);
      }
    }
    throw new AggregateError(errors, 'ISS orbital elements unavailable from all providers');
  });

const toDeg = (rad: number) => (rad * 180) / Math.PI;

export const getIssPasses = (lat: number, lon: number, altMeters = 0): Promise<IssPass[]> =>
  cached(`iss-passes-${lat.toFixed(1)}-${lon.toFixed(1)}`, TTL_PASSES, async () => {
  try {
    const { line1, line2 } = await getTle();
    const satrec = satellite.twoline2satrec(line1, line2);

    const passes: IssPass[] = [];
    const now = new Date();
    const end = new Date(now.getTime() + 7 * DAY_MS);
    const obsGd = {
      longitude: satellite.degreesToRadians(lon),
      latitude: satellite.degreesToRadians(lat),
      height: altMeters / 1000,
    };

    const MIN_ELEVATION = 10; // degrees
    const step = 10; // seconds

    let inPass = false;
    let passStart: Date | null = null;
    let maxEl = 0;
    let passStartTimestamp = 0;

    let t = new Date(now.getTime());

    while (t < end && passes.length < 5) {
      const posVel = satellite.propagate(satrec, t);
      if (posVel.position && typeof posVel.position !== 'boolean') {
        const gmst = satellite.gstime(t);
        const lookAngles = satellite.ecfToLookAngles(
          obsGd,
          satellite.eciToEcf(posVel.position as satellite.EciVec3<number>, gmst)
        );
        const elDeg = toDeg(lookAngles.elevation);

        if (elDeg >= MIN_ELEVATION) {
          if (!inPass) {
            inPass = true;
            passStart = new Date(t);
            passStartTimestamp = t.getTime();
            maxEl = elDeg;
          } else {
            maxEl = Math.max(maxEl, elDeg);
          }
        } else if (inPass) {
          inPass = false;
          const duration = Math.round((t.getTime() - passStartTimestamp) / 1000);
          if (passStart && duration > 30) {
            passes.push({
              date: passStart.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' }),
              time: passStart.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }),
              duration,
              maxElevation: Math.round(maxEl),
              timestamp: passStartTimestamp,
            });
          }
          maxEl = 0;
          passStart = null;
        }
      }
      t = new Date(t.getTime() + step * 1000);
    }

    return passes;
  } catch (error) {
    logWarning('Error fetching ISS passes:', error);
    throw error;
  }
});
