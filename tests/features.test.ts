import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateRawSync } from 'node:zlib';
import type { ModSummary, ModVersion } from '../frontend/src/lib/catalog.ts';
import type { InstalledMod } from '../frontend/src/lib/issues.ts';
import { matchModConfig } from '../frontend/src/lib/configMatch.ts';
import { collectMissingDependencies, type IdentifiedMod, withIssues } from '../frontend/src/lib/issues.ts';
import {
  buildJsonModlist,
  buildMarkdownModlist,
  buildMrpackZip,
  parseMrpackZip,
} from '../frontend/src/lib/modlist.ts';
import { isModPinned, mergeConfigFile, togglePinnedMod } from '../frontend/src/lib/pinned.ts';
import { isProjectBlocked, parseRecommendedRef } from '../frontend/src/lib/policies.ts';
import { extractMajorVersion, isMajorVersionBump } from '../frontend/src/lib/versions.ts';
import { buildZip, crc32, readZip, readZipEntry } from '../frontend/src/lib/zip.ts';

const summary = (source: 'modrinth' | 'curseforge', id: string, title: string, slug = title.toLowerCase()): ModSummary => ({
  source,
  id,
  slug,
  title,
  description: '',
  author: '',
  iconUrl: null,
  downloads: 0,
  follows: 0,
  categories: [],
  loaders: ['fabric'],
  updated: null,
  url: source === 'modrinth' ? `https://modrinth.com/mod/${slug}` : `https://www.curseforge.com/minecraft/mc-mods/${slug}`,
  clientOnly: false,
});

const version = (source: 'modrinth' | 'curseforge', projectId: string, extra: Partial<ModVersion> = {}): ModVersion => ({
  source,
  id: `${projectId}-v1`,
  projectId,
  name: '1.0.0',
  versionNumber: '1.0.0',
  channel: 'release',
  loaders: ['fabric'],
  gameVersions: ['1.21.1'],
  published: '2026-01-01T00:00:00Z',
  downloads: 0,
  file: {
    url:
      source === 'modrinth'
        ? `https://cdn.modrinth.com/data/${projectId}/versions/v1/${projectId}.jar`
        : `https://edge.forgecdn.net/files/1/2/${projectId}.jar`,
    filename: `${projectId}.jar`,
    size: 12345,
    sha1: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
    sha512: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
    fingerprint: source === 'curseforge' ? 123456 : null,
  },
  downloadable: true,
  clientOnly: false,
  dependencies: [],
  ...extra,
});

const mod = (fileName: string, extra: Partial<IdentifiedMod> = {}): IdentifiedMod => ({
  fileName,
  enabled: true,
  size: 12345,
  modified: new Date(0),
  sha1: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  fingerprint: null,
  tooLarge: false,
  source: null,
  project: null,
  version: null,
  update: null,
  ...extra,
});

function buildDeflatedZip(name: string, raw: Uint8Array): Uint8Array {
  const compressed = new Uint8Array(deflateRawSync(raw));
  const nameBytes = new TextEncoder().encode(name);
  const sum = crc32(raw);

  const localLen = 30 + nameBytes.length + compressed.length;
  const centralLen = 46 + nameBytes.length;
  const out = new Uint8Array(localLen + centralLen + 22);
  const view = new DataView(out.buffer);

  view.setUint32(0, 0x04034b50, true);
  view.setUint16(4, 20, true);
  view.setUint16(6, 0x0800, true);
  view.setUint16(8, 8, true); // deflate
  view.setUint32(14, sum, true);
  view.setUint32(18, compressed.length, true);
  view.setUint32(22, raw.length, true);
  view.setUint16(26, nameBytes.length, true);
  out.set(nameBytes, 30);
  out.set(compressed, 30 + nameBytes.length);

  view.setUint32(localLen, 0x02014b50, true);
  view.setUint16(localLen + 4, 20, true);
  view.setUint16(localLen + 6, 20, true);
  view.setUint16(localLen + 8, 0x0800, true);
  view.setUint16(localLen + 10, 8, true);
  view.setUint32(localLen + 16, sum, true);
  view.setUint32(localLen + 20, compressed.length, true);
  view.setUint32(localLen + 24, raw.length, true);
  view.setUint16(localLen + 28, nameBytes.length, true);
  view.setUint32(localLen + 42, 0, true);
  out.set(nameBytes, localLen + 46);

  const eocd = localLen + centralLen;
  view.setUint32(eocd, 0x06054b50, true);
  view.setUint16(eocd + 8, 1, true);
  view.setUint16(eocd + 10, 1, true);
  view.setUint32(eocd + 12, centralLen, true);
  view.setUint32(eocd + 16, localLen, true);
  return out;
}

test('zip builder and reader round-trip stored and deflated archives', async () => {
  const payload = new TextEncoder().encode(JSON.stringify({ formatVersion: 1, game: 'minecraft', files: [] }));
  const archive = buildZip([
    { name: 'modrinth.index.json', data: payload },
    { name: 'overrides/readme.txt', data: new TextEncoder().encode('hello world') },
  ]);

  const entries = await readZip(archive);
  assert.equal(entries.size, 2);
  assert.deepEqual(entries.get('modrinth.index.json'), payload);
  assert.equal(new TextDecoder().decode(entries.get('overrides/readme.txt')), 'hello world');

  const single = await readZipEntry(archive, 'modrinth.index.json');
  assert.deepEqual(single, payload);
  assert.equal(await readZipEntry(archive, 'missing.json'), null);

  // Deflate-compressed archive (as exported by Modrinth/Prism/etc.)
  const deflated = buildDeflatedZip('modrinth.index.json', payload);
  const inflated = await readZipEntry(deflated, 'modrinth.index.json');
  assert.deepEqual(inflated, payload);

  // Corrupt CRC-32 must throw.
  const corrupted = archive.slice();
  corrupted[30 + 'modrinth.index.json'.length] ^= 0xff;
  await assert.rejects(() => readZipEntry(corrupted, 'modrinth.index.json'), /CRC-32/);
});

test('mrpack export and import round-trip skips CurseForge/unknown/disabled and flags client-only/installed', async () => {
  const sodiumMod: InstalledMod = {
    ...mod('sodium-0.6.13.jar', {
      source: 'modrinth',
      project: summary('modrinth', 'AANobbMI', 'Sodium', 'sodium'),
      version: version('modrinth', 'AANobbMI', {
        versionNumber: '0.6.13',
        file: {
          url: 'https://cdn.modrinth.com/data/AANobbMI/versions/1/sodium-0.6.13.jar',
          filename: 'sodium-0.6.13.jar',
          size: 500_000,
          sha1: '1111111111111111111111111111111111111111',
          sha512: '22222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222222',
          fingerprint: null,
        },
      }),
      sha1: '1111111111111111111111111111111111111111',
    }),
    fromPack: false,
    pinned: false,
    issues: [],
  };
  const irisClientMod: InstalledMod = {
    ...mod('iris-1.8.0.jar', {
      source: 'modrinth',
      project: { ...summary('modrinth', 'YL57xq9U', 'Iris', 'iris'), clientOnly: true },
      version: version('modrinth', 'YL57xq9U', {
        versionNumber: '1.8.0',
        file: {
          url: 'https://cdn.modrinth.com/data/YL57xq9U/versions/1/iris-1.8.0.jar',
          filename: 'iris-1.8.0.jar',
          size: 200_000,
          sha1: '3333333333333333333333333333333333333333',
          sha512: null,
          fingerprint: null,
        },
      }),
      sha1: '3333333333333333333333333333333333333333',
    }),
    fromPack: false,
    pinned: false,
    issues: [],
  };
  const cfMod: InstalledMod = {
    ...mod('jei.jar', {
      source: 'curseforge',
      project: summary('curseforge', '238222', 'JEI', 'jei'),
      version: version('curseforge', '238222'),
    }),
    fromPack: false,
    pinned: true,
    issues: [],
  };
  const disabledMod: InstalledMod = {
    ...mod('old.jar.disabled', { enabled: false }),
    fromPack: false,
    pinned: false,
    issues: [],
  };
  const unknownMod: InstalledMod = {
    ...mod('custom.jar'),
    fromPack: false,
    pinned: false,
    issues: [],
  };

  const allMods = [sodiumMod, irisClientMod, cfMod, disabledMod, unknownMod];
  const meta = {
    name: 'SMP Server',
    minecraftVersion: '1.21.1',
    loader: 'fabric',
    loaderVersion: '0.16.5',
  };

  const { bytes, result } = buildMrpackZip(allMods, meta);
  assert.equal(result.includedCount, 2);
  assert.deepEqual(result.skipped, { disabled: 1, curseforge: 1, unknown: 1, other: 0 });
  assert.deepEqual(result.index.dependencies, { minecraft: '1.21.1', 'fabric-loader': '0.16.5' });

  // Re-import against a server that already has sodium installed (by sha1).
  const parsed = await parseMrpackZip(bytes, [{ fileName: 'sodium-renamed.jar', sha1: sodiumMod.sha1 }]);
  assert.equal(parsed.name, 'SMP Server');
  assert.equal(parsed.mods.length, 2);

  const importedSodium = parsed.mods.find((entry) => entry.filename === 'sodium-0.6.13.jar')!;
  assert.equal(importedSodium.alreadyInstalled, true);
  assert.equal(importedSodium.installable, false);

  const importedIris = parsed.mods.find((entry) => entry.filename === 'iris-1.8.0.jar')!;
  assert.equal(importedIris.clientOnly, true);
  assert.equal(importedIris.installable, false);

  // Re-import against a fresh server: sodium is installable, iris is still client-only.
  const freshParsed = await parseMrpackZip(bytes, []);
  assert.equal(freshParsed.mods.find((entry) => entry.filename === 'sodium-0.6.13.jar')!.installable, true);
  assert.equal(freshParsed.mods.find((entry) => entry.filename === 'iris-1.8.0.jar')!.installable, false);

  // JSON and Markdown exports include every mod (Modrinth, CurseForge, disabled, unknown).
  const json = JSON.parse(buildJsonModlist(allMods, meta));
  assert.equal(json.mods.length, 5);
  assert.equal(json.mods.find((m: { fileName: string }) => m.fileName === 'jei.jar').pinned, true);

  const md = buildMarkdownModlist(allMods, meta);
  assert.ok(md.includes('[Sodium](https://modrinth.com/mod/sodium)'));
  assert.ok(md.includes('_(pinned)_'));
  assert.ok(md.includes('custom.jar'));
});

test('pinned mod filtering and .mc-mod-installer.json preservation', () => {
  const lithium = summary('modrinth', 'gvQqBUqZ', 'Lithium', 'lithium');
  const update = version('modrinth', 'gvQqBUqZ', { id: 'v2', versionNumber: '0.15.0' });

  const installed = withIssues(
    [
      mod('lithium-0.14.0.jar', {
        source: 'modrinth',
        project: lithium,
        version: version('modrinth', 'gvQqBUqZ', { versionNumber: '0.14.0' }),
        update,
      }),
      mod('custom-mod.jar', { update }),
    ],
    {
      serverLoaders: ['fabric'],
      minecraftVersion: '1.21.1',
      dependencies: new Map(),
      pack: null,
      pinned: ['modrinth:gvqqbuqz'],
    },
  );

  // Pinned mod has pinned=true and update suppressed; unpinned mod retains its update.
  assert.equal(installed[0].pinned, true);
  assert.equal(installed[0].update, null);
  assert.equal(installed[1].pinned, false);
  assert.equal(installed[1].update?.versionNumber, '0.15.0');

  // Pinning / unpinning helpers handle project keys and filename fallback.
  const nextPinned = togglePinnedMod([], installed[0], true);
  assert.deepEqual(nextPinned, ['modrinth:gvqqbuqz']);
  assert.equal(isModPinned(installed[0], new Set(nextPinned)), true);
  assert.deepEqual(togglePinnedMod(['lithium-0.14.0.jar', 'modrinth:gvqqbuqz'], installed[0], false), []);

  // mergeConfigFile preserves override when updating pinned, and preserves pinned when clearing override.
  const withOverride = mergeConfigFile(
    null,
    { override: { software: 'fabric', minecraftVersion: '1.21.1', loaderVersion: '0.16.5' } },
    new Date('2026-01-01T00:00:00Z'),
  )!;
  const withBoth = mergeConfigFile(withOverride, { pinned: ['modrinth:gvqqbuqz'] })!;
  const parsedBoth = JSON.parse(withBoth);
  assert.equal(parsedBoth.override.software, 'fabric');
  assert.deepEqual(parsedBoth.pinned, ['modrinth:gvqqbuqz']);

  const overrideCleared = mergeConfigFile(withBoth, { override: null })!;
  const parsedCleared = JSON.parse(overrideCleared);
  assert.equal(parsedCleared.override, undefined);
  assert.equal(parsedCleared.setAt, undefined);
  assert.deepEqual(parsedCleared.pinned, ['modrinth:gvqqbuqz']);

  // Removing the last remaining field returns null so caller knows file is empty.
  assert.equal(mergeConfigFile(overrideCleared, { pinned: [] }), null);
});

test('config file and folder matching resolves mod configs accurately', () => {
  const entries = [
    { name: 'sodium-options.json', directory: false },
    { name: 'lithium.properties', directory: false },
    { name: 'create-client.toml', directory: false },
    { name: 'create-server.toml', directory: false },
    { name: 'jei', directory: true },
    { name: 'jei-client.toml', directory: false },
  ];

  const sodium = matchModConfig(
    { fileName: 'sodium-fabric-0.6.13+mc1.21.1.jar', project: { slug: 'sodium', title: 'Sodium' } },
    entries,
  );
  assert.equal(sodium?.entry.name, 'sodium-options.json');
  assert.equal(sodium?.targetDirectory, '/config');

  const lithium = matchModConfig({ fileName: 'lithium-neoforge-mc1.21.1-0.14.0.jar', project: null }, entries);
  assert.equal(lithium?.entry.name, 'lithium.properties');
  assert.equal(lithium?.targetDirectory, '/config');

  // Prefers -server over -client.
  const create = matchModConfig({ fileName: 'create-1.20.1-0.5.1.f.jar', project: { slug: 'create', title: 'Create' } }, entries);
  assert.equal(create?.entry.name, 'create-server.toml');
  assert.equal(create?.targetDirectory, '/config');

  // Prefers directory and jumps directly into `/config/jei`.
  const jei = matchModConfig({ fileName: 'jei-1.21.1-fabric-19.21.0.247.jar', project: { slug: 'jei', title: 'Just Enough Items' } }, entries);
  assert.equal(jei?.entry.name, 'jei');
  assert.equal(jei?.targetDirectory, '/config/jei');

  assert.equal(matchModConfig({ fileName: 'unmatched-mod-1.0.jar', project: null }, entries), null);
});

test('major-version bump detection handles common Minecraft version schemes', () => {
  assert.equal(extractMajorVersion('1.4.2'), 1);
  assert.equal(extractMajorVersion('v2.0.0-beta.1'), 2);
  assert.equal(extractMajorVersion('mc1.21.1-0.6.13'), 0);
  assert.equal(extractMajorVersion('1.21.1-fabric-2.3.0'), 2);
  assert.equal(extractMajorVersion('Sodium 1.0.0 (Fabric 1.21.1)'), 1);

  assert.equal(isMajorVersionBump('1.4.2', '2.0.0'), true);
  assert.equal(isMajorVersionBump('mc1.21.1-0.6.13', 'mc1.21.1-1.0.0'), true);
  assert.equal(isMajorVersionBump('1.21.1-1.4.2', '1.21.1-2.0.0'), true);
  assert.equal(isMajorVersionBump('Sodium 0.6.13 (Fabric 1.21.1)', 'Sodium 1.0.0 (Fabric 1.21.1)'), true);
  assert.equal(isMajorVersionBump('1.20.4-1.4.2', '1.21.1-1.5.0'), false);
  assert.equal(isMajorVersionBump('1.4.2', '1.5.0'), false);
  assert.equal(isMajorVersionBump('2.0.0', '1.9.0'), false);
  assert.equal(isMajorVersionBump(null, '2.0.0'), false);
});

test('missing dependencies carry structured targets and deduplicate cleanly across mods', () => {
  const fabricApi = summary('modrinth', 'P7dR8mSH', 'Fabric API', 'fabric-api');
  const clothConfig = summary('modrinth', '9s6osm5g', 'Cloth Config API', 'cloth-config');

  const installed = withIssues(
    [
      mod('mod-a.jar', {
        source: 'modrinth',
        project: summary('modrinth', 'modA', 'Mod A'),
        version: version('modrinth', 'modA', {
          dependencies: [
            { projectId: 'P7dR8mSH', versionId: null, relation: 'required' },
            { projectId: '9s6osm5g', versionId: null, relation: 'required' },
          ],
        }),
      }),
      mod('mod-b.jar', {
        source: 'modrinth',
        project: summary('modrinth', 'modB', 'Mod B'),
        version: version('modrinth', 'modB', {
          dependencies: [{ projectId: 'P7dR8mSH', versionId: null, relation: 'required' }],
        }),
      }),
    ],
    {
      serverLoaders: ['fabric'],
      minecraftVersion: '1.21.1',
      dependencies: new Map([
        ['modrinth:P7dR8mSH', fabricApi],
        ['modrinth:9s6osm5g', clothConfig],
      ]),
      pack: null,
    },
  );

  const issueA = installed[0].issues.find((issue) => issue.kind === 'missingDependency');
  assert.ok(issueA && issueA.kind === 'missingDependency');
  assert.deepEqual(
    issueA.targets.map((t) => ({ source: t.source, projectId: t.projectId, name: t.name })),
    [
      { source: 'modrinth', projectId: 'P7dR8mSH', name: 'Fabric API' },
      { source: 'modrinth', projectId: '9s6osm5g', name: 'Cloth Config API' },
    ],
  );

  const collected = collectMissingDependencies(installed);
  assert.equal(collected.length, 2);
  assert.deepEqual(
    collected.map((t) => t.projectId),
    ['P7dR8mSH', '9s6osm5g'],
  );
});

test('policy helpers match blocked projects and parse recommended refs', () => {
  const blocked = ['modrinth:worlddownloader', 'curseforge:12345', 'xray-mod'];
  assert.equal(isProjectBlocked(blocked, { source: 'modrinth', id: 'abc', slug: 'WorldDownloader' }), true);
  assert.equal(isProjectBlocked(blocked, { source: 'curseforge', id: '12345', slug: 'other' }), true);
  assert.equal(isProjectBlocked(blocked, { source: 'modrinth', id: 'xyz', slug: 'xray-mod' }), true);
  assert.equal(isProjectBlocked(blocked, { source: 'curseforge', id: 'abc', slug: 'worlddownloader' }), false);

  assert.deepEqual(parseRecommendedRef('modrinth:lithium'), { source: 'modrinth', id: 'lithium' });
  assert.deepEqual(parseRecommendedRef('CurseForge:394468'), { source: 'curseforge', id: '394468' });
  assert.equal(parseRecommendedRef('curseforge:not-a-number'), null);
  assert.equal(parseRecommendedRef('lithium'), null);
});
