import type { ModVersion } from './catalog.ts';
import type { InstalledMod } from './issues.ts';
import { DISABLED_SUFFIX, type ModSource } from './constants.ts';
import { isAllowedDownload, isSafeJarName } from './files.ts';
import { buildZip, readZipEntry } from './zip.ts';

export interface MrpackFileEntry {
  path: string;
  hashes: { sha1?: string; sha512?: string };
  env?: { client?: string; server?: string };
  downloads: string[];
  fileSize: number;
}

export interface MrpackIndex {
  formatVersion: 1;
  game: 'minecraft';
  versionId: string;
  name: string;
  summary?: string;
  files: MrpackFileEntry[];
  dependencies: Record<string, string>;
}

export interface MrpackExportMeta {
  name: string;
  versionId?: string;
  minecraftVersion: string | null;
  loader: string | null;
  loaderVersion: string | null;
}

export interface MrpackExportResult {
  index: MrpackIndex;
  includedCount: number;
  skipped: {
    disabled: number;
    curseforge: number;
    unknown: number;
    other: number;
  };
}

const LOADER_DEPENDENCY_KEY: Record<string, string> = {
  fabric: 'fabric-loader',
  quilt: 'quilt-loader',
  forge: 'forge',
  neoforge: 'neoforge',
};

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8');

/** Builds a Modrinth `modrinth.index.json` object from currently installed active Modrinth mods. */
export function buildMrpackIndex(mods: readonly InstalledMod[], meta: MrpackExportMeta): MrpackExportResult {
  const dependencies: Record<string, string> = {};
  if (meta.minecraftVersion) dependencies.minecraft = meta.minecraftVersion;
  const loaderKey = meta.loader ? LOADER_DEPENDENCY_KEY[meta.loader.toLowerCase()] : undefined;
  if (loaderKey && meta.loaderVersion) dependencies[loaderKey] = meta.loaderVersion;

  const files: MrpackFileEntry[] = [];
  const skipped = { disabled: 0, curseforge: 0, unknown: 0, other: 0 };

  for (const mod of mods) {
    if (!mod.enabled) {
      skipped.disabled++;
      continue;
    }
    if (mod.source === 'curseforge') {
      skipped.curseforge++;
      continue;
    }
    if (!mod.source || !mod.version) {
      skipped.unknown++;
      continue;
    }
    const file = mod.version.file;
    if (
      mod.source !== 'modrinth' ||
      !file?.url ||
      !isAllowedDownload('modrinth', file.url) ||
      !isSafeJarName(mod.fileName) ||
      (!file.sha1 && !file.sha512)
    ) {
      skipped.other++;
      continue;
    }

    const hashes: { sha1?: string; sha512?: string } = {};
    if (file.sha1) hashes.sha1 = file.sha1.toLowerCase();
    if (file.sha512) hashes.sha512 = file.sha512.toLowerCase();

    const clientOnly = Boolean(mod.project?.clientOnly || mod.version.clientOnly);
    files.push({
      path: `mods/${mod.fileName}`,
      hashes,
      env: {
        client: clientOnly ? 'required' : 'optional',
        server: clientOnly ? 'unsupported' : 'required',
      },
      downloads: [file.url],
      fileSize: file.size,
    });
  }

  return {
    index: {
      formatVersion: 1,
      game: 'minecraft',
      versionId: meta.versionId ?? '1.0.0',
      name: meta.name.trim() || 'Server Modpack',
      files,
      dependencies,
    },
    includedCount: files.length,
    skipped,
  };
}

/** Builds a valid `.mrpack` ZIP archive containing `modrinth.index.json`. */
export function buildMrpackZip(
  mods: readonly InstalledMod[],
  meta: MrpackExportMeta,
): {
  bytes: Uint8Array;
  result: MrpackExportResult;
} {
  const result = buildMrpackIndex(mods, meta);
  const indexBytes = encoder.encode(`${JSON.stringify(result.index, null, 2)}\n`);
  const bytes = buildZip([{ name: 'modrinth.index.json', data: indexBytes }]);
  return { bytes, result };
}

/** Exports all installed mods (Modrinth, CurseForge, and unknown jars) as structured JSON. */
export function buildJsonModlist(mods: readonly InstalledMod[], meta: MrpackExportMeta): string {
  const payload = {
    exportedAt: new Date().toISOString(),
    server: {
      name: meta.name,
      loader: meta.loader,
      loaderVersion: meta.loaderVersion,
      minecraftVersion: meta.minecraftVersion,
    },
    mods: mods.map((mod) => ({
      fileName: mod.fileName,
      enabled: mod.enabled,
      pinned: mod.pinned,
      size: mod.size,
      sha1: mod.sha1,
      source: mod.source,
      projectId: mod.project?.id ?? null,
      slug: mod.project?.slug ?? null,
      title: mod.project?.title ?? null,
      version: mod.version?.versionNumber ?? null,
      url: mod.project?.url ?? null,
    })),
  };
  return `${JSON.stringify(payload, null, 2)}\n`;
}

/** Exports all installed mods as a Markdown list with versions and links. */
export function buildMarkdownModlist(mods: readonly InstalledMod[], meta: MrpackExportMeta): string {
  const lines: string[] = [`# ${meta.name.trim() || 'Server Modlist'}`, ''];
  const details = [
    meta.loader ? `Loader: ${meta.loader}${meta.loaderVersion ? ` ${meta.loaderVersion}` : ''}` : null,
    meta.minecraftVersion ? `Minecraft: ${meta.minecraftVersion}` : null,
    `Mods: ${mods.length}`,
  ].filter(Boolean);
  if (details.length > 0) {
    lines.push(details.join(' · '), '');
  }

  for (const mod of mods) {
    const title = mod.project?.title ?? mod.fileName;
    const linked = mod.project?.url ? `[${title}](${mod.project.url})` : title;
    const version = mod.version ? ` \`${mod.version.versionNumber}\`` : '';
    const flags = [!mod.enabled ? 'disabled' : null, mod.pinned ? 'pinned' : null].filter(Boolean);
    const suffix = flags.length > 0 ? ` _(${flags.join(', ')})_` : '';
    lines.push(`- ${linked}${version}${suffix} — \`${mod.fileName}\``);
  }

  return `${lines.join('\n')}\n`;
}

export interface ParsedMrpackMod {
  id: string;
  path: string;
  filename: string;
  url: string | null;
  source: ModSource | null;
  sha1: string | null;
  sha512: string | null;
  fileSize: number;
  clientOnly: boolean;
  alreadyInstalled: boolean;
  /** Ready to install automatically via the verified download pipeline. */
  installable: boolean;
}

export interface ParsedMrpack {
  name: string;
  versionId: string;
  summary: string | null;
  dependencies: Record<string, string>;
  mods: ParsedMrpackMod[];
  skippedNonModCount: number;
}

function detectAllowedDownload(urls: readonly string[]): { source: ModSource; url: string } | null {
  for (const url of urls) {
    if (isAllowedDownload('modrinth', url)) return { source: 'modrinth', url };
    if (isAllowedDownload('curseforge', url)) return { source: 'curseforge', url };
  }
  return null;
}

/**
 * Parses a `.mrpack` ZIP archive client-side and classifies each mod entry against the server's
 * already-installed mods (matching by SHA-1 or jar filename).
 */
export async function parseMrpackZip(
  bytes: Uint8Array,
  installedMods: readonly Pick<InstalledMod, 'fileName' | 'sha1'>[] = [],
): Promise<ParsedMrpack> {
  const indexBytes = await readZipEntry(bytes, 'modrinth.index.json');
  if (!indexBytes) {
    throw new Error('This archive does not contain a modrinth.index.json manifest.');
  }

  let raw: unknown;
  try {
    raw = JSON.parse(decoder.decode(indexBytes));
  } catch {
    throw new Error('modrinth.index.json is not valid JSON.');
  }

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('modrinth.index.json has an invalid root structure.');
  }
  const obj = raw as Record<string, unknown>;
  if (obj.formatVersion !== 1 || obj.game !== 'minecraft' || !Array.isArray(obj.files)) {
    throw new Error('Unsupported .mrpack manifest format (expected formatVersion 1 for minecraft).');
  }

  const installedSha1 = new Set(installedMods.flatMap((mod) => (mod.sha1 ? [mod.sha1.toLowerCase()] : [])));
  const installedNames = new Set(
    installedMods.flatMap((mod) => {
      const lower = mod.fileName.toLowerCase();
      return lower.endsWith(DISABLED_SUFFIX) ? [lower, lower.slice(0, -DISABLED_SUFFIX.length)] : [lower];
    }),
  );

  const dependencies: Record<string, string> = {};
  if (obj.dependencies && typeof obj.dependencies === 'object' && !Array.isArray(obj.dependencies)) {
    for (const [key, value] of Object.entries(obj.dependencies as Record<string, unknown>)) {
      if (typeof value === 'string' && value.trim()) dependencies[key] = value.trim();
    }
  }

  const mods: ParsedMrpackMod[] = [];
  let skippedNonModCount = 0;

  for (let i = 0; i < obj.files.length; i++) {
    const entry = obj.files[i];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      skippedNonModCount++;
      continue;
    }
    const rec = entry as Record<string, unknown>;
    const path = typeof rec.path === 'string' ? rec.path.replace(/^\/+/, '') : '';
    if (!path.startsWith('mods/')) {
      skippedNonModCount++;
      continue;
    }
    const filename = path.slice('mods/'.length);
    if (!isSafeJarName(filename)) {
      skippedNonModCount++;
      continue;
    }

    const downloads = Array.isArray(rec.downloads)
      ? rec.downloads.filter((item): item is string => typeof item === 'string')
      : [];
    const allowed = detectAllowedDownload(downloads);
    const hashes =
      rec.hashes && typeof rec.hashes === 'object' && !Array.isArray(rec.hashes)
        ? (rec.hashes as Record<string, unknown>)
        : {};
    const sha1 = typeof hashes.sha1 === 'string' && hashes.sha1.trim() ? hashes.sha1.trim().toLowerCase() : null;
    const sha512 =
      typeof hashes.sha512 === 'string' && hashes.sha512.trim() ? hashes.sha512.trim().toLowerCase() : null;
    const env =
      rec.env && typeof rec.env === 'object' && !Array.isArray(rec.env) ? (rec.env as Record<string, unknown>) : {};
    const clientOnly = env.server === 'unsupported';
    const fileSize = typeof rec.fileSize === 'number' && Number.isFinite(rec.fileSize) ? rec.fileSize : 0;

    const alreadyInstalled = (sha1 !== null && installedSha1.has(sha1)) || installedNames.has(filename.toLowerCase());
    const installable = !clientOnly && !alreadyInstalled && allowed !== null;

    mods.push({
      id: `${i}:${filename}`,
      path,
      filename,
      url: allowed?.url ?? null,
      source: allowed?.source ?? null,
      sha1,
      sha512,
      fileSize,
      clientOnly,
      alreadyInstalled,
      installable,
    });
  }

  return {
    name: typeof obj.name === 'string' && obj.name.trim() ? obj.name.trim() : 'Imported Modpack',
    versionId: typeof obj.versionId === 'string' ? obj.versionId : '',
    summary: typeof obj.summary === 'string' && obj.summary.trim() ? obj.summary.trim() : null,
    dependencies,
    mods,
    skippedNonModCount,
  };
}

/** Converts a parsed `.mrpack` mod entry into a synthetic `ModVersion` for `installVersion`. */
export function mrpackModToVersion(entry: ParsedMrpackMod): ModVersion {
  const source: ModSource = entry.source ?? 'modrinth';
  return {
    source,
    id: entry.id,
    projectId: entry.id,
    name: entry.filename,
    versionNumber: entry.filename,
    channel: 'release',
    loaders: [],
    gameVersions: [],
    published: new Date().toISOString(),
    downloads: 0,
    file: {
      url: entry.url,
      filename: entry.filename,
      size: entry.fileSize,
      sha1: entry.sha1,
      sha512: entry.sha512,
      fingerprint: null,
    },
    downloadable: entry.url !== null,
    clientOnly: entry.clientOnly,
    dependencies: [],
  };
}
