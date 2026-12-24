import { useSyncExternalStore } from 'react';
import { getPwaState, subscribePwa } from '@/lib/pwa';

/** Read the current online, install and update state of the app. */
export function usePwa() {
  return useSyncExternalStore(subscribePwa, getPwaState, getPwaState);
}
