import { expect, test } from 'vitest';
import { AgentEditor } from '../src/agent-editor.js';
import { filterVolumes } from '../src/volume-input.js';
import { Session } from '../src/session.js';
import { agent, mockServer, operation, respond, send, waitFor } from './helpers.js';
import { terminalClient } from './terminal.js';

const choices = [
  { name: 'pi-main', destination: '/home/pi/.pi', description: 'Shared credentials', readOnly: false },
  { name: 'pi-secondary', destination: '/home/pi/.pi', readOnly: false },
  { name: 'claude', destination: '/home/pi/.claude', readOnly: true },
];
test('grant summaries report singular, plural, zero and malformed drafts safely', () => {
  const root = agent('root', null, { settings: { harness: 'pi', extensions: { podman: {
    readOnlyDirs: [], readWriteDirs: ['/workspace'], readOnlyVolumes: ['data'], readWriteVolumes: [],
  } } } });
  const editor = new AgentEditor(null, root, true, [], true);
  expect(editor.grantSummary('readOnlyDirs')).toBe('0 directories');
  expect(editor.grantSummary('readWriteDirs')).toBe('1 directory');
  expect(editor.grantSummary('readOnlyVolumes')).toBe('1 volume');
  expect(editor.grantSummary('readWriteVolumes')).toBe('0 volumes');
  editor.stage('readWriteDirs', '["/one", "/two"]');
  expect(editor.grantSummary('readWriteDirs')).toBe('2 directories');
  editor.values.readOnlyDirs = '{';
  expect(editor.grantSummary('readOnlyDirs')).toBe('(invalid; Enter to edit)');
  editor.values.readOnlyDirs = '{}';
  expect(editor.grantSummary('readOnlyDirs')).toBe('(invalid; Enter to edit)');
  expect(editor.values.readOnlyDirs).toBe('{}');
});

test('volume fields are arrays, preserve grants on container edits, and suppress duplicate generic descriptors', () => {
  const root = agent('root', null, { settings: { harness: 'pi', cwd: '/project', extensions: { podman: { readOnlyDirs: ['/project'], readOnlyVolumes: ['pi-main'], readWriteVolumes: [] } } } });
  const editor = new AgentEditor(null, root, true, [
    { namespace: 'podman', key: 'readOnlyVolumes', editor: 'list' },
  ], true);
  expect(editor.fields.filter(field => field.includes('readOnlyVolumes'))).toEqual(['readOnlyVolumes']);
  editor.values.readWriteDirs = '["/project", "/workspace"]';
  expect(editor.params().settings).toMatchObject({ extensions: { podman: { readOnlyVolumes: ['pi-main'], readWriteVolumes: [] } } });
  expect(filterVolumes(choices, 'pm', false).map(v => v.name)).toEqual(['pi-main']);
  expect(filterVolumes(choices, '', true).map(v => v.name)).toEqual(['pi-main', 'pi-secondary']);
});

test('edit overview shows full grant names and staged counts at 80 and 120 columns', async () => {
  const root = agent('root', null, { name: 'grant-summary-root', settings: { harness: 'fixture', cwd: '/project', extensions: { podman: {
    readOnlyDirs: ['/one'], readWriteDirs: ['/one', '/two'], readOnlyVolumes: ['data'], readWriteVolumes: [],
  } } } });
  const mock = await mockServer((socket, request) => {
    if (request.method === 'organization.snapshot') respond(socket, request.id, { seq: 0, agents: [root], operations: [], capabilities: { harnesses: ['fixture'] } });
    else if (request.method === 'events.history') respond(socket, request.id, { events: [], latestSeq: 0 });
  });
  try {
    for (const cols of [80, 120]) {
      const ui = terminalClient(mock.path, mock.directory, { cols, rows: 30 });
      try {
        const { keys, visible, screen } = ui;
        await visible('grant-summary-root'); keys('e'); await visible('Modify agent');
        const row = (field: string, count: string) => screen().split('\n').find(line => line.includes(field) && line.includes(count));
        for (const [field, count] of [['readOnlyDirs', '1 directory'], ['readWriteDirs', '2 directories'], ['readOnlyVolumes', '1 volume'], ['readWriteVolumes', '0 volumes']]) {
          const rendered = row(field, count);
          expect(rendered, `${cols} columns: ${field}`).toBeDefined();
          expect(rendered).not.toContain('(structured; Enter to edit)');
        }
        expect(screen()).not.toContain('readOnlyDir…');
      } finally { await ui.close(); }
    }
  } finally { await mock.close(); }
}, 30_000);

test('directory and volume editor staging updates overview counts; removal and discard stay local', async () => {
  const root = agent('root', null, { name: 'grant-count-draft', settings: { harness: 'fixture', cwd: '/workspace', extensions: { podman: {
    readOnlyDirs: ['/config'], readWriteDirs: ['/workspace/data', '/workspace/output'], readOnlyVolumes: ['data-ro'], readWriteVolumes: [],
  } } } });
  const changes: any[] = [];
  const mock = await mockServer((socket, request) => {
    if (request.method === 'organization.snapshot') respond(socket, request.id, { seq: 0, agents: [root], operations: [], capabilities: {
      harnesses: ['fixture'], plugins: { podman: { endpoints: { modify: 'agent.modify', volumes: 'podman.volumes' } } },
    } });
    else if (request.method === 'events.history') respond(socket, request.id, { events: [], oldestSeq: 1, latestSeq: 0, expired: false });
    else if (request.method === 'podman.volumes') respond(socket, request.id, { volumes: [{ name: 'fresh-volume', destination: '/data', readOnly: false }] });
    else if (request.method === 'agent.modify') { changes.push(request.params); respond(socket, request.id, operation('completed')); }
  });
  const ui = terminalClient(mock.path, mock.directory, { cols: 120, rows: 30 });
  const { keys, visible, screen } = ui;
  const countRow = (field: string, count: string) => screen().split('\n').find(line => line.includes(field) && line.includes(count));
  try {
    await visible('grant-count-draft'); keys('e'); await visible('Modify agent');
    expect(countRow('readWriteDirs', '2 directories')).toBeDefined();
    keys('\x1b[B'.repeat(10) + '\r'); await visible('Edit readWriteDirs · list / map');
    keys('a'); await visible('Edit readWriteDirs · value'); keys('/workspace/new-path\r'); await visible('Edit readWriteDirs · list / map');
    await visible('/workspace/new-path'); keys('S'); await visible('Modify agent');
    expect(countRow('readWriteDirs', '3 directories')).toBeDefined();
    keys('\r'); await visible('Edit readWriteDirs · list / map'); keys('/'); await visible('Filter: type freely');
    keys('new-path\x1b'); await visible('filter: new-path'); keys('d'); await visible('No matching entries');
    keys('S'); await visible('Modify agent');
    expect(countRow('readWriteDirs', '2 directories')).toBeDefined();

    keys('\x1b[B\r'); await visible('Edit readOnlyVolumes · list / map'); keys('a'); await visible('fresh-volume →');
    keys('\t'); await visible('fresh-volume'); keys('\r'); await visible('Edit readOnlyVolumes · list / map');
    await visible('fresh-volume'); keys('S'); await visible('Modify agent');
    expect(countRow('readOnlyVolumes', '2 volumes')).toBeDefined();
    expect(changes).toHaveLength(0);

    keys('\x1b'); await visible('LATEST TRACKED EVENT'); keys('e'); await visible('Modify agent');
    expect(countRow('readWriteDirs', '2 directories')).toBeDefined();
    expect(countRow('readOnlyVolumes', '1 volume'), screen()).toBeDefined();
    expect(changes).toHaveLength(0);
  } finally { await ui.close(); await mock.close(); }
}, 30_000);

test('volume discovery uses the advertised server endpoint, never local Podman', async () => {
  const requests: string[] = [];
  const mock = await mockServer((socket, request) => {
    requests.push(request.method);
    if (request.method === 'organization.snapshot') respond(socket, request.id, { seq: 0, agents: [], operations: [], capabilities: { plugins: { podman: { endpoints: { modify: 'podman.modify', volumes: 'custom.volumes' } } } } });
    else if (request.method === 'events.history') respond(socket, request.id, { events: [], latestSeq: 0 });
    else if (request.method === 'custom.volumes') respond(socket, request.id, { volumes: choices });
  });
  const session = new Session(mock.path); const running = session.run();
  try {
    await waitFor(() => session.status === 'connected');
    expect(session.podmanVolumesEnabled).toBe(true);
    expect(await session.listVolumes()).toEqual(choices);
    expect(requests).toContain('custom.volumes');
  } finally { session.close(); await running; await mock.close(); }
});

test('session sends explicit volume edits with settings revision and rejects stale server connections', async () => {
  const requests: any[] = [];
  const mock = await mockServer((socket, request) => {
    requests.push(request);
    if (request.method === 'organization.snapshot') respond(socket, request.id, { seq: 0, agents: [], operations: [], capabilities: { plugins: { podman: { endpoints: { volumes: 'podman.volumes', updateVolume: 'podman.volume.update' } } } } });
    else if (request.method === 'events.history') respond(socket, request.id, { events: [], oldestSeq: 1, latestSeq: 0, expired: false });
    else if (request.method === 'podman.volume.update') respond(socket, request.id, { name: 'pi', destination: '/home/pi/new', readOnly: false });
  });
  const session = new Session(mock.path); const running = session.run();
  try {
    await waitFor(() => session.status === 'connected');
    await expect(session.updateVolume('pi', '/home/pi/new', 9)).resolves.toMatchObject({ destination: '/home/pi/new' });
    expect(requests.find(r => r.method === 'podman.volume.update')?.params).toEqual({ name: 'pi', destination: '/home/pi/new', expectedRevision: 9 });
  } finally { session.close(); await running; await mock.close(); }
});

test('terminal volumes support fuzzy choices, arrow selection, Tab/Enter staging, removal and fail-closed discovery', async () => {
  const root = agent('root', null, { name: 'volume-root', settings: { harness: 'fixture', cwd: '/project', extensions: { podman: { readOnlyDirs: ['/project'], readOnlyVolumes: ['claude'], readWriteVolumes: [] }, other: { preserved: true } } } });
  const changes: any[] = []; let fail = false, discovers = 0;
  const mock = await mockServer((socket, request) => {
    if (request.method === 'organization.snapshot') respond(socket, request.id, { seq: 0, agents: [root], operations: [], capabilities: { harnesses: ['fixture'], plugins: { podman: { endpoints: { modify: 'podman.modify', volumes: 'podman.volumes' } } }, settingsEditors: { podman: { fields: [{ key: 'readOnlyVolumes', editor: 'list' }] } } } });
    else if (request.method === 'events.history') respond(socket, request.id, { events: [], latestSeq: 0 });
    else if (request.method === 'podman.volumes') {
      discovers++;
      if (fail) send(socket, { kind: 'response', id: request.id, ok: false, error: { code: 'UNAVAILABLE', message: 'Volume discovery unavailable' } });
      else respond(socket, request.id, { volumes: choices });
    } else if (request.method === 'agent.modify') { changes.push(request.params); respond(socket, request.id, operation('completed')); }
  });
  const ui = terminalClient(mock.path, mock.directory); const { keys, visible, screen } = ui;
  try {
    await visible('volume-root'); keys('e'); await visible('Modify agent');
    keys('\x1b[B'.repeat(11) + '\r'); await visible('Edit readOnlyVolumes · list / map');
    keys('a'); await visible('Shared credentials');
    keys('pm'); await visible('pi-main →');
    await new Promise(resolve => setTimeout(resolve, 150)); expect(screen()).not.toContain('pi-secondary →');
    keys('\t'); await visible('pi-main'); keys('\r'); await visible('Edit readOnlyVolumes · list / map');
    keys('e'); await visible('Edit readOnlyVolumes · value'); // Selected claude, edit it to pi-secondary.
    keys('\x15pi'); await visible('pi-secondary →'); keys('\x1b[B\r'); await visible('Edit readOnlyVolumes · list / map');
    await visible('pi-secondary'); keys('d'); await visible('pi-main');
    fail = true; keys('a'); await visible('Volume discovery unavailable');
    keys('arbitrary'); await visible('Volume discovery unavailable'); keys('\r'); await visible('Choose an eligible server volume');
    expect(screen()).toContain('arbitrary');
    keys('\x1b'); await visible('Edit readOnlyVolumes · list / map');
    expect(changes).toHaveLength(0); keys('S'); await visible('Modify agent'); keys('S');
    await waitFor(() => changes.length === 1);
    expect(changes[0].settings.extensions).toMatchObject({ other: { preserved: true }, podman: { readOnlyDirs: ['/project'], readOnlyVolumes: ['pi-main'], readWriteVolumes: [] } });
    expect(discovers).toBeGreaterThan(3);
  } finally { await ui.close(); await mock.close(); }
}, 30_000);

test('terminal users can explicitly edit a registered volume destination with revision and global impact confirmation', async () => {
  const root = agent('root', null, { name: 'volume-edit-root', settings: { harness: 'fixture', cwd: '/project', extensions: { podman: { readWriteDirs: ['/project'], readOnlyVolumes: ['pi'], readWriteVolumes: [] } } } });
  const updates: any[] = []; let locked = false;
  const mock = await mockServer((socket, request) => {
    if (request.method === 'organization.snapshot') respond(socket, request.id, { seq: 0, agents: [root], operations: [], capabilities: {
      harnesses: ['fixture'], serverSettings: { version: 1, groups: [], endpoints: { list: 'organization.settings.list', get: 'organization.settings.get', update: 'organization.settings.update' } },
      plugins: { podman: { endpoints: { modify: 'podman.modify', volumes: 'podman.volumes', updateVolume: 'podman.volume.update' } } },
      settingsEditors: { podman: { fields: [{ key: 'readOnlyVolumes', editor: 'list' }] } },
    } });
    else if (request.method === 'events.history') respond(socket, request.id, { events: [], oldestSeq: 1, latestSeq: 0, expired: false });
    else if (request.method === 'organization.settings.list') respond(socket, request.id, { groups: [{ namespace: 'podman', revision: 9, fields: [], values: { volumes: {}, volumeRegistrations: { pi: { destination: '/home/pi/.latest', readOnly: false } } }, defaults: {}, effective: { volumes: {}, volumeRegistrations: { pi: { destination: '/home/pi/.latest', readOnly: false } } }, overridden: [], restartRequired: [] }], facts: { cwd: '/project', dataDir: '/data', socketPath: '/socket', harnesses: [], plugins: [] } });
    else if (request.method === 'podman.volumes') respond(socket, request.id, { volumes: [{ name: 'pi', destination: '/home/pi/.stale', readOnly: false, ...(locked && { locked: 'Destination controlled by operator policy' }) }] });
    else if (request.method === 'podman.volume.update') { updates.push(request.params); respond(socket, request.id, { name: 'pi', destination: request.params.destination, readOnly: false }); }
  });
  const ui = terminalClient(mock.path, mock.directory); const { keys, visible, screen } = ui;
  try {
    await visible('volume-edit-root'); keys('e'); await visible('Modify agent');
    keys('\x1b[B'.repeat(11) + '\r'); await visible('Edit readOnlyVolumes · list / map');
    keys('m'); await visible('Edit server-wide destination for pi');
    expect(screen()).toContain('affects all agents');
    keys('\x15/home/pi/canceled\r'); await visible('Confirm destination update');
    expect(screen()).toContain('from /home/pi/.latest');
    keys('\x1b[B\r'); await visible('Edit readOnlyVolumes · list / map');
    expect(updates).toHaveLength(0);
    locked = true; keys('m'); await visible('Destination controlled by operator policy'); expect(updates).toHaveLength(0);
    locked = false; keys('m'); await visible('Edit server-wide destination for pi');
    keys('\x15/home/pi/.codex\r'); await visible('Confirm destination update');
    expect(screen()).toContain('volume-edit-root');
    keys('y'); await visible('Destination saved for future launches');
    expect(updates).toHaveLength(1);
    expect(updates[0]).toEqual({ name: 'pi', destination: '/home/pi/.codex', expectedRevision: 9 });
  } finally { await ui.close(); await mock.close(); }
}, 30_000);

test.each([
  ['RPC error', (socket: any, request: any) => send(socket, { kind: 'response', id: request.id, ok: false, error: { code: 'UNAVAILABLE', message: 'Podman volume discovery failed' } })],
  ['disconnect', (socket: any) => socket.destroy()],
] as const)('volume edit discovery %s keeps the agent draft when listVolumes fails', async (_label, failDiscovery) => {
  const root = agent('root', null, { name: 'volume-edit-error-root', settings: { harness: 'fixture', cwd: '/project', extensions: { podman: { readOnlyVolumes: ['pi'] } } } });
  const mock = await mockServer((socket, request) => {
    if (request.method === 'organization.snapshot') respond(socket, request.id, { seq: 0, agents: [root], operations: [], capabilities: {
      harnesses: ['fixture'], serverSettings: { version: 1, groups: [], endpoints: { list: 'organization.settings.list', get: 'organization.settings.get', update: 'organization.settings.update' } },
      plugins: { podman: { endpoints: { modify: 'podman.modify', volumes: 'podman.volumes', updateVolume: 'podman.volume.update' } } },
      settingsEditors: { podman: { fields: [{ key: 'readOnlyVolumes', editor: 'list' }] } },
    } });
    else if (request.method === 'events.history') respond(socket, request.id, { events: [], oldestSeq: 1, latestSeq: 0, expired: false });
    else if (request.method === 'podman.volumes') failDiscovery(socket, request);
  });
  const ui = terminalClient(mock.path, mock.directory); const { keys, visible, screen } = ui;
  try {
    await visible('volume-edit-error-root'); keys('e'); await visible('Modify agent');
    keys('\x1b[B'.repeat(11) + '\r'); await visible('Edit readOnlyVolumes · list / map'); await visible('pi');
    keys('m');
    await visible(_label === 'RPC error' ? 'Podman volume discovery failed' : 'Connection lost');
    expect(screen()).toContain('pi');
  } finally { await ui.close(); await mock.close(); }
}, 30_000);

test('server defaults volume list also exposes the explicit global destination edit action', async () => {
  const group: any = { namespace: 'podman', title: 'Podman containers', plugin: 'podman', version: 6, revision: 4,
    fields: [{ key: 'readOnlyVolumes', label: 'Read-only volumes', editor: 'list', choicesEndpoint: 'podman.choices.volumes.ro', effect: 'future-launch' }],
    defaults: { readOnlyVolumes: ['pi'] }, values: { readOnlyVolumes: ['pi'], volumes: {}, volumeRegistrations: { pi: { destination: '/home/pi/.pi', readOnly: false } } }, effective: { readOnlyVolumes: ['pi'], volumes: {}, volumeRegistrations: { pi: { destination: '/home/pi/.pi', readOnly: false } } }, overridden: [], restartRequired: [] };
  const updates: any[] = [];
  const mock = await mockServer((socket, request) => {
    if (request.method === 'organization.snapshot') respond(socket, request.id, { seq: 0, agents: [], operations: [], capabilities: {
      serverSettings: { version: 1, groups: [], endpoints: { list: 'organization.settings.list', get: 'organization.settings.get', update: 'organization.settings.update' } },
      plugins: { podman: { endpoints: { volumes: 'podman.volumes', updateVolume: 'podman.volume.update' } } },
    } });
    else if (request.method === 'events.history') respond(socket, request.id, { events: [], oldestSeq: 1, latestSeq: 0, expired: false });
    else if (request.method === 'organization.settings.list') respond(socket, request.id, { groups: [group], facts: { cwd: '/project', dataDir: '/data', socketPath: '/socket', harnesses: [], plugins: [] } });
    else if (request.method === 'podman.volumes') respond(socket, request.id, { volumes: [{ name: 'pi', destination: '/home/pi/.pi', readOnly: false }] });
    else if (request.method === 'podman.volume.update') { updates.push(request.params); respond(socket, request.id, { name: 'pi', destination: request.params.destination }); }
  });
  const ui = terminalClient(mock.path, mock.directory); const { keys, visible } = ui;
  try {
    await visible('connected'); keys('v'); keys('s'); await visible('Podman containers');
    keys('\x1b[B\r'); await visible('server-wide');
    keys('\r'); await visible('Edit Read-only volumes · list / map');
    keys('m'); await visible('Edit server-wide destination for pi');
    keys('\x15/home/pi/global\r'); await visible('Confirm destination update'); keys('y');
    await visible('Destination saved for future launches');
    expect(updates[0]).toEqual({ name: 'pi', destination: '/home/pi/global', expectedRevision: 4 });
  } finally { await ui.close(); await mock.close(); }
}, 30_000);

test('terminal users can select a newly created host volume and register its container destination', async () => {
  const root = agent('root', null, { name: 'host-volume-root', settings: { harness: 'fixture', cwd: '/project', extensions: { podman: { readWriteDirs: ['/project'], readOnlyVolumes: [], readWriteVolumes: [] } } } });
  const registrations: any[] = [], changes: any[] = [];
  const mock = await mockServer((socket, request) => {
    if (request.method === 'organization.snapshot') respond(socket, request.id, { seq: 0, agents: [root], operations: [], capabilities: { harnesses: ['fixture'], plugins: { podman: { endpoints: { modify: 'podman.modify', volumes: 'podman.volumes', configureVolume: 'podman.volume.configure' } } } } });
    else if (request.method === 'events.history') respond(socket, request.id, { events: [], latestSeq: 0 });
    else if (request.method === 'podman.volumes') respond(socket, request.id, { volumes: [{ name: 'pi-host', readOnly: false }] });
    else if (request.method === 'podman.volume.configure') {
      registrations.push(request.params);
      if (request.params.destination === '/usr') send(socket, { kind: 'response', id: request.id, ok: false, error: { code: 'FORBIDDEN', message: 'Protected container runtime path' } });
      else respond(socket, request.id, { ...request.params, readOnly: false });
    } else if (request.method === 'agent.modify') { changes.push(request.params); respond(socket, request.id, operation('completed')); }
  });
  const ui = terminalClient(mock.path, mock.directory); const { keys, visible, screen } = ui;
  try {
    await visible('host-volume-root'); keys('e'); await visible('Modify agent');
    keys('\x1b[B'.repeat(11) + '\r'); await visible('Edit readOnlyVolumes · list / map');
    keys('a'); await visible('pi-host → (choose container destination)');
    keys('\r'); await visible('Container destination · pi-host');
    keys('/usr\r'); await visible('Protected container runtime path'); expect(screen()).toContain('/usr');
    keys('\x15/home/pi/.pi\r'); await visible('Edit readOnlyVolumes · list / map');
    expect(registrations).toEqual([{ name: 'pi-host', destination: '/usr' }, { name: 'pi-host', destination: '/home/pi/.pi' }]);
    expect(changes).toHaveLength(0); // Destination registration is not an agent grant.
    keys('S'); await visible('Modify agent'); keys('S'); await waitFor(() => changes.length === 1);
    expect(changes[0].settings.extensions.podman.readOnlyVolumes).toEqual(['pi-host']);
    expect(changes[0].settings.extensions.podman.readWriteDirs).toEqual(['/project']);
  } finally { await ui.close(); await mock.close(); }
}, 30_000);
