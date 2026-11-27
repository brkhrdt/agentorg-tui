import { expect, test } from 'vitest';
import { MAX_AGENT_INFO_PATH_LENGTH } from '../src/agent-info-settings.js';
import type { Agent } from '../src/protocol.js';
import { PassThrough } from 'node:stream';
import blessed from 'blessed';
import stripAnsi from 'strip-ansi';
import { agentInfoCatalog, agentInfoCatalogGroupState, agentInfoCategories, agentInfoCategoryForParts, agentInfoCategoryState, agentInfoNextRuleVisibility, agentInfoPickerRelativeLabels, agentInfoPickerRowScope, agentInfoPickerRowSuffix, agentInfoPickerSections, agentInfoFields, agentInfoPath, agentInfoRuleState, agentInfoSubtreeOwner, agentInfoSectionRunKey, defaultAgentInfoFields, toggleAgentInfoCategoryRule, toggleAgentInfoPathRule, renderAgentInfo, resolveInfoPickerAnchor, restoreListViewportOrigin } from '../src/agent-info.js';
import { agent } from './helpers.js';

test('agent info includes every public field, session identity and nested plugin data', () => {
  const record = agent('worker', 'root', {
    sessionId: 'session-123', sessionNumber: 4, createdAt: 'created-time', updatedAt: 'updated-time',
    error: { code: 'FAILED', message: 'first line\nsecond line' },
    settings: { harness: 'fixture', cwd: '/work', env: { API_URL: 'https://example.test' }, extensions: { podman: { containerId: 'container-123', mounts: [{ source: '/src', target: '/dst' }] } } },
    metadata: { camelCaseKey: 'preserve-key', skills: ['one', 'two'], note: 'a\nb' },
    futureState: { enabled: false, count: 0, emptyString: '', emptyList: [], emptyMap: {}, nothing: null },
  });
  const text = renderAgentInfo(record);
  for (const field of ['Name: worker', 'Parent ID: root', 'Revision: 1', 'Created: created-time', 'Updated: updated-time', 'Session ID: session-123', 'Session number: 4', 'Generation: g1', 'code: FAILED', 'message:\n      first line\n      second line', 'API_URL: https://example.test', 'containerId: container-123', 'source: /src', 'target: /dst', 'camelCaseKey: preserve-key', '• one', '• two', 'note:\n      a\n      b', 'enabled: false', 'count: 0', 'emptyString: ""', 'emptyList: []', 'emptyMap: {}', 'nothing: null']) expect(text).toContain(field);
  expect(text).not.toContain('[object Object]');
  expect(text).not.toContain('camel Case Key');
  expect(text).toContain('ADDITIONAL AGENT STATE\n  futureState:');
  expect(JSON.parse(renderAgentInfo(record, true))).toEqual(record);
});

test('readable agent info handles minimal records, multiline values and terminal commands safely', () => {
  const record = agent('root', null, {
    name: '\x1b[31mred\x1b[0m\x1b]0;remote-title\x07',
    metadata: { 'key\nwith\nlines': 'first\n\nlast', '': '', control: '\x9b31m' },
    error: '\x1b[2Jfailure',
    rawMarkup: { value: '{bold}{red-fg}literal{/red-fg}{/bold}', array: ['[literal]', '{close}'] },
  });
  const text = renderAgentInfo(record);
  expect(text).toContain('Name: red');
  expect(text).toContain('Parent ID: null');
  expect(text).toContain('Error: failure');
  expect(text).toContain('"key\\nwith\\nlines":\n      first\n      \n      last');
  expect(text).toContain('"": ""');
  expect(text).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/);
  expect(text).not.toContain('remote-title');
  expect(text).not.toContain('undefined');
  const raw = renderAgentInfo(record, true);
  expect(raw).not.toMatch(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/);
  expect(JSON.parse(raw)).toEqual(record);
  expect(raw).toContain('{bold}{red-fg}literal{/red-fg}{/bold}');
  expect(raw).toContain('"[literal]"');
});

test('invented plugin namespace is dynamically discoverable, filterable, and retained in raw JSON', () => {
  const record = agent('root', null, { settings: { harness: 'fixture', extensions: { comet_plugin: { nested: { 'odd/key~': 'visible-value', hidden: 'private-value' } } } } });
  const fields = agentInfoFields(record);
  const path = agentInfoPath(['settings', 'extensions', 'comet_plugin', 'nested', 'odd/key~']);
  expect(fields.map(field => field.path)).toContain(path);
  const summary = renderAgentInfo(record, false, [path]);
  expect(summary).toContain('@root');
  expect(summary).toContain('EXTENSION · comet_plugin');
  expect(summary).toContain('visible-value');
  expect(summary).not.toContain('private-value');
  expect(renderAgentInfo(record, false, [path], true)).toContain('private-value');
  expect(renderAgentInfo(record, false, [path], true)).toContain('0 fields hidden');
  expect(JSON.parse(renderAgentInfo(record, true))).toEqual(record);
});

test('default Overview includes Working directory and omits a null parent', () => {
  const record = agent('root', null, { settings: { model: 'm-test', harness: 'h-test', provider: 'p-test', cwd: '/tmp/work' } });
  const paths = agentInfoFields(record).filter(field => ['/settings/model', '/settings/harness', '/settings/provider', '/settings/cwd'].includes(field.path)).map(field => field.path);
  const text = renderAgentInfo(record, false, paths);
  expect(text).toContain('OVERVIEW'); expect(text).toContain('Model:'); expect(text).toContain('Harness:'); expect(text).toContain('Provider:');
  expect(text).toContain('Working directory:');
  expect(text.indexOf('Working directory:')).toBeGreaterThan(text.indexOf('OVERVIEW'));
  expect(text).not.toContain('WORKSPACE');
  expect(text).not.toContain('Parent ID:');
});

test('cwd belongs to Overview, stays default-visible, and participates in Overview All', () => {
  const record = agent('root', null, { settings: { model: 'm-test', harness: 'h-test', provider: 'p-test', cwd: '/work' } });
  const cwd = '/settings/cwd';
  const nodes = agentInfoCatalog([record]);
  const overview = agentInfoPickerSections(nodes).find(section => section.category.id === 'overview')!;
  const cwdNode = overview.nodes.find(node => node.path === cwd)!;
  const defaults = defaultAgentInfoFields(record);
  const defaultPaths = defaults.map(rule => rule.path);
  expect(agentInfoCategoryForParts(['settings', 'cwd'])).toMatchObject({ id: 'overview', label: 'OVERVIEW' });
  expect(overview.nodes).toContainEqual(cwdNode);
  expect(agentInfoPickerRowScope(overview, cwdNode)).toBe('exact');
  expect(defaults).toContainEqual({ path: cwd, scope: 'exact', visible: true });
  expect(agentInfoRuleState(cwd, [], defaultPaths)).toBe(true);

  const exactOff = toggleAgentInfoPathRule(cwd, 'exact', defaults, 'all');
  expect(exactOff).toContainEqual({ path: cwd, scope: 'exact', visible: false });
  expect(agentInfoCategoryState(overview.category, nodes, exactOff, defaultPaths)).toBe('mixed');
  const allOn = toggleAgentInfoCategoryRule('overview', undefined, exactOff, 'mixed');
  expect(allOn).not.toContainEqual({ path: cwd, scope: 'exact', visible: false });
  expect(agentInfoCategoryState(overview.category, nodes, allOn, defaultPaths)).toBe('all');
});

test('legacy workspace category rules remain scoped to cwd and Overview All can reset them', () => {
  const record = agent('root', null, { settings: { model: 'm-test', harness: 'h-test', provider: 'p-test', cwd: '/work' } });
  const nodes = agentInfoCatalog([record]);
  const overview = agentInfoPickerSections(nodes).find(section => section.category.id === 'overview')!;
  const defaults = defaultAgentInfoFields(record).map(rule => rule.path);
  const legacyOff = { path: '', scope: 'category' as const, categoryId: 'workspace', visible: false };
  const legacyOn = { ...legacyOff, visible: true };
  expect(agentInfoRuleState('/settings/cwd', [legacyOff], defaults)).toBe(false);
  const summary = renderAgentInfo(record, false, [legacyOff], false, undefined, defaults);
  expect(summary).toMatch(/OVERVIEW\n  Model:\s+m-test\n  Harness:\s+h-test\n  Provider:\s+p-test/);
  expect(summary).not.toContain('Working directory:');
  expect(summary).not.toContain('WORKSPACE');
  expect(agentInfoRuleState('/settings/cwd', [legacyOn])).toBe(true);
  expect(agentInfoRuleState('/settings/cwd/future', [legacyOn])).toBe(true);
  expect(agentInfoRuleState('/settings/cwd2', [legacyOn])).toBe(false);
  expect(agentInfoRuleState('/settings/cwd~1sub', [legacyOn])).toBe(false);
  expect(agentInfoRuleState('/settings/model', [legacyOff], defaults)).toBe(true);
  expect(agentInfoRuleState('/settings/provider', [legacyOff], defaults)).toBe(true);
  expect(agentInfoCategoryState(overview.category, nodes, [legacyOff], defaults)).toBe('mixed');

  const reset = toggleAgentInfoCategoryRule(overview.category.id, undefined, [legacyOff], 'mixed');
  expect(reset).not.toContainEqual(legacyOff);
  expect(reset).toContainEqual({ path: '', scope: 'category', categoryId: 'overview', visible: true });
  expect(agentInfoRuleState('/settings/cwd', reset, defaults)).toBe(true);
});

test('picker exposes named and empty extension namespaces without global extensions controls', () => {
  const record = agent('root', null, { settings: { extensions: {
    'named-namespace': { namedField: 'named-value' },
    '': { emptyField: 'empty-value' },
  } } });
  const nodes = agentInfoCatalog([record]);
  const sections = agentInfoPickerSections(nodes);
  const ids = agentInfoCategories(nodes).map(category => category.id);
  expect(ids).toContain('extensions'); // Keep legacy category identity in the inventory; omit its global picker projection.
  expect(sections.some(section => section.category.id === 'extensions')).toBe(false);
  expect(sections.flatMap(section => section.nodes).some(node => node.path === '/settings/extensions')).toBe(false);

  const namedCategory = agentInfoCategoryForParts(['settings', 'extensions', 'named-namespace']);
  const named = sections.find(section => section.category.id === namedCategory.id)!;
  expect(named.category.label).toContain('EXTENSION');
  expect(named.equivalentSubtreePath).toBe('/settings/extensions/named-namespace');
  expect(named.nodes.some(node => node.path === '/settings/extensions/named-namespace/namedField')).toBe(true);

  const legacyExtensionsOff = { path: '', scope: 'category' as const, categoryId: 'extensions', visible: false };
  const namedField = '/settings/extensions/named-namespace/namedField';
  expect(agentInfoRuleState('/settings/extensions', [legacyExtensionsOff], ['/settings/extensions'])).toBe(false);
  expect(agentInfoRuleState('/settings/extensions/', [legacyExtensionsOff], ['/settings/extensions/'])).toBe(false);
  expect(agentInfoRuleState(namedField, [legacyExtensionsOff], [namedField])).toBe(true);

  const emptyCategory = agentInfoCategoryForParts(['settings', 'extensions', '']);
  expect(emptyCategory.id).not.toBe('extensions');
  expect(emptyCategory.id).not.toBe(namedCategory.id);
  const empty = sections.find(section => section.category.id === emptyCategory.id)!;
  expect(empty.equivalentSubtreePath).toBe('/settings/extensions/');
  expect(empty.nodes.some(node => node.path === '/settings/extensions//emptyField')).toBe(true);
});

test('legacy Extensions category falls back to the empty namespace and explicit All preserves broad rules', () => {
  const empty = agentInfoCategoryForParts(['settings', 'extensions', '']);
  const named = agentInfoCategoryForParts(['settings', 'extensions', 'named']);
  const emptyField = '/settings/extensions//emptyField';
  const namedField = '/settings/extensions/named/namedField';
  const legacyExtensions = { path: '', scope: 'category' as const, categoryId: 'extensions', visible: false };
  const broadExtensions = { path: '/settings/extensions', scope: 'subtree' as const, visible: false };

  expect(agentInfoRuleState(emptyField, [legacyExtensions], [emptyField], empty.id)).toBe(false);
  expect(agentInfoRuleState(namedField, [legacyExtensions], [namedField], named.id)).toBe(true);
  expect(agentInfoRuleState(emptyField, [legacyExtensions, broadExtensions], [emptyField], empty.id)).toBe(false);

  const emptyAll = toggleAgentInfoCategoryRule(empty.id, empty.scopePath, [legacyExtensions, broadExtensions], 'none');
  expect(emptyAll).toContainEqual(legacyExtensions);
  expect(emptyAll).toContainEqual(broadExtensions);
  expect(agentInfoRuleState(emptyField, emptyAll, [emptyField], empty.id)).toBe(true);
  expect(agentInfoRuleState(namedField, emptyAll, [namedField], named.id)).toBe(false);
});

test('legacy category fallback precedence is path-scoped and independent of rule order', () => {
  const legacyWorkspaceOff = { path: '', scope: 'category' as const, categoryId: 'workspace', visible: false };
  const overviewOn = { path: '', scope: 'category' as const, categoryId: 'overview', visible: true };
  for (const rules of [[overviewOn, legacyWorkspaceOff], [legacyWorkspaceOff, overviewOn]]) {
    expect(agentInfoRuleState('/settings/cwd', rules, [], 'overview')).toBe(false);
    expect(agentInfoRuleState('/settings/model', rules, [], 'overview')).toBe(true);
  }

  const legacyExtensionsOff = { path: '', scope: 'category' as const, categoryId: 'extensions', visible: false };
  const empty = agentInfoCategoryForParts(['settings', 'extensions', '']);
  const emptyOn = { path: '', scope: 'category' as const, categoryId: empty.id, visible: true };
  for (const rules of [[emptyOn, legacyExtensionsOff], [legacyExtensionsOff, emptyOn]]) {
    expect(agentInfoRuleState('/settings/extensions//emptyField', rules, [], empty.id)).toBe(true);
  }
});

test('global catalog unions agents, applies future-safe subtree rules, and treats arrays as one field', () => {
  const one = agent('one', null, { settings: { harness: 'fixture', extensions: { comet: { skills: ['alpha'], nested: { ready: true } } } } });
  const two = agent('two', null, { settings: { harness: 'fixture', extensions: { comet: { skills: ['beta'], newField: 'later' }, other: { value: 3 } } } });
  const catalog = agentInfoCatalog([one, two]);
  expect(catalog.map(node => node.path)).toContain('/settings/extensions/comet/newField');
  expect(catalog.map(node => node.path)).toContain('/settings/extensions/other/value');
  const scalarCatalog = agentInfoCatalog([agent('scalar', null, { future: 'text' })]);
  const objectCatalog = agentInfoCatalog([agent('object', null, { future: { child: 'text' } })]);
  expect(scalarCatalog.find(node => node.path === '/future')?.kind).toBe('field');
  expect(objectCatalog.find(node => node.path === '/future')?.kind).toBe('group');
  const skills = agentInfoFields(one).find(field => field.path.endsWith('/skills'))!;
  expect(skills.path).toBe('/settings/extensions/comet/skills');
  expect(agentInfoFields(one).some(field => field.path.includes('/skills/0'))).toBe(false);
  const rules = [{ path: '/settings/extensions/comet', scope: 'subtree' as const, visible: true }];
  expect(agentInfoRuleState('/settings/extensions/comet/newNamespace/added', rules)).toBe(true);
  expect(agentInfoRuleState('/settings/extensions/comet2/secret', rules)).toBe(false);
  expect(agentInfoRuleState('/settings/extensions/comet/private', [...rules, { path: '/settings/extensions/comet/private', scope: 'subtree', visible: false }])).toBe(false);
  expect(agentInfoRuleState('/settings/extensions/comet/private/public', [...rules, { path: '/settings/extensions/comet/private', scope: 'subtree', visible: false }, { path: '/settings/extensions/comet/private/public', scope: 'exact', visible: true }])).toBe(true);
  expect(agentInfoRuleState('/settings/extensions/comet/private', [{ path: '/settings/extensions/comet/private', scope: 'exact', visible: false }, { path: '/settings/extensions/comet/private', scope: 'subtree', visible: true }])).toBe(false);
  expect(agentInfoRuleState('/metadata/**', ['/metadata/**'])).toBe(true);
  expect(agentInfoRuleState('/metadata/**/secret', ['/metadata/**'])).toBe(false);
  expect(agentInfoRuleState('/settings/extensions/comet/legacy', ['/settings/extensions/comet/legacy', '/settings/extensions/comet/legacy'])).toBe(true);
  // Old indexed array rules stay literal exact paths; migration never widens them to the whole list.
  expect(renderAgentInfo(one, false, ['/settings/extensions/comet/skills/0'])).not.toContain('• alpha');
  expect(renderAgentInfo(one, false, rules)).toContain('• alpha');
  expect(renderAgentInfo(two, false, rules)).toContain('later');
});

test('group checkbox state includes renderable empty-object paths and viewport anchor is independent of selection', () => {
  const record = agent('root', null, { metadata: { empty: {}, shown: 'value' } });
  const nodes = agentInfoCatalog([record]);
  const group = nodes.find(node => node.path === '/metadata')!;
  expect(agentInfoCatalogGroupState(group, nodes, [{ path: '/metadata/empty', scope: 'exact', visible: true }])).toBe('mixed');
  expect(agentInfoCatalogGroupState(group, nodes, [{ path: '/metadata', scope: 'subtree', visible: true }])).toBe('all');
  const merged = agentInfoCatalog([agent('empty', null, { metadata: { same: {} } }), agent('populated', null, { metadata: { same: { child: 'value' } } })]);
  const mergedGroup = merged.find(node => node.path === '/metadata')!;
  expect(merged.find(node => node.path === '/metadata/same')?.renderable).toBe(true);
  expect(agentInfoCatalogGroupState(mergedGroup, merged, [{ path: '/metadata/same/child', scope: 'exact', visible: true }])).toBe('mixed');
  const viewport = { childBase: 16, childOffset: 3, selected: 40 };
  restoreListViewportOrigin(viewport, 15, 18, 10);
  expect(viewport).toEqual({ childBase: 15, childOffset: 0, selected: 40 });
  restoreListViewportOrigin(viewport, 15, 22, 6);
  expect(viewport).toEqual({ childBase: 17, childOffset: 0, selected: 40 });
  restoreListViewportOrigin(viewport, 52, 52, 8, 55);
  expect(viewport.childBase).toBe(47); // clamp shrinking 60→55 rows to the last full page
  expect(agentInfoSectionRunKey('AGENT', 1)).toBe('header:AGENT:run:1');
  expect(agentInfoSectionRunKey('AGENT', 1)).not.toBe(agentInfoSectionRunKey('AGENT', 2));
  const splitRows = ['header:AGENT:run:3', '/name', '/state'];
  expect(resolveInfoPickerAnchor(splitRows, 'header:AGENT:run:2', ['/name', '/state'])).toBe('header:AGENT:run:3');
  const mergedRows = ['header:AGENT:run:2', '/new-field', '/name', '/state'];
  expect(resolveInfoPickerAnchor(mergedRows, 'header:AGENT:run:3', ['/name', '/state'])).toBe('header:AGENT:run:2');
  const viewportScreen = blessed.screen({ input: new PassThrough(), output: new PassThrough(), terminal: 'xterm-256color', smartCSR: false, warnings: false });
  try {
    const list = blessed.list({ parent: viewportScreen, top: 0, height: 8, width: 30, keys: false, items: Array.from({ length: 60 }, (_, i) => `row ${i}`) });
    list.select(52);
    list.setItems(Array.from({ length: 55 }, (_, i) => `row ${i}`));
    list.select(52);
    list.childBase = 52; // stale origin after a live snapshot shrinks the list
    restoreListViewportOrigin(list, 52, 52, 8, 55);
    expect(list.childBase).toBe(47);
    expect(list.childBase).toBeLessThanOrEqual(list.selected);
    expect(list.childBase + 8).toBeGreaterThan(list.selected);
  } finally { viewportScreen.destroy(); }
});

test('generic categories span core fields and future extension fields across agents', () => {
  const first = agent('one', null, { settings: { harness: 'fixture', model: 'm-one', extensions: { comet: { published: ['alpha'] } } }, futureAgentField: 'future' });
  const second = agent('two', null, { settings: { harness: 'fixture', model: 'm-two', extensions: { comet: { laterField: { enabled: true } } } } });
  const catalog = agentInfoCatalog([first, second]);
  const overview = agentInfoCategoryForParts(['name']);
  expect(agentInfoCategoryForParts(['settings', 'model'])).toEqual(overview);
  expect(agentInfoCategoryForParts(['settings', 'provider'])).toEqual(overview);
  expect(agentInfoCategoryState(overview, catalog, [{ path: '/name', scope: 'exact', visible: true }], ['/settings/model'])).toBe('mixed');
  expect(agentInfoRuleState('/settings/model', [{ path: '', scope: 'category', categoryId: overview.id, visible: false }], ['/settings/model'])).toBe(false);
  expect(agentInfoRuleState('/settings/model', [{ path: '', scope: 'category', categoryId: overview.id, visible: false }, { path: '/settings/model', scope: 'exact', visible: true }], ['/settings/model'])).toBe(true);
  const exception = { path: '/settings/model', scope: 'exact' as const, visible: false };
  let categoryRules: ({ path: string; scope: 'category' | 'exact'; categoryId?: string; visible: boolean })[] = [
    { path: '', scope: 'category', categoryId: overview.id, visible: true }, exception,
  ];
  expect(agentInfoCategoryState(overview, catalog, categoryRules, ['/settings/model'])).toBe('mixed');
  expect(agentInfoNextRuleVisibility('category', '', categoryRules, 'mixed', overview.id)).toBe(false);
  categoryRules = [...categoryRules.filter(rule => rule.scope !== 'category'), { path: '', scope: 'category', categoryId: overview.id, visible: false }];
  expect(agentInfoCategoryState(overview, catalog, categoryRules, ['/settings/model'])).toBe('none');
  expect(agentInfoNextRuleVisibility('category', '', categoryRules, 'none', overview.id)).toBe(true);
  categoryRules = [...categoryRules.filter(rule => rule.scope !== 'category'), { path: '', scope: 'category', categoryId: overview.id, visible: true }];
  expect(agentInfoCategoryState(overview, catalog, categoryRules, ['/settings/model'])).toBe('mixed');
  expect(categoryRules).toContainEqual(exception);
  const extension = agentInfoCategoryForParts(['settings', 'extensions', 'comet']);
  const enabled = [{ path: '', scope: 'category' as const, categoryId: extension.id, visible: true }];
  expect(agentInfoRuleState('/settings/extensions/comet/futureNamespace/newValue', enabled)).toBe(true);
  expect(agentInfoRuleState('/settings/extensions/comet2/hidden', enabled)).toBe(false);
  expect(catalog.map(node => node.path)).toContain('/settings/extensions/comet/laterField/enabled');
  const cometGroup = catalog.find(node => node.path === '/settings/extensions/comet')!;
  const cometException = { path: '/settings/extensions/comet/laterField/enabled', scope: 'exact' as const, visible: false };
  let subtreeRules = [{ path: cometGroup.path, scope: 'subtree' as const, visible: true }, cometException];
  expect(agentInfoCatalogGroupState(cometGroup, catalog, subtreeRules)).toBe('mixed');
  expect(agentInfoNextRuleVisibility('subtree', cometGroup.path, subtreeRules, 'mixed')).toBe(false);
  subtreeRules = [...subtreeRules.filter(rule => rule.scope !== 'subtree'), { path: cometGroup.path, scope: 'subtree' as const, visible: false }];
  expect(agentInfoCatalogGroupState(cometGroup, catalog, subtreeRules)).toBe('none');
  expect(agentInfoNextRuleVisibility('subtree', cometGroup.path, subtreeRules, 'none')).toBe(true);
  subtreeRules = [...subtreeRules.filter(rule => rule.scope !== 'subtree'), { path: cometGroup.path, scope: 'subtree' as const, visible: true }];
  expect(agentInfoCatalogGroupState(cometGroup, catalog, subtreeRules)).toBe('mixed');
  expect(subtreeRules).toContainEqual(cometException);
  expect(catalog.some(node => node.path === '/futureAgentField')).toBe(true);
  const skillsOne = agent('published-one', null, { settings: { extensions: { skills: { entries: ['published-alpha'] } } } });
  const skillsTwo = agent('published-two', null, { settings: { extensions: { skills: { entries: ['published-beta', 'shared-entry'] } } } });
  const skillsOnly = agentInfoCatalog([skillsOne, skillsTwo, agent('without-skills')]);
  expect(skillsOnly.map(node => node.path)).toContain('/settings/extensions/skills/entries');
  expect(skillsOnly.some(node => node.path.includes('unavailable'))).toBe(false);
  const skillsCategory = agentInfoCategoryForParts(['settings', 'extensions', 'skills']);
  const skillsAll = [{ path: '', scope: 'category' as const, categoryId: skillsCategory.id, visible: true }];
  const skillsSummaryOne = renderAgentInfo(skillsOne, false, skillsAll);
  const skillsSummaryTwo = renderAgentInfo(skillsTwo, false, skillsAll);
  expect(skillsSummaryOne).toContain('• published-alpha');
  expect(skillsSummaryOne).not.toContain('published-beta');
  expect(skillsSummaryTwo).toContain('• published-beta');
  expect(skillsSummaryTwo).toContain('• shared-entry');
  expect(skillsSummaryTwo).not.toContain('published-alpha');
  expect(renderAgentInfo(agent('without-skills'), false, skillsAll)).not.toContain('published-alpha');
  expect(renderAgentInfo(agent('without-skills'), false, skillsAll)).not.toContain('unavailable');
});

test('picker sections are contiguous by category and collapse only exact category subtrees', () => {
  const record = agent('root', null, {
    settings: { model: 'model', extensions: { invented_extension: { nested: { flag: 'one', other: 'two' }, id: 'literal-id', model: 'literal-model', 'odd/name\nkey': 'safe-label' }, skills: { published: ['available-skill'] } } },
    metadata: { nested: { note: 'metadata' } },
    futureAgentInfo: { nested: { future: true } },
  });
  const nodes = agentInfoCatalog([record]);
  const sections = agentInfoPickerSections(nodes);
  expect(new Set(sections.map(section => section.category.id)).size).toBe(sections.length);
  const overview = sections.find(section => section.category.id === 'overview')!;
  expect(overview.nodes.map(node => node.path)).toContain('/name');
  expect(overview.nodes.map(node => node.path)).toContain('/settings/model');
  const coreAgent = sections.find(section => section.category.id === 'core:agent')!;
  expect(coreAgent.nodes.map(node => node.path)).toContain('/revision');
  const pathOrder = nodes.map(node => node.category.id);
  const firstAgent = pathOrder.indexOf('core:agent');
  const firstOverview = pathOrder.indexOf('overview');
  expect(firstAgent).toBeGreaterThanOrEqual(0);
  expect(firstOverview).toBeGreaterThan(firstAgent);
  expect(pathOrder.indexOf('core:agent', firstOverview + 1)).toBeGreaterThan(firstOverview); // One section rejoins interleaved Overview and Agent fields.
  const extension = sections.find(section => section.category.id === agentInfoCategoryForParts(['settings', 'extensions', 'invented_extension']).id)!;
  expect(extension.equivalentSubtreePath).toBe('/settings/extensions/invented_extension');
  expect(extension.nodes.some(node => node.path === extension.equivalentSubtreePath)).toBe(false);
  expect(extension.nodes.some(node => node.path === '/settings/extensions/invented_extension/nested')).toBe(true);
  const skills = sections.find(section => section.category.id === agentInfoCategoryForParts(['settings', 'extensions', 'skills']).id)!;
  expect(skills.equivalentSubtreePath).toBe('/settings/extensions/skills');
  expect(skills.nodes.some(node => node.path === skills.equivalentSubtreePath)).toBe(false);
  const nestedFlag = extension.nodes.find(node => node.path.endsWith('/nested/flag'))!;
  expect(agentInfoPickerRelativeLabels(extension, nestedFlag)).toEqual(['nested', 'flag']);
  const extensionId = extension.nodes.find(node => node.path.endsWith('/id'))!;
  const extensionModel = extension.nodes.find(node => node.path.endsWith('/model'))!;
  expect(agentInfoPickerRelativeLabels(extension, extensionId)).toEqual(['id']);
  expect(agentInfoPickerRelativeLabels(extension, extensionModel)).toEqual(['model']);
  const oddKey = extension.nodes.find(node => node.path.includes('odd~1name'))!;
  const oddLabel = agentInfoPickerRelativeLabels(extension, oddKey)[0]!;
  expect(oddLabel).toContain('odd／name');
  expect(oddLabel).not.toContain('/');
  expect(oddLabel).not.toContain('\n');
  const dangerousFields = Object.fromEntries([['constructor', 'constructor-value'], ['__proto__', 'proto-value']]);
  const dangerous = agent('dangerous', null, { settings: { extensions: { invented_extension: dangerousFields } } });
  const dangerousNodes = agentInfoCatalog([dangerous]);
  const dangerousSection = agentInfoPickerSections(dangerousNodes).find(item => item.category.id === extension.category.id)!;
  for (const key of ['constructor', '__proto__']) {
    const node = dangerousSection.nodes.find(candidate => candidate.path.endsWith(`/${key}`))!;
    expect(agentInfoPickerRelativeLabels(dangerousSection, node)).toEqual([key]);
  }
  const future = sections.find(section => section.category.id === agentInfoCategoryForParts(['futureAgentInfo']).id)!;
  const futureField = future.nodes.find(node => node.path.endsWith('/nested/future'))!;
  expect(agentInfoPickerRelativeLabels(future, futureField)).toEqual(['nested', 'future']);
  expect(future.nodes.some(node => node.path === '/futureAgentInfo')).toBe(false);
  const rootValue = agentInfoPickerSections(agentInfoCatalog([agent('scalar', null, { futureScalar: 'value' })]))
    .find(section => section.category.id === agentInfoCategoryForParts(['futureScalar']).id)!;
  expect(agentInfoPickerRelativeLabels(rootValue, rootValue.nodes.find(node => node.path === '/futureScalar')!)).toEqual(['futureScalar']);
  expect(rootValue.nodes.some(node => node.path === '/futureScalar')).toBe(true);
});

test('equivalent namespace roots keep a separate exact control when another agent has a renderable root value', () => {
  const populated = agent('populated', null, { settings: { extensions: { comet: { nested: { value: 'child' } } } } });
  const rootPath = '/settings/extensions/comet';
  const category = agentInfoCategoryForParts(['settings', 'extensions', 'comet']);
  for (const value of [{}, 'root-scalar', []]) {
    const nodes = agentInfoCatalog([populated, agent('root-value', null, { settings: { extensions: { comet: value } } })]);
    const section = agentInfoPickerSections(nodes).find(item => item.category.id === category.id)!;
    expect(section.equivalentSubtreePath).toBe(rootPath);
    const rootRows = section.nodes.filter(node => node.path === rootPath);
    expect(rootRows).toHaveLength(1);
    expect(rootRows[0]!.kind).toBe('group');
    expect(rootRows[0]!.renderable).toBe(true);
    expect(section.exactValuePaths).toContain(rootPath);
    const rowScope = agentInfoPickerRowScope(section, rootRows[0]!);
    expect(rowScope).toBe('exact');
    expect(agentInfoPickerRowSuffix(section, rootRows[0]!)).toBe(' (exact)');
    const hidden = { path: rootPath, scope: rowScope, visible: false };
    const alias = { path: rootPath, scope: 'subtree' as const, visible: false };
    const exactOn = toggleAgentInfoPathRule(rootPath, rowScope, [alias, hidden, hidden], 'none');
    expect(exactOn).toContainEqual({ path: rootPath, scope: 'exact', visible: true });
    expect(exactOn.filter(rule => rule.path === rootPath && rule.scope === 'exact')).toHaveLength(1);
    expect(exactOn).toContainEqual(alias);
    expect(agentInfoRuleState(rootPath, exactOn, [], category.id)).toBe(true);
  }
  const scalarOnly = agentInfoPickerSections(agentInfoCatalog([agent('scalar-only', null, { settings: { extensions: { comet: 'root-scalar' } } })]))
    .find(section => section.category.id === category.id)!;
  expect(scalarOnly.nodes.some(node => node.path === rootPath && node.kind === 'field')).toBe(true);
  const metadata = agentInfoCategoryForParts(['metadata']);
  const noMetadataNodes = agentInfoCatalog([agent('no-metadata')]);
  const metadataSection = agentInfoPickerSections(noMetadataNodes).find(section => section.category.id === metadata.id)!;
  expect(metadataSection.equivalentSubtreePath).toBe('/metadata');
  expect(agentInfoCategoryState(metadata, noMetadataNodes, [{ path: '/metadata', scope: 'subtree', visible: true }])).toBe('all');
});

test('path toggles reject paths beyond the persisted Agent Info limit', () => {
  const limit = MAX_AGENT_INFO_PATH_LENGTH;
  const accepted = 'x'.repeat(limit);
  const rejected = 'x'.repeat(limit + 1);
  expect(toggleAgentInfoPathRule(accepted, 'exact', [], 'none')).toContainEqual({ path: accepted, scope: 'exact', visible: true });
  expect(toggleAgentInfoPathRule(accepted, 'subtree', [], 'none')).toContainEqual({ path: accepted, scope: 'subtree', visible: true });
  const original = [{ path: '/existing', scope: 'exact' as const, visible: false }];
  expect(() => toggleAgentInfoPathRule(rejected, 'exact', original, 'none')).toThrow();
  expect(() => toggleAgentInfoPathRule(rejected, 'subtree', original, 'none')).toThrow();
  expect(original).toEqual([{ path: '/existing', scope: 'exact', visible: false }]);
});

test('subtree ownership follows decoded JSON Pointer category boundaries', () => {
  expect(agentInfoSubtreeOwner('')).toBeUndefined();
  expect(agentInfoSubtreeOwner('/settings')).toBeUndefined();
  expect(agentInfoSubtreeOwner('/settings/extensions')).toBeUndefined();
  const emptyExtension = agentInfoCategoryForParts(['settings', 'extensions', '']);
  expect(emptyExtension.id).not.toBe('extensions');
  expect(agentInfoSubtreeOwner('/settings/extensions/')).toBe(emptyExtension.id);
  expect(agentInfoSubtreeOwner('/settings/cwd')).toBe('overview');
  expect(agentInfoSubtreeOwner('/settings/env')).toBe('harness-settings');
  expect(agentInfoSubtreeOwner('/settings/model')).toBe('overview');
  expect(agentInfoSubtreeOwner('/metadata')).toBe('metadata');
  expect(agentInfoSubtreeOwner('/revision')).toBe('core:agent');

  const extensionParts = ['settings', 'extensions', 'team/a~.b'];
  const extensionPath = agentInfoPath(extensionParts);
  const extensionCategory = agentInfoCategoryForParts(extensionParts);
  expect(agentInfoSubtreeOwner(extensionPath)).toBe(extensionCategory.id);
  expect(agentInfoSubtreeOwner(`${extensionPath}/nested/dot.name`)).toBe(extensionCategory.id);
  const unknownRoot = 'future/a~.b';
  const unknownPath = agentInfoPath([unknownRoot]);
  const unknownCategory = agentInfoCategoryForParts([unknownRoot]);
  expect(agentInfoSubtreeOwner(unknownPath)).toBe(unknownCategory.id);
  expect(agentInfoSubtreeOwner(`${unknownPath}/child`)).toBe(unknownCategory.id);
});

test('category rules preserve category-local subtree exceptions without a scope root', () => {
  const category = agentInfoCategoryForParts(['settings', 'env', 'VAR']);
  const categoryOff = { path: '', scope: 'category' as const, categoryId: category.id, visible: false };
  const local = { path: '/settings/env', scope: 'subtree' as const, visible: true };
  const field = '/settings/env/VAR';
  expect(agentInfoRuleState(field, [local, categoryOff], [], category.id)).toBe(true);
  expect(agentInfoRuleState(field, [{ path: '/settings', scope: 'subtree', visible: true }, categoryOff], [], category.id)).toBe(false);
});

test('category rules override only broader subtree ancestors, not aliases or descendant exceptions', () => {
  const category = agentInfoCategoryForParts(['settings', 'extensions', 'comet']);
  const boundary = '/settings/extensions/comet';
  const field = `${boundary}/nested/value`;
  const broader = { path: '/settings/extensions', scope: 'subtree' as const, visible: true };
  const categoryOff = { path: '', scope: 'category' as const, categoryId: category.id, visible: false };
  const categoryOn = { ...categoryOff, visible: true };
  expect(agentInfoRuleState(field, [broader, categoryOff], [], category.id, boundary)).toBe(false);
  expect(agentInfoRuleState(field, [broader, categoryOn], [], category.id, boundary)).toBe(true);
  expect(agentInfoRuleState(field, [{ path: boundary, scope: 'subtree', visible: true }, categoryOff], [], category.id, boundary)).toBe(true);
  expect(agentInfoRuleState(field, [{ path: `${boundary}/nested`, scope: 'subtree', visible: true }, categoryOff], [], category.id, boundary)).toBe(true);
  expect(agentInfoRuleState(field, [{ path: field, scope: 'exact', visible: true }, categoryOff], [], category.id, boundary)).toBe(true);
  const sibling = agentInfoCategoryForParts(['settings', 'extensions', 'other']);
  expect(agentInfoRuleState('/settings/extensions/other/nested/value', [broader, categoryOff], [], sibling.id, sibling.scopePath)).toBe(true);
});

test('category All derives from displayed state and clears category-owned path overrides', () => {
  const record = agent('root', null, { settings: { harness: 'fixture', extensions: { comet: { nested: { flag: 'one', other: 'two' } } } } });
  const nodes = agentInfoCatalog([record]);
  const category = agentInfoCategoryForParts(['settings', 'extensions', 'comet']);
  const section = agentInfoPickerSections(nodes).find(item => item.category.id === category.id)!;
  const aliasPath = '/settings/extensions/comet';
  const exception = { path: `${aliasPath}/nested/flag`, scope: 'exact' as const, visible: false };
  const descendant = { path: `${aliasPath}/nested`, scope: 'subtree' as const, visible: true };
  const legacy = { path: aliasPath, scope: 'subtree' as const, visible: true };
  const broader = { path: '/settings/extensions', scope: 'subtree' as const, visible: true };
  const ancestor = { path: '/settings', scope: 'subtree' as const, visible: false };
  const rules = [broader, ancestor, legacy, descendant, exception];
  expect(section.nodes.some(node => node.path === `${aliasPath}/nested`)).toBe(true);
  expect(rules).toContainEqual(legacy); // Merely opening the picker does not migrate stored rules.
  expect(agentInfoCategoryState(category, nodes, rules)).toBe('mixed');
  const allOn = toggleAgentInfoCategoryRule(category.id, section.equivalentSubtreePath, rules, 'mixed');
  expect(allOn).toContainEqual({ path: '', scope: 'category', categoryId: category.id, visible: true });
  expect(allOn.some(rule => rule.scope === 'subtree' && rule.path === aliasPath)).toBe(false);
  expect(allOn).toContainEqual(broader);
  expect(allOn).toContainEqual(ancestor);
  expect(allOn).not.toContainEqual(legacy);
  expect(allOn).not.toContainEqual(descendant);
  expect(allOn).not.toContainEqual(exception);
  expect(agentInfoCategoryState(category, nodes, allOn)).toBe('all');
  const allOff = toggleAgentInfoCategoryRule(category.id, section.equivalentSubtreePath, allOn, 'all');
  expect(allOff).toContainEqual({ path: '', scope: 'category', categoryId: category.id, visible: false });
  expect(allOff).toContainEqual(broader);
  expect(allOff).toContainEqual(ancestor);
  expect(allOff.some(rule => rule.path === aliasPath && rule.scope === 'subtree')).toBe(false);
  expect(agentInfoCategoryState(category, nodes, allOff)).toBe('none');
  for (const mixedBroadRules of [[broader, ancestor, exception], [ancestor, broader, exception]]) {
    expect(agentInfoCategoryState(category, nodes, mixedBroadRules)).toBe('mixed');
    const mixedToAll = toggleAgentInfoCategoryRule(category.id, section.equivalentSubtreePath, mixedBroadRules, 'mixed');
    expect(mixedToAll).toContainEqual({ path: '', scope: 'category', categoryId: category.id, visible: true });
    expect(mixedToAll).toContainEqual(broader);
    expect(mixedToAll).toContainEqual(ancestor);
    expect(mixedToAll).not.toContainEqual(exception);
    expect(mixedToAll.some(rule => rule.scope === 'subtree' && rule.path === aliasPath)).toBe(false);
    expect(agentInfoCategoryState(category, nodes, mixedToAll)).toBe('all');
  }
  for (const allBroadRules of [[broader, ancestor], [ancestor, broader]]) {
    expect(agentInfoCategoryState(category, nodes, allBroadRules)).toBe('all');
    const allToOff = toggleAgentInfoCategoryRule(category.id, section.equivalentSubtreePath, allBroadRules, 'all');
    expect(allToOff).toContainEqual({ path: '', scope: 'category', categoryId: category.id, visible: false });
    expect(allToOff).toContainEqual(broader);
    expect(allToOff).toContainEqual(ancestor);
    expect(agentInfoCategoryState(category, nodes, allToOff)).toBe('none');
  }
});

test('category All normalizes aliases and local overrides, then resets exact and subtree edits', () => {
  const record = agent('root', null, { settings: { harness: 'fixture', extensions: { generic: { branch: { first: 'one', second: 'two' }, other: 'three' } } } });
  const nodes = agentInfoCatalog([record]);
  const category = agentInfoCategoryForParts(['settings', 'extensions', 'generic']);
  const section = agentInfoPickerSections(nodes).find(item => item.category.id === category.id)!;
  const root = section.equivalentSubtreePath!;
  const branch = `${root}/branch`;
  const first = `${branch}/first`;
  const second = `${branch}/second`;
  const other = `${root}/other`;
  const future = `${root}/future/field`;
  const sibling = agentInfoCategoryForParts(['settings', 'extensions', 'sibling']);
  const broad = { path: '/settings/extensions', scope: 'subtree' as const, visible: true };
  const alias = { path: root, scope: 'subtree' as const, visible: false };
  const localSubtree = { path: branch, scope: 'subtree' as const, visible: false };
  const exact = { path: first, scope: 'exact' as const, visible: true };
  const categoryRule = { path: '', scope: 'category' as const, categoryId: category.id, visible: false };
  const mixedRules = [broad, alias, localSubtree, exact, categoryRule];
  expect(agentInfoCategoryState(category, nodes, mixedRules)).toBe('mixed');

  const allOn = toggleAgentInfoCategoryRule(category.id, root, mixedRules, 'mixed');
  expect(allOn).toContainEqual({ ...categoryRule, visible: true });
  expect(allOn).toContainEqual(broad);
  expect(allOn).not.toContainEqual(alias);
  expect(allOn).not.toContainEqual(localSubtree);
  expect(allOn).not.toContainEqual(exact);
  expect(agentInfoCategoryState(category, nodes, allOn)).toBe('all');
  expect(agentInfoRuleState(future, allOn, [], category.id, root)).toBe(true);
  expect(agentInfoRuleState(`${sibling.scopePath}/future`, allOn, [], sibling.id, sibling.scopePath)).toBe(true);

  const exactEdit = toggleAgentInfoPathRule(other, 'exact', allOn, 'all');
  expect(agentInfoCategoryState(category, nodes, exactEdit)).toBe('mixed');
  const exactReset = toggleAgentInfoCategoryRule(category.id, root, exactEdit, 'mixed');
  expect(agentInfoCategoryState(category, nodes, exactReset)).toBe('all');
  expect(exactReset.some(rule => rule.scope === 'exact' && rule.path === other)).toBe(false);

  const subtreeEdit = toggleAgentInfoPathRule(branch, 'subtree', exactReset, 'all');
  expect(agentInfoCategoryState(category, nodes, subtreeEdit)).toBe('mixed');
  const subtreeReset = toggleAgentInfoCategoryRule(category.id, root, subtreeEdit, 'mixed');
  expect(agentInfoCategoryState(category, nodes, subtreeReset)).toBe('all');
  expect(subtreeReset.some(rule => rule.scope === 'subtree' && rule.path === branch)).toBe(false);

  const allOff = toggleAgentInfoCategoryRule(category.id, root, subtreeReset, 'all');
  expect(agentInfoCategoryState(category, nodes, allOff)).toBe('none');
  expect(allOff).toContainEqual(broad);
  expect(agentInfoRuleState(future, allOff, [], category.id, root)).toBe(false);
  expect(agentInfoRuleState(`${sibling.scopePath}/future`, allOff, [], sibling.id, sibling.scopePath)).toBe(true);
  const noneToAll = toggleAgentInfoCategoryRule(category.id, root, allOff, 'none');
  expect(agentInfoCategoryState(category, nodes, noneToAll)).toBe('all');
});

test('Overview All removes exact exceptions while preserving the Harness Settings local rule', () => {
  const settingsTree = agent('tree', null, { settings: { model: 'fixture', harness: 'fixture', cwd: '/work', env: { VAR: 'value' } } });
  // Malformed-snapshot coverage: a second record has scalar settings, so /settings is also a renderable Overview value.
  const settingsScalar = { ...agent('scalar'), settings: 'settings-root-value' } as unknown as Agent;
  const nodes = agentInfoCatalog([settingsTree, settingsScalar]);
  const overview = agentInfoCategoryForParts(['settings']);
  const broad = { path: '/settings', scope: 'subtree' as const, visible: true };
  const harnessLocal = { path: '/settings/env', scope: 'subtree' as const, visible: false };
  const nameExact = { path: '/name', scope: 'exact' as const, visible: true };
  const modelExact = { path: '/settings/model', scope: 'exact' as const, visible: false };
  const categoryOff = { path: '', scope: 'category' as const, categoryId: overview.id, visible: false };
  const rules = [broad, harnessLocal, nameExact, modelExact, categoryOff];
  expect(agentInfoCategoryState(overview, nodes, rules)).toBe('mixed');

  const allOn = toggleAgentInfoCategoryRule(overview.id, undefined, rules, 'mixed');
  expect(allOn).toContainEqual({ ...categoryOff, visible: true });
  expect(allOn).toContainEqual(broad);
  expect(allOn).toContainEqual(harnessLocal);
  expect(allOn).not.toContainEqual(nameExact);
  expect(allOn).not.toContainEqual(modelExact);
  expect(agentInfoCategoryState(overview, nodes, allOn)).toBe('all');
});

test('Overview All off beats a broad rule at its renderable root but preserves sibling effects', () => {
  const settingsTree = agent('tree', null, { settings: { model: 'fixture', harness: 'fixture', cwd: '/work', env: { VAR: 'value' } } });
  // Malformed-snapshot coverage makes /settings a visible Overview value as well as a cross-category subtree root.
  const settingsScalar = { ...agent('scalar'), settings: 'settings-root-value' } as unknown as Agent;
  const nodes = agentInfoCatalog([settingsTree, settingsScalar]);
  const overview = agentInfoCategoryForParts(['settings']);
  const harness = agentInfoCategoryForParts(['settings', 'env', 'VAR']);
  const rootNode = nodes.find(node => node.path === '/settings')!;
  expect(rootNode.category.id).toBe(overview.id);
  expect(rootNode.kind).toBe('group');
  expect(rootNode.renderable).toBe(true);

  const broad = { path: '/settings', scope: 'subtree' as const, visible: true };
  const harnessLocal = { path: '/settings/env', scope: 'subtree' as const, visible: false };
  const categoryOn = { path: '', scope: 'category' as const, categoryId: overview.id, visible: true };
  const allRules = [broad, harnessLocal, categoryOn];
  expect(agentInfoCategoryState(overview, nodes, allRules)).toBe('all');
  const allOff = toggleAgentInfoCategoryRule(overview.id, undefined, allRules, 'all');
  expect(allOff).toContainEqual(broad);
  expect(allOff).toContainEqual(harnessLocal);
  expect(agentInfoRuleState('/settings', allOff, [], overview.id)).toBe(false);
  expect(agentInfoCategoryState(overview, nodes, allOff)).toBe('none');
  expect(agentInfoRuleState('/settings/cwd', allOff, [], overview.id)).toBe(false);
  expect(agentInfoRuleState('/settings/env/VAR', allOff, [], harness.id, harness.scopePath)).toBe(false);
});

test('display-label collisions retain separate category identities and summary groups', () => {
  const record = agent('root', null, { 'a\nb': { first: 'one' }, 'a b': { second: 'two' } });
  const nodes = agentInfoCatalog([record]);
  const categories = agentInfoCategories(nodes).filter(category => category.id.startsWith('agent-field:'));
  expect(categories.map(category => category.id).length).toBe(2);
  expect(categories.map(category => category.label.replace(/[\r\n]/g, ' '))).toEqual(['PLUGIN · a b', 'PLUGIN · a b']);
  const summary = renderAgentInfo(record, false, agentInfoFields(record).map(field => field.path));
  expect(summary.match(/PLUGIN · a b/g)).toHaveLength(2);
  expect(summary).toContain('first:'); expect(summary).toContain('second:');
});

test('dynamic headings are sanitized to one line', () => {
  const record = agent('root', null, { settings: { extensions: { 'unsafe\nnamespace': { value: 'shown' } } }, 'plugin\nheading': { value: 'also shown' } });
  const text = renderAgentInfo(record, false, agentInfoFields(record).map(field => field.path));
  expect(text).toContain('EXTENSION · unsafe namespace');
  expect(text).toContain('PLUGIN · plugin heading');
  expect(text.split('\n').some(line => line === 'namespace' || line === 'heading')).toBe(false);
});

test('only settings extensions form extension sections; colored literals render unchanged', () => {
  const record = agent('root', null, { metadata: { extensions: { demo: { value: '{demo}[value]{/escape}' } } } });
  const selected = agentInfoFields(record).map(field => field.path);
  const plain = renderAgentInfo(record, false, selected);
  expect(plain).toContain('METADATA / PLUGIN STATE');
  expect(plain).not.toContain('EXTENSION · demo');
  const colored = renderAgentInfo(record, false, selected, false, { heading: 'blue', status: 'green' });
  expect(colored).not.toContain('[[value]');
  expect(colored).toContain('{open}');
  const screen = blessed.screen({ input: new PassThrough(), output: new PassThrough(), terminal: 'xterm-256color', smartCSR: false, warnings: false });
  try {
    const box = blessed.box({ parent: screen, tags: true });
    const parsed = (box as any)._parseTags(colored);
    expect(stripAnsi(parsed)).toContain('{demo}[value]{/escape}');
    expect(stripAnsi(parsed)).toBe(plain);
  } finally { screen.destroy(); }
});

test('agent info does not truncate long or deeply nested values', () => {
  const value = 'long value '.repeat(1000) + 'END_MARKER';
  const record = agent('root', null, { metadata: { nested: [[{ value }], [], {}] } });
  expect(renderAgentInfo(record)).toContain(value);
  expect(JSON.parse(renderAgentInfo(record, true))).toEqual(record);
});
