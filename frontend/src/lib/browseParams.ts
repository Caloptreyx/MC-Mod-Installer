import { isModLoader, type ModLoader, type ModSource } from './constants.ts';

export const BROWSE_SORTS = ['relevance', 'downloads', 'follows', 'newest', 'updated'] as const;
export type BrowseSort = (typeof BROWSE_SORTS)[number];

export const isBrowseSort = (value: string | null | undefined): value is BrowseSort =>
  !!value && (BROWSE_SORTS as readonly string[]).includes(value);

export const isModSource = (value: string | null | undefined): value is ModSource =>
  value === 'modrinth' || value === 'curseforge';

export interface ParsedBrowseParams {
  source: ModSource;
  query: string;
  canMatch: boolean;
  matchServer: boolean;
  /** Manual loader selection when `matchServer` is off; `null` for any loader. */
  manualLoader: ModLoader | null;
  /** Effective loaders sent to the search API. */
  loaders: string[];
  /** Effective Minecraft version sent to the search API (`null` for any version). */
  gameVersion: string | null;
  category: string | null;
  sort: BrowseSort;
  serverSideOnly: boolean;
  page: number;
}

/**
 * Parses and validates Browse page URL search parameters, applying smart defaults:
 * - CurseForge falls back to Modrinth when unconfigured.
 * - "Match server" is enabled by default whenever a loader or Minecraft version is detected (`match=0` disables it).
 * - Sort defaults to `downloads` when query is empty and `relevance` when a query is present.
 */
export function parseBrowseParams(
  params: URLSearchParams,
  options: {
    curseforgeEnabled: boolean;
    serverLoaders: readonly string[];
    minecraftVersion: string | null;
  },
): ParsedBrowseParams {
  const requestedSource = params.get('source');
  const source: ModSource =
    isModSource(requestedSource) && (requestedSource !== 'curseforge' || options.curseforgeEnabled)
      ? requestedSource
      : 'modrinth';

  const query = params.get('q') ?? '';
  const canMatch = options.serverLoaders.length > 0 || !!options.minecraftVersion;
  const matchServer = canMatch && params.get('match') !== '0';

  const requestedLoader = params.get('loader');
  const manualLoader: ModLoader | null = isModLoader(requestedLoader) ? requestedLoader : null;
  const loaders = matchServer ? [...options.serverLoaders] : manualLoader ? [manualLoader] : [];

  const requestedVersion = params.get('version')?.trim() || null;
  const gameVersion = matchServer ? options.minecraftVersion : requestedVersion;

  const category = params.get('category')?.trim() || null;
  const requestedSort = params.get('sort');
  const sort: BrowseSort = isBrowseSort(requestedSort) ? requestedSort : query.trim() ? 'relevance' : 'downloads';
  const serverSideOnly = params.get('serverside') !== '0';

  const rawPage = Number.parseInt(params.get('page') ?? '1', 10);
  const page = Number.isFinite(rawPage) && rawPage >= 1 ? Math.min(rawPage, 10_000) : 1;

  return {
    source,
    query,
    canMatch,
    matchServer,
    manualLoader,
    loaders,
    gameVersion,
    category,
    sort,
    serverSideOnly,
    page,
  };
}
