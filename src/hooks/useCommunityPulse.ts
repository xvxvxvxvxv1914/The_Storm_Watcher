import { getCommunityPulse } from '../services/communityPulse';
import { useCommunityRead } from './useCommunityRead';

export function useCommunityPulse(refreshKey = 0) {
  return useCommunityRead(getCommunityPulse, 'Error fetching pulse (non-critical):', { refreshKey, pollMs: 60000 });
}
