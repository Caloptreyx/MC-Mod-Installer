import {
  faArrowUp,
  faArrowUpRightFromSquare,
  faDownload,
  faEllipsis,
  faFileLines,
  faGear,
  faRightLeft,
  faThumbtack,
  faToggleOff,
  faToggleOn,
  faTrash,
} from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { UnstyledButton } from '@mantine/core';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { httpErrorToHuman } from '@/api/axios.ts';
import ActionIcon from '@/elements/buttons/ActionIcon.tsx';
import Button from '@/elements/buttons/Button.tsx';
import Badge from '@/elements/data-display/Badge.tsx';
import Card from '@/elements/data-display/Card.tsx';
import { TableData, TableRow, TableSelectionCell } from '@/elements/data-display/Table.tsx';
import Alert from '@/elements/feedback/Alert.tsx';
import Checkbox from '@/elements/input/Checkbox.tsx';
import Switch from '@/elements/input/Switch.tsx';
import Group from '@/elements/layout/Group.tsx';
import Stack from '@/elements/layout/Stack.tsx';
import ConfirmationModal from '@/elements/modals/ConfirmationModal.tsx';
import ContextMenu, { ContextMenuToggle } from '@/elements/overlays/ContextMenu.tsx';
import Tooltip from '@/elements/overlays/Tooltip.tsx';
import Code from '@/elements/typography/Code.tsx';
import Text from '@/elements/typography/Text.tsx';
import { bytesToString } from '@/lib/format/size.ts';
import { useServerCan } from '@/plugins/usePermissions.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import { useServerStore } from '@/stores/server.ts';
import type { InstalledMod } from '../../hooks/useInstalledMods.ts';
import type { ConfigMatch } from '../../lib/configMatch.ts';
import type { MissingDependencyTarget, ModIssue } from '../../lib/issues.ts';
import type { PackMarker } from '../../lib/schemas.ts';
import ChangelogModal from '../../components/ChangelogModal.tsx';
import ChannelBadge from '../../components/ChannelBadge.tsx';
import InstallModModal, { type InstallModProject } from '../../components/InstallModModal.tsx';
import ModIcon from '../../components/ModIcon.tsx';
import ProviderMark from '../../components/ProviderMark.tsx';
import { useModEnvironment } from '../../hooks/useModEnvironment.ts';
import { markRestartNeeded } from '../../hooks/useRestartReminder.ts';
import { modInstallerQueryKey, projectPath } from '../../lib/constants.ts';
import { stripJarExtension } from '../../lib/files.ts';
import { canDownload, deleteMod, installVersion, savePinnedMods, setModEnabled } from '../../lib/modActions.ts';
import { togglePinnedMod } from '../../lib/pinned.ts';
import { isMajorVersionBump } from '../../lib/versions.ts';
import { useExtTranslations } from '../../translations.ts';

/** Display name of a mod: its project title, else the file name without extensions. */
export const modDisplayName = (mod: InstalledMod) => mod.project?.title ?? stripJarExtension(mod.fileName);

const ISSUE_COLORS: Record<ModIssue['kind'], string> = {
  duplicate: 'red',
  loader: 'red',
  gameVersion: 'orange',
  clientOnly: 'gray',
  missingDependency: 'red',
  incompatible: 'red',
};

function IssueBadges({
  mod,
  packName,
  canCreate,
  onInstallDependency,
}: {
  mod: InstalledMod;
  packName: string;
  canCreate: boolean;
  onInstallDependency: (target: MissingDependencyTarget) => void;
}) {
  const { t: tExt } = useExtTranslations();

  const details = (issue: ModIssue) => {
    switch (issue.kind) {
      case 'duplicate':
        return tExt('pages.server.mods.issues.duplicate', { files: issue.files.join(', ') });
      case 'loader':
        return tExt('pages.server.mods.issues.loader', {});
      case 'gameVersion':
        return tExt('pages.server.mods.issues.gameVersion', {});
      case 'clientOnly':
        return tExt('pages.server.mods.issues.clientOnly', {});
      case 'missingDependency':
        return tExt('pages.server.mods.issues.missingDependency', { mods: issue.names.join(', ') });
      case 'incompatible':
        return tExt('pages.server.mods.issues.incompatible', { mods: issue.names.join(', ') });
    }
  };

  if (!mod.source && !mod.fromPack && !mod.pinned && mod.enabled && mod.issues.length === 0) return null;

  return (
    <Group gap={4} wrap='wrap'>
      {mod.source && (
        <Badge variant='default' size='xs'>
          <ProviderMark source={mod.source} iconSize={11} />
        </Badge>
      )}
      {!mod.enabled && (
        <Badge variant='light' color='gray' size='xs'>
          {tExt('pages.server.mods.installed.disabled', {})}
        </Badge>
      )}
      {mod.pinned && (
        <Tooltip label={tExt('pages.server.mods.installed.pinnedTooltip', {})} multiline maw={260}>
          <Badge variant='light' color='indigo' size='xs' leftSection={<FontAwesomeIcon icon={faThumbtack} />}>
            {tExt('pages.server.mods.installed.pinned', {})}
          </Badge>
        </Tooltip>
      )}
      {mod.fromPack && (
        <Badge variant='light' color='violet' size='xs'>
          {tExt('pages.server.mods.pack.fromPack', { pack: packName })}
        </Badge>
      )}
      {mod.issues.map((issue) =>
        issue.kind === 'missingDependency' && canCreate ? (
          <Group key={issue.kind} gap={4} wrap='wrap'>
            <Tooltip label={details(issue)} multiline maw={320}>
              <Badge variant='light' color={ISSUE_COLORS[issue.kind]} size='xs'>
                {tExt('pages.server.mods.issues.short.missingDependency', {})}
              </Badge>
            </Tooltip>
            {issue.targets.map((target) => (
              <Button
                key={`${target.source}:${target.projectId}`}
                size='compact-xs'
                variant='light'
                color='red'
                leftSection={<FontAwesomeIcon icon={faDownload} />}
                onClick={(event) => {
                  event.stopPropagation();
                  onInstallDependency(target);
                }}
              >
                {tExt('pages.server.mods.issues.installDependency', { mod: target.name })}
              </Button>
            ))}
          </Group>
        ) : (
          <Tooltip key={issue.kind} label={details(issue)} multiline maw={320}>
            <Badge variant='light' color={ISSUE_COLORS[issue.kind]} size='xs'>
              {tExt(`pages.server.mods.issues.short.${issue.kind}`, {})}
            </Badge>
          </Tooltip>
        ),
      )}
    </Group>
  );
}

export default function InstalledModRow({
  mod,
  identifying,
  layout,
  pack,
  fileNames,
  configMatch,
  showSelect,
  selected,
  onSelectChange,
}: {
  mod: InstalledMod;
  identifying: boolean;
  layout: 'row' | 'card';
  pack: PackMarker | null;
  fileNames: ReadonlySet<string>;
  configMatch: ConfigMatch | null;
  showSelect: boolean;
  selected: boolean;
  onSelectChange: (checked: boolean) => void;
}) {
  const { t: tExt } = useExtTranslations();
  const { addToast } = useToast();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const server = useServerStore((state) => state.server);
  const { environment, refresh: refreshEnvironment } = useModEnvironment();

  const canCreate = useServerCan('files.create');
  const canUpdate = useServerCan('files.update');
  const canPin = useServerCan(['files.create', 'files.update'], false);
  const canSwitch = useServerCan(['files.create', 'files.update', 'files.delete'], false);
  const canDelete = useServerCan('files.delete');

  const [openModal, setOpenModal] = useState<'switch' | 'delete' | 'update' | 'manualUpdate' | 'changelog' | null>(
    null,
  );
  const [depInstallTarget, setDepInstallTarget] = useState<InstallModProject | null>(null);
  const [depInstallOpen, setDepInstallOpen] = useState(false);
  const [toggling, setToggling] = useState(false);
  const [pinning, setPinning] = useState(false);

  const name = modDisplayName(mod);
  const packName =
    [pack?.name, pack?.versionName].filter(Boolean).join(' ') || tExt('pages.server.mods.pack.unnamed', {});
  const refresh = () => queryClient.invalidateQueries({ queryKey: modInstallerQueryKey('mods', server.uuid) });
  // Updates CurseForge only offers on its website go through the install dialog's manual download.
  const openUpdate = () => setOpenModal(mod.update && canDownload(mod.update) ? 'update' : 'manualUpdate');
  const openDetails = () => {
    if (mod.project && mod.source) {
      navigate(
        projectPath(server.uuidShort, mod.source, mod.source === 'modrinth' ? mod.project.slug : mod.project.id),
      );
    }
  };
  const openConfig = () => {
    if (!configMatch) return;
    navigate(`/server/${server.uuidShort}/files?directory=${encodeURIComponent(configMatch.targetDirectory)}`);
  };

  const doToggle = (enabled: boolean) => {
    setToggling(true);
    setModEnabled(server.uuid, mod, enabled, fileNames)
      .then(() => {
        markRestartNeeded(server.uuid);
        addToast(
          enabled
            ? tExt('pages.server.mods.toast.enabled', { mod: name })
            : tExt('pages.server.mods.toast.disabled', { mod: name }),
          'success',
        );
      })
      .catch((error) => addToast(httpErrorToHuman(error), 'error'))
      .finally(() => {
        setToggling(false);
        refresh();
      });
  };

  const doPin = async (pin: boolean) => {
    setPinning(true);
    try {
      const nextPinned = togglePinnedMod(environment?.pinned ?? [], mod, pin);
      const fallbackOverride = environment?.override
        ? {
            software: environment.override.software,
            minecraftVersion: environment.override.minecraftVersion,
            loaderVersion: environment.override.loaderVersion,
          }
        : null;
      await savePinnedMods(server.uuid, nextPinned, fallbackOverride);
      await refreshEnvironment();
      addToast(
        pin
          ? tExt('pages.server.mods.toast.pinned', { mod: name })
          : tExt('pages.server.mods.toast.unpinned', { mod: name }),
        'success',
      );
    } catch (error) {
      addToast(httpErrorToHuman(error), 'error');
    } finally {
      setPinning(false);
    }
  };

  // Failures stay in the dialog: they may name a file left behind in mods/.
  const [failure, setFailure] = useState<string | null>(null);
  const closeModal = () => {
    setFailure(null);
    setOpenModal(null);
  };

  const doDelete = async () => {
    setFailure(null);
    try {
      await deleteMod(server.uuid, mod);
      markRestartNeeded(server.uuid);
      addToast(tExt('pages.server.mods.toast.deleted', { mod: name }), 'success');
      closeModal();
    } catch (error) {
      setFailure(httpErrorToHuman(error));
    } finally {
      refresh();
    }
  };

  const doUpdate = async () => {
    if (!mod.update) return;
    setFailure(null);
    try {
      await installVersion(server.uuid, mod.update, { replacing: mod, existing: fileNames });
      markRestartNeeded(server.uuid);
      addToast(tExt('pages.server.mods.toast.switched', { mod: name, version: mod.update.versionNumber }), 'success');
      closeModal();
    } catch (error) {
      setFailure(httpErrorToHuman(error));
    } finally {
      refresh();
    }
  };

  const failureAlert = failure && (
    <Alert color='red' mt='sm'>
      {failure}
    </Alert>
  );

  const items = [
    {
      type: 'action' as const,
      icon: faArrowUpRightFromSquare,
      label: tExt('pages.server.mods.button.viewDetails', {}),
      onClick: openDetails,
      color: 'gray' as const,
      hidden: !mod.project,
    },
    {
      type: 'action' as const,
      icon: faGear,
      label: tExt('pages.server.mods.button.openConfig', {}),
      onClick: openConfig,
      color: 'gray' as const,
      hidden: !configMatch,
    },
    {
      type: 'action' as const,
      icon: faArrowUp,
      label: mod.update ? tExt('pages.server.mods.button.update', { version: mod.update.versionNumber }) : '',
      onClick: openUpdate,
      color: 'gray' as const,
      hidden: !mod.update,
      canAccess: canSwitch,
    },
    {
      type: 'action' as const,
      icon: faFileLines,
      label: tExt('pages.server.mods.changelog.button', {}),
      onClick: () => setOpenModal('changelog'),
      color: 'gray' as const,
      hidden: !mod.update,
    },
    {
      type: 'action' as const,
      icon: faRightLeft,
      label: tExt('pages.server.mods.button.switchVersion', {}),
      onClick: () => setOpenModal('switch'),
      color: 'gray' as const,
      hidden: !mod.project,
      canAccess: canSwitch,
    },
    {
      type: 'action' as const,
      icon: faThumbtack,
      label: mod.pinned ? tExt('pages.server.mods.button.unpin', {}) : tExt('pages.server.mods.button.pin', {}),
      onClick: () => {
        if (!pinning) void doPin(!mod.pinned);
      },
      color: 'gray' as const,
      canAccess: canPin,
    },
    {
      type: 'action' as const,
      icon: mod.enabled ? faToggleOff : faToggleOn,
      label: mod.enabled ? tExt('pages.server.mods.button.disable', {}) : tExt('pages.server.mods.button.enable', {}),
      onClick: () => doToggle(!mod.enabled),
      color: 'gray' as const,
      canAccess: canUpdate,
    },
    {
      type: 'action' as const,
      icon: faTrash,
      label: tExt('pages.server.mods.button.delete', {}),
      onClick: () => setOpenModal('delete'),
      color: 'red' as const,
      canAccess: canDelete,
    },
  ];

  const packWarning = mod.fromPack && (
    <Text size='sm' c='orange' mt='xs'>
      {tExt('pages.server.mods.pack.warning', { pack: packName })}
    </Text>
  );

  const currentVersionStr = mod.version?.versionNumber ?? mod.fileName;
  const majorBump = mod.update ? isMajorVersionBump(currentVersionStr, mod.update.versionNumber) : false;

  const modals = (
    <>
      {mod.project && mod.source && (
        <InstallModModal
          opened={openModal === 'switch' || openModal === 'manualUpdate'}
          onClose={() => setOpenModal(null)}
          project={{
            source: mod.source,
            id: mod.project.id,
            slug: mod.project.slug,
            title: mod.project.title,
            iconUrl: mod.project.iconUrl,
          }}
          installed={mod}
          initialVersionId={openModal === 'manualUpdate' ? (mod.update?.id ?? null) : null}
        />
      )}
      {depInstallTarget && (
        <InstallModModal
          opened={depInstallOpen}
          onClose={() => setDepInstallOpen(false)}
          project={depInstallTarget}
          installed={null}
        />
      )}
      <ChangelogModal
        opened={openModal === 'changelog'}
        onClose={() => setOpenModal(null)}
        modName={name}
        currentVersion={currentVersionStr}
        targetVersion={mod.update}
      />
      <ConfirmationModal
        opened={openModal === 'update'}
        onClose={closeModal}
        title={tExt('pages.server.mods.installed.modal.update.title', {})}
        confirm={tExt('pages.server.mods.button.update', { version: mod.update?.versionNumber ?? '' })}
        confirmColor={majorBump ? 'orange' : 'blue'}
        onConfirmed={doUpdate}
      >
        <Text>
          {tExt('pages.server.mods.installed.modal.update.content', {
            mod: name,
            from: currentVersionStr,
            to: mod.update?.versionNumber ?? '',
          })}
        </Text>
        {majorBump && mod.update && (
          <Text size='sm' c='orange' mt='xs'>
            {tExt('pages.server.mods.changelog.majorWarning', {
              from: currentVersionStr,
              to: mod.update.versionNumber,
            })}
          </Text>
        )}
        {packWarning}
        {failureAlert}
      </ConfirmationModal>
      <ConfirmationModal
        opened={openModal === 'delete'}
        onClose={closeModal}
        title={tExt('pages.server.mods.installed.modal.delete.title', {})}
        confirm={tExt('pages.server.mods.button.delete', {})}
        onConfirmed={doDelete}
      >
        <Text>{tExt('pages.server.mods.installed.modal.delete.content', { mod: name, file: mod.fileName })}</Text>
        {packWarning}
        {failureAlert}
      </ConfirmationModal>
    </>
  );

  const enabledSwitch = (
    <Switch
      checked={mod.enabled}
      disabled={!canUpdate || toggling}
      onChange={(event) => doToggle(event.currentTarget.checked)}
      aria-label={
        mod.enabled ? tExt('pages.server.mods.button.disable', {}) : tExt('pages.server.mods.button.enable', {})
      }
    />
  );

  const versionLabel = mod.version ? (
    <Group gap='xs' wrap='nowrap'>
      <Code>{mod.version.versionNumber}</Code>
      {mod.version.channel !== 'release' && <ChannelBadge channel={mod.version.channel} />}
    </Group>
  ) : (
    <Text size='sm' c='dimmed'>
      {tExt('pages.server.mods.installed.unknownVersion', {})}
    </Text>
  );

  const updateControls = mod.update && (
    <Group gap={4} wrap='wrap'>
      {canSwitch && (
        <Button
          size='compact-xs'
          variant='light'
          color={majorBump ? 'orange' : 'green'}
          leftSection={<FontAwesomeIcon icon={faArrowUp} />}
          onClick={(event) => {
            event.stopPropagation();
            openUpdate();
          }}
        >
          {tExt('pages.server.mods.button.update', { version: mod.update.versionNumber })}
        </Button>
      )}
      {majorBump && (
        <Tooltip
          label={tExt('pages.server.mods.changelog.majorTooltip', {
            from: currentVersionStr,
            to: mod.update.versionNumber,
          })}
          multiline
          maw={280}
        >
          <Badge color='orange' variant='light' size='xs'>
            {tExt('pages.server.mods.changelog.majorBadge', {})}
          </Badge>
        </Tooltip>
      )}
      <Tooltip label={tExt('pages.server.mods.changelog.button', {})}>
        <ActionIcon
          size='xs'
          variant='subtle'
          color='gray'
          aria-label={tExt('pages.server.mods.changelog.button', {})}
          onClick={(event) => {
            event.stopPropagation();
            setOpenModal('changelog');
          }}
        >
          <FontAwesomeIcon icon={faFileLines} />
        </ActionIcon>
      </Tooltip>
    </Group>
  );

  const configButton = configMatch && (
    <Tooltip label={tExt('pages.server.mods.installed.openConfigTooltip', { entry: configMatch.entry.name })}>
      <ActionIcon
        size='sm'
        variant='subtle'
        color='gray'
        aria-label={tExt('pages.server.mods.button.openConfig', {})}
        onClick={(event) => {
          event.stopPropagation();
          openConfig();
        }}
      >
        <FontAwesomeIcon icon={faGear} />
      </ActionIcon>
    </Tooltip>
  );

  const titleElement = mod.project ? (
    <UnstyledButton onClick={openDetails} style={{ textAlign: 'left', maxWidth: '100%' }}>
      <Text fw={600} truncate maw={layout === 'row' ? 320 : undefined} style={{ textDecoration: 'underline' }}>
        {name}
      </Text>
    </UnstyledButton>
  ) : (
    <Text fw={600} truncate maw={layout === 'row' ? 320 : undefined}>
      {name}
    </Text>
  );

  const subtitle = mod.project ? (
    <Text size='xs' c='dimmed' truncate maw={layout === 'row' ? 320 : undefined}>
      {mod.project.description}
    </Text>
  ) : (
    !identifying && (
      <Text size='xs' c='dimmed'>
        {mod.tooLarge
          ? tExt('pages.server.mods.installed.tooLarge', {})
          : tExt('pages.server.mods.installed.unknown', {})}
      </Text>
    )
  );

  const handleInstallDependency = (target: MissingDependencyTarget) => {
    setDepInstallTarget({
      source: target.source,
      id: target.projectId,
      slug: target.slug ?? target.projectId,
      title: target.name,
      iconUrl: target.iconUrl,
    });
    setDepInstallOpen(true);
  };

  return (
    <>
      {modals}
      <ContextMenu items={items}>
        {({ items: menuItems, openMenu }) =>
          layout === 'card' ? (
            <Card
              p='sm'
              style={{ opacity: mod.enabled ? 1 : 0.65 }}
              onContextMenu={(event) => {
                event.preventDefault();
                openMenu(event.clientX, event.clientY);
              }}
            >
              <Stack gap={6}>
                <Group gap='sm' wrap='nowrap' align='flex-start'>
                  {showSelect && (
                    <Checkbox
                      checked={selected}
                      onChange={(event) => onSelectChange(event.currentTarget.checked)}
                      aria-label={name}
                      mt={4}
                    />
                  )}
                  <ModIcon url={mod.project?.iconUrl} name={name} size={40} />
                  <div style={{ minWidth: 0, flex: 1 }}>
                    {titleElement}
                    <Text size='xs' c='dimmed' truncate>
                      {mod.fileName} · {bytesToString(mod.size)}
                    </Text>
                  </div>
                  {configButton}
                  {enabledSwitch}
                  <ActionIcon
                    variant='subtle'
                    color='gray'
                    aria-label={tExt('pages.server.mods.installed.actions', {})}
                    onClick={(event) => openMenu(event.clientX, event.clientY)}
                  >
                    <FontAwesomeIcon icon={faEllipsis} />
                  </ActionIcon>
                </Group>
                <Group gap='xs' wrap='wrap'>
                  {versionLabel}
                  {updateControls}
                </Group>
                <IssueBadges
                  mod={mod}
                  packName={packName}
                  canCreate={canCreate}
                  onInstallDependency={handleInstallDependency}
                />
              </Stack>
            </Card>
          ) : (
            <TableRow
              style={{ opacity: mod.enabled ? 1 : 0.65 }}
              onContextMenu={(event) => {
                event.preventDefault();
                openMenu(event.clientX, event.clientY);
              }}
            >
              {showSelect && (
                <TableSelectionCell
                  id={`mod-select-${mod.fileName}`}
                  checked={selected}
                  onChange={(checked) => onSelectChange(checked)}
                />
              )}
              <TableData>
                <Group gap='sm' wrap='nowrap'>
                  <ModIcon url={mod.project?.iconUrl} name={name} size={40} />
                  <Stack gap={2} style={{ minWidth: 0 }}>
                    {titleElement}
                    {subtitle}
                    {/* File and size live here so the switch and menu fit next to the table on laptops. */}
                    <Text size='xs' c='dimmed' truncate maw={320}>
                      {mod.fileName} · {bytesToString(mod.size)}
                    </Text>
                    <IssueBadges
                      mod={mod}
                      packName={packName}
                      canCreate={canCreate}
                      onInstallDependency={handleInstallDependency}
                    />
                  </Stack>
                </Group>
              </TableData>

              <TableData>
                <Stack gap={4}>
                  {versionLabel}
                  {updateControls}
                </Stack>
              </TableData>

              <TableData>
                <Group gap='xs' wrap='nowrap'>
                  {enabledSwitch}
                  {configButton}
                </Group>
              </TableData>

              <ContextMenuToggle items={menuItems} openMenu={openMenu} />
            </TableRow>
          )
        }
      </ContextMenu>
    </>
  );
}
