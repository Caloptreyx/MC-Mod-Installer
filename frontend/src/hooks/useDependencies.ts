import { useQuery } from '@tanstack/react-query';
import { useServerStore } from '@/stores/server.ts';
import { getProjectFiles, getSummaries } from '../api/curseforge.ts';
import { getProjects, getProjectVersions, getVersion } from '../api/modrinth.ts';
import {
  type DependencyRelation,
  fromModrinthProject,
  fromModrinthVersion,
  type ModSummary,
  type ModVersion,
  sortNewestFirst,
} from '../lib/catalog.ts';
import { modInstallerQueryKey } from '../lib/constants.ts';
import { canDownload } from '../lib/modActions.ts';
import { preferredVersion } from '../lib/versions.ts';

export interface DependencyEntry {
  relation: DependencyRelation;
  project: ModSummary;
  /** For required dependencies that aren't installed: the version that fits the server, if any. */
  version: ModVersion | null;
}

/** Required and incompatible dependencies of `version`, with a fitting version for each required one. */
async function resolve(
  serverUuid: string,
  version: ModVersion,
  loaders: string[],
  minecraftVersion: string | null,
): Promise<DependencyEntry[]> {
  const relevant = version.dependencies.filter((dependency) => dependency.relation !== 'optional');
  if (relevant.length === 0) return [];

  if (version.source === 'modrinth') {
    // Modrinth may name only the version; its project comes with it.
    const pinned = new Map<string, ModVersion>();
    const pinnedByVersionId = new Map<string, ModVersion>();
    for (const dependency of relevant) {
      if (!dependency.projectId && dependency.versionId) {
        try {
          const pinnedVersion = fromModrinthVersion(await getVersion(dependency.versionId));
          pinned.set(pinnedVersion.projectId, pinnedVersion);
          pinnedByVersionId.set(pinnedVersion.id, pinnedVersion);
        } catch {
          // A deleted or unavailable dependency version shouldn't abort the rest.
        }
      }
    }

    const seen = new Set<string>();
    const entries = relevant.flatMap((dependency) => {
      const projectId =
        dependency.projectId ??
        (dependency.versionId ? pinnedByVersionId.get(dependency.versionId)?.projectId : undefined);
      if (!projectId || projectId === version.projectId) return [];
      const dedupeKey = `${dependency.relation}:${projectId}`;
      if (seen.has(dedupeKey)) return [];
      seen.add(dedupeKey);
      return [{ ...dependency, projectId }];
    });
    if (entries.length === 0) return [];

    const uniqueIds = [...new Set(entries.map((entry) => entry.projectId))];
    const projects = new Map<string, ModSummary>();
    for (let start = 0; start < uniqueIds.length; start += 100) {
      try {
        for (const project of await getProjects(uniqueIds.slice(start, start + 100))) {
          projects.set(project.id, fromModrinthProject(project));
        }
      } catch {
        // Continue with any projects that loaded.
      }
    }

    const resolved: DependencyEntry[] = [];
    for (const entry of entries) {
      const project = projects.get(entry.projectId);
      if (!project) continue;
      let candidate: ModVersion | null = null;
      if (entry.relation === 'required') {
        try {
          if (entry.versionId) {
            candidate =
              pinnedByVersionId.get(entry.versionId) ??
              pinned.get(entry.projectId) ??
              fromModrinthVersion(await getVersion(entry.versionId));
          } else {
            const versions = sortNewestFirst(
              (
                await getProjectVersions(entry.projectId, {
                  loaders,
                  gameVersions: minecraftVersion ? [minecraftVersion] : undefined,
                })
              ).map(fromModrinthVersion),
            );
            candidate = preferredVersion(versions, true) ?? null;
          }
        } catch {
          candidate = null;
        }
      }
      resolved.push({ relation: entry.relation, project, version: candidate });
    }
    return resolved;
  }

  const seen = new Set<string>();
  const deduped = relevant.filter((dependency) => {
    if (!dependency.projectId || dependency.projectId === version.projectId) return false;
    const dedupeKey = `${dependency.relation}:${dependency.projectId}`;
    if (seen.has(dedupeKey)) return false;
    seen.add(dedupeKey);
    return true;
  });
  if (deduped.length === 0) return [];

  const ids = [...new Set(deduped.map((dependency) => dependency.projectId!))];
  const projects = new Map<string, ModSummary>();
  for (let start = 0; start < ids.length; start += 50) {
    try {
      for (const project of await getSummaries(serverUuid, ids.slice(start, start + 50))) {
        projects.set(project.id, project);
      }
    } catch {
      // Continue with any summaries that loaded.
    }
  }

  const resolved: DependencyEntry[] = [];
  for (const dependency of deduped) {
    const project = projects.get(dependency.projectId!);
    if (!project) continue;
    let candidate: ModVersion | null = null;
    if (dependency.relation === 'required') {
      try {
        const files = await getProjectFiles(serverUuid, project.id, { loaders, gameVersion: minecraftVersion });
        const releases = files.filter((file) => file.channel === 'release');
        candidate = releases.find(canDownload) ?? releases[0] ?? files.find(canDownload) ?? files[0] ?? null;
      } catch {
        candidate = null;
      }
    }
    resolved.push({ relation: dependency.relation, project, version: candidate });
  }
  return resolved;
}

/** Dependencies of the version about to be installed, for the server's loader and Minecraft version. */
export function useDependencies(version: ModVersion | undefined, loaders: string[], minecraftVersion: string | null) {
  const serverUuid = useServerStore((state) => state.server.uuid);

  return useQuery({
    queryKey: modInstallerQueryKey('dependencies', version?.source, version?.id, loaders, minecraftVersion),
    queryFn: () => resolve(serverUuid, version!, loaders, minecraftVersion),
    enabled: !!version,
    staleTime: 5 * 60 * 1000,
  });
}
