import { useQuery } from '@tanstack/react-query';
import { useServerStore } from '@/stores/server.ts';
import { getStatus } from '../api/curseforge.ts';
import { modInstallerQueryKey } from '../lib/constants.ts';

const EMPTY: string[] = [];

/**
 * Whether an administrator configured CurseForge, plus blocked/recommended project policies
 * and loading state so pages don't bounce sources.
 */
export function useCurseforgeStatus(): {
  enabled: boolean;
  blockedProjects: string[];
  recommendedProjects: string[];
  isPending: boolean;
} {
  const serverUuid = useServerStore((state) => state.server.uuid);
  const { data, isPending } = useQuery({
    queryKey: modInstallerQueryKey('curseforge-status', serverUuid),
    queryFn: () => getStatus(serverUuid),
    staleTime: 5 * 60 * 1000,
    retry: false,
  });

  return {
    enabled: data?.curseforge === true,
    blockedProjects: data?.blockedProjects ?? EMPTY,
    recommendedProjects: data?.recommendedProjects ?? EMPTY,
    isPending,
  };
}
