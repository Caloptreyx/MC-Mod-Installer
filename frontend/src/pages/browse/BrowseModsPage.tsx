import {
  faBoxOpen,
  faCheck,
  faDownload,
  faFilterCircleXmark,
  faMagnifyingGlass,
  faRightLeft,
  faStar,
} from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { SimpleGrid, Skeleton } from '@mantine/core';
import { useDebouncedValue } from '@mantine/hooks';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { httpErrorToHuman } from '@/api/axios.ts';
import Button from '@/elements/buttons/Button.tsx';
import Badge from '@/elements/data-display/Badge.tsx';
import Card from '@/elements/data-display/Card.tsx';
import { Pagination } from '@/elements/data-display/Table.tsx';
import Alert from '@/elements/feedback/Alert.tsx';
import EmptyState from '@/elements/feedback/EmptyState.tsx';
import Select from '@/elements/input/Select.tsx';
import Switch from '@/elements/input/Switch.tsx';
import TextInput from '@/elements/input/TextInput.tsx';
import Group from '@/elements/layout/Group.tsx';
import Paper from '@/elements/layout/Paper.tsx';
import SegmentedControl from '@/elements/layout/SegmentedControl.tsx';
import Stack from '@/elements/layout/Stack.tsx';
import ConditionalTooltip from '@/elements/overlays/ConditionalTooltip.tsx';
import Text from '@/elements/typography/Text.tsx';
import { useServerCan } from '@/plugins/usePermissions.ts';
import { useServerStore } from '@/stores/server.ts';
import * as curseforgeApi from '../../api/curseforge.ts';
import * as modrinthApi from '../../api/modrinth.ts';
import InstallModModal, { type InstallModProject } from '../../components/InstallModModal.tsx';
import ModIcon from '../../components/ModIcon.tsx';
import ModsPageLayout from '../../components/ModsPageLayout.tsx';
import ProviderMark from '../../components/ProviderMark.tsx';
import RestartBanner from '../../components/RestartBanner.tsx';
import { useCurseforgeStatus } from '../../hooks/useCurseforgeStatus.ts';
import { useGameVersions } from '../../hooks/useGameVersions.ts';
import { useInstalledMods } from '../../hooks/useInstalledMods.ts';
import { useModEnvironment } from '../../hooks/useModEnvironment.ts';
import { BROWSE_SORTS, type BrowseSort, parseBrowseParams } from '../../lib/browseParams.ts';
import { fromModrinthHit, fromModrinthProject, type ModSummary } from '../../lib/catalog.ts';
import { loaderLabel, MOD_LOADERS, type ModSource, modInstallerQueryKey, projectPath } from '../../lib/constants.ts';
import { isProjectBlocked, parseRecommendedRef } from '../../lib/policies.ts';
import { useExtTranslations } from '../../translations.ts';
import ModCard from './ModCard.tsx';

const PER_PAGE = 18;
/** Both sources refuse offsets past this many results. */
const MAX_RESULTS = 10_000;
const SOURCES: readonly ModSource[] = ['modrinth', 'curseforge'];

async function loadRecommendedMods(
  serverUuid: string,
  refs: readonly string[],
  curseforgeEnabled: boolean,
  blockedProjects: readonly string[],
): Promise<ModSummary[]> {
  const parsed = refs
    .map(parseRecommendedRef)
    .filter((entry): entry is { source: ModSource; id: string } => entry !== null);

  const modrinthIds = [...new Set(parsed.filter((entry) => entry.source === 'modrinth').map((entry) => entry.id))];
  const curseforgeIds = curseforgeEnabled
    ? [...new Set(parsed.filter((entry) => entry.source === 'curseforge').map((entry) => entry.id))]
    : [];

  const [mrProjects, cfProjects] = await Promise.all([
    modrinthIds.length > 0 ? modrinthApi.getProjects(modrinthIds).catch(() => []) : Promise.resolve([]),
    curseforgeIds.length > 0
      ? curseforgeApi.getSummaries(serverUuid, curseforgeIds.slice(0, 50)).catch(() => [])
      : Promise.resolve([]),
  ]);

  const byKey = new Map<string, ModSummary>();
  for (const project of mrProjects) {
    const summary = fromModrinthProject(project);
    byKey.set(`modrinth:${project.id.toLowerCase()}`, summary);
    byKey.set(`modrinth:${project.slug.toLowerCase()}`, summary);
  }
  for (const summary of cfProjects) {
    byKey.set(`curseforge:${summary.id.toLowerCase()}`, summary);
  }

  const ordered: ModSummary[] = [];
  const seen = new Set<string>();
  for (const ref of parsed) {
    const summary = byKey.get(`${ref.source}:${ref.id}`);
    if (!summary) continue;
    const dedupe = `${summary.source}:${summary.id}`;
    if (seen.has(dedupe) || isProjectBlocked(blockedProjects, summary)) continue;
    seen.add(dedupe);
    ordered.push(summary);
  }

  return ordered;
}

export default function BrowseModsPage() {
  const { t: tExt } = useExtTranslations();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const server = useServerStore((state) => state.server);
  const canInstall = useServerCan('files.create');
  const canSwitch = useServerCan(['files.create', 'files.update', 'files.delete'], false);
  const curseforge = useCurseforgeStatus();

  const { loading: environmentLoading, serverLoaders, minecraftVersion } = useModEnvironment();
  const { releases } = useGameVersions();
  const { installedProject } = useInstalledMods();

  const parsed = parseBrowseParams(params, {
    curseforgeEnabled: curseforge.enabled,
    serverLoaders,
    minecraftVersion,
  });
  const {
    source,
    query: urlQuery,
    canMatch,
    matchServer,
    manualLoader,
    loaders,
    gameVersion,
    category,
    sort,
    serverSideOnly,
    page,
  } = parsed;

  const [searchInput, setSearchInput] = useState(urlQuery);
  const [debouncedQuery] = useDebouncedValue(searchInput, 300);
  // Target outlives open flag so modal content stays intact during close animation.
  const [installTarget, setInstallTarget] = useState<ModSummary | null>(null);
  const [installOpen, setInstallOpen] = useState(false);

  const update = (changes: Record<string, string | null>, resetPage = true) =>
    setParams(
      (previous) => {
        const next = new URLSearchParams(previous);
        for (const [key, value] of Object.entries(changes)) {
          if (value === null || value === '') next.delete(key);
          else next.set(key, value);
        }
        if (resetPage) next.delete('page');
        return next;
      },
      { replace: true },
    );

  // Sync local input when `?q=` changes externally (e.g. browser back/forward or Clear filters).
  useEffect(() => {
    setSearchInput(urlQuery);
  }, [urlQuery]);

  useEffect(() => {
    if (debouncedQuery !== urlQuery) update({ q: debouncedQuery || null });
  }, [debouncedQuery]);

  const categories = useQuery({
    queryKey:
      source === 'curseforge'
        ? modInstallerQueryKey('curseforge-categories', server.uuid)
        : modInstallerQueryKey('modrinth-categories'),
    queryFn: () => (source === 'curseforge' ? curseforgeApi.getCategories(server.uuid) : modrinthApi.getCategories()),
    enabled: source === 'modrinth' || curseforge.enabled,
    staleTime: 60 * 60 * 1000,
  });

  const showRecommended =
    !urlQuery &&
    !category &&
    !params.get('loader') &&
    !params.get('version') &&
    page === 1 &&
    curseforge.recommendedProjects.length > 0;

  const recommended = useQuery({
    queryKey: modInstallerQueryKey(
      'recommended-mods',
      server.uuid,
      curseforge.recommendedProjects,
      curseforge.enabled,
      curseforge.blockedProjects,
    ),
    queryFn: () =>
      loadRecommendedMods(server.uuid, curseforge.recommendedProjects, curseforge.enabled, curseforge.blockedProjects),
    enabled: showRecommended && !curseforge.isPending,
    staleTime: 10 * 60 * 1000,
  });

  const search = useQuery({
    queryKey: modInstallerQueryKey('search', {
      source,
      query: urlQuery,
      loaders,
      gameVersion,
      sort,
      category,
      serverSideOnly,
      page,
    }),
    queryFn: async (): Promise<{ total: number; items: ModSummary[] }> => {
      if (source === 'curseforge') {
        return curseforgeApi.searchMods(server.uuid, {
          query: urlQuery,
          // CurseForge filters by one loader; the server's own comes first.
          loader: loaders[0] ?? null,
          gameVersion,
          category,
          sort,
          page,
          perPage: PER_PAGE,
        });
      }
      const result = await modrinthApi.searchMods({
        query: urlQuery,
        loaders,
        gameVersion,
        category,
        serverSideOnly,
        index: sort,
        offset: (page - 1) * PER_PAGE,
        limit: PER_PAGE,
      });
      return { total: result.total_hits, items: result.hits.map(fromModrinthHit) };
    },
    enabled: !environmentLoading && !curseforge.isPending,
    placeholderData: keepPreviousData,
  });

  const gameVersionOptions = [...(gameVersion && !releases.includes(gameVersion) ? [gameVersion] : []), ...releases];

  const matchedLoadersLabel =
    serverLoaders.length > 0 ? serverLoaders.map(loaderLabel).join(' + ') : tExt('pages.server.mods.loaders.any', {});
  const loaderSelectValue = matchServer ? (serverLoaders[0] ?? null) : manualLoader;
  const loaderSelectData =
    matchServer && serverLoaders.length > 1
      ? [{ value: serverLoaders[0], label: matchedLoadersLabel }]
      : MOD_LOADERS.map((value) => ({ value, label: loaderLabel(value) }));

  const sortLabel = (value: BrowseSort) =>
    value === 'follows' && source === 'curseforge'
      ? tExt('pages.server.mods.browse.sortOptions.likes', {})
      : tExt(`pages.server.mods.browse.sortOptions.${value}`, {});

  const hasFilters = Boolean(urlQuery || loaders.length > 0 || gameVersion || category || !serverSideOnly);

  const pagination = {
    total: Math.min(search.data?.total ?? 0, MAX_RESULTS),
    perPage: PER_PAGE,
    page,
    data: search.data?.items ?? [],
  };
  const setPage = (next: number) => update({ page: String(next) }, false);

  const installProject: InstallModProject = {
    source: installTarget?.source ?? source,
    id: installTarget?.id ?? '',
    slug: installTarget?.slug ?? '',
    title: installTarget?.title ?? '',
    iconUrl: installTarget?.iconUrl ?? null,
  };

  return (
    <ModsPageLayout>
      <InstallModModal
        opened={installOpen}
        onClose={() => setInstallOpen(false)}
        project={installProject}
        installed={installTarget ? installedProject(installTarget.source, installTarget.id) : null}
      />

      <Stack gap='md'>
        <RestartBanner />

        {showRecommended && (recommended.data?.length ?? 0) > 0 && (
          <Card p='sm'>
            <Stack gap='xs'>
              <Group gap='xs'>
                <FontAwesomeIcon icon={faStar} />
                <Text fw={600} size='sm'>
                  {tExt('pages.server.mods.browse.recommendedTitle', {})}
                </Text>
              </Group>
              <SimpleGrid cols={{ base: 1, sm: 2, xl: 3 }} spacing='xs'>
                {recommended.data!.map((mod) => {
                  const installed = installedProject(mod.source, mod.id);
                  const showAction = installed ? canSwitch : canInstall;
                  return (
                    <Paper
                      key={`rec-${mod.source}:${mod.id}`}
                      withBorder
                      p='xs'
                      radius='md'
                      style={{ cursor: 'pointer' }}
                      onClick={() =>
                        navigate(
                          projectPath(server.uuidShort, mod.source, mod.source === 'modrinth' ? mod.slug : mod.id),
                        )
                      }
                    >
                      <Group justify='space-between' wrap='nowrap' gap='xs'>
                        <Group wrap='nowrap' gap='sm' style={{ minWidth: 0, flex: 1 }}>
                          <ModIcon url={mod.iconUrl} name={mod.title} size={36} />
                          <Stack gap={2} style={{ minWidth: 0 }}>
                            <Group gap={6} wrap='nowrap'>
                              <Text fw={600} size='sm' truncate>
                                {mod.title}
                              </Text>
                              {installed && (
                                <Badge
                                  color={installed.enabled ? 'green' : 'gray'}
                                  variant='light'
                                  size='xs'
                                  leftSection={installed.enabled ? <FontAwesomeIcon icon={faCheck} /> : undefined}
                                  style={{ flexShrink: 0 }}
                                >
                                  {installed.enabled
                                    ? tExt('pages.server.mods.button.installed', {})
                                    : tExt('pages.server.mods.installed.disabled', {})}
                                </Badge>
                              )}
                            </Group>
                            <Text size='xs' c='dimmed' truncate>
                              {mod.description}
                            </Text>
                          </Stack>
                        </Group>
                        {showAction && (
                          <Button
                            size='compact-xs'
                            variant='light'
                            leftSection={<FontAwesomeIcon icon={installed ? faRightLeft : faDownload} />}
                            onClick={(event) => {
                              event.stopPropagation();
                              setInstallTarget(mod);
                              setInstallOpen(true);
                            }}
                          >
                            {installed
                              ? tExt('pages.server.mods.button.switchVersion', {})
                              : tExt('pages.server.mods.button.install', {})}
                          </Button>
                        )}
                      </Group>
                    </Paper>
                  );
                })}
              </SimpleGrid>
            </Stack>
          </Card>
        )}

        <Card p='md'>
          <Stack gap='sm'>
            <Group gap='sm' wrap='wrap'>
              <SegmentedControl
                value={source}
                onChange={(value) => update({ source: value === 'curseforge' ? 'curseforge' : null, category: null })}
                data={SOURCES.map((value) => ({
                  value,
                  disabled: value === 'curseforge' && !curseforge.enabled,
                  label: (
                    <ConditionalTooltip
                      enabled={value === 'curseforge' && !curseforge.enabled}
                      label={tExt('pages.server.mods.browse.curseforgeDisabled', {})}
                    >
                      <ProviderMark source={value} />
                    </ConditionalTooltip>
                  ),
                }))}
              />
              <TextInput
                style={{ flex: 1, minWidth: 220 }}
                placeholder={
                  source === 'curseforge'
                    ? tExt('pages.server.mods.browse.searchPlaceholderCurseforge', {})
                    : tExt('pages.server.mods.browse.searchPlaceholder', {})
                }
                leftSection={<FontAwesomeIcon icon={faMagnifyingGlass} />}
                value={searchInput}
                onChange={(event) => setSearchInput(event.currentTarget.value)}
              />
              <Select
                w={190}
                aria-label={tExt('pages.server.mods.browse.sort', {})}
                data={BROWSE_SORTS.map((value) => ({ value, label: sortLabel(value) }))}
                value={sort}
                onChange={(value) => update({ sort: value })}
              />
            </Group>

            <Group gap='sm' wrap='wrap' align='center'>
              <Select
                w={180}
                clearable={!matchServer}
                aria-label={tExt('pages.server.mods.browse.loader', {})}
                placeholder={tExt('pages.server.mods.loaders.any', {})}
                data={loaderSelectData}
                value={loaderSelectValue}
                disabled={matchServer}
                onChange={(value) => update({ loader: value })}
              />
              <Select
                w={170}
                clearable={!matchServer}
                searchable
                aria-label={tExt('pages.server.mods.browse.gameVersion', {})}
                placeholder={tExt('pages.server.mods.gameVersions.any', {})}
                data={gameVersionOptions}
                value={gameVersion}
                disabled={matchServer}
                onChange={(value) => update({ version: value })}
              />
              <Select
                w={190}
                clearable
                searchable
                aria-label={tExt('pages.server.mods.browse.category', {})}
                placeholder={tExt('pages.server.mods.browse.anyCategory', {})}
                data={(categories.data ?? []).map((entry) => ({ value: entry.id, label: entry.name }))}
                value={category}
                onChange={(value) => update({ category: value })}
              />
              {canMatch && (
                <ConditionalTooltip
                  enabled
                  label={tExt('pages.server.mods.browse.matchServerHint', {
                    loader: matchedLoadersLabel,
                    version: minecraftVersion ?? tExt('pages.server.mods.gameVersions.any', {}),
                  })}
                >
                  <Switch
                    label={tExt('pages.server.mods.browse.matchServer', {})}
                    checked={matchServer}
                    onChange={(event) => update({ match: event.currentTarget.checked ? null : '0' })}
                  />
                </ConditionalTooltip>
              )}
              {source === 'modrinth' && (
                <ConditionalTooltip enabled label={tExt('pages.server.mods.browse.serverSideOnlyDescription', {})}>
                  <Switch
                    label={tExt('pages.server.mods.browse.serverSideOnly', {})}
                    checked={serverSideOnly}
                    onChange={(event) => update({ serverside: event.currentTarget.checked ? null : '0' })}
                  />
                </ConditionalTooltip>
              )}
              {hasFilters && (
                <Button
                  variant='subtle'
                  color='gray'
                  leftSection={<FontAwesomeIcon icon={faFilterCircleXmark} />}
                  onClick={() => {
                    setSearchInput('');
                    update({
                      q: null,
                      loader: null,
                      version: null,
                      category: null,
                      serverside: null,
                      match: canMatch ? '0' : null,
                    });
                  }}
                >
                  {tExt('pages.server.mods.browse.clearFilters', {})}
                </Button>
              )}
            </Group>
          </Stack>
        </Card>

        {search.error ? (
          <Alert color='red'>{httpErrorToHuman(search.error)}</Alert>
        ) : !search.data ? (
          <SimpleGrid cols={{ base: 1, md: 2, xl: 3 }} spacing='md'>
            {Array.from({ length: 6 }, (_, index) => (
              <Skeleton key={index} height={184} radius='md' />
            ))}
          </SimpleGrid>
        ) : search.data.items.length === 0 ? (
          <EmptyState
            icon={faBoxOpen}
            title={tExt('pages.server.mods.browse.empty.title', {})}
            description={tExt('pages.server.mods.browse.empty.description', {})}
          />
        ) : (
          <Stack gap='md' style={{ opacity: search.isPlaceholderData ? 0.6 : 1, transition: 'opacity 150ms' }}>
            <Group justify='space-between' wrap='wrap' gap='sm'>
              <Text size='sm' c='dimmed'>
                {tExt('pages.server.mods.browse.total', { count: search.data.total.toLocaleString() })}
              </Text>
              <Pagination data={pagination} onPageSelect={setPage} />
            </Group>
            <SimpleGrid cols={{ base: 1, md: 2, xl: 3 }} spacing='md'>
              {search.data.items.map((mod) => (
                <ModCard
                  key={`${mod.source}:${mod.id}`}
                  mod={mod}
                  installed={installedProject(mod.source, mod.id)}
                  blocked={isProjectBlocked(curseforge.blockedProjects, mod)}
                  canInstall={canInstall}
                  canSwitch={canSwitch}
                  onOpen={() =>
                    navigate(projectPath(server.uuidShort, mod.source, mod.source === 'modrinth' ? mod.slug : mod.id))
                  }
                  onInstall={() => {
                    setInstallTarget(mod);
                    setInstallOpen(true);
                  }}
                />
              ))}
            </SimpleGrid>
            <Group justify='flex-end'>
              <Pagination data={pagination} onPageSelect={setPage} />
            </Group>
          </Stack>
        )}
      </Stack>
    </ModsPageLayout>
  );
}
