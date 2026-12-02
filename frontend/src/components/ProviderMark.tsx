import { Group } from '@mantine/core';
import type { ModSource } from '../lib/constants.ts';

const SOURCE_META: Record<ModSource, { label: string; color: string }> = {
  modrinth: { label: 'Modrinth', color: '#1bd96a' },
  curseforge: { label: 'CurseForge', color: '#f16436' },
};

/** Compact brand glyph for Modrinth or CurseForge. */
export function ProviderIcon({ source, size = 14 }: { source: ModSource; size?: number }) {
  if (source === 'modrinth') {
    return (
      <svg
        width={size}
        height={size}
        viewBox='0 0 24 24'
        fill='none'
        aria-hidden='true'
        style={{ display: 'block', flexShrink: 0 }}
      >
        <path
          d='M12 2a10 10 0 1 0 10 10A10 10 0 0 0 12 2Zm5.6 11.4a5.8 5.8 0 0 1-8.7 3.7l.9-1.7a3.9 3.9 0 0 0 5.9-2.5l-2.4-.6-.9 1.6-1.8-.5 1.3-2.4-2.1-.6a3.9 3.9 0 0 0-3.3 4.8l-1.9.5a5.8 5.8 0 0 1 7.6-6.9l1.3.4-.5 1.8 2.4.6.5-1.8a5.8 5.8 0 0 1 1.7 3.8Z'
          fill={SOURCE_META.modrinth.color}
        />
      </svg>
    );
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox='0 0 24 24'
      fill='none'
      aria-hidden='true'
      style={{ display: 'block', flexShrink: 0 }}
    >
      <path
        d='M18.3 8.1s3.7-.6 3.7-2.4h-7.2V4H2l1.8 2.3v2.3s3.8-.2 5.4 1.3c1.6 1.6-.8 3.6-2.9 4.5l-.9 2.6h10.8l-.9-2.6c-1.5-.6-2.3-1.7-2.1-2.8.3-1.4 2.1-2.5 5.1-3.5ZM16.9 18.2H6.5L5.7 20h12l-.8-1.8Z'
        fill={SOURCE_META.curseforge.color}
      />
    </svg>
  );
}

/** Platform name with its brand mark. */
export default function ProviderMark({ source, iconSize = 14 }: { source: ModSource; iconSize?: number }) {
  return (
    <Group gap={6} wrap='nowrap' component='span' style={{ display: 'inline-flex', alignItems: 'center' }}>
      <ProviderIcon source={source} size={iconSize} />
      <span>{SOURCE_META[source].label}</span>
    </Group>
  );
}
