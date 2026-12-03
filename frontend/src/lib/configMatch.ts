import { stripJarExtension } from './files.ts';

export interface ConfigEntry {
  name: string;
  directory: boolean;
}

export interface ConfigMatch {
  entry: ConfigEntry;
  /** Target path to pass to `/server/<uuidShort>/files?directory=...`. */
  targetDirectory: string;
}

const CONFIG_EXTENSIONS = /\.(json5?|toml|ya?ml|properties|cfg|conf|txt|hocon|ini)$/i;
const CONFIG_SUFFIXES = /(?:[-_](?:common|server|client|options|config|settings|startup))+$/i;
const JAR_VERSION_TAIL = /[-_+](?:mc|fabric|forge|neoforge|quilt|v?\d+(?:\.\d+)*).*$/i;

const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]/g, '');

function modCandidateKeys(mod: { fileName: string; project?: { slug: string; title: string } | null }): string[] {
  const keys = new Set<string>();
  const add = (raw: string | undefined | null) => {
    if (!raw) return;
    const key = normalize(raw);
    if (key.length >= 2) keys.add(key);
  };

  if (mod.project) {
    add(mod.project.slug);
    add(mod.project.title);
  }

  const jarStem = stripJarExtension(mod.fileName);
  add(jarStem);
  const strippedStem = jarStem.replace(JAR_VERSION_TAIL, '');
  add(strippedStem);
  // Also try the first hyphen/underscore-delimited segment if long enough (e.g. `sodium-extra-0.5.jar` -> `sodiumextra` already via JAR_VERSION_TAIL, `jei_1.20.1.jar` -> `jei`).
  const firstSegment = jarStem.split(/[-_+]/)[0];
  if (firstSegment && firstSegment.length >= 3) {
    add(firstSegment);
  }

  return [...keys];
}

function entryKeys(entry: ConfigEntry): { exact: string; base: string; preference: number } {
  const stem = entry.directory ? entry.name : entry.name.replace(CONFIG_EXTENSIONS, '');
  const exact = normalize(stem);
  const base = normalize(stem.replace(CONFIG_SUFFIXES, ''));

  let preference = 0;
  if (entry.directory) preference += 4;
  if (/[-_]server\b/i.test(stem)) preference += 3;
  else if (/[-_]common\b/i.test(stem)) preference += 2;
  else if (/[-_]client\b/i.test(stem)) preference -= 1;

  return { exact, base, preference };
}

/**
 * Finds the best matching file or folder inside `/config` for an installed mod, or `null` when
 * none matches cleanly. Directories jump directly into `/config/<dir>`, files jump to `/config`.
 */
export function matchModConfig(
  mod: { fileName: string; project?: { slug: string; title: string } | null },
  entries: readonly ConfigEntry[],
): ConfigMatch | null {
  if (entries.length === 0) return null;
  const candidates = new Set(modCandidateKeys(mod));
  if (candidates.size === 0) return null;

  let best: { entry: ConfigEntry; score: number } | null = null;

  for (const entry of entries) {
    const { exact, base, preference } = entryKeys(entry);
    let score = 0;
    if (exact.length >= 2 && candidates.has(exact)) {
      score = 100 + preference;
    } else if (base.length >= 2 && candidates.has(base)) {
      score = 50 + preference;
    } else {
      continue;
    }

    if (!best || score > best.score || (score === best.score && entry.name.localeCompare(best.entry.name) < 0)) {
      best = { entry, score };
    }
  }

  if (!best) return null;
  return {
    entry: best.entry,
    targetDirectory: best.entry.directory ? `/config/${best.entry.name}` : '/config',
  };
}
