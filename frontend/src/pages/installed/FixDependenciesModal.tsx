import { faDownload, faTriangleExclamation } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { ScrollArea } from '@mantine/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { httpErrorToHuman } from '@/api/axios.ts';
import Button from '@/elements/buttons/Button.tsx';
import Badge from '@/elements/data-display/Badge.tsx';
import Alert from '@/elements/feedback/Alert.tsx';
import Spinner from '@/elements/feedback/Spinner.tsx';
import Checkbox from '@/elements/input/Checkbox.tsx';
import Group from '@/elements/layout/Group.tsx';
import Stack from '@/elements/layout/Stack.tsx';
import { Modal, ModalFooter } from '@/elements/modals/Modal.tsx';
import Code from '@/elements/typography/Code.tsx';
import Text from '@/elements/typography/Text.tsx';
import { useToast } from '@/providers/ToastProvider.tsx';
import { useTranslations } from '@/providers/TranslationProvider.tsx';
import { useServerStore } from '@/stores/server.ts';
import type { ModVersion } from '../../lib/catalog.ts';
import type { MissingDependencyTarget } from '../../lib/issues.ts';
import { getProjectFiles } from '../../api/curseforge.ts';
import { getProjectVersions } from '../../api/modrinth.ts';
import { useCurseforgeStatus } from '../../hooks/useCurseforgeStatus.ts';
import { useModEnvironment } from '../../hooks/useModEnvironment.ts';
import { markRestartNeeded } from '../../hooks/useRestartReminder.ts';
import { fromModrinthVersion, sortNewestFirst } from '../../lib/catalog.ts';
import { modInstallerQueryKey } from '../../lib/constants.ts';
import { canDownload, installVersion, ModActionError } from '../../lib/modActions.ts';
import { isProjectBlocked } from '../../lib/policies.ts';
import { preferredVersion } from '../../lib/versions.ts';
import { useExtTranslations } from '../../translations.ts';

type ItemOutcome = { state: 'done' } | { state: 'failed'; message: string; rateLimited: boolean };

interface ResolvedDependency {
  target: MissingDependencyTarget;
  version: ModVersion | null;
  blocked: boolean;
}

const targetKey = (target: MissingDependencyTarget) => `${target.source}:${target.projectId}`;

async function resolveMissingTargets(
  serverUuid: string,
  targets: readonly MissingDependencyTarget[],
  loaders: string[],
  minecraftVersion: string | null,
  blockedProjects: readonly string[],
): Promise<ResolvedDependency[]> {
  const results: ResolvedDependency[] = [];

  for (const target of targets) {
    const blocked = isProjectBlocked(blockedProjects, {
      source: target.source,
      id: target.projectId,
      slug: target.slug,
    });
    if (blocked) {
      results.push({ target, version: null, blocked: true });
      continue;
    }

    let version: ModVersion | null = null;
    try {
      if (target.source === 'modrinth') {
        const versions = sortNewestFirst(
          (
            await getProjectVersions(target.projectId, {
              loaders,
              gameVersions: minecraftVersion ? [minecraftVersion] : undefined,
            })
          ).map(fromModrinthVersion),
        );
        version = preferredVersion(versions, true) ?? null;
      } else {
        const files = await getProjectFiles(serverUuid, target.projectId, {
          loaders,
          gameVersion: minecraftVersion,
        });
        const releases = files.filter((file) => file.channel === 'release');
        version = releases.find(canDownload) ?? releases[0] ?? files.find(canDownload) ?? files[0] ?? null;
      }
    } catch {
      version = null;
    }

    results.push({ target, version, blocked: false });
  }

  return results;
}

export default function FixDependenciesModal({
  opened,
  onClose,
  targets,
  fileNames,
}: {
  opened: boolean;
  onClose: () => void;
  targets: MissingDependencyTarget[];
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
      title={tExt('pages.server.mods.missingDeps.title', {})}
    >
      {opened && (
        <FixDependenciesForm
          targets={targets}
          fileNames={fileNames}
          running={running}
          setRunning={setRunning}
          onClose={onClose}
        />
      )}
    </Modal>
  );
}

function FixDependenciesForm({
  targets,
  fileNames,
  running,
  setRunning,
  onClose,
}: {
  targets: MissingDependencyTarget[];
  fileNames: ReadonlySet<string>;
  running: boolean;
  setRunning: (running: boolean) => void;
  onClose: () => void;
}) {
  const { t } = useTranslations();
  const { t: tExt } = useExtTranslations();
  const { addToast } = useToast();
  const queryClient = useQueryClient();
  const serverUuid = useServerStore((state) => state.server.uuid);
  const { serverLoaders, minecraftVersion } = useModEnvironment();
  const { blockedProjects } = useCurseforgeStatus();

  const resolved = useQuery({
    queryKey: modInstallerQueryKey(
      'fix-missing-deps',
      serverUuid,
      targets.map(targetKey).sort(),
      serverLoaders,
      minecraftVersion,
      blockedProjects,
    ),
    queryFn: () => resolveMissingTargets(serverUuid, targets, serverLoaders, minecraftVersion, blockedProjects),
    staleTime: 2 * 60 * 1000,
  });

  const [overrides, setOverrides] = useState<Map<string, boolean>>(() => new Map());
  const [outcomes, setOutcomes] = useState<Map<string, ItemOutcome>>(() => new Map());
  const [status, setStatus] = useState<string | null>(null);
  const [rateLimitedNotice, setRateLimitedNotice] = useState(false);

  const items = resolved.data ?? [];
  const isInstallable = (item: ResolvedDependency) => !item.blocked && !!item.version && canDownload(item.version);
  const isSelected = (item: ResolvedDependency): boolean => {
    const key = targetKey(item.target);
    if (!isInstallable(item)) return false;
    if (outcomes.get(key)?.state === 'done') return false;
    const override = overrides.get(key);
    return override !== undefined ? override : true;
  };

  const toRun = items.filter(isSelected);
  const hasFailures = [...outcomes.values()].some((outcome) => outcome.state === 'failed');

  const run = async () => {
    if (toRun.length === 0) return;
    setRunning(true);
    setRateLimitedNotice(false);
    setOutcomes((previous) => {
      const next = new Map(previous);
      for (const item of toRun) {
        const key = targetKey(item.target);
        if (next.get(key)?.state === 'failed') next.delete(key);
      }
      return next;
    });

    const names = new Set(fileNames);
    let done = 0;
    let failedCount = 0;
    let hitRateLimit = false;

    for (const item of toRun) {
      const key = targetKey(item.target);
      setStatus(
        tExt('pages.server.mods.missingDeps.progress', {
          mod: item.target.name,
          done,
          total: toRun.length,
        }),
      );
      try {
        await installVersion(serverUuid, item.version!, {
          replacing: null,
          existing: names,
          onWait: (seconds) =>
            setStatus(tExt('pages.server.mods.installModal.waiting', { seconds, mod: item.target.name })),
        });
        if (item.version!.file) names.add(item.version!.file.filename);
        setOutcomes((previous) => new Map(previous).set(key, { state: 'done' }));
        done++;
      } catch (error) {
        const message = httpErrorToHuman(error);
        const rateLimited = error instanceof ModActionError && error.rateLimited;
        setOutcomes((previous) => new Map(previous).set(key, { state: 'failed', message, rateLimited }));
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
    if (done > 0) markRestartNeeded(serverUuid);
    queryClient.invalidateQueries({ queryKey: modInstallerQueryKey('mods', serverUuid) });
    addToast(
      tExt('pages.server.mods.missingDeps.done', { done, total: toRun.length }),
      failedCount > 0 || hitRateLimit ? 'warning' : 'success',
    );
    if (failedCount === 0 && !hitRateLimit) onClose();
  };

  return (
    <Stack gap='sm'>
      <Text size='sm'>{tExt('pages.server.mods.missingDeps.description', {})}</Text>

      {resolved.isLoading ? (
        <Group gap='xs' py='md'>
          <Spinner size={16} />
          <Text size='sm' c='dimmed'>
            {tExt('pages.server.mods.missingDeps.resolving', {})}
          </Text>
        </Group>
      ) : resolved.error ? (
        <Alert color='red'>{httpErrorToHuman(resolved.error)}</Alert>
      ) : (
        <ScrollArea.Autosize mah='calc(100dvh - 20rem)' type='auto' offsetScrollbars>
          <Stack gap='sm'>
            {items.map((item) => {
              const key = targetKey(item.target);
              const installable = isInstallable(item);
              const outcome = outcomes.get(key);
              const done = outcome?.state === 'done';

              return (
                <Group key={key} justify='space-between' wrap='nowrap' gap='xs'>
                  <Checkbox
                    label={item.target.name}
                    description={outcome?.state === 'failed' ? outcome.message : undefined}
                    checked={done || isSelected(item)}
                    disabled={running || !installable || done}
                    onChange={(event) => {
                      const checked = event.currentTarget.checked;
                      setOverrides((previous) => new Map(previous).set(key, checked));
                    }}
                  />
                  <Group gap='xs' wrap='nowrap' style={{ flexShrink: 0 }}>
                    {item.blocked ? (
                      <Badge color='red' variant='light' size='xs'>
                        {tExt('pages.server.mods.missingDeps.blocked', {})}
                      </Badge>
                    ) : !item.version ? (
                      <Text size='xs' c='dimmed'>
                        {tExt('pages.server.mods.installModal.dependencies.noVersion', {})}
                      </Text>
                    ) : !canDownload(item.version) ? (
                      <Badge color='blue' variant='light' size='xs'>
                        {tExt('pages.server.mods.manualDownload', {})}
                      </Badge>
                    ) : (
                      <Code>{item.version.versionNumber}</Code>
                    )}
                    {done && (
                      <Badge color='green' variant='light' size='xs'>
                        {tExt('pages.server.mods.missingDeps.installed', {})}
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
          leftSection={<FontAwesomeIcon icon={faDownload} />}
          loading={running}
          disabled={resolved.isLoading || toRun.length === 0}
          onClick={() => {
            void run();
          }}
        >
          {hasFailures || rateLimitedNotice
            ? tExt('pages.server.mods.missingDeps.retry', { count: toRun.length })
            : tExt('pages.server.mods.missingDeps.submit', { count: toRun.length })}
        </Button>
        <Button variant='default' disabled={running} onClick={onClose}>
          {t('common.button.cancel', {})}
        </Button>
      </ModalFooter>
    </Stack>
  );
}
