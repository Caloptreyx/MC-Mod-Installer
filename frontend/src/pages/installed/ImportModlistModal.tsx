import { faCircleInfo, faDownload, faFileImport, faTriangleExclamation } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { FileButton, ScrollArea } from '@mantine/core';
import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { httpErrorToHuman } from '@/api/axios.ts';
import Button from '@/elements/buttons/Button.tsx';
import Badge from '@/elements/data-display/Badge.tsx';
import Alert from '@/elements/feedback/Alert.tsx';
import Spinner from '@/elements/feedback/Spinner.tsx';
import Checkbox from '@/elements/input/Checkbox.tsx';
import Group from '@/elements/layout/Group.tsx';
import Paper from '@/elements/layout/Paper.tsx';
import Stack from '@/elements/layout/Stack.tsx';
import { Modal, ModalFooter } from '@/elements/modals/Modal.tsx';
import Code from '@/elements/typography/Code.tsx';
import Text from '@/elements/typography/Text.tsx';
import { bytesToString } from '@/lib/format/size.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import { useTranslations } from '@/providers/TranslationProvider.tsx';
import { useServerStore } from '@/stores/server.ts';
import type { InstalledMod } from '../../hooks/useInstalledMods.ts';
import { markRestartNeeded } from '../../hooks/useRestartReminder.ts';
import { modInstallerQueryKey } from '../../lib/constants.ts';
import { installVersion, ModActionError } from '../../lib/modActions.ts';
import { mrpackModToVersion, type ParsedMrpack, type ParsedMrpackMod, parseMrpackZip } from '../../lib/modlist.ts';
import { useExtTranslations } from '../../translations.ts';

type ItemOutcome = { state: 'done' } | { state: 'failed'; message: string; rateLimited: boolean };

export default function ImportModlistModal({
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
      title={tExt('pages.server.mods.import.title', {})}
    >
      {opened && (
        <ImportModlistForm
          mods={mods}
          fileNames={fileNames}
          running={running}
          setRunning={setRunning}
          onClose={onClose}
        />
      )}
    </Modal>
  );
}

function ImportModlistForm({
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
  const serverUuid = useServerStore((state) => state.server.uuid);
  const resetRef = useRef<() => void>(null);

  const [parsed, setParsed] = useState<ParsedMrpack | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [parsing, setParsing] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [outcomes, setOutcomes] = useState<Map<string, ItemOutcome>>(() => new Map());
  const [status, setStatus] = useState<string | null>(null);
  const [rateLimitedNotice, setRateLimitedNotice] = useState(false);

  const handleFile = async (file: File | null) => {
    resetRef.current?.();
    if (!file) return;
    setParsing(true);
    setParseError(null);
    setOutcomes(new Map());
    setRateLimitedNotice(false);
    try {
      const bytes = new Uint8Array(await file.arrayBuffer());
      const pack = await parseMrpackZip(bytes, mods);
      setParsed(pack);
      setSelected(new Set(pack.mods.filter((entry) => entry.installable).map((entry) => entry.id)));
    } catch (error) {
      setParsed(null);
      setParseError(error instanceof Error ? error.message : httpErrorToHuman(error));
    } finally {
      setParsing(false);
    }
  };

  const canSelect = (entry: ParsedMrpackMod) =>
    !entry.alreadyInstalled && !!entry.url && !!entry.source && outcomes.get(entry.id)?.state !== 'done';

  const toRun = (parsed?.mods ?? []).filter((entry) => canSelect(entry) && selected.has(entry.id));
  const hasFailures = [...outcomes.values()].some((outcome) => outcome.state === 'failed');

  const run = async () => {
    if (toRun.length === 0) return;
    setRunning(true);
    setRateLimitedNotice(false);
    setOutcomes((previous) => {
      const next = new Map(previous);
      for (const entry of toRun) {
        if (next.get(entry.id)?.state === 'failed') next.delete(entry.id);
      }
      return next;
    });

    const names = new Set(fileNames);
    let done = 0;
    let failedCount = 0;
    let hitRateLimit = false;

    for (const entry of toRun) {
      setStatus(tExt('pages.server.mods.import.progress', { mod: entry.filename, done, total: toRun.length }));
      try {
        await installVersion(serverUuid, mrpackModToVersion(entry), {
          replacing: null,
          existing: names,
          onWait: (seconds) =>
            setStatus(tExt('pages.server.mods.installModal.waiting', { seconds, mod: entry.filename })),
        });
        names.add(entry.filename);
        setOutcomes((previous) => new Map(previous).set(entry.id, { state: 'done' }));
        done++;
      } catch (error) {
        const message = httpErrorToHuman(error);
        const rateLimited = error instanceof ModActionError && error.rateLimited;
        setOutcomes((previous) => new Map(previous).set(entry.id, { state: 'failed', message, rateLimited }));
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
      tExt('pages.server.mods.import.done', { done, total: toRun.length }),
      failedCount > 0 || hitRateLimit ? 'warning' : 'success',
    );
    if (failedCount === 0 && !hitRateLimit) onClose();
  };

  return (
    <Stack gap='md'>
      <Text size='sm'>{tExt('pages.server.mods.import.description', {})}</Text>

      <Group gap='sm'>
        <FileButton
          resetRef={resetRef}
          accept='.mrpack,application/x-modrinth-modpack+zip,application/zip'
          disabled={running || parsing}
          onChange={(file) => {
            void handleFile(file);
          }}
        >
          {(props) => (
            <Button
              {...props}
              variant={parsed ? 'default' : 'filled'}
              leftSection={<FontAwesomeIcon icon={faFileImport} />}
              loading={parsing}
              disabled={running}
            >
              {parsed
                ? tExt('pages.server.mods.import.changeFile', {})
                : tExt('pages.server.mods.import.chooseFile', {})}
            </Button>
          )}
        </FileButton>
      </Group>

      {parseError && (
        <Alert color='red' icon={<FontAwesomeIcon icon={faTriangleExclamation} />}>
          {parseError}
        </Alert>
      )}

      {parsed && (
        <>
          <Paper withBorder p='sm' radius='md'>
            <Stack gap={4}>
              <Group justify='space-between' wrap='wrap' gap='xs'>
                <Text fw={600}>
                  {parsed.name}
                  {parsed.versionId ? ` (${parsed.versionId})` : ''}
                </Text>
                <Text size='xs' c='dimmed'>
                  {tExt('pages.server.mods.import.summary', {
                    total: parsed.mods.length,
                    installable: parsed.mods.filter((m) => m.installable).length,
                  })}
                </Text>
              </Group>
              {Object.keys(parsed.dependencies).length > 0 && (
                <Group gap={6} wrap='wrap'>
                  {Object.entries(parsed.dependencies).map(([dep, ver]) => (
                    <Badge key={dep} variant='default' size='xs'>
                      {dep}: {ver}
                    </Badge>
                  ))}
                </Group>
              )}
            </Stack>
          </Paper>

          {parsed.skippedNonModCount > 0 && (
            <Alert color='blue' variant='light' icon={<FontAwesomeIcon icon={faCircleInfo} />}>
              {tExt('pages.server.mods.import.nonModsSkipped', { count: parsed.skippedNonModCount })}
            </Alert>
          )}

          {parsed.mods.length === 0 ? (
            <Alert color='gray' icon={<FontAwesomeIcon icon={faCircleInfo} />}>
              {tExt('pages.server.mods.import.noMods', {})}
            </Alert>
          ) : (
            <ScrollArea.Autosize mah='calc(100dvh - 24rem)' type='auto' offsetScrollbars>
              <Stack gap='xs'>
                {parsed.mods.map((entry) => {
                  const outcome = outcomes.get(entry.id);
                  const done = outcome?.state === 'done';
                  const selectable = canSelect(entry);
                  return (
                    <Group key={entry.id} justify='space-between' wrap='nowrap' gap='xs'>
                      <Checkbox
                        label={<Code>{entry.filename}</Code>}
                        description={outcome?.state === 'failed' ? outcome.message : undefined}
                        checked={done || (selectable && selected.has(entry.id))}
                        disabled={running || !selectable}
                        onChange={(event) => {
                          const checked = event.currentTarget.checked;
                          setSelected((previous) => {
                            const next = new Set(previous);
                            if (checked) next.add(entry.id);
                            else next.delete(entry.id);
                            return next;
                          });
                        }}
                      />
                      <Group gap={6} wrap='nowrap' style={{ flexShrink: 0 }}>
                        {entry.fileSize > 0 && (
                          <Text size='xs' c='dimmed'>
                            {bytesToString(entry.fileSize)}
                          </Text>
                        )}
                        {entry.alreadyInstalled && (
                          <Badge color='green' variant='light' size='xs'>
                            {tExt('pages.server.mods.import.alreadyInstalled', {})}
                          </Badge>
                        )}
                        {!entry.alreadyInstalled && entry.clientOnly && (
                          <Badge color='gray' variant='light' size='xs'>
                            {tExt('pages.server.mods.import.clientOnly', {})}
                          </Badge>
                        )}
                        {!entry.alreadyInstalled && !entry.url && (
                          <Badge color='red' variant='light' size='xs'>
                            {tExt('pages.server.mods.import.disallowedHost', {})}
                          </Badge>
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
        </>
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
        {parsed && (
          <Button
            leftSection={<FontAwesomeIcon icon={faDownload} />}
            loading={running}
            disabled={toRun.length === 0}
            onClick={() => {
              void run();
            }}
          >
            {hasFailures || rateLimitedNotice
              ? tExt('pages.server.mods.import.retry', { count: toRun.length })
              : tExt('pages.server.mods.import.submit', { count: toRun.length })}
          </Button>
        )}
        <Button variant='default' disabled={running} onClick={onClose}>
          {t('common.button.cancel', {})}
        </Button>
      </ModalFooter>
    </Stack>
  );
}
