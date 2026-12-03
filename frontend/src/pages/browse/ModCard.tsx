import { faBan, faCheck, faClock, faDownload, faHeart, faRightLeft } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import Button from '@/elements/buttons/Button.tsx';
import Badge from '@/elements/data-display/Badge.tsx';
import Card from '@/elements/data-display/Card.tsx';
import Group from '@/elements/layout/Group.tsx';
import Stack from '@/elements/layout/Stack.tsx';
import Tooltip from '@/elements/overlays/Tooltip.tsx';
import FormattedTimestamp from '@/elements/time/FormattedTimestamp.tsx';
import Text from '@/elements/typography/Text.tsx';
import type { InstalledMod } from '../../hooks/useInstalledMods.ts';
import type { ModSummary } from '../../lib/catalog.ts';
import LoaderBadge from '../../components/LoaderBadge.tsx';
import ModIcon from '../../components/ModIcon.tsx';
import { isModLoader } from '../../lib/constants.ts';
import { formatCount } from '../../lib/versions.ts';
import { useExtTranslations } from '../../translations.ts';

export default function ModCard({
  mod,
  installed,
  blocked = false,
  canInstall,
  canSwitch,
  onOpen,
  onInstall,
}: {
  mod: ModSummary;
  installed: InstalledMod | null;
  blocked?: boolean;
  canInstall: boolean;
  canSwitch: boolean;
  onOpen: () => void;
  onInstall: () => void;
}) {
  const { t: tExt } = useExtTranslations();

  const loaders = [...new Set(mod.loaders.filter(isModLoader))];
  const categories = mod.categories.filter((category) => !isModLoader(category)).slice(0, 3);
  const showAction = !blocked && (installed ? canSwitch : canInstall);

  return (
    <Card hoverable p='md' h='100%' onClick={onOpen}>
      <Stack gap='sm' h='100%' justify='space-between'>
        <Stack gap='sm'>
          <Group wrap='nowrap' align='flex-start' gap='md'>
            <ModIcon url={mod.iconUrl} name={mod.title} size={56} />

            <Stack gap={2} style={{ flex: 1, minWidth: 0 }}>
              <Group gap={6} wrap='nowrap'>
                <Text fw={600} size='lg' truncate>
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
              {mod.author && (
                <Text size='xs' c='dimmed' truncate>
                  {tExt('pages.server.mods.browse.by', { author: mod.author })}
                </Text>
              )}
              <Text size='sm' c='dimmed' lineClamp={2} mt={4}>
                {mod.description}
              </Text>
            </Stack>
          </Group>

          <Group gap={6}>
            {loaders.map((loader) => (
              <LoaderBadge key={loader} loader={loader} />
            ))}
            {categories.map((category) => (
              <Badge key={category} color='gray' variant='outline' size='sm' tt='capitalize'>
                {category}
              </Badge>
            ))}
            {mod.clientOnly && (
              <Badge variant='light' color='gray' size='sm'>
                {tExt('pages.server.mods.issues.clientOnlyShort', {})}
              </Badge>
            )}
            {blocked && (
              <Badge variant='light' color='red' size='sm' leftSection={<FontAwesomeIcon icon={faBan} />}>
                {tExt('pages.server.mods.policy.blockedBadge', {})}
              </Badge>
            )}
          </Group>
        </Stack>

        <Group justify='space-between' wrap='nowrap' gap='xs'>
          <Group gap='md' c='dimmed' wrap='nowrap'>
            <Tooltip label={tExt('pages.server.mods.browse.downloads', { count: mod.downloads.toLocaleString() })}>
              <Text size='xs' c='dimmed'>
                <FontAwesomeIcon icon={faDownload} /> {formatCount(mod.downloads)}
              </Text>
            </Tooltip>
            <Tooltip
              label={
                mod.source === 'curseforge'
                  ? tExt('pages.server.mods.browse.likes', { count: mod.follows.toLocaleString() })
                  : tExt('pages.server.mods.browse.followers', { count: mod.follows.toLocaleString() })
              }
            >
              <Text size='xs' c='dimmed'>
                <FontAwesomeIcon icon={faHeart} /> {formatCount(mod.follows)}
              </Text>
            </Tooltip>
            {mod.updated && (
              <Text size='xs' c='dimmed' component='span' visibleFrom='sm'>
                <FontAwesomeIcon icon={faClock} /> <FormattedTimestamp timestamp={mod.updated} />
              </Text>
            )}
          </Group>

          {showAction && (
            <Button
              size='xs'
              variant='light'
              leftSection={<FontAwesomeIcon icon={installed ? faRightLeft : faDownload} />}
              onClick={(event) => {
                event.stopPropagation();
                onInstall();
              }}
            >
              {installed
                ? tExt('pages.server.mods.button.switchVersion', {})
                : tExt('pages.server.mods.button.install', {})}
            </Button>
          )}
        </Group>
      </Stack>
    </Card>
  );
}
