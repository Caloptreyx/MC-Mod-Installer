import { faCubes } from '@fortawesome/free-solid-svg-icons';
import { FontAwesomeIcon } from '@fortawesome/react-fontawesome';
import { Avatar } from '@mantine/core';
import { safeLink } from '../lib/files.ts';

/** External mod icon with http(s)-only URL validation and `no-referrer` policy. */
export default function ModIcon({
  url,
  name,
  size = 56,
}: {
  url: string | null | undefined;
  name: string;
  size?: number;
}) {
  const safeUrl = safeLink(url);

  return (
    <Avatar
      src={safeUrl}
      alt={name}
      size={size}
      radius='md'
      color='gray'
      variant='light'
      imageProps={{ referrerPolicy: 'no-referrer', loading: 'lazy' }}
    >
      <FontAwesomeIcon icon={faCubes} size={size >= 64 ? 'xl' : size >= 44 ? 'lg' : 'sm'} />
    </Avatar>
  );
}
