import { faCircleInfo, faRotateRight } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { useState } from 'react';
import { httpErrorToHuman } from '@/api/axios.ts';
import sendPowerAction from '@/api/server/sendPowerAction.ts';
import Button from '@/elements/buttons/Button.tsx';
import Alert from '@/elements/feedback/Alert.tsx';
import Group from '@/elements/layout/Group.tsx';
import Text from '@/elements/typography/Text.tsx';
import { useServerCan } from '@/plugins/usePermissions.ts';
import { useToast } from '@/providers/ToastProvider.tsx';
import { useServerStore } from '@/stores/server.ts';
import { useRestartReminder } from '../hooks/useRestartReminder.ts';
import { useExtTranslations } from '../translations.ts';

/**
 * Session-scoped reminder shown after mod changes, with a direct one-click Restart server
 * button for users with `control.restart`.
 */
export default function RestartBanner() {
  const { t: tExt } = useExtTranslations();
  const { addToast } = useToast();
  const serverUuid = useServerStore((state) => state.server.uuid);
  const canRestart = useServerCan('control.restart');
  const { needsRestart, dismiss } = useRestartReminder();
  const [restarting, setRestarting] = useState(false);

  if (!needsRestart) return null;

  const handleRestart = async () => {
    setRestarting(true);
    try {
      await sendPowerAction(serverUuid, 'restart');
      dismiss();
      addToast(tExt('pages.server.mods.toast.restarting', {}), 'success');
    } catch (error) {
      addToast(httpErrorToHuman(error), 'error');
    } finally {
      setRestarting(false);
    }
  };

  return (
    <Alert
      color='blue'
      variant='light'
      icon={<FontAwesomeIcon icon={faCircleInfo} />}
      withCloseButton={!restarting}
      onClose={dismiss}
    >
      <Group justify='space-between' align='center' wrap='wrap' gap='sm'>
        <Text size='sm'>{tExt('pages.server.mods.installed.restartHint', {})}</Text>
        {canRestart && (
          <Button
            size='xs'
            variant='light'
            color='blue'
            leftSection={<FontAwesomeIcon icon={faRotateRight} />}
            loading={restarting}
            onClick={() => {
              void handleRestart();
            }}
          >
            {tExt('pages.server.mods.button.restartServer', {})}
          </Button>
        )}
      </Group>
    </Alert>
  );
}
