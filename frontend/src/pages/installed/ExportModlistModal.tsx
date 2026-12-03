import { faClipboard, faDownload, faTriangleExclamation } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { useMemo, useState } from 'react';
import Button from '@/elements/buttons/Button.tsx';
import Alert from '@/elements/feedback/Alert.tsx';
import SegmentedControl from '@/elements/layout/SegmentedControl.tsx';
import Stack from '@/elements/layout/Stack.tsx';
import { Modal, ModalFooter } from '@/elements/modals/Modal.tsx';
import Text from '@/elements/typography/Text.tsx';
import { useToast } from '@/providers/ToastProvider.tsx';
import { useTranslations } from '@/providers/TranslationProvider.tsx';
import { useServerStore } from '@/stores/server.ts';
import type { InstalledMod } from '../../hooks/useInstalledMods.ts';
import { useModEnvironment } from '../../hooks/useModEnvironment.ts';
import { buildJsonModlist, buildMarkdownModlist, buildMrpackIndex, buildMrpackZip } from '../../lib/modlist.ts';
import { useExtTranslations } from '../../translations.ts';

type ExportFormat = 'mrpack' | 'json' | 'markdown';

function triggerDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

function safeSlug(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return slug || 'server-modlist';
}

export default function ExportModlistModal({
  opened,
  onClose,
  mods,
}: {
  opened: boolean;
  onClose: () => void;
  mods: InstalledMod[];
}) {
  const { t } = useTranslations();
  const { t: tExt } = useExtTranslations();
  const { addToast } = useToast();
  const server = useServerStore((state) => state.server);
  const { environment, serverLoaders, minecraftVersion } = useModEnvironment();

  const [format, setFormat] = useState<ExportFormat>('mrpack');

  const meta = useMemo(
    () => ({
      name: server.name || 'Server Modpack',
      minecraftVersion,
      loader: serverLoaders[0] ?? environment?.software?.value ?? null,
      loaderVersion: environment?.loaderVersion?.value ?? null,
    }),
    [server.name, minecraftVersion, serverLoaders, environment?.software?.value, environment?.loaderVersion?.value],
  );

  const mrpackPreview = useMemo(() => buildMrpackIndex(mods, meta), [mods, meta]);
  const skippedParts = [
    mrpackPreview.skipped.curseforge > 0 ? `${mrpackPreview.skipped.curseforge} CurseForge` : null,
    mrpackPreview.skipped.unknown > 0 ? `${mrpackPreview.skipped.unknown} unidentified` : null,
    mrpackPreview.skipped.disabled > 0 ? `${mrpackPreview.skipped.disabled} disabled` : null,
    mrpackPreview.skipped.other > 0 ? `${mrpackPreview.skipped.other} other` : null,
  ].filter(Boolean);

  const baseName = safeSlug(server.name || 'modlist');

  const handleDownload = () => {
    if (format === 'mrpack') {
      const { bytes } = buildMrpackZip(mods, meta);
      triggerDownload(
        new Blob([new Uint8Array(bytes)], { type: 'application/x-modrinth-modpack+zip' }),
        `${baseName}.mrpack`,
      );
      onClose();
      return;
    }
    if (format === 'json') {
      const content = buildJsonModlist(mods, meta);
      triggerDownload(new Blob([content], { type: 'application/json' }), `${baseName}-mods.json`);
      onClose();
      return;
    }
    const content = buildMarkdownModlist(mods, meta);
    triggerDownload(new Blob([content], { type: 'text/markdown;charset=utf-8' }), `${baseName}-mods.md`);
    onClose();
  };

  const handleCopy = async () => {
    const content = format === 'json' ? buildJsonModlist(mods, meta) : buildMarkdownModlist(mods, meta);
    await navigator.clipboard.writeText(content);
    addToast(tExt('pages.server.mods.export.copied', {}), 'success');
  };

  return (
    <Modal opened={opened} onClose={onClose} size='md' title={tExt('pages.server.mods.export.title', {})}>
      <Stack gap='md'>
        <SegmentedControl
          fullWidth
          value={format}
          onChange={(value) => setFormat(value as ExportFormat)}
          data={[
            { value: 'mrpack', label: tExt('pages.server.mods.export.formats.mrpack', {}) },
            { value: 'json', label: tExt('pages.server.mods.export.formats.json', {}) },
            { value: 'markdown', label: tExt('pages.server.mods.export.formats.markdown', {}) },
          ]}
        />

        {format === 'mrpack' ? (
          <Stack gap='xs'>
            <Text size='sm'>
              {tExt('pages.server.mods.export.mrpackSummary', { included: mrpackPreview.includedCount })}
            </Text>
            {mrpackPreview.includedCount === 0 && (
              <Alert color='yellow' icon={<FontAwesomeIcon icon={faTriangleExclamation} />}>
                {tExt('pages.server.mods.export.mrpackEmpty', {})}
              </Alert>
            )}
            {skippedParts.length > 0 && (
              <Alert color='yellow' icon={<FontAwesomeIcon icon={faTriangleExclamation} />}>
                {tExt('pages.server.mods.export.mrpackSkipped', { details: skippedParts.join(', ') })}
              </Alert>
            )}
          </Stack>
        ) : (
          <Text size='sm'>{tExt('pages.server.mods.export.allSummary', { count: mods.length })}</Text>
        )}

        <ModalFooter>
          <Button
            leftSection={<FontAwesomeIcon icon={faDownload} />}
            disabled={format === 'mrpack' && mrpackPreview.includedCount === 0}
            onClick={handleDownload}
          >
            {tExt('pages.server.mods.export.download', {})}
          </Button>
          {format !== 'mrpack' && (
            <Button
              variant='default'
              leftSection={<FontAwesomeIcon icon={faClipboard} />}
              onClick={() => {
                void handleCopy();
              }}
            >
              {tExt('pages.server.mods.export.copy', {})}
            </Button>
          )}
          <Button variant='default' onClick={onClose}>
            {t('common.button.cancel', {})}
          </Button>
        </ModalFooter>
      </Stack>
    </Modal>
  );
}
