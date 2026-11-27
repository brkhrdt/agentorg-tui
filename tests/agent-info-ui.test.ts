import { expect, test } from 'vitest';
import { agent, event, mockServer, respond, send, waitFor } from './helpers.js';
import { MAX_AGENT_INFO_PATH_LENGTH } from '../src/agent-info-settings.js';
import { terminalClient } from './terminal.js';

test('agent info: direct/contextual access, JSON, scrolling, live identity and back navigation', async () => {
  let seq = 0;
  let root = agent('root', null, {
    name: 'coordinator', sessionId: 'root-session', sessionNumber: 3,
    settings: { harness: 'fixture', env: Object.fromEntries(Array.from({ length: 60 }, (_, i) => [`VAR_${i}`, `value-${i}`])) },
    metadata: { longValue: 'x'.repeat(250) + 'WRAPPED_END' },
    futureField: 'TAIL_ORIGINAL',
  });
  const worker = agent('worker', 'root', { sessionId: 'worker-session', sessionNumber: 1, settings: { harness: 'fixture', env: { VAR_0: 'worker-value-0' } } });
  let agents = [root, worker];
  const requests: string[] = [];
  const mock = await mockServer((socket, request) => {
    requests.push(request.method);
    if (request.method === 'organization.snapshot') respond(socket, request.id, { seq, agents, operations: [] });
    else if (request.method === 'events.history') respond(socket, request.id, { events: [], oldestSeq: 0, latestSeq: seq, expired: false });
  });
  const client = terminalClient(mock.path, mock.directory);
  const visibleField = async (label: string, value: string) => {
    const esc = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    await waitFor(() => new RegExp(`${esc(label)}:\\s*${esc(value)}`).test(client.screen()));
  };
  const checkpoints: string[] = [];
  const capture = (label: string) => checkpoints.push(`${label}\n${client.diagnostics()}`);
  const update = (patch: Partial<typeof root>) => {
    root = { ...root, ...patch }; agents = [root, worker];
    for (const socket of mock.sockets) send(socket, event(++seq, 'agent.modified', root));
  };
  try {
    await client.visible('  worker');
    client.keys('\x1b[B'); await waitFor(() => client.cell(3, 0)?.getBgColor() === 4);
    client.keys('i'); await client.visible('Agent info · worker');
    client.keys('a'); await visibleField('Session ID', 'worker-session'); await visibleField('env.VAR_0', 'worker-value-0');
    expect(client.screen()).not.toContain('root-session');
    client.keys('\x1b'); await client.visible('LATEST TRACKED EVENT');
    client.keys('\x1b[A'); await waitFor(() => client.cell(2, 0)?.getBgColor() === 4);
    client.keys('a'); await client.visible('Agent actions · coordinator');
    await client.visible('i  View all agent info');
    client.keys('i'); await client.visible('Agent info · coordinator');
    client.keys('a'); await visibleField('Session ID', 'root-session');
    await visibleField('env.VAR_0', 'value-0'); // Confirm Show All is active before the JSON round-trip.
    await client.visible('PgUp/PgDn page'); capture('show-all summary before raw JSON');
    expect(client.screen()).not.toContain('Enter open');
    client.keys('j'); await client.visible('"parentId": null'); capture('raw JSON after j');
    client.keys('\x1b[F'); await client.visible('"sessionId": "root-session"'); capture('raw JSON after End');
    client.keys('j'); await client.visible('@coordinator'); capture('summary after j');
    await visibleField('env.VAR_0', 'value-0');
    client.keys('\x1b[6~');
    try { await waitFor(() => /VAR_20:\s+value-20/.test(client.screen())); }
    catch { throw new Error(`Missing VAR_20 after PgDn; checkpoints:\n${checkpoints.join('\n---\n')}\nAfter PgDn:\n${client.diagnostics()}`); }
    expect(client.screen()).not.toContain('@coordinator');
    client.keys('\x1b[F'); await client.visible('TAIL_ORIGINAL');
    await client.visible('WRAPPED_END');
    update({ name: 'renamed-live', revision: 2, sessionId: 'new-session', futureField: 'TAIL_UPDATED' });
    await client.visible('Agent info · renamed-live');
    await client.visible('TAIL_UPDATED'); // A refresh must not jump back to the top.
    expect(client.screen()).not.toContain('@renamed-live');
    client.keys('?'); await client.visible('Keys · agent-info');
    client.keys('\x1b'); await client.visible('TAIL_UPDATED');
    client.keys('\x1b[H'); await client.visible('@renamed-live');
    await visibleField('Revision', '2'); await visibleField('Session ID', 'new-session');
    client.keys('\x1b'); await client.visible('Agent actions · renamed-live');
    client.keys('\r'); await client.visible('Agent info · renamed-live'); // Restore the info menu selection.
    await client.visible('fields hidden · a show all · f choose fields');
    expect(client.screen()).not.toContain('0 fields hidden · all fields shown temporarily');
    client.keys('a'); await visibleField('Removed', 'null');
    update({ removedAt: 'archive-time', state: 'stopped' });
    await visibleField('Removed', 'archive-time'); // Keep the inspected ID even when it leaves the tree.
    agents = [worker];
    const snapshots = requests.filter(method => method === 'organization.snapshot').length;
    for (const socket of mock.sockets) send(socket, event(++seq, 'agent.session_replaced', {}));
    await waitFor(() => requests.filter(method => method === 'organization.snapshot').length > snapshots);
    await client.visible('Agent root is no longer in the current snapshot.');
    expect(client.screen()).not.toContain('worker-session');
    expect(requests.every(method => ['organization.snapshot', 'events.history'].includes(method))).toBe(true);
  } finally { await client.close(); await mock.close(); }
}, 20_000);

test('selecting extension All saves and applies visibility to another agent\'s future field', async () => {
  const fixture = agent('root', null, { settings: { harness: 'fixture', model: 'fixture-model', extensions: { invented_extension: { nested: { flag: 'fixture-secret' } } } } });
  let seq = 0;
  let second = agent('second', 'root', { settings: { extensions: { invented_extension: { existingField: 'second-existing-secret' } } } });
  const mock = await mockServer((socket, request) => {
    if (request.method === 'organization.snapshot') respond(socket, request.id, { seq, agents: [fixture, second], operations: [] });
    else if (request.method === 'events.history') respond(socket, request.id, { events: [], oldestSeq: 0, latestSeq: 0, expired: false });
  });
  const client = terminalClient(mock.path, mock.directory);
  const selectedRowText = () => {
    const lines = client.screen().split('\n');
    const row = lines.findIndex((line, index) => client.cell(index, 0)?.getBgColor() === 4);
    return row < 0 ? '' : lines[row] ?? '';
  };
  const selectedLine = (label: string) => selectedRowText().includes(label);
  const selectRowBelowCurrent = async (label: string) => {
    for (let i = 0; i < 100 && !selectedLine(label); i++) {
      const before = selectedRowText();
      client.keys('\u001b[B');
      await waitFor(() => selectedRowText() !== before, 100).catch(() => {});
    }
    expect(selectedLine(label), `selected row: ${label}\n${client.diagnostics()}`).toBe(true);
  };
  try {
    try { await waitFor(() => client.screen().split('\n').some((line, row) => /^\s*root(?:\s|$)/.test(line) && client.cell(row, 0)?.getBgColor() === 4)); }
    catch { throw new Error(`Selected root readiness gate failed:\n${client.diagnostics()}`); }
    client.keys('a'); await client.visible('Agent actions · root');
    client.keys('i');
    try { await client.visible('Agent info · root'); }
    catch { throw new Error(`Agent Info did not open after selected root row was ready:\n${client.diagnostics()}`); }
    client.keys('f'); await client.visible('Agent Info visibility · all agents · CLIENT ONLY');
    await client.visible('All · OVERVIEW');
    await waitFor(() => selectedLine('All · OVERVIEW'));
    const firstAll = selectedRowText();
    client.keys('\u001b[B');
    await waitFor(() => selectedRowText() !== firstAll);
    expect(selectedRowText()).not.toContain('──');
    expect(selectedRowText()).not.toContain('All ·');
    client.keys('\x1b[A');
    await waitFor(() => selectedLine('All · OVERVIEW'));
    client.keys('?'); await client.visible('Keys · agent-info-fields');
    client.keys('\u001b[B'); await client.visible('Keys · agent-info-fields');
    client.keys('\x1b'); await client.visible('Agent Info visibility · all agents · CLIENT ONLY');
    await selectRowBelowCurrent('All · EXTENSION · invented_extension');
    expect(selectedLine('All · EXTENSION · invented_extension')).toBe(true);
    client.keys(' ');
    await waitFor(() => selectedLine('[x] All · EXTENSION · invented_extension'));
    client.keys('s'); await client.visible('Agent info · root');
    await client.visible('fixture-secret');
    client.keys('f'); await client.visible('Agent Info visibility · all agents · CLIENT ONLY');
    await waitFor(() => selectedLine('All · OVERVIEW'));
    await selectRowBelowCurrent('All · EXTENSION · invented_extension');
    expect(selectedLine('[x] All · EXTENSION · invented_extension')).toBe(true);
    client.keys('\x1b'); await client.visible('Agent info · root');
    client.keys('\x1b'); await client.visible('Agent actions · root');
    client.keys('\x1b'); await client.visible('Enter prompt  c chat');
    client.keys('\u001b[B');
    await waitFor(() => selectedLine('second'));
    client.keys('a'); await client.visible('Agent actions · second');
    client.keys('i'); await client.visible('Agent info · second');
    await client.visible('second-existing-secret');
    expect(client.screen()).not.toContain('second-only-secret');
    second = { ...second, revision: second.revision + 1, settings: { ...second.settings, extensions: { invented_extension: { existingField: 'second-existing-secret', futureField: 'second-only-secret' } } } };
    for (const socket of mock.sockets) send(socket, event(++seq, 'agent.modified', second, { agentId: 'second', generation: second.generation }));
    await client.visible('second-only-secret');
  } finally { await client.close(); await mock.close(); }
}, 20_000);

test('oversized Info field toggle reports a notice without changing the draft or leaving the picker', async () => {
  const key = 'x'.repeat(MAX_AGENT_INFO_PATH_LENGTH - 9); // /metadata/ + key is one character over the persisted path limit.
  const fixture = agent('root', null, { metadata: { [key]: 'large-path-value' } });
  const mock = await mockServer((socket, request) => {
    if (request.method === 'organization.snapshot') respond(socket, request.id, { seq: 0, agents: [fixture], operations: [] });
    else if (request.method === 'events.history') respond(socket, request.id, { events: [], oldestSeq: 0, latestSeq: 0, expired: false });
  });
  const client = terminalClient(mock.path, mock.directory);
  const selectedRowText = () => {
    const lines = client.screen().split('\n');
    const row = lines.findIndex((line, index) => client.cell(index, 0)?.getBgColor() === 4);
    return row < 0 ? '' : lines[row] ?? '';
  };
  const selectRowBelowCurrent = async (label: string) => {
    for (let i = 0; i < 100 && !selectedRowText().includes(label); i++) {
      const before = selectedRowText();
      client.keys('\u001b[B');
      await waitFor(() => selectedRowText() !== before, 100).catch(() => {});
    }
    expect(selectedRowText(), `selected row: ${label}\n${client.diagnostics()}`).toContain(label);
  };
  try {
    try { await waitFor(() => client.screen().split('\n').some((line, row) => /^\s*root(?:\s|$)/.test(line) && client.cell(row, 0)?.getBgColor() === 4)); }
    catch { throw new Error(`Selected root readiness gate failed:\n${client.diagnostics()}`); }
    client.keys('a'); await client.visible('Agent actions · root');
    client.keys('i'); await client.visible('Agent info · root');
    client.keys('f'); await client.visible('Agent Info visibility · all agents · CLIENT ONLY');
    await selectRowBelowCurrent('All · METADATA / PLUGIN STATE');
    client.keys('\u001b[B');
    await waitFor(() => selectedRowText().includes('[ ] '));
    const uncheckedRow = selectedRowText();
    client.keys(' ');
    await client.visible(`Agent Info path exceeds ${MAX_AGENT_INFO_PATH_LENGTH} characters`);
    await client.visible('Agent Info visibility · all agents · CLIENT ONLY');
    client.keys('\u001b[B'); await waitFor(() => selectedRowText() !== uncheckedRow);
    client.keys('\u001b[A'); await waitFor(() => selectedRowText().includes('[ ] '));
    expect(selectedRowText()).toBe(uncheckedRow);
    expect(client.screen()).toContain('Agent Info visibility · all agents · CLIENT ONLY');
  } finally { await client.close(); await mock.close(); }
}, 20_000);

test('diagnostic: key handling in the empty tree is distinct from post-readiness routing', async () => {
  const fixture = agent('root');
  let released = false;
  const pendingSnapshots: Array<() => void> = [];
  const mock = await mockServer((socket, request) => {
    if (request.method === 'organization.snapshot') {
      const sendSnapshot = () => respond(socket, request.id, { seq: 0, agents: [fixture], operations: [] });
      if (released) sendSnapshot(); else pendingSnapshots.push(sendSnapshot);
    } else if (request.method === 'events.history') respond(socket, request.id, { events: [], oldestSeq: 0, latestSeq: 0, expired: false });
  });
  const client = terminalClient(mock.path, mock.directory);
  try {
    await client.visible('No active agents.');
    client.keys('a'); await client.visible('Create root');
    client.keys('?'); await client.visible('Keys · actions');
    client.keys('\x1b'); await client.visible('Agent actions · empty organization');
    client.keys('\x1b');
    try { await client.visible('i info  a actions'); }
    catch { throw new Error(`Failed to return to tree before early i input:\n${client.diagnostics()}`); }
    client.keys('i');
    client.keys('?'); await client.visible('Keys · tree'); // Proves the empty-tree `i` was processed as a no-op.
    client.keys('\x1b'); await client.visible('No active agents.');
    released = true;
    for (const sendSnapshot of pendingSnapshots.splice(0)) sendSnapshot();
    try { await waitFor(() => client.screen().split('\n').some((line, row) => /^\s*root(?:\s|$)/.test(line) && client.cell(row, 0)?.getBgColor() === 4)); }
    catch { throw new Error(`Root readiness gate failed after releasing snapshot:\n${client.diagnostics()}`); }
    const readyFrame = client.diagnostics();
    client.keys('i');
    try { await client.visible('Agent info · root'); }
    catch { throw new Error(`Post-readiness Agent Info routing failed. Selected root ready:\n${readyFrame}\nAfter i:\n${client.diagnostics()}`); }
  } finally { await client.close(); await mock.close(); }
}, 20_000);

test('empty organization actions advertise only available shortcuts', async () => {
  const mock = await mockServer((socket, request) => {
    if (request.method === 'organization.snapshot') respond(socket, request.id, { seq: 0, agents: [], operations: [] });
    else if (request.method === 'events.history') respond(socket, request.id, { events: [], oldestSeq: 0, latestSeq: 0, expired: false });
  });
  const client = terminalClient(mock.path, mock.directory);
  try {
    await client.visible('No active agents.');
    client.keys('a'); await client.visible('Create root');
    expect(client.screen()).not.toContain('i agent info');
    client.keys('?'); await client.visible('Keys · actions');
    expect(client.screen()).not.toContain('View all agent info');
  } finally { await client.close(); await mock.close(); }
});
