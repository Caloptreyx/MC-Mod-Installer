import { useQuery } from '@tanstack/react-query';
import { useServerStore } from '@/stores/server.ts';
import { getStatus } from '../api/curseforge.ts';
import { modInstallerQueryKey } from '../lib/constants.ts';

/** Whether an administrator configured CurseForge, plus loading state so pages don't bounce sources. */
export function useCurseforgeStatus(): { enabled: boolean; isPending: boolean } {
  const serverUuid = useServerStore((state) => state.server.uuid);
  const { data, isPending } = useQuery({
    queryKey: modInstallerQueryKey('curseforge-status', serverUuid),
    queryFn: () => getStatus(serverUuid),
    staleTime: 5 * 60 * 1000,
    retry: false,
  });

  return {
    enabled: data === true,
    isPending,
  };
}
