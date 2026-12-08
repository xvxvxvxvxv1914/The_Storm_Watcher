import { supabase } from '../lib/supabase';

export interface CommunityPulse { mood: string; symptom: string; count: number }
interface MoodStats { mood_type: string; count: number; percentage: number }

const DAY_MS = 24 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 10_000;
const RETRY_DELAY_MS = 750;

type CommunityQueryResult<T> = {
  data: T | null;
  error: { message: string } | null;
  status: number;
};

async function readRecentMood<T>(
  query: (since: string, signal: AbortSignal) => PromiseLike<CommunityQueryResult<T>>,
  signal: AbortSignal,
): Promise<T | null> {
  const since = new Date(Date.now() - DAY_MS).toISOString();
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    const ctrl = new AbortController();
    const cancel = () => ctrl.abort();
    signal.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(cancel, REQUEST_TIMEOUT_MS);
    try {
      const { data, error, status } = await query(since, ctrl.signal);
      signal.throwIfAborted();
      if (!error) return data;
      // The pinned PostgREST client reports fetch and timeout failures with status 0.
      const transient = status === 0 || status === 408 || (status >= 500 && status < 600);
      if (attempt > 0 || !transient || !navigator.onLine) throw error;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
    }

    await new Promise<void>(resolve => {
      const finish = () => {
        clearTimeout(backoff);
        signal.removeEventListener('abort', finish);
        resolve();
      };
      const backoff = setTimeout(finish, RETRY_DELAY_MS);
      signal.addEventListener('abort', finish, { once: true });
    });
  }
}

export async function getCommunityPulse(signal: AbortSignal): Promise<CommunityPulse | null> {
  const data = await readRecentMood(
    (since, requestSignal) => supabase.from('mood_entries')
      .select('mood_type, symptoms').gte('created_at', since).abortSignal(requestSignal),
    signal,
  );
  if (!data?.length) return null;
  const moods: Record<string, number> = {};
  const symptoms: Record<string, number> = {};
  for (const entry of data) {
    moods[entry.mood_type] = (moods[entry.mood_type] ?? 0) + 1;
    for (const symptom of entry.symptoms ?? []) symptoms[symptom] = (symptoms[symptom] ?? 0) + 1;
  }
  const mostCommon = (counts: Record<string, number>) => Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0];
  return { mood: mostCommon(moods) ?? 'neutral', symptom: mostCommon(symptoms) ?? '', count: data.length };
}

export async function getCommunityMoodStats(signal: AbortSignal): Promise<MoodStats[]> {
  const data = await readRecentMood(
    (since, requestSignal) => supabase.from('mood_entries')
      .select('mood_type').gte('created_at', since).abortSignal(requestSignal),
    signal,
  );
  if (!data?.length) return [];
  const moodCounts: Record<string, number> = {};
  for (const { mood_type } of data) moodCounts[mood_type] = (moodCounts[mood_type] ?? 0) + 1;
  return Object.entries(moodCounts)
    .map(([mood_type, count]) => ({ mood_type, count, percentage: count / data.length * 100 }))
    .sort((a, b) => b.count - a.count);
}
