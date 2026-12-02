import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ModSummary, ModVersion } from '../frontend/src/lib/catalog.ts';
import { parseBrowseParams } from '../frontend/src/lib/browseParams.ts';
import { isAllowedDownload, isSafeJarName, safeLink, toggledModFileName } from '../frontend/src/lib/files.ts';
import { type IdentifiedMod, nameKey, sameModName, withIssues } from '../frontend/src/lib/issues.ts';
import { isValidLoaderVersion, isValidMinecraftVersion, platformMismatch } from '../frontend/src/lib/versions.ts';

const summary = (source: 'modrinth' | 'curseforge', id: string, title: string, slug = title.toLowerCase()) =>
  ({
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
    loaders: [],
    updated: null,
    url: '',
    clientOnly: false,
  }) satisfies ModSummary;

const version = (source: 'modrinth' | 'curseforge', projectId: string, extra: Partial<ModVersion> = {}): ModVersion => ({
  source,
  id: `${projectId}-v`,
  projectId,
  name: '1.0',
  versionNumber: '1.0',
  channel: 'release',
  loaders: ['fabric'],
  gameVersions: ['1.21.1'],
  published: '2026-01-01T00:00:00Z',
  downloads: 0,
  file: null,
  downloadable: true,
  clientOnly: false,
  dependencies: [],
  ...extra,
});

const mod = (fileName: string, extra: Partial<IdentifiedMod> = {}): IdentifiedMod => ({
  fileName,
  enabled: true,
  size: 1,
  modified: new Date(0),
  sha1: null,
  fingerprint: null,
  tooLarge: false,
  source: null,
  project: null,
  version: null,
  update: null,
  ...extra,
});

const context = {
  serverLoaders: ['fabric'],
  minecraftVersion: '1.21.1',
  dependencies: new Map<string, ModSummary>(),
  pack: null,
};

test('file names and download hosts', () => {
  assert.ok(isSafeJarName('sodium-fabric-0.6.13+mc1.21.1.jar'));
  for (const bad of ['../server.jar', 'a/b.jar', '.hidden.jar', 'x-sources.jar', 'readme.txt', 'a\u0000.jar']) {
    assert.ok(!isSafeJarName(bad), bad);
  }
  assert.ok(isAllowedDownload('modrinth', 'https://cdn.modrinth.com/data/AANobbMI/versions/x/sodium.jar'));
  assert.ok(!isAllowedDownload('modrinth', 'http://cdn.modrinth.com/data/x.jar'));
  assert.ok(!isAllowedDownload('modrinth', 'https://cdn.modrinth.com.evil.example/x.jar'));
  assert.ok(!isAllowedDownload('modrinth', 'https://cdn.modrinth.com:8443/data/x.jar'));
  assert.ok(!isAllowedDownload('modrinth', 'https://user@cdn.modrinth.com/data/x.jar'));
  assert.ok(!isAllowedDownload('modrinth', 'https://user:pass@cdn.modrinth.com/data/x.jar'));
  assert.ok(isAllowedDownload('curseforge', 'https://mediafilez.forgecdn.net/files/1/2/a.jar'));
  assert.ok(!isAllowedDownload('curseforge', 'https://edge.forgecdn.net:444/files/1/2/a.jar'));
  assert.ok(!isAllowedDownload('curseforge', 'https://token@edge.forgecdn.net/files/1/2/a.jar'));
  assert.equal(safeLink('javascript:alert(1)'), null);
  assert.equal(safeLink('https://example.com/a'), 'https://example.com/a');
});

test('platform mismatch ignores unknown server values', () => {
  assert.deepEqual(platformMismatch({ loaders: ['forge'], gameVersions: ['1.20.1'] }, ['fabric'], '1.21.1'), {
    loader: true,
    gameVersion: true,
  });
  // Quilt servers load Fabric mods.
  assert.deepEqual(platformMismatch({ loaders: ['fabric'], gameVersions: ['1.21.1'] }, ['quilt', 'fabric'], '1.21.1'), {
    loader: false,
    gameVersion: false,
  });
  assert.deepEqual(platformMismatch({ loaders: ['forge'], gameVersions: ['1.20.1'] }, [], null), {
    loader: false,
    gameVersion: false,
  });
});

test('duplicates, wrong loader, client-only and dependencies are flagged', () => {
  const lithium = summary('modrinth', 'lith', 'Lithium');
  const kotlin = summary('modrinth', 'kotlin', 'Fabric Language Kotlin', 'fabric-language-kotlin');
  const result = withIssues(
    [
      mod('lithium-0.15.1.jar', { source: 'modrinth', project: lithium, version: version('modrinth', 'lith') }),
      mod('lithium-0.15.4.jar', { source: 'modrinth', project: lithium, version: version('modrinth', 'lith') }),
      mod('ledger.jar', {
        source: 'modrinth',
        project: summary('modrinth', 'ledger', 'Ledger'),
        version: version('modrinth', 'ledger', {
          dependencies: [{ projectId: 'kotlin', versionId: null, relation: 'required' }],
        }),
      }),
      mod('sodium.jar', {
        source: 'modrinth',
        project: { ...summary('modrinth', 'sodium', 'Sodium'), clientOnly: true },
        version: version('modrinth', 'sodium'),
      }),
      mod('forgemod.jar', {
        source: 'curseforge',
        project: summary('curseforge', '1', 'Forge Mod'),
        version: version('curseforge', '1', { loaders: ['forge'], gameVersions: ['1.20.1'] }),
      }),
    ],
    { ...context, dependencies: new Map([['modrinth:kotlin', kotlin]]) },
  );

  const kinds = (name: string) => result.find((entry) => entry.fileName === name)!.issues.map((issue) => issue.kind);
  assert.deepEqual(kinds('lithium-0.15.1.jar'), ['duplicate']);
  assert.deepEqual(kinds('ledger.jar'), ['missingDependency']);
  assert.deepEqual(kinds('sodium.jar'), ['clientOnly']);
  assert.deepEqual(kinds('forgemod.jar'), ['loader', 'gameVersion']);
});

test('a dependency installed from the other source counts as installed', () => {
  const result = withIssues(
    [
      mod('ledger.jar', {
        source: 'modrinth',
        project: summary('modrinth', 'ledger', 'Ledger'),
        version: version('modrinth', 'ledger', {
          dependencies: [{ projectId: 'kotlin', versionId: null, relation: 'required' }],
        }),
      }),
      mod('flk.jar', {
        source: 'curseforge',
        project: summary('curseforge', '308769', 'Fabric Language Kotlin', 'fabric-language-kotlin'),
        version: version('curseforge', '308769'),
      }),
    ],
    {
      ...context,
      dependencies: new Map([
        ['modrinth:kotlin', summary('modrinth', 'kotlin', 'Fabric Language Kotlin', 'fabric-language-kotlin')],
      ]),
    },
  );
  assert.deepEqual(result[0].issues, []);
});

test('pack files match by SHA-1 first, then by path', () => {
  const pack = {
    name: 'Pack',
    versionName: '1.0',
    source: 'modrinth',
    projectId: null,
    installedAt: null,
    files: [
      { path: 'mods/a.jar', sha1: 'aaaa', source: 'modrinth', projectId: null, fileId: null },
      { path: 'mods/b.jar', sha1: 'bbbb', source: 'override', projectId: null, fileId: null },
    ],
  };
  const result = withIssues(
    [
      mod('renamed.jar.disabled', { sha1: 'AAAA', enabled: false }),
      mod('b.jar.disabled', { enabled: false }),
      mod('c.jar', { sha1: 'cccc' }),
    ],
    { ...context, pack },
  );
  assert.deepEqual(
    result.map((entry) => entry.fromPack),
    [true, true, false],
  );
});

test('non-ASCII mod titles never collide on empty nameKey', () => {
  assert.equal(nameKey('日本語モッド'), '');
  assert.equal(sameModName({ slug: '中文', title: '中文モッド' }, { slug: '한국어', title: '한국어모드' }), false);
  assert.equal(
    sameModName({ slug: 'fabric-api', title: 'Fabric API' }, { slug: 'fabric_api', title: 'Other' }),
    true,
  );

  // Two distinct non-ASCII mods must NOT satisfy each other's required dependency.
  const dep = summary('modrinth', 'dep-id', '日本語ライブラリ', '日本語');
  const installedOther = summary('curseforge', '999', '中文模组', '中文');
  const result = withIssues(
    [
      mod('main.jar', {
        source: 'modrinth',
        project: summary('modrinth', 'main-id', 'Main Mod'),
        version: version('modrinth', 'main-id', {
          dependencies: [{ projectId: 'dep-id', versionId: null, relation: 'required' }],
        }),
      }),
      mod('other.jar', {
        source: 'curseforge',
        project: installedOther,
        version: version('curseforge', '999'),
      }),
    ],
    { ...context, dependencies: new Map([['modrinth:dep-id', dep]]) },
  );
  assert.deepEqual(
    result[0].issues.map((issue) => issue.kind),
    ['missingDependency'],
  );
});

test('toggledModFileName safely toggles .disabled without mangling names', () => {
  assert.equal(toggledModFileName('sodium.jar', false), 'sodium.jar.disabled');
  assert.equal(toggledModFileName('sodium.jar.disabled', true), 'sodium.jar');
  assert.equal(toggledModFileName('sodium.jar.DISABLED', true), 'sodium.jar');
  // Enabling an already-enabled jar or disabling an already-disabled jar is a safe no-op.
  assert.equal(toggledModFileName('sodium.jar', true), null);
  assert.equal(toggledModFileName('sodium.jar.disabled', false), null);
  assert.equal(toggledModFileName('sodium.jar.bak', true), null);
  assert.equal(toggledModFileName('.disabled', true), null);
});

test('parseBrowseParams validates URL parameters and applies smart defaults', () => {
  const base = { curseforgeEnabled: true, serverLoaders: ['quilt', 'fabric'], minecraftVersion: '1.21.1' };

  // Clean defaults: match server ON, downloads sort when query is empty.
  const defaults = parseBrowseParams(new URLSearchParams(), base);
  assert.equal(defaults.source, 'modrinth');
  assert.equal(defaults.matchServer, true);
  assert.deepEqual(defaults.loaders, ['quilt', 'fabric']);
  assert.equal(defaults.gameVersion, '1.21.1');
  assert.equal(defaults.sort, 'downloads');
  assert.equal(defaults.serverSideOnly, true);
  assert.equal(defaults.page, 1);

  // Query entered without explicit sort defaults to relevance.
  const withQuery = parseBrowseParams(new URLSearchParams('q=sodium'), base);
  assert.equal(withQuery.sort, 'relevance');

  // Explicit sort overrides default; invalid sort falls back to smart default.
  assert.equal(parseBrowseParams(new URLSearchParams('q=sodium&sort=newest'), base).sort, 'newest');
  assert.equal(parseBrowseParams(new URLSearchParams('sort=bogus'), base).sort, 'downloads');
  assert.equal(parseBrowseParams(new URLSearchParams('q=sodium&sort=bogus'), base).sort, 'relevance');

  // Turning match off allows manual loader & version; invalid loader is ignored.
  const manual = parseBrowseParams(new URLSearchParams('match=0&loader=neoforge&version=1.20.4'), base);
  assert.equal(manual.matchServer, false);
  assert.deepEqual(manual.loaders, ['neoforge']);
  assert.equal(manual.gameVersion, '1.20.4');

  const badLoader = parseBrowseParams(new URLSearchParams('match=0&loader=invalid&source=bogus&page=-5'), base);
  assert.deepEqual(badLoader.loaders, []);
  assert.equal(badLoader.source, 'modrinth');
  assert.equal(badLoader.page, 1);

  // CurseForge falls back to Modrinth when unconfigured.
  const cfDisabled = parseBrowseParams(new URLSearchParams('source=curseforge'), {
    ...base,
    curseforgeEnabled: false,
  });
  assert.equal(cfDisabled.source, 'modrinth');
  const cfEnabled = parseBrowseParams(new URLSearchParams('source=curseforge&page=999999'), base);
  assert.equal(cfEnabled.source, 'curseforge');
  assert.equal(cfEnabled.page, 10_000);
});

test('override version validators match backend rules', () => {
  assert.ok(isValidMinecraftVersion('1.21.1'));
  assert.ok(isValidMinecraftVersion('24w14a'));
  assert.ok(isValidMinecraftVersion('26.1.2'));
  assert.ok(!isValidMinecraftVersion('latest'));
  assert.ok(!isValidMinecraftVersion('1.20.1-forge'));

  assert.ok(isValidLoaderVersion('0.16.5'));
  assert.ok(isValidLoaderVersion('21.1.77-beta'));
  assert.ok(!isValidLoaderVersion('latest'));
  assert.ok(!isValidLoaderVersion('1.0 bad'));
});
