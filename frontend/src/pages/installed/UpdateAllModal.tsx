import { faArrowUp, faFileLines, faTriangleExclamation } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { ScrollArea } from '@mantine/core';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { httpErrorToHuman } from '@/api/axios.ts';
import createBackup from '@/api/server/backups/createBackup.ts';
import ActionIcon from '@/elements/buttons/ActionIcon.tsx';
import Button from '@/elements/buttons/Button.tsx';
import Badge from '@/elements/data-display/Badge.tsx';
import Alert from '@/elements/feedback/Alert.tsx';
import Spinner from '@/elements/feedback/Spinner.tsx';
import Checkbox from '@/elements/input/Checkbox.tsx';
import Switch from '@/elements/input/Switch.tsx';
import Group from '@/elements/layout/Group.tsx';
import Stack from '@/elements/layout/Stack.tsx';
import { Modal, ModalFooter } from '@/elements/modals/Modal.tsx';
import Tooltip from '@/elements/overlays/Tooltip.tsx';
import Code from '@/elements/typography/Code.tsx';
import Text from '@/elements/typography/Text.tsx';
import { useServerCan } from '@/plugins/usePermissions.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import { useTranslations } from '@/providers/TranslationProvider.tsx';
import { useServerStore } from '@/stores/server.ts';
import type { InstalledMod } from '../../hooks/useInstalledMods.ts';
import ChangelogModal from '../../components/ChangelogModal.tsx';
import { markRestartNeeded } from '../../hooks/useRestartReminder.ts';
import { modInstallerQueryKey } from '../../lib/constants.ts';
import { canDownload, installVersion, ModActionError, targetName } from '../../lib/modActions.ts';
import { isMajorVersionBump } from '../../lib/versions.ts';
import { useExtTranslations } from '../../translations.ts';
import { modDisplayName } from './InstalledModRow.tsx';

type ItemOutcome = { state: 'done' } | { state: 'failed'; message: string; rateLimited: boolean };

/**
 * Review step before updating several mods: everything is listed, pack mods start unchecked,
 * optional pre-update backup can be triggered, changelogs can be previewed per mod, and the
 * updates run one at a time, waiting out the panel's download limit.
 */
export default function UpdateAllModal({
  opened,
  onClose,
  mods,
  fileNames,
}: {
  opened: boolean;
  onClose: () => void;
  mods: InstalledMod[];
  fileNames: ReadonlySet<string>;
}) {
  const { t: tExt } = useExtTranslations();
  const [running, setRunning] = useState(false);

  return (
    <Modal
      opened={opened}
      onClose={running ? () => {} : onClose}
      closeOnClickOutside={!running}
      closeOnEscape={!running}
      withCloseButton={!running}
      size='lg'
      title={tExt('pages.server.mods.updateAll.title', {})}
    >
      {opened && (
        <UpdateAllForm mods={mods} fileNames={fileNames} running={running} setRunning={setRunning} onClose={onClose} />
      )}
    </Modal>
  );
}

function UpdateAllForm({
  mods,
  fileNames,
  running,
  setRunning,
  onClose,
}: {
  mods: InstalledMod[];
  fileNames: ReadonlySet<string>;
  running: boolean;
  setRunning: (running: boolean) => void;
  onClose: () => void;
}) {
  const { t } = useTranslations();
  const { t: tExt } = useExtTranslations();
  const { addToast } = useToast();
  const queryClient = useQueryClient();
  const server = useServerStore((state) => state.server);
  const serverUuid = server.uuid;
  const canCreateBackup = useServerCan('backups.create') && server.featureLimits.backups !== 0;

  const candidates = mods.filter((mod) => mod.update && !mod.pinned);
  // Track explicit user overrides so late-arriving CurseForge updates are picked up automatically.
  const [overrides, setOverrides] = useState<Map<string, boolean>>(() => new Map());
  const [outcomes, setOutcomes] = useState<Map<string, ItemOutcome>>(() => new Map());
  const [createBackupFirst, setCreateBackupFirst] = useState(false);
  const [backupError, setBackupError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [rateLimitedNotice, setRateLimitedNotice] = useState(false);
  const [changelogTarget, setChangelogTarget] = useState<InstalledMod | null>(null);
  const [changelogOpen, setChangelogOpen] = useState(false);

  const isSelected = (mod: InstalledMod): boolean => {
    if (!mod.update || !canDownload(mod.update)) return false;
    if (outcomes.get(mod.fileName)?.state === 'done') return false;
    const override = overrides.get(mod.fileName);
    return override !== undefined ? override : !mod.fromPack;
  };

  const toRun = candidates.filter(isSelected);
  const hasFailures = [...outcomes.values()].some((outcome) => outcome.state === 'failed');

  const run = async () => {
    if (toRun.length === 0) return;
    setRunning(true);
    setRateLimitedNotice(false);
    setBackupError(null);

    if (createBackupFirst && canCreateBackup) {
      setStatus(tExt('pages.server.mods.updateAll.creatingBackup', {}));
      try {
        await createBackup(serverUuid, { name: 'Before mod updates', ignoredFiles: [] });
      } catch (error) {
        setBackupError(tExt('pages.server.mods.updateAll.backupFailed', { error: httpErrorToHuman(error) }));
        setRunning(false);
        setStatus(null);
        return;
      }
    }

    // Clear previous failures on items being retried so progress stays legible.
    setOutcomes((previous) => {
      const next = new Map(previous);
      for (const mod of toRun) {
        if (next.get(mod.fileName)?.state === 'failed') next.delete(mod.fileName);
      }
      return next;
    });

    const names = new Set(fileNames);
    let done = 0;
    let failedCount = 0;
    let hitRateLimit = false;

    for (const mod of toRun) {
      const name = modDisplayName(mod);
      setStatus(tExt('pages.server.mods.updateAll.progress', { mod: name, done, total: toRun.length }));
      try {
        await installVersion(serverUuid, mod.update!, {
          replacing: mod,
          existing: names,
          onWait: (seconds) => setStatus(tExt('pages.server.mods.installModal.waiting', { seconds, mod: name })),
        });
        names.delete(mod.fileName);
        if (mod.update!.file) names.add(targetName(mod.update!.file, mod));
        setOutcomes((previous) => new Map(previous).set(mod.fileName, { state: 'done' }));
        done++;
      } catch (error) {
        const message = httpErrorToHuman(error);
        const rateLimited = error instanceof ModActionError && error.rateLimited;
        setOutcomes((previous) => new Map(previous).set(mod.fileName, { state: 'failed', message, rateLimited }));
        failedCount++;
        if (rateLimited) {
          hitRateLimit = true;
          setRateLimitedNotice(true);
          break;
        }
      }
    }

    setRunning(false);
    setStatus(null);
    if (done > 0) {
      markRestartNeeded(serverUuid);
    }
    queryClient.invalidateQueries({ queryKey: modInstallerQueryKey('mods', serverUuid) });
    addToast(
      tExt('pages.server.mods.updateAll.done', { done, total: toRun.length }),
      failedCount > 0 || hitRateLimit ? 'warning' : 'success',
    );
    if (failedCount === 0 && !hitRateLimit) onClose();
  };

  return (
    <>
      <ChangelogModal
        opened={changelogOpen}
        onClose={() => setChangelogOpen(false)}
        modName={changelogTarget ? modDisplayName(changelogTarget) : ''}
        currentVersion={changelogTarget?.version?.versionNumber ?? changelogTarget?.fileName ?? null}
        targetVersion={changelogTarget?.update ?? null}
      />

      <Stack gap='sm'>
        <Text size='sm'>{tExt('pages.server.mods.updateAll.description', {})}</Text>

        <ScrollArea.Autosize mah='calc(100dvh - 22rem)' type='auto' offsetScrollbars>
          <Stack gap='sm'>
            {candidates.map((mod) => {
              const downloadable = canDownload(mod.update!);
              const outcome = outcomes.get(mod.fileName);
              const done = outcome?.state === 'done';
              const currentVersion = mod.version?.versionNumber ?? mod.fileName;
              const majorBump = isMajorVersionBump(currentVersion, mod.update!.versionNumber);
              return (
                <Group key={mod.fileName} justify='space-between' wrap='nowrap' gap='xs'>
                  <Checkbox
                    label={modDisplayName(mod)}
                    description={
                      outcome?.state === 'failed'
                        ? outcome.message
                        : mod.fromPack
                          ? tExt('pages.server.mods.updateAll.packMod', {})
                          : undefined
                    }
                    checked={done || isSelected(mod)}
                    disabled={running || !downloadable || done}
                    onChange={(event) => {
                      const checked = event.currentTarget.checked;
                      setOverrides((previous) => new Map(previous).set(mod.fileName, checked));
                    }}
                  />
                  <Group gap='xs' wrap='nowrap' style={{ flexShrink: 0 }}>
                    {majorBump && (
                      <Tooltip
                        label={tExt('pages.server.mods.changelog.majorTooltip', {
                          from: currentVersion,
                          to: mod.update!.versionNumber,
                        })}
                        multiline
                        maw={280}
                      >
                        <Badge color='orange' variant='light' size='xs'>
                          {tExt('pages.server.mods.changelog.majorBadge', {})}
                        </Badge>
                      </Tooltip>
                    )}
                    <Text size='xs' c='dimmed' ta='right'>
                      <Code>{currentVersion}</Code> →{' '}
                      {downloadable ? (
                        <Code>{mod.update!.versionNumber}</Code>
                      ) : (
                        tExt('pages.server.mods.manualDownload', {})
                      )}
                    </Text>
                    <Tooltip label={tExt('pages.server.mods.changelog.button', {})}>
                      <ActionIcon
                        size='xs'
                        variant='subtle'
                        color='gray'
                        aria-label={tExt('pages.server.mods.changelog.button', {})}
                        onClick={() => {
                          setChangelogTarget(mod);
                          setChangelogOpen(true);
                        }}
                      >
                        <FontAwesomeIcon icon={faFileLines} />
                      </ActionIcon>
                    </Tooltip>
                    {done && (
                      <Badge color='green' variant='light' size='xs'>
                        {tExt('pages.server.mods.updateAll.updated', {})}
                      </Badge>
                    )}
                    {outcome?.state === 'failed' && (
                      <Badge color={outcome.rateLimited ? 'yellow' : 'red'} variant='light' size='xs'>
                        {tExt('pages.server.mods.updateAll.failed', {})}
                      </Badge>
                    )}
                  </Group>
                </Group>
              );
            })}
          </Stack>
        </ScrollArea.Autosize>

        {canCreateBackup && (
          <Switch
            label={tExt('pages.server.mods.updateAll.createBackup', {})}
            description={tExt('pages.server.mods.updateAll.createBackupDescription', {})}
            checked={createBackupFirst}
            disabled={running}
            onChange={(event) => setCreateBackupFirst(event.currentTarget.checked)}
          />
        )}

        {backupError && (
          <Alert color='red' icon={<FontAwesomeIcon icon={faTriangleExclamation} />}>
            {backupError}
          </Alert>
        )}

        {status && (
          <Group gap='xs'>
            <Spinner size={14} />
            <Text size='sm' c='dimmed'>
              {status}
            </Text>
          </Group>
        )}

        {rateLimitedNotice && (
          <Alert color='yellow' icon={<FontAwesomeIcon icon={faTriangleExclamation} />}>
            {tExt('pages.server.mods.updateAll.rateLimited', {})}
          </Alert>
        )}

        <ModalFooter>
          <Button
            leftSection={<FontAwesomeIcon icon={faArrowUp} />}
            loading={running}
            disabled={toRun.length === 0}
            onClick={() => {
              void run();
            }}
          >
            {hasFailures || rateLimitedNotice
              ? tExt('pages.server.mods.updateAll.retry', { count: toRun.length })
              : tExt('pages.server.mods.updateAll.submit', { count: toRun.length })}
          </Button>
          <Button variant='default' disabled={running} onClick={onClose}>
            {t('common.button.cancel', {})}
          </Button>
        </ModalFooter>
      </Stack>
    </>
  );
}
