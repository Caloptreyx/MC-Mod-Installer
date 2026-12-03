import { AxiosError } from 'axios';
import { axiosInstance, httpErrorToHuman } from '@/api/axios.ts';
import deleteFiles from '@/api/server/files/deleteFiles.ts';
import getFileContent from '@/api/server/files/getFileContent.ts';
import getFileUploadUrl from '@/api/server/files/getFileUploadUrl.ts';
import renameFiles from '@/api/server/files/renameFiles.ts';
import saveFileContent from '@/api/server/files/saveFileContent.ts';
import type { ModVersion, ModVersionFile } from './catalog.ts';
import verifyModFile, { type VerifyAlgorithm } from '../api/server/verifyModFile.ts';
import { getExtTranslations } from '../translations.ts';
import { DISABLED_SUFFIX, MODS_ROOT, OVERRIDE_FILE, type Software } from './constants.ts';
import { isAllowedDownload, isSafeJarName, temporaryUploadName, toggledModFileName } from './files.ts';
import { mergeConfigFile, type SoftwareOverrideData } from './pinned.ts';

/** An installed file as the actions need it. */
export interface ModFileRef {
  fileName: string;
  enabled: boolean;
}

/** A failure with a message meant for the user. */
export class ModActionError extends Error {
  public readonly rateLimited: boolean;

  constructor(message: string, rateLimited = false) {
    super(message);
    this.rateLimited = rateLimited;
  }
}

/** Called while waiting out the panel's download limit, with the seconds to wait. */
export type WaitCallback = (seconds: number) => void;

export interface InstallOptions {
  /** The installed file of the same mod; it is replaced by the new version. */
  replacing: ModFileRef | null;
  /** Names of every file in `mods/`, to never overwrite an unrelated file. */
  existing: ReadonlySet<string>;
  /** Wait for the download limit instead of failing (bulk installs). */
  onWait?: WaitCallback;
}

const t = () => getExtTranslations().t;
const lower = (names: ReadonlySet<string>) => new Set([...names].map((name) => name.toLowerCase()));

/** Seconds the panel asks to wait after a 429 (its file pull limit), else `null`. */
export function retryAfterSeconds(error: unknown): number | null {
  if (!(error instanceof AxiosError) || error.response?.status !== 429) return null;

  const header = Number(error.response.headers['retry-after']);
  if (Number.isFinite(header) && header >= 0) return header;
  const message = JSON.stringify(error.response.data ?? '');
  const match = /retry in (\d+)s/.exec(message);
  return match ? Number(match[1]) : 60;
}

/** Downloads `url` into `mods/` as `name`; resolves once the file is fully written. */
async function pull(serverUuid: string, url: string, name: string, onWait?: WaitCallback): Promise<void> {
  for (let attempt = 0; ; attempt++) {
    try {
      await axiosInstance.post(`/api/client/servers/${serverUuid}/files/pull`, {
        root: MODS_ROOT,
        url,
        name,
        foreground: true,
      });
      return;
    } catch (error) {
      const wait = retryAfterSeconds(error);
      if (wait === null) throw error;
      if (!onWait || attempt >= 3 || wait > 120) {
        throw new ModActionError(t()('pages.server.mods.errors.pullLimited', { seconds: wait }), true);
      }
      onWait(wait);
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, (wait + 1) * 1000);
      await promise;
    }
  }
}

function expectRenamed(result: { renamed: number }, file: string) {
  if (result.renamed !== 1) throw new ModActionError(t()('pages.server.mods.errors.notRenamed', { file }));
}

function expectDeleted(result: { deleted: number }, file: string) {
  if (result.deleted !== 1) throw new ModActionError(t()('pages.server.mods.errors.notDeleted', { file }));
}

/** Deletes files the way the file manager does (honouring the server's trash); returns how many were deleted. */
const remove = async (serverUuid: string, root: string, files: string[]) =>
  (await deleteFiles(serverUuid, root, files)).deleted;

const rename = async (serverUuid: string, from: string, to: string) =>
  expectRenamed(await renameFiles({ uuid: serverUuid, root: MODS_ROOT, files: [{ from, to }] }), from);

/** Best effort clean-up after a failure; the original error is what the user needs to see. */
const quietly = async (action: () => Promise<unknown>) => {
  try {
    await action();
  } catch {
    // ignored
  }
};

/** The hash to compare after a download: Modrinth SHA-512, CurseForge fingerprint, else SHA-1. */
function expectedHash(file: ModVersionFile): [VerifyAlgorithm, string] | null {
  if (file.sha512) return ['sha512', file.sha512];
  if (file.fingerprint !== null) return ['curseforge', String(file.fingerprint)];
  if (file.sha1) return ['sha1', file.sha1];
  return null;
}

async function tryRemove(serverUuid: string, file: string): Promise<boolean> {
  try {
    return (await remove(serverUuid, MODS_ROOT, [file])) === 1;
  } catch {
    return false;
  }
}

/** The name the new file gets: the old file's enabled state carries over. */
export const targetName = (file: ModVersionFile, replacing: ModFileRef | null) =>
  replacing && !replacing.enabled ? `${file.filename}${DISABLED_SUFFIX}` : file.filename;

function checkFree(target: string, { replacing, existing }: InstallOptions) {
  const names = lower(existing);
  const base = target.toLowerCase().replace(/\.disabled$/, '');
  const replaced = replacing?.fileName.toLowerCase();
  for (const name of [base, `${base}${DISABLED_SUFFIX}`]) {
    if (names.has(name) && name !== replaced) {
      throw new ModActionError(t()('pages.server.mods.errors.exists', { file: name }));
    }
  }
}

/**
 * Puts a new file into place under `target`, where `place(name)` writes it (download or rename of an
 * upload) and checks it. Same name as the old file: the old file is kept as `<name>.backup` until the new
 * one is checked, and restored on failure. Different name: the old file is deleted afterwards; if that
 * fails the error names the file that is left.
 */
async function replaceSafely(
  serverUuid: string,
  target: string,
  options: InstallOptions,
  place: (name: string) => Promise<void>,
): Promise<void> {
  const { replacing } = options;

  if (replacing && replacing.fileName === target) {
    const backup = `${target}.backup`;
    await quietly(() => remove(serverUuid, MODS_ROOT, [backup]));
    await rename(serverUuid, target, backup);
    try {
      await place(target);
    } catch (error) {
      await quietly(() => remove(serverUuid, MODS_ROOT, [target]));
      try {
        await rename(serverUuid, backup, target);
      } catch {
        throw new ModActionError(t()('pages.server.mods.errors.backupKept', { file: backup, original: target }));
      }
      throw error;
    }
    await quietly(() => remove(serverUuid, MODS_ROOT, [backup]));
    return;
  }

  checkFree(target, options);
  await place(target);
  if (replacing) {
    let deleted = 0;
    try {
      deleted = await remove(serverUuid, MODS_ROOT, [replacing.fileName]);
    } catch {
      deleted = 0;
    }
    if (deleted !== 1) {
      throw new ModActionError(t()('pages.server.mods.errors.oldKept', { file: replacing.fileName }));
    }
  }
}

/** Whether a version can be installed straight from its source. */
export const canDownload = (version: ModVersion) =>
  !!version.file &&
  isSafeJarName(version.file.filename) &&
  version.downloadable &&
  !!version.file.url &&
  isAllowedDownload(version.source, version.file.url);

/** Downloads `version` into `mods/`, checks its hash and replaces `options.replacing` safely. */
export async function installVersion(serverUuid: string, version: ModVersion, options: InstallOptions): Promise<void> {
  const file = version.file;
  if (!file || !isSafeJarName(file.filename)) {
    throw new ModActionError(t()('pages.server.mods.errors.noJar', { version: version.versionNumber }));
  }
  if (!canDownload(version) || !file.url) {
    throw new ModActionError(t()('pages.server.mods.errors.notDownloadable', { version: version.versionNumber }));
  }
  const url = file.url;

  await replaceSafely(serverUuid, targetName(file, options.replacing), options, async (name) => {
    await pull(serverUuid, url, name, options.onWait);
    const expected = expectedHash(file);
    if (!expected) return;

    let matched = false;
    try {
      matched = await verifyModFile(serverUuid, name, expected[0], expected[1]);
    } catch (error) {
      const removed = await tryRemove(serverUuid, name);
      if (removed) throw error;
      throw new ModActionError(
        t()('pages.server.mods.errors.verifyFailedKept', { file: name, error: httpErrorToHuman(error) }),
      );
    }

    if (!matched) {
      const removed = await tryRemove(serverUuid, name);
      throw new ModActionError(
        removed
          ? t()('pages.server.mods.errors.hashMismatch', { file: name })
          : t()('pages.server.mods.errors.hashMismatchKept', { file: name }),
      );
    }
  });
}

/**
 * Installs a jar the user downloaded from CurseForge themselves: it is uploaded under a temporary
 * name no loader reads, its CurseForge fingerprint (or SHA-1) is checked against `version`, and
 * only then it is renamed into place.
 */
export async function installUploadedJar(
  serverUuid: string,
  jar: File,
  version: ModVersion,
  options: InstallOptions,
): Promise<void> {
  const file = version.file;
  if (!file || !isSafeJarName(file.filename)) {
    throw new ModActionError(t()('pages.server.mods.errors.noJar', { version: version.versionNumber }));
  }
  const expected: [VerifyAlgorithm, string] | null =
    file.fingerprint !== null ? ['curseforge', String(file.fingerprint)] : file.sha1 ? ['sha1', file.sha1] : null;
  if (!expected) {
    throw new ModActionError(t()('pages.server.mods.errors.cannotVerify', {}));
  }

  const temporary = temporaryUploadName();
  const { url } = await getFileUploadUrl(serverUuid, MODS_ROOT);
  const form = new FormData();
  form.append('files', jar, temporary);
  try {
    await axiosInstance.post(url, form, { headers: { 'Content-Type': 'multipart/form-data' } });
  } catch (error) {
    throw new ModActionError(t()('pages.server.mods.errors.uploadFailed', { error: httpErrorToHuman(error) }));
  }

  let matches = false;
  try {
    matches = await verifyModFile(serverUuid, temporary, expected[0], expected[1]);
  } catch (error) {
    const removed = await tryRemove(serverUuid, temporary);
    if (removed) throw error;
    throw new ModActionError(
      t()('pages.server.mods.errors.verifyFailedKept', { file: temporary, error: httpErrorToHuman(error) }),
    );
  }
  if (!matches) {
    const removed = await tryRemove(serverUuid, temporary);
    throw new ModActionError(
      removed
        ? t()('pages.server.mods.errors.notTheFile', {})
        : t()('pages.server.mods.errors.notTheFileKept', { file: temporary }),
    );
  }

  try {
    await replaceSafely(serverUuid, targetName(file, options.replacing), options, (name) =>
      rename(serverUuid, temporary, name),
    );
  } catch (error) {
    await quietly(() => remove(serverUuid, MODS_ROOT, [temporary]));
    throw error;
  }
}

/** Enables (`x.jar.disabled` -> `x.jar`) or disables a mod; refuses when the target name exists. */
export async function setModEnabled(
  serverUuid: string,
  mod: ModFileRef,
  enabled: boolean,
  existing: ReadonlySet<string>,
): Promise<void> {
  const to = toggledModFileName(mod.fileName, enabled);
  if (!to) return;
  if (lower(existing).has(to.toLowerCase())) {
    throw new ModActionError(t()('pages.server.mods.errors.exists', { file: to }));
  }

  await rename(serverUuid, mod.fileName, to);
}

export async function deleteMod(serverUuid: string, mod: ModFileRef): Promise<void> {
  expectDeleted({ deleted: await remove(serverUuid, MODS_ROOT, [mod.fileName]) }, mod.fileName);
}

/** Deletes multiple mod files at once, returning how many were removed. */
export async function deleteMods(serverUuid: string, files: string[]): Promise<number> {
  if (files.length === 0) return 0;
  return remove(serverUuid, MODS_ROOT, files);
}

export interface UploadModJarsResult {
  uploaded: string[];
  skipped: { name: string; reason: 'invalid' | 'exists' }[];
}

/**
 * Validates and uploads one or more `.jar` files directly into `/mods` via Wings upload URL.
 * Rejects unsafe filenames, non-jars, sources jars, and collisions with existing mod files.
 */
export async function uploadModJars(
  serverUuid: string,
  files: readonly File[],
  existing: ReadonlySet<string>,
): Promise<UploadModJarsResult> {
  const existingLower = lower(existing);
  const valid: File[] = [];
  const skipped: { name: string; reason: 'invalid' | 'exists' }[] = [];
  const batchSeen = new Set<string>();

  for (const file of files) {
    if (!isSafeJarName(file.name)) {
      skipped.push({ name: file.name, reason: 'invalid' });
      continue;
    }
    const lowerName = file.name.toLowerCase();
    if (
      existingLower.has(lowerName) ||
      existingLower.has(`${lowerName}${DISABLED_SUFFIX}`) ||
      batchSeen.has(lowerName)
    ) {
      skipped.push({ name: file.name, reason: 'exists' });
      continue;
    }
    batchSeen.add(lowerName);
    valid.push(file);
  }

  if (valid.length === 0) {
    return { uploaded: [], skipped };
  }

  const { url } = await getFileUploadUrl(serverUuid, MODS_ROOT);
  const form = new FormData();
  for (const file of valid) {
    form.append('files', file, file.name);
  }
  try {
    await axiosInstance.post(url, form, { headers: { 'Content-Type': 'multipart/form-data' } });
  } catch (error) {
    throw new ModActionError(t()('pages.server.mods.errors.uploadFailed', { error: httpErrorToHuman(error) }));
  }

  return { uploaded: valid.map((file) => file.name), skipped };
}

export interface SoftwareOverride extends SoftwareOverrideData {
  software: Software;
}

async function readExistingConfigText(
  serverUuid: string,
  fallback?: { override?: SoftwareOverride | null; pinned?: readonly string[] },
): Promise<string | null> {
  try {
    const blob = await getFileContent(serverUuid, `/${OVERRIDE_FILE}`);
    return await blob.text();
  } catch {
    if (!fallback) return null;
    const doc: Record<string, unknown> = {};
    if (fallback.override) doc.override = fallback.override;
    if (fallback.pinned && fallback.pinned.length > 0) doc.pinned = [...fallback.pinned];
    return Object.keys(doc).length > 0 ? JSON.stringify(doc) : null;
  }
}

/** Writes the software override in `/.mc-mod-installer.json`, preserving any `pinned` list. */
export async function saveOverride(
  serverUuid: string,
  value: SoftwareOverride,
  fallbackPinned?: readonly string[],
): Promise<void> {
  const existing = await readExistingConfigText(serverUuid, { pinned: fallbackPinned });
  const content = mergeConfigFile(existing, { override: value }) ?? '{}\n';
  await saveFileContent(serverUuid, `/${OVERRIDE_FILE}`, content);
}

/** Clears the software override from `/.mc-mod-installer.json`, preserving `pinned` if non-empty. */
export async function clearOverride(serverUuid: string, fallbackPinned?: readonly string[]): Promise<void> {
  const existing = await readExistingConfigText(serverUuid, { pinned: fallbackPinned });
  const content = mergeConfigFile(existing, { override: null });
  if (content === null) {
    expectDeleted({ deleted: await remove(serverUuid, '/', [OVERRIDE_FILE]) }, OVERRIDE_FILE);
  } else {
    await saveFileContent(serverUuid, `/${OVERRIDE_FILE}`, content);
  }
}

/** Updates `pinned` in `/.mc-mod-installer.json` while preserving any manual software override. */
export async function savePinnedMods(
  serverUuid: string,
  pinned: readonly string[],
  fallbackOverride?: SoftwareOverride | null,
): Promise<void> {
  const existing = await readExistingConfigText(serverUuid, { override: fallbackOverride });
  const content = mergeConfigFile(existing, { pinned });
  if (content === null) {
    // Write empty JSON object so `files.delete` is never required just to unpin the last mod.
    await saveFileContent(serverUuid, `/${OVERRIDE_FILE}`, '{}\n');
  } else {
    await saveFileContent(serverUuid, `/${OVERRIDE_FILE}`, content);
  }
}
