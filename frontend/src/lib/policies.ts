import type { ModSource } from './constants.ts';

export interface PolicyProjectRef {
  source: ModSource;
  id: string;
  slug?: string | null;
}

/** Returns whether `project` is blocked by any rule in `blockedProjects`. */
export function isProjectBlocked(blockedProjects: readonly string[], project: PolicyProjectRef): boolean {
  if (blockedProjects.length === 0) return false;
  const source = project.source.toLowerCase();
  const id = project.id.trim().toLowerCase();
  const slug = project.slug?.trim().toLowerCase() || null;

  const byId = `${source}:${id}`;
  const bySlug = slug ? `${source}:${slug}` : null;

  return blockedProjects.some((raw) => {
    const rule = raw.trim().toLowerCase();
    return rule === byId || rule === id || (bySlug !== null && rule === bySlug) || (slug !== null && rule === slug);
  });
}

/** Parses a `source:id` recommended project entry into `{ source, id }`, or `null` if invalid. */
export function parseRecommendedRef(raw: string): { source: ModSource; id: string } | null {
  const trimmed = raw.trim().toLowerCase();
  const idx = trimmed.indexOf(':');
  if (idx <= 0) return null;
  const source = trimmed.slice(0, idx);
  const id = trimmed.slice(idx + 1).trim();
  if (!id) return null;
  if (source === 'modrinth') return { source: 'modrinth', id };
  if (source === 'curseforge' && /^\d+$/.test(id) && Number(id) > 0) return { source: 'curseforge', id };
  return null;
}
