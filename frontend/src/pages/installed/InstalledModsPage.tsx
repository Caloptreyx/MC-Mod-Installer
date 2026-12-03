import {
  faArrowsRotate,
  faArrowUp,
  faBoxArchive,
  faCompass,
  faCubes,
  faDownload,
  faFileExport,
  faFileImport,
  faMagnifyingGlass,
  faToggleOff,
  faToggleOn,
  faTrash,
  faTriangleExclamation,
  faUpload,
  faXmark,
} from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { Center, FileButton, Skeleton } from '@mantine/core';
import { useMediaQuery } from '@mantine/hooks';
import { useQuery } from '@tanstack/react-query';
import { type DragEvent, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import { httpErrorToHuman } from '@/api/axios.ts';
import loadDirectory from '@/api/server/files/loadDirectory.ts';
import Button from '@/elements/buttons/Button.tsx';
import Table, { tableSelectionHeader } from '@/elements/data-display/Table.tsx';
import Alert from '@/elements/feedback/Alert.tsx';
import EmptyState from '@/elements/feedback/EmptyState.tsx';
import Checkbox from '@/elements/input/Checkbox.tsx';
import TextInput from '@/elements/input/TextInput.tsx';
import Group from '@/elements/layout/Group.tsx';
import Paper from '@/elements/layout/Paper.tsx';
import SegmentedControl from '@/elements/layout/SegmentedControl.tsx';
import Stack from '@/elements/layout/Stack.tsx';
import ConfirmationModal from '@/elements/modals/ConfirmationModal.tsx';
import Text from '@/elements/typography/Text.tsx';
import { useServerCan } from '@/plugins/usePermissions.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import { useServerStore } from '@/stores/server.ts';
import ModsPageLayout from '../../components/ModsPageLayout.tsx';
import RestartBanner from '../../components/RestartBanner.tsx';
import { useInstalledMods } from '../../hooks/useInstalledMods.ts';
import { markRestartNeeded } from '../../hooks/useRestartReminder.ts';
import { type ConfigEntry, matchModConfig } from '../../lib/configMatch.ts';
import { modInstallerQueryKey, serverModsPath } from '../../lib/constants.ts';
import { collectMissingDependencies } from '../../lib/issues.ts';
import { deleteMods, setModEnabled, uploadModJars } from '../../lib/modActions.ts';
import { useExtTranslations } from '../../translations.ts';
import ExportModlistModal from './ExportModlistModal.tsx';
import FixDependenciesModal from './FixDependenciesModal.tsx';
import ImportModlistModal from './ImportModlistModal.tsx';
import InstalledModRow, { modDisplayName } from './InstalledModRow.tsx';
import UpdateAllModal from './UpdateAllModal.tsx';

type StatusFilter = 'all' | 'enabled' | 'disabled' | 'updates' | 'issues';

const MAX_CONFIG_PAGES = 5;

async function fetchConfigEntries(serverUuid: string): Promise<ConfigEntry[]> {
  try {
    const first = await loadDirectory(serverUuid, '/config', 1, 'name_asc');
    const items: ConfigEntry[] = first.entries.data.map((entry) => ({
      name: entry.name,
      directory: entry.directory,
    }));
    const totalPages = Math.min(Math.ceil(first.entries.total / Math.max(first.entries.perPage, 1)), MAX_CONFIG_PAGES);
    for (let page = 2; page <= totalPages; page++) {
      const next = await loadDirectory(serverUuid, '/config', page, 'name_asc');
      for (const entry of next.entries.data) {
        items.push({ name: entry.name, directory: entry.directory });
      }
    }
    return items;
  } catch {
    return [];
  }
}

export default function InstalledModsPage() {
  const { t: tExt } = useExtTranslations();
  const { addToast } = useToast();
  const navigate = useNavigate();
  const server = useServerStore((state) => state.server);
  const uuidShort = server.uuidShort;
  const canRead = useServerCan('files.read');
  const canCreate = useServerCan('files.create');
  const canUpdate = useServerCan('files.update');
  const canDelete = useServerCan('files.delete');
  const canSwitch = useServerCan(['files.create', 'files.update', 'files.delete'], false);
  const canBulk = canUpdate || canDelete;
  // Below this width the table's switch and menu would be off-screen; cards keep them reachable.
  const narrow = useMediaQuery('(max-width: 62em)');

  const {
    mods,
    pack,
    fileNames,
    loading,
    identifying,
    checkingUpdates,
    error,
    identifyError,
    updateError,
    refreshing,
    refresh,
  } = useInstalledMods();

  const configQuery = useQuery({
    queryKey: modInstallerQueryKey('config-dir', server.uuid),
    queryFn: () => fetchConfigEntries(server.uuid),
    enabled: canRead,
    staleTime: 2 * 60 * 1000,
    retry: false,
  });

  const [search, setSearch] = useState('');
  const [status, setStatus] = useState<StatusFilter>('all');
  const [updateAllOpen, setUpdateAllOpen] = useState(false);
  const [fixDepsOpen, setFixDepsOpen] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [selectedFiles, setSelectedFiles] = useState<Set<string>>(() => new Set());
  const [bulkBusy, setBulkBusy] = useState<'enable' | 'disable' | 'delete' | null>(null);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [bulkDeleteError, setBulkDeleteError] = useState<string | null>(null);
  const [uploading, setUploading] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const dragDepthRef = useRef(0);
  const uploadResetRef = useRef<() => void>(null);

  const enabledCount = mods?.filter((mod) => mod.enabled).length ?? 0;
  const updateCount = mods?.filter((mod) => mod.update && !mod.pinned).length ?? 0;
  const issueCount = mods?.filter((mod) => mod.issues.length > 0).length ?? 0;
  const missingDeps = useMemo(() => collectMissingDependencies(mods ?? []), [mods]);

  // Prune selections when files are renamed or deleted.
  useEffect(() => {
    if (!mods) return;
    const validNames = new Set(mods.map((mod) => mod.fileName));
    setSelectedFiles((previous) => {
      if (previous.size === 0) return previous;
      let changed = false;
      const next = new Set<string>();
      for (const name of previous) {
        if (validNames.has(name)) next.add(name);
        else changed = true;
      }
      return changed ? next : previous;
    });
  }, [mods]);

  // Never leave the user on an orphaned filter tab once the last update or problem is resolved.
  useEffect(() => {
    if ((status === 'updates' && updateCount === 0) || (status === 'issues' && issueCount === 0)) {
      setStatus('all');
    }
  }, [status, updateCount, issueCount]);

  const needle = search.trim().toLowerCase();
  const visibleMods = (mods ?? []).filter(
    (mod) =>
      (status === 'all' ||
        (status === 'enabled' && mod.enabled) ||
        (status === 'disabled' && !mod.enabled) ||
        (status === 'updates' && !!mod.update && !mod.pinned) ||
        (status === 'issues' && mod.issues.length > 0)) &&
      (!needle || modDisplayName(mod).toLowerCase().includes(needle) || mod.fileName.toLowerCase().includes(needle)),
  );
  const packName =
    [pack?.name, pack?.versionName].filter(Boolean).join(' ') || tExt('pages.server.mods.pack.unnamed', {});

  const configEntries = configQuery.data ?? [];
  const configMatches = useMemo(() => {
    const map = new Map<string, ReturnType<typeof matchModConfig>>();
    for (const mod of mods ?? []) {
      map.set(mod.fileName, matchModConfig(mod, configEntries));
    }
    return map;
  }, [mods, configEntries]);

  const selectedMods = useMemo(
    () => (mods ?? []).filter((mod) => selectedFiles.has(mod.fileName)),
    [mods, selectedFiles],
  );
  const selectedPackCount = selectedMods.filter((mod) => mod.fromPack).length;
  const visibleSelectedCount = visibleMods.filter((mod) => selectedFiles.has(mod.fileName)).length;
  const allVisibleSelected = visibleMods.length > 0 && visibleSelectedCount === visibleMods.length;
  const someVisibleSelected = visibleSelectedCount > 0 && visibleSelectedCount < visibleMods.length;

  const toggleSelectAllVisible = (checked: boolean) => {
    setSelectedFiles((previous) => {
      const next = new Set(previous);
      for (const mod of visibleMods) {
        if (checked) next.add(mod.fileName);
        else next.delete(mod.fileName);
      }
      return next;
    });
  };

  const toggleRowSelection = (fileName: string, checked: boolean) => {
    setSelectedFiles((previous) => {
      const next = new Set(previous);
      if (checked) next.add(fileName);
      else next.delete(fileName);
      return next;
    });
  };

  const handleBulkToggle = async (targetEnabled: boolean) => {
    const targets = selectedMods.filter((mod) => mod.enabled !== targetEnabled);
    if (targets.length === 0) return;

    setBulkBusy(targetEnabled ? 'enable' : 'disable');
    const names = new Set(fileNames);
    let succeeded = 0;
    let failed = 0;
    let lastError = '';

    for (const mod of targets) {
      try {
        await setModEnabled(server.uuid, mod, targetEnabled, names);
        names.delete(mod.fileName);
        names.add(targetEnabled ? mod.fileName.replace(/\.disabled$/i, '') : `${mod.fileName}.disabled`);
        succeeded++;
      } catch (err) {
        failed++;
        lastError = httpErrorToHuman(err);
      }
    }

    if (succeeded > 0) markRestartNeeded(server.uuid);
    if (failed === 0) {
      addToast(
        targetEnabled
          ? tExt('pages.server.mods.bulk.enabled', { count: succeeded })
          : tExt('pages.server.mods.bulk.disabled', { count: succeeded }),
        'success',
      );
    } else {
      addToast(
        tExt('pages.server.mods.bulk.partialError', { succeeded, failed, error: lastError }),
        succeeded > 0 ? 'warning' : 'error',
      );
    }

    setSelectedFiles(new Set());
    setBulkBusy(null);
    void refresh();
  };

  const handleBulkDelete = async () => {
    if (selectedMods.length === 0) return;
    setBulkBusy('delete');
    setBulkDeleteError(null);
    try {
      const deleted = await deleteMods(
        server.uuid,
        selectedMods.map((mod) => mod.fileName),
      );
      if (deleted > 0) markRestartNeeded(server.uuid);
      addToast(tExt('pages.server.mods.bulk.deleted', { count: deleted }), 'success');
      setSelectedFiles(new Set());
      setBulkDeleteOpen(false);
    } catch (err) {
      setBulkDeleteError(httpErrorToHuman(err));
    } finally {
      setBulkBusy(null);
      void refresh();
    }
  };

  const handleUploadFiles = async (files: readonly File[]) => {
    if (!canCreate || files.length === 0) return;
    setUploading(true);
    try {
      const result = await uploadModJars(server.uuid, files, fileNames);
      const invalidCount = result.skipped.filter((item) => item.reason === 'invalid').length;
      const existsCount = result.skipped.filter((item) => item.reason === 'exists').length;
      if (result.uploaded.length > 0) {
        markRestartNeeded(server.uuid);
        addToast(tExt('pages.server.mods.upload.done', { count: result.uploaded.length }), 'success');
        await refresh();
      }
      if (invalidCount > 0) {
        addToast(tExt('pages.server.mods.upload.skippedInvalid', { count: invalidCount }), 'warning');
      }
      if (existsCount > 0) {
        addToast(tExt('pages.server.mods.upload.skippedExists', { count: existsCount }), 'warning');
      }
    } catch (err) {
      addToast(httpErrorToHuman(err), 'error');
    } finally {
      setUploading(false);
    }
  };

  const handleDragEnter = (event: DragEvent<HTMLDivElement>) => {
    if (!canCreate || !event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    dragDepthRef.current++;
    setDragActive(true);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (!canCreate || !event.dataTransfer.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (!canCreate) return;
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragActive(false);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    if (!canCreate) return;
    event.preventDefault();
    dragDepthRef.current = 0;
    setDragActive(false);
    const dropped = Array.from(event.dataTransfer.files);
    if (dropped.length > 0) {
      void handleUploadFiles(dropped);
    }
  };

  const browseButton = (
    <Button
      leftSection={<FontAwesomeIcon icon={faCompass} />}
      onClick={() => navigate(serverModsPath(uuidShort, '/browse'))}
    >
      {tExt('pages.server.mods.button.browse', {})}
    </Button>
  );

  const uploadButton = canCreate && (
    <FileButton
      resetRef={uploadResetRef}
      multiple
      accept='.jar,application/java-archive'
      disabled={uploading}
      onChange={(files) => {
        uploadResetRef.current?.();
        void handleUploadFiles(files);
      }}
    >
      {(props) => (
        <Button {...props} variant='default' leftSection={<FontAwesomeIcon icon={faUpload} />} loading={uploading}>
          {tExt('pages.server.mods.upload.button', {})}
        </Button>
      )}
    </FileButton>
  );

  const importButton = canCreate && (
    <Button variant='default' leftSection={<FontAwesomeIcon icon={faFileImport} />} onClick={() => setImportOpen(true)}>
      {tExt('pages.server.mods.import.button', {})}
    </Button>
  );

  const filterLabel = (value: StatusFilter) => {
    if (value === 'updates') {
      return tExt('pages.server.mods.installed.filter.updatesCount', { count: updateCount });
    }
    if (value === 'issues') {
      return tExt('pages.server.mods.installed.filter.issuesCount', { count: issueCount });
    }
    return tExt(`pages.server.mods.installed.filter.${value}`, {});
  };

  const tableColumns = [
    ...(canBulk
      ? [
          tableSelectionHeader({
            checked: allVisibleSelected,
            indeterminate: someVisibleSelected,
            onChange: toggleSelectAllVisible,
          }),
        ]
      : []),
    tExt('pages.server.mods.installed.columns.mod', {}),
    tExt('pages.server.mods.installed.columns.version', {}),
    tExt('pages.server.mods.installed.columns.enabled', {}),
    '',
  ];

  return (
    <ModsPageLayout>
      <UpdateAllModal
        opened={updateAllOpen}
        onClose={() => setUpdateAllOpen(false)}
        mods={mods ?? []}
        fileNames={fileNames}
      />
      <FixDependenciesModal
        opened={fixDepsOpen}
        onClose={() => setFixDepsOpen(false)}
        targets={missingDeps}
        fileNames={fileNames}
      />
      <ExportModlistModal opened={exportOpen} onClose={() => setExportOpen(false)} mods={mods ?? []} />
      <ImportModlistModal
        opened={importOpen}
        onClose={() => setImportOpen(false)}
        mods={mods ?? []}
        fileNames={fileNames}
      />
      <ConfirmationModal
        opened={bulkDeleteOpen}
        onClose={() => {
          setBulkDeleteError(null);
          setBulkDeleteOpen(false);
        }}
        title={tExt('pages.server.mods.bulk.deleteTitle', { count: selectedMods.length })}
        confirm={tExt('pages.server.mods.button.delete', {})}
        onConfirmed={handleBulkDelete}
      >
        <Text>{tExt('pages.server.mods.bulk.deleteContent', { count: selectedMods.length })}</Text>
        {selectedPackCount > 0 && (
          <Text size='sm' c='orange' mt='xs'>
            {tExt('pages.server.mods.bulk.deletePackWarning', { count: selectedPackCount, pack: packName })}
          </Text>
        )}
        {bulkDeleteError && (
          <Alert color='red' mt='sm'>
            {bulkDeleteError}
          </Alert>
        )}
      </ConfirmationModal>

      <div
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        style={{ position: 'relative' }}
      >
        {dragActive && canCreate && (
          <Paper
            withBorder
            p='xl'
            radius='md'
            mb='md'
            style={{
              borderStyle: 'dashed',
              borderWidth: 2,
              borderColor: 'var(--mantine-color-blue-filled)',
              textAlign: 'center',
            }}
          >
            <Group justify='center' gap='sm'>
              <FontAwesomeIcon icon={faUpload} />
              <Text fw={600}>{tExt('pages.server.mods.upload.dropHint', {})}</Text>
            </Group>
          </Paper>
        )}

        <Stack gap='sm' mb='md'>
          <RestartBanner />

          {missingDeps.length > 0 && canCreate && (
            <Alert color='red' variant='light' icon={<FontAwesomeIcon icon={faTriangleExclamation} />}>
              <Group justify='space-between' align='center' wrap='wrap' gap='sm'>
                <Text size='sm'>{tExt('pages.server.mods.missingDeps.banner', { count: missingDeps.length })}</Text>
                <Button
                  size='xs'
                  variant='light'
                  color='red'
                  leftSection={<FontAwesomeIcon icon={faDownload} />}
                  onClick={() => setFixDepsOpen(true)}
                >
                  {tExt('pages.server.mods.missingDeps.button', { count: missingDeps.length })}
                </Button>
              </Group>
            </Alert>
          )}

          {pack && (
            <Alert color='violet' icon={<FontAwesomeIcon icon={faBoxArchive} />}>
              {pack.files
                ? tExt('pages.server.mods.pack.banner', { pack: packName })
                : tExt('pages.server.mods.pack.bannerNoFiles', { pack: packName })}
            </Alert>
          )}

          {identifyError && (
            <Alert color='yellow' icon={<FontAwesomeIcon icon={faTriangleExclamation} />}>
              {tExt('pages.server.mods.installed.identifyFailed', { error: identifyError })}
            </Alert>
          )}

          {updateError && (
            <Alert color='yellow' icon={<FontAwesomeIcon icon={faTriangleExclamation} />}>
              {tExt('pages.server.mods.installed.updateCheckFailed', { error: updateError })}
            </Alert>
          )}
        </Stack>

        {loading ? (
          <Stack gap='sm'>
            {Array.from({ length: 5 }, (_, index) => (
              <Skeleton key={index} height={narrow ? 104 : 68} radius='md' />
            ))}
          </Stack>
        ) : mods && mods.length === 0 && !error ? (
          <EmptyState
            icon={faCubes}
            title={tExt('pages.server.mods.installed.empty.title', {})}
            description={tExt('pages.server.mods.installed.empty.description', {})}
          >
            <Group gap='sm' justify='center' wrap='wrap'>
              {browseButton}
              {uploadButton}
              {importButton}
            </Group>
          </EmptyState>
        ) : (
          <>
            <Group justify='space-between' mb='md' gap='sm'>
              <Group gap='sm' wrap='wrap'>
                <TextInput
                  placeholder={tExt('pages.server.mods.installed.searchPlaceholder', {})}
                  leftSection={<FontAwesomeIcon icon={faMagnifyingGlass} />}
                  value={search}
                  onChange={(event) => setSearch(event.currentTarget.value)}
                  w={narrow ? '100%' : 260}
                />
                {/* Scrolls sideways on phones instead of overflowing the page. */}
                <div style={{ maxWidth: '100%', overflowX: 'auto' }}>
                  <SegmentedControl
                    value={status}
                    onChange={(value) => setStatus(value as StatusFilter)}
                    data={(['all', 'enabled', 'disabled', 'updates', 'issues'] as const)
                      .filter(
                        (value) => (value !== 'updates' || updateCount > 0) && (value !== 'issues' || issueCount > 0),
                      )
                      .map((value) => ({
                        value,
                        label: filterLabel(value),
                      }))}
                  />
                </div>
              </Group>
              <Group gap='sm' wrap='wrap'>
                {mods && (
                  <Text size='sm' c='dimmed'>
                    {tExt('pages.server.mods.installed.summary', {
                      total: mods.length,
                      enabled: enabledCount,
                      disabled: mods.length - enabledCount,
                    })}
                  </Text>
                )}
                {updateCount > 0 && canSwitch && (
                  <Button
                    variant='light'
                    leftSection={<FontAwesomeIcon icon={faArrowUp} />}
                    onClick={() => setUpdateAllOpen(true)}
                  >
                    {tExt('pages.server.mods.updateAll.button', { count: updateCount })}
                  </Button>
                )}
                {uploadButton}
                {importButton}
                {mods && mods.length > 0 && (
                  <Button
                    variant='default'
                    leftSection={<FontAwesomeIcon icon={faFileExport} />}
                    onClick={() => setExportOpen(true)}
                  >
                    {tExt('pages.server.mods.export.button', {})}
                  </Button>
                )}
                <Button
                  variant='default'
                  leftSection={<FontAwesomeIcon icon={faArrowsRotate} spin={refreshing} />}
                  onClick={() => {
                    void refresh();
                  }}
                >
                  {tExt('pages.server.mods.button.refresh', {})}
                </Button>
                {browseButton}
              </Group>
            </Group>

            {canBulk && selectedMods.length > 0 && (
              <Paper withBorder p='xs' radius='md' mb='sm'>
                <Group justify='space-between' wrap='wrap' gap='xs'>
                  <Group gap='xs'>
                    <Text size='sm' fw={600}>
                      {tExt('pages.server.mods.bulk.selected', { count: selectedMods.length })}
                    </Text>
                    <Button
                      size='xs'
                      variant='subtle'
                      color='gray'
                      leftSection={<FontAwesomeIcon icon={faXmark} />}
                      disabled={bulkBusy !== null}
                      onClick={() => setSelectedFiles(new Set())}
                    >
                      {tExt('pages.server.mods.bulk.clear', {})}
                    </Button>
                  </Group>
                  <Group gap='xs' wrap='wrap'>
                    {canUpdate && (
                      <>
                        <Button
                          size='xs'
                          variant='default'
                          leftSection={<FontAwesomeIcon icon={faToggleOn} />}
                          loading={bulkBusy === 'enable'}
                          disabled={bulkBusy !== null || selectedMods.every((mod) => mod.enabled)}
                          onClick={() => {
                            void handleBulkToggle(true);
                          }}
                        >
                          {tExt('pages.server.mods.button.enable', {})}
                        </Button>
                        <Button
                          size='xs'
                          variant='default'
                          leftSection={<FontAwesomeIcon icon={faToggleOff} />}
                          loading={bulkBusy === 'disable'}
                          disabled={bulkBusy !== null || selectedMods.every((mod) => !mod.enabled)}
                          onClick={() => {
                            void handleBulkToggle(false);
                          }}
                        >
                          {tExt('pages.server.mods.button.disable', {})}
                        </Button>
                      </>
                    )}
                    {canDelete && (
                      <Button
                        size='xs'
                        variant='light'
                        color='red'
                        leftSection={<FontAwesomeIcon icon={faTrash} />}
                        loading={bulkBusy === 'delete'}
                        disabled={bulkBusy !== null}
                        onClick={() => setBulkDeleteOpen(true)}
                      >
                        {tExt('pages.server.mods.button.delete', {})}
                      </Button>
                    )}
                  </Group>
                </Group>
              </Paper>
            )}

            {(identifying || checkingUpdates || uploading) && (
              <Text size='sm' c='dimmed' mb='xs'>
                {uploading
                  ? tExt('pages.server.mods.upload.uploading', {})
                  : identifying
                    ? tExt('pages.server.mods.installed.identifying', {})
                    : tExt('pages.server.mods.installed.checkingUpdates', {})}
              </Text>
            )}

            {narrow ? (
              error ? (
                <Alert color='red'>{error}</Alert>
              ) : visibleMods.length === 0 ? (
                <Center py='lg'>
                  <Text c='dimmed'>{tExt('pages.server.mods.installed.noMatches', {})}</Text>
                </Center>
              ) : (
                <Stack gap='sm'>
                  {canBulk && (
                    <Checkbox
                      label={tExt('pages.server.mods.bulk.selectAll', {})}
                      checked={allVisibleSelected}
                      indeterminate={someVisibleSelected}
                      onChange={(event) => toggleSelectAllVisible(event.currentTarget.checked)}
                    />
                  )}
                  {visibleMods.map((mod) => (
                    <InstalledModRow
                      key={mod.fileName}
                      mod={mod}
                      identifying={identifying}
                      layout='card'
                      pack={pack}
                      fileNames={fileNames}
                      configMatch={configMatches.get(mod.fileName) ?? null}
                      showSelect={canBulk}
                      selected={selectedFiles.has(mod.fileName)}
                      onSelectChange={(checked) => toggleRowSelection(mod.fileName, checked)}
                    />
                  ))}
                </Stack>
              )
            ) : (
              <Table
                columns={tableColumns}
                error={error}
                pagination={{
                  total: visibleMods.length,
                  perPage: Math.max(visibleMods.length, 1),
                  page: 1,
                  data: visibleMods,
                }}
                empty={
                  <Center py='lg'>
                    <Text c='dimmed'>{tExt('pages.server.mods.installed.noMatches', {})}</Text>
                  </Center>
                }
              >
                {visibleMods.map((mod) => (
                  <InstalledModRow
                    key={mod.fileName}
                    mod={mod}
                    identifying={identifying}
                    layout='row'
                    pack={pack}
                    fileNames={fileNames}
                    configMatch={configMatches.get(mod.fileName) ?? null}
                    showSelect={canBulk}
                    selected={selectedFiles.has(mod.fileName)}
                    onSelectChange={(checked) => toggleRowSelection(mod.fileName, checked)}
                  />
                ))}
              </Table>
            )}
          </>
        )}
      </div>
    </ModsPageLayout>
  );
}
