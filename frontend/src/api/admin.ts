import { axiosInstance } from '@/api/axios.ts';

const BASE = '/api/admin/extensions/dev.caloptreyx.modinstaller';

export interface AdminSettings {
  curseforgeConfigured: boolean;
  blockedProjects: string[];
  recommendedProjects: string[];
}

interface RawAdminSettings {
  curseforge_configured: boolean;
  blocked_projects?: string[];
  recommended_projects?: string[];
}

const toSettings = (settings: RawAdminSettings): AdminSettings => ({
  curseforgeConfigured: settings.curseforge_configured,
  blockedProjects: Array.isArray(settings.blocked_projects) ? settings.blocked_projects : [],
  recommendedProjects: Array.isArray(settings.recommended_projects) ? settings.recommended_projects : [],
});

export async function getAdminSettings(): Promise<AdminSettings> {
  const { data } = await axiosInstance.get(`${BASE}/settings`);
  return toSettings(data.settings);
}

/** Stores `apiKey` as the CurseForge key; an empty string removes it. */
export async function saveCurseforgeKey(apiKey: string): Promise<AdminSettings> {
  const { data } = await axiosInstance.put(`${BASE}/settings`, { curseforge_api_key: apiKey });
  return toSettings(data.settings);
}

/** Saves blocked and recommended project policy lists without touching the CurseForge API key. */
export async function saveAdminPolicies(
  blockedProjects: string[],
  recommendedProjects: string[],
): Promise<AdminSettings> {
  const { data } = await axiosInstance.put(`${BASE}/settings`, {
    blocked_projects: blockedProjects,
    recommended_projects: recommendedProjects,
  });
  return toSettings(data.settings);
}

/** Checks `apiKey` against CurseForge, or the stored key when it is omitted. */
export async function verifyCurseforgeKey(apiKey?: string): Promise<void> {
  await axiosInstance.post(`${BASE}/curseforge/verify`, { api_key: apiKey || undefined });
}
