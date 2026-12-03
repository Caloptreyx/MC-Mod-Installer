import { faCheck, faFloppyDisk, faShieldHalved, faTrash } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { Center } from '@mantine/core';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { httpErrorToHuman } from '@/api/axios.ts';
import Button from '@/elements/buttons/Button.tsx';
import Badge from '@/elements/data-display/Badge.tsx';
import TitleCard from '@/elements/data-display/TitleCard.tsx';
import Alert from '@/elements/feedback/Alert.tsx';
import Spinner from '@/elements/feedback/Spinner.tsx';
import PasswordInput from '@/elements/input/PasswordInput.tsx';
import TagsInput from '@/elements/input/TagsInput.tsx';
import Group from '@/elements/layout/Group.tsx';
import Stack from '@/elements/layout/Stack.tsx';
import Anchor from '@/elements/typography/Anchor.tsx';
import Text from '@/elements/typography/Text.tsx';
import { useAdminCan } from '@/plugins/usePermissions.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import { getAdminSettings, saveAdminPolicies, saveCurseforgeKey, verifyCurseforgeKey } from '../../api/admin.ts';
import { modInstallerQueryKey } from '../../lib/constants.ts';
import { useExtTranslations } from '../../translations.ts';

const SETTINGS_KEY = modInstallerQueryKey('admin', 'settings');

/** Extension configuration page: CurseForge API key and blocked/recommended mod policies. */
export default function AdminConfigPage() {
  const { t: tExt } = useExtTranslations();
  const { addToast } = useToast();
  const queryClient = useQueryClient();
  const canRead = useAdminCan('modinstaller.read');
  const canManage = useAdminCan('modinstaller.manage');
  const settings = useQuery({ queryKey: SETTINGS_KEY, queryFn: getAdminSettings, enabled: canRead });

  const [apiKey, setApiKey] = useState('');
  const [blockedProjects, setBlockedProjects] = useState<string[]>([]);
  const [recommendedProjects, setRecommendedProjects] = useState<string[]>([]);
  const [policiesInitialized, setPoliciesInitialized] = useState(false);
  const [busy, setBusy] = useState<'save' | 'remove' | 'verify' | 'policies' | null>(null);

  useEffect(() => {
    if (settings.data && !policiesInitialized) {
      setBlockedProjects(settings.data.blockedProjects);
      setRecommendedProjects(settings.data.recommendedProjects);
      setPoliciesInitialized(true);
    }
  }, [settings.data, policiesInitialized]);

  if (!canRead) {
    return <Alert color='yellow'>{tExt('pages.admin.modinstaller.noPermission', {})}</Alert>;
  }
  if (settings.isPending) {
    return (
      <Center py='lg'>
        <Spinner />
      </Center>
    );
  }
  if (settings.isError) {
    return <Alert color='red'>{httpErrorToHuman(settings.error)}</Alert>;
  }

  const run = async (action: 'save' | 'remove' | 'verify' | 'policies') => {
    setBusy(action);
    try {
      if (action === 'verify') {
        await verifyCurseforgeKey(apiKey.trim() || undefined);
        addToast(tExt('pages.admin.modinstaller.toast.verified', {}), 'success');
      } else if (action === 'policies') {
        const saved = await saveAdminPolicies(blockedProjects, recommendedProjects);
        queryClient.setQueryData(SETTINGS_KEY, saved);
        setBlockedProjects(saved.blockedProjects);
        setRecommendedProjects(saved.recommendedProjects);
        await queryClient.invalidateQueries({ queryKey: modInstallerQueryKey('curseforge-status') });
        addToast(tExt('pages.admin.modinstaller.toast.policiesSaved', {}), 'success');
      } else {
        const saved = await saveCurseforgeKey(action === 'save' ? apiKey.trim() : '');
        queryClient.setQueryData(SETTINGS_KEY, saved);
        await queryClient.invalidateQueries({ queryKey: modInstallerQueryKey('curseforge-status') });
        setApiKey('');
        addToast(
          action === 'save'
            ? tExt('pages.admin.modinstaller.toast.saved', {})
            : tExt('pages.admin.modinstaller.toast.removed', {}),
          'success',
        );
      }
    } catch (error) {
      addToast(httpErrorToHuman(error), 'error');
    } finally {
      setBusy(null);
    }
  };

  const configured = settings.data.curseforgeConfigured;

  return (
    <Stack gap='md'>
      <TitleCard
        title='CurseForge'
        icon={<FontAwesomeIcon icon={faCheck} />}
        rightSection={
          <Badge variant='light' color={configured ? 'green' : 'gray'}>
            {configured
              ? tExt('pages.admin.modinstaller.enabled', {})
              : tExt('pages.admin.modinstaller.notConfigured', {})}
          </Badge>
        }
      >
        <Stack gap='md'>
          <Text size='sm'>
            {tExt('pages.admin.modinstaller.description', {})}{' '}
            <Anchor href='https://console.curseforge.com/' target='_blank' rel='noopener noreferrer'>
              {tExt('pages.admin.modinstaller.console', {})}
            </Anchor>
          </Text>

          <PasswordInput
            label={
              configured ? tExt('pages.admin.modinstaller.replaceKey', {}) : tExt('pages.admin.modinstaller.apiKey', {})
            }
            placeholder={
              configured
                ? tExt('pages.admin.modinstaller.keepPlaceholder', {})
                : tExt('pages.admin.modinstaller.pastePlaceholder', {})
            }
            value={apiKey}
            onChange={(event) => setApiKey(event.currentTarget.value)}
            disabled={!canManage}
          />

          <Group>
            <Button
              leftSection={<FontAwesomeIcon icon={faFloppyDisk} />}
              loading={busy === 'save'}
              disabled={!canManage || !apiKey.trim() || busy !== null}
              onClick={() => {
                void run('save');
              }}
            >
              {tExt('pages.admin.modinstaller.save', {})}
            </Button>
            <Button
              variant='default'
              leftSection={<FontAwesomeIcon icon={faCheck} />}
              loading={busy === 'verify'}
              disabled={!canManage || (!apiKey.trim() && !configured) || busy !== null}
              onClick={() => {
                void run('verify');
              }}
            >
              {apiKey.trim()
                ? tExt('pages.admin.modinstaller.testKey', {})
                : tExt('pages.admin.modinstaller.testStoredKey', {})}
            </Button>
            {configured && (
              <Button
                variant='default'
                color='red'
                leftSection={<FontAwesomeIcon icon={faTrash} />}
                loading={busy === 'remove'}
                disabled={!canManage || busy !== null}
                onClick={() => {
                  void run('remove');
                }}
              >
                {tExt('pages.admin.modinstaller.remove', {})}
              </Button>
            )}
          </Group>
        </Stack>
      </TitleCard>

      <TitleCard
        title={tExt('pages.admin.modinstaller.policies.title', {})}
        icon={<FontAwesomeIcon icon={faShieldHalved} />}
      >
        <Stack gap='md'>
          <Text size='sm'>{tExt('pages.admin.modinstaller.policies.description', {})}</Text>

          <fieldset disabled={!canManage} style={{ border: 0, padding: 0, margin: 0 }}>
            <Stack gap='md'>
              <TagsInput
                label={tExt('pages.admin.modinstaller.policies.blockedLabel', {})}
                description={tExt('pages.admin.modinstaller.policies.blockedDescription', {})}
                placeholder={tExt('pages.admin.modinstaller.policies.blockedPlaceholder', {})}
                value={blockedProjects}
                onChange={(tags) => {
                  if (canManage) setBlockedProjects(tags);
                }}
              />

              <TagsInput
                label={tExt('pages.admin.modinstaller.policies.recommendedLabel', {})}
                description={tExt('pages.admin.modinstaller.policies.recommendedDescription', {})}
                placeholder={tExt('pages.admin.modinstaller.policies.recommendedPlaceholder', {})}
                value={recommendedProjects}
                onChange={(tags) => {
                  if (canManage) setRecommendedProjects(tags);
                }}
              />
            </Stack>
          </fieldset>

          <Group>
            <Button
              leftSection={<FontAwesomeIcon icon={faFloppyDisk} />}
              loading={busy === 'policies'}
              disabled={!canManage || busy !== null}
              onClick={() => {
                void run('policies');
              }}
            >
              {tExt('pages.admin.modinstaller.policies.save', {})}
            </Button>
          </Group>
        </Stack>
      </TitleCard>
    </Stack>
  );
}
