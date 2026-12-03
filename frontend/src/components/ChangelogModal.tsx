import { faTriangleExclamation } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { ScrollArea } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { httpErrorToHuman } from '@/api/axios.ts';
import Button from '@/elements/buttons/Button.tsx';
import Badge from '@/elements/data-display/Badge.tsx';
import Alert from '@/elements/feedback/Alert.tsx';
import Spinner from '@/elements/feedback/Spinner.tsx';
import Group from '@/elements/layout/Group.tsx';
import Paper from '@/elements/layout/Paper.tsx';
import Stack from '@/elements/layout/Stack.tsx';
import { Modal, ModalFooter } from '@/elements/modals/Modal.tsx';
import FormattedTimestamp from '@/elements/time/FormattedTimestamp.tsx';
import Code from '@/elements/typography/Code.tsx';
import Text from '@/elements/typography/Text.tsx';
import { useTranslations } from '@/providers/TranslationProvider.tsx';
import { useServerStore } from '@/stores/server.ts';
import type { ModVersion } from '../lib/catalog.ts';
import { getFileChangelog } from '../api/curseforge.ts';
import { getVersion } from '../api/modrinth.ts';
import { modInstallerQueryKey } from '../lib/constants.ts';
import { isMajorVersionBump } from '../lib/versions.ts';
import { useExtTranslations } from '../translations.ts';
import ChannelBadge from './ChannelBadge.tsx';
import ModMarkdown from './ModMarkdown.tsx';

interface Props {
  opened: boolean;
  onClose: () => void;
  modName: string;
  currentVersion: string | null;
  targetVersion: ModVersion | null;
}

/**
 * Displays a target update's version metadata, major-version bump warning, and rendered changelog
 * (fetching from Modrinth or CurseForge on open if not already present on `targetVersion`).
 */
export default function ChangelogModal({ opened, onClose, modName, currentVersion, targetVersion }: Props) {
  const { t } = useTranslations();
  const { t: tExt } = useExtTranslations();
  const serverUuid = useServerStore((state) => state.server.uuid);

  const inlineChangelog = targetVersion?.changelog?.trim() ? targetVersion.changelog : null;
  const changelogQuery = useQuery({
    queryKey: modInstallerQueryKey('changelog', targetVersion?.source, targetVersion?.projectId, targetVersion?.id),
    queryFn: async (): Promise<string> => {
      if (!targetVersion) return '';
      if (targetVersion.source === 'modrinth') {
        const version = await getVersion(targetVersion.id);
        return version.changelog ?? '';
      }
      return getFileChangelog(serverUuid, targetVersion.projectId, targetVersion.id);
    },
    enabled: opened && !!targetVersion && !inlineChangelog,
    staleTime: 10 * 60 * 1000,
  });

  const changelogText = inlineChangelog ?? changelogQuery.data ?? '';
  const majorBump = targetVersion ? isMajorVersionBump(currentVersion, targetVersion.versionNumber) : false;

  return (
    <Modal
      opened={opened}
      onClose={onClose}
      size='lg'
      title={tExt('pages.server.mods.changelog.title', { mod: modName })}
    >
      {targetVersion && (
        <Stack gap='md'>
          <Paper withBorder p='sm' radius='md'>
            <Group justify='space-between' wrap='wrap' gap='xs'>
              <Group gap='xs' wrap='wrap'>
                <Code>{targetVersion.versionNumber}</Code>
                <ChannelBadge channel={targetVersion.channel} />
                {majorBump && (
                  <Badge color='orange' variant='light' size='sm'>
                    {tExt('pages.server.mods.changelog.majorBadge', {})}
                  </Badge>
                )}
              </Group>
              <Text size='xs' c='dimmed'>
                <FormattedTimestamp timestamp={targetVersion.published} />
              </Text>
            </Group>
          </Paper>

          {majorBump && (
            <Alert color='orange' icon={<FontAwesomeIcon icon={faTriangleExclamation} />}>
              {tExt('pages.server.mods.changelog.majorWarning', {
                from: currentVersion ?? '',
                to: targetVersion.versionNumber,
              })}
            </Alert>
          )}

          <ScrollArea.Autosize mah='calc(100dvh - 22rem)' type='auto' offsetScrollbars>
            {changelogQuery.isLoading ? (
              <Spinner.Centered />
            ) : changelogQuery.error ? (
              <Alert color='red'>{httpErrorToHuman(changelogQuery.error)}</Alert>
            ) : changelogText.trim() ? (
              <Paper withBorder p='md' radius='md'>
                <ModMarkdown
                  content={changelogText}
                  format={targetVersion.source === 'curseforge' ? 'html' : 'markdown'}
                />
              </Paper>
            ) : (
              <Text size='sm' c='dimmed'>
                {tExt('pages.server.mods.changelog.empty', {})}
              </Text>
            )}
          </ScrollArea.Autosize>

          <ModalFooter>
            <Button variant='default' onClick={onClose}>
              {t('common.button.close', {})}
            </Button>
          </ModalFooter>
        </Stack>
      )}
    </Modal>
  );
}
