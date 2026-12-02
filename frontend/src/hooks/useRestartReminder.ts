import { useSyncExternalStore } from 'react';
import { useServerStore } from '@/stores/server.ts';

const dirtyServers = new Set<string>();
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Records that mods changed on `serverUuid` during this session, showing the restart reminder. */
export function markRestartNeeded(serverUuid: string): void {
  if (!dirtyServers.has(serverUuid)) {
    dirtyServers.add(serverUuid);
    notify();
  }
}

/** Dismisses the restart reminder for `serverUuid` until the next mod mutation. */
export function dismissRestartReminder(serverUuid: string): void {
  if (dirtyServers.delete(serverUuid)) {
    notify();
  }
}

/** Whether mods were changed on the current server during this session. */
export function useRestartReminder() {
  const serverUuid = useServerStore((state) => state.server.uuid);
  const needsRestart = useSyncExternalStore(
    subscribe,
    () => dirtyServers.has(serverUuid),
    () => false,
  );

  return {
    needsRestart,
    markNeeded: () => markRestartNeeded(serverUuid),
    dismiss: () => dismissRestartReminder(serverUuid),
  };
}
