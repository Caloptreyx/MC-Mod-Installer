import { DISABLED_SUFFIX, type ModSource, type Software } from './constants.ts';

export interface SoftwareOverrideData {
  software: Software;
  minecraftVersion: string | null;
  loaderVersion: string | null;
}

export interface PinnableModRef {
  fileName: string;
  source?: ModSource | null;
  project?: { id: string; slug?: string | null } | null;
}

function stripDisabled(fileName: string): string {
  const lower = fileName.toLowerCase();
  return lower.endsWith(DISABLED_SUFFIX) ? fileName.slice(0, -DISABLED_SUFFIX.length) : fileName;
}

/** Normalizes a list of pinned keys to lowercased, trimmed, deduplicated strings. */
export function normalizePinnedKeys(keys: readonly string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of keys) {
    const normalized = raw.trim().toLowerCase();
    if (normalized && normalized.length <= 255 && !seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  }
  return out;
}

/** All candidate pin keys that identify `mod` (both project key and lowercased jar filename). */
export function modPinCandidates(mod: PinnableModRef): string[] {
  const candidates = new Set<string>();
  candidates.add(mod.fileName.trim().toLowerCase());
  candidates.add(stripDisabled(mod.fileName).trim().toLowerCase());
  if (mod.source && mod.project) {
    candidates.add(`${mod.source}:${mod.project.id}`.toLowerCase());
    if (mod.project.slug) {
      candidates.add(`${mod.source}:${mod.project.slug}`.toLowerCase());
    }
  }
  return [...candidates];
}

/** Canonical key written when pinning `mod`: `source:id` when identified, else base jar filename. */
export function canonicalPinKey(mod: PinnableModRef): string {
  if (mod.source && mod.project) {
    return `${mod.source}:${mod.project.id}`.toLowerCase();
  }
  return stripDisabled(mod.fileName).trim().toLowerCase();
}

/** Whether `mod` is pinned by any key in `pinnedSet`. */
export function isModPinned(mod: PinnableModRef, pinnedSet: ReadonlySet<string>): boolean {
  if (pinnedSet.size === 0) return false;
  return modPinCandidates(mod).some((key) => pinnedSet.has(key));
}

/** Returns the updated `pinned` array after pinning or unpinning `mod`. */
export function togglePinnedMod(pinned: readonly string[], mod: PinnableModRef, pin: boolean): string[] {
  const normalized = normalizePinnedKeys(pinned);
  const candidates = new Set(modPinCandidates(mod));
  if (pin) {
    if (normalized.some((key) => candidates.has(key))) return normalized;
    return [...normalized, canonicalPinKey(mod)];
  }
  return normalized.filter((key) => !candidates.has(key));
}

export interface ConfigFilePatch {
  /** Set a software override (`object`), clear it (`null`), or leave untouched (`undefined`). */
  override?: SoftwareOverrideData | null;
  /** Replace the pinned mods list, or leave untouched (`undefined`). */
  pinned?: readonly string[];
}

/**
 * Merges a patch into existing `.mc-mod-installer.json` text while preserving untouched fields.
 * Returns `null` when the resulting document has no remaining fields (so the file can be removed).
 */
export function mergeConfigFile(existingText: string | null, patch: ConfigFilePatch, now = new Date()): string | null {
  let doc: Record<string, unknown> = {};
  if (existingText) {
    try {
      const parsed: unknown = JSON.parse(existingText);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        doc = { ...(parsed as Record<string, unknown>) };
      }
    } catch {
      doc = {};
    }
  }

  if (patch.override !== undefined) {
    if (patch.override === null) {
      delete doc.override;
      delete doc.setAt;
    } else {
      doc.override = patch.override;
      doc.setAt = now.toISOString();
    }
  }

  if (patch.pinned !== undefined) {
    const normalized = normalizePinnedKeys(patch.pinned);
    if (normalized.length > 0) {
      doc.pinned = normalized;
    } else {
      delete doc.pinned;
    }
  }

  if (Object.keys(doc).length === 0) {
    return null;
  }
  return `${JSON.stringify(doc, null, 2)}\n`;
}
