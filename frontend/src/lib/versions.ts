import type { ModVersion } from './catalog.ts';
import { isModLoader } from './constants.ts';

/**
 * Loaders a mod can be installed for, in a stable order.
 * Falls back to every loader listed when none of them is a known mod loader.
 */
export function installableLoaders(versions: ModVersion[]): string[] {
  const loaders = new Set(versions.flatMap((version) => version.loaders));
  const modLoaders = [...loaders].filter(isModLoader);

  return (modLoaders.length > 0 ? modLoaders : [...loaders]).sort();
}

/**
 * Orders Minecraft versions newest first. `order` maps a version to its index in Modrinth's
 * game version tag list (which is sorted newest first); versions missing from it are compared
 * numerically, segment by segment.
 */
export function compareGameVersions(a: string, b: string, order: Map<string, number>): number {
  const indexA = order.get(a);
  const indexB = order.get(b);
  if (indexA !== undefined && indexB !== undefined) return indexA - indexB;

  const partsA = a.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
  const partsB = b.split(/[.-]/).map((part) => Number.parseInt(part, 10) || 0);
  for (let i = 0; i < Math.max(partsA.length, partsB.length); i++) {
    const diff = (partsB[i] ?? 0) - (partsA[i] ?? 0);
    if (diff !== 0) return diff;
  }

  return 0;
}

export interface VersionFilter {
  /** Any of these loaders; `null` or empty for all. */
  loaders: string[] | null;
  gameVersion: string | null;
}

export const matchesFilter = (version: ModVersion, { loaders, gameVersion }: VersionFilter): boolean =>
  (!loaders?.length || version.loaders.some((loader) => loaders.includes(loader))) &&
  (!gameVersion || version.gameVersions.includes(gameVersion));

/** The version to preselect: the newest release, else (with pre-releases allowed) the newest one. */
export const preferredVersion = (versions: ModVersion[], includePreReleases = false): ModVersion | undefined =>
  versions.find((version) => version.channel === 'release') ?? (includePreReleases ? versions[0] : undefined);

/**
 * Why a version doesn't fit the server: its loaders don't include one the server loads, or it
 * doesn't list the server's Minecraft version. Unknown server values never count against it.
 */
export function platformMismatch(
  version: Pick<ModVersion, 'loaders' | 'gameVersions'>,
  serverLoaders: readonly string[],
  minecraftVersion: string | null,
): { loader: boolean; gameVersion: boolean } {
  const modLoaders = version.loaders.filter(isModLoader);
  return {
    loader: serverLoaders.length > 0 && modLoaders.length > 0 && !modLoaders.some((l) => serverLoaders.includes(l)),
    gameVersion:
      !!minecraftVersion && version.gameVersions.length > 0 && !version.gameVersions.includes(minecraftVersion),
  };
}

export const formatCount = (value: number): string =>
  new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(value);

const MINECRAFT_VERSION_RE =
  /^(?:(?:1|2[5-9]|[3-9][0-9])\.[0-9]+(?:\.[0-9]+)?(?:-(?:pre|rc|snapshot)-?[0-9]+)?|[0-9]{2}w[0-9]{2}[a-z])$/;

/** Mirrors `detect::is_valid_version`: release, year-based, pre/rc/snapshot, or weekly snapshot. */
export const isValidMinecraftVersion = (value: string): boolean => MINECRAFT_VERSION_RE.test(value.trim());

/** Mirrors `detect::safe_version`: 1-64 chars of `[A-Za-z0-9.+_-]` with at least one digit. */
export function isValidLoaderVersion(value: string): boolean {
  const trimmed = value.trim().replace(/^#+/, '');
  return trimmed.length > 0 && trimmed.length <= 64 && /[0-9]/.test(trimmed) && /^[A-Za-z0-9._+-]+$/.test(trimmed);
}

const MC_PREFIX_RE =
  /(?:^|[\s_-])(?:mc[-_ ]*)?(?:1\.\d+(?:\.\d+)?|2[5-9]\.\d+(?:\.\d+)?)(?:[-_ ]+(?:fabric|forge|neoforge|quilt))?[-_ ]+(?=v?\d+\.\d+)/gi;

/**
 * Extracts the mod's major semver number from version strings like `1.4.2`, `mc1.21.1-0.6.13`,
 * `jei-1.21.1-fabric-19.21.0.247`, or `Sodium 1.0.0 (Fabric 1.21.1)`.
 */
export function extractMajorVersion(version: string | null | undefined): number | null {
  if (!version) return null;
  const cleaned = version
    .replace(/\([^)]*\)/g, ' ')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/\+[^\s]*/g, '')
    .replace(MC_PREFIX_RE, ' ')
    .trim();
  const match = /(?:^|[\s_-])v?(\d+)\.\d+/i.exec(cleaned);
  if (!match) return null;
  const major = Number.parseInt(match[1], 10);
  return Number.isFinite(major) ? major : null;
}

/** Whether updating from `from` to `to` increases the major version (e.g. `1.x` -> `2.x` or `0.x` -> `1.x`). */
export function isMajorVersionBump(from: string | null | undefined, to: string | null | undefined): boolean {
  const fromMajor = extractMajorVersion(from);
  const toMajor = extractMajorVersion(to);
  return fromMajor !== null && toMajor !== null && toMajor > fromMajor;
}
