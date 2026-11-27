import { expect, test } from 'vitest';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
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
  const readFrame = () => {
    const screen = client.screen();
    const lines = screen.split('\n');
    const row = lines.findIndex((_, index) => client.cell(index, 0)?.getBgColor() === 4);
    const selected = row < 0 ? '' : (lines[row] ?? '').trim();
    return { screen, selected, row, identity: `${row}:${selected}` };
  };
  const metadataAll = (frame: ReturnType<typeof readFrame>) => /^\[(?: |x|~)\] All · METADATA \/ PLUGIN STATE$/.test(frame.selected);
  const oversizedUnchecked = (frame: ReturnType<typeof readFrame>) => frame.selected.startsWith(`[ ] ${'x'.repeat(32)}`);
  const waitForFrame = async (
    before: ReturnType<typeof readFrame>,
    description: string,
    predicate: (frame: ReturnType<typeof readFrame>) => boolean,
    changed: 'selection' | 'screen' = 'selection',
  ) => {
    let latest = before;
    try {
      await waitFor(() => {
        latest = readFrame();
        const transitioned = changed === 'selection' ? latest.identity !== before.identity : latest.screen !== before.screen;
        return transitioned && predicate(latest);
      }, 5000);
    } catch {
      throw new Error(`Timed out waiting for ${description}.\nBefore frame:\n${before.screen}\nLatest frame:\n${latest.screen}\nDiagnostics:\n${client.diagnostics()}`);
    }
    return latest;
  };
  const waitForScreen = (before: ReturnType<typeof readFrame>, text: string) =>
    waitForFrame(before, `screen containing ${text}`, frame => frame.screen.includes(text), 'screen');
  try {
    let frame = readFrame();
    try { await waitFor(() => {
      frame = readFrame();
      return /^root(?:\s|$)/.test(frame.selected);
    }); } catch { throw new Error(`Selected root readiness gate failed:\n${frame.screen}\n${client.diagnostics()}`); }

    let before = frame;
    client.keys('a'); frame = await waitForScreen(before, 'Agent actions · root');
    before = frame;
    client.keys('i'); frame = await waitForScreen(before, 'Agent info · root');
    before = frame;
    client.keys('f'); frame = await waitForScreen(before, 'Agent Info visibility · all agents · CLIENT ONLY');

    for (let i = 0; i < 100 && !metadataAll(frame); i++) {
      before = frame;
      client.keys('\u001b[B');
      frame = await waitForFrame(before, 'the next picker row while locating Metadata All', candidate => candidate.identity !== before.identity);
    }
    expect(metadataAll(frame), `Expected exact Metadata All selection.\n${frame.screen}\n${client.diagnostics()}`).toBe(true);

    before = frame;
    client.keys('\u001b[B');
    frame = await waitForFrame(before, 'the clipped oversized field row unchecked', oversizedUnchecked);
    const uncheckedFieldIdentity = frame.identity;
    expect(oversizedUnchecked(frame)).toBe(true);
    expect(frame.selected.startsWith('[ ] ')).toBe(true);
    expect(frame.screen).not.toContain(`Agent Info path exceeds ${MAX_AGENT_INFO_PATH_LENGTH} characters`);

    before = frame;
    client.keys(' ');
    frame = await waitForFrame(before, 'overflow notice with picker and same oversized field still unchecked', candidate =>
      candidate.screen.includes(`Agent Info path exceeds ${MAX_AGENT_INFO_PATH_LENGTH} characters`)
      && candidate.screen.includes('Agent Info visibility · all agents · CLIENT ONLY')
      && candidate.identity === uncheckedFieldIdentity
      && oversizedUnchecked(candidate), 'screen');
    expect(frame.screen).toContain(`Agent Info path exceeds ${MAX_AGENT_INFO_PATH_LENGTH} characters`);
    expect(frame.screen).toContain('Agent Info visibility · all agents · CLIENT ONLY');
    expect(oversizedUnchecked(frame)).toBe(true);

    before = frame;
    client.keys('\u001b[A');
    frame = await waitForFrame(before, 'return to the exact Metadata All row', metadataAll);
    expect(metadataAll(frame)).toBe(true);
    before = frame;
    client.keys('\u001b[B');
    frame = await waitForFrame(before, 'return to the same oversized field unchecked', oversizedUnchecked);
    expect(oversizedUnchecked(frame)).toBe(true);
    expect(frame.selected.startsWith('[ ] ')).toBe(true);
    expect(frame.screen).toContain('Agent Info visibility · all agents · CLIENT ONLY');
  } finally { await client.close(); await mock.close(); }
}, 20_000);

test('category All follows displayed state and preserves its selected row and viewport anchor', async () => {
  const env = Object.fromEntries(Array.from({ length: 42 }, (_, index) => [`VAR_${index}`, `value-${index}`]));
  const fixture = agent('root', null, { settings: {
    harness: 'fixture', model: 'fixture-model', cwd: '/work', env,
    extensions: { generic: { first: 'one', second: 'two' } },
  } });
  const mock = await mockServer((socket, request) => {
    if (request.method === 'organization.snapshot') respond(socket, request.id, { seq: 0, agents: [fixture], operations: [] });
    else if (request.method === 'events.history') respond(socket, request.id, { events: [], oldestSeq: 0, latestSeq: 0, expired: false });
  });
  const client = terminalClient(mock.path, mock.directory);
  const readFrame = () => {
    const screen = client.screen();
    const lines = screen.split('\n');
    const row = lines.findIndex((_, index) => client.cell(index, 0)?.getBgColor() === 4);
    const selected = row < 0 ? '' : (lines[row] ?? '').trim();
    return {
      screen, selected, row,
      identity: `${row}:${selected.replace(/^\[(?: |x|~)\]\s*/, '')}`,
      viewportAnchor: screen.replace(/\[(?: |x|~)\]/g, '[ ]'),
    };
  };
  const isExtensionAll = (frame: ReturnType<typeof readFrame>, checked: ' ' | 'x' | '~') =>
    frame.selected === `[${checked}] All · EXTENSION · generic`;
  const extensionFieldsAre = (frame: ReturnType<typeof readFrame>, firstChecked: ' ' | 'x', secondChecked: ' ' | 'x') => {
    const rows = frame.screen.split('\n').map(line => line.trim());
    return rows.includes(`[${firstChecked}] first`) && rows.includes(`[${secondChecked}] second`);
  };
  const waitForFrame = async (
    before: ReturnType<typeof readFrame>,
    description: string,
    predicate: (frame: ReturnType<typeof readFrame>) => boolean,
    change: 'selection' | 'screen' = 'selection',
  ) => {
    let latest = before;
    try {
      await waitFor(() => {
        latest = readFrame();
        const transitioned = change === 'selection' ? latest.identity !== before.identity : latest.screen !== before.screen;
        return transitioned && predicate(latest);
      }, 5000);
    } catch {
      throw new Error(`Timed out waiting for ${description}.\nBefore frame:\n${before.screen}\nLatest frame:\n${latest.screen}\nDiagnostics:\n${client.diagnostics()}`);
    }
    return latest;
  };
  const waitForScreen = (before: ReturnType<typeof readFrame>, text: string) =>
    waitForFrame(before, `screen containing ${text}`, frame => frame.screen.includes(text), 'screen');
  try {
    let frame = readFrame();
    try { await waitFor(() => {
      frame = readFrame();
      return /^root(?:\s|$)/.test(frame.selected);
    }); } catch { throw new Error(`Selected root readiness gate failed:\n${frame.screen}\n${client.diagnostics()}`); }

    let before = frame;
    client.keys('a'); frame = await waitForScreen(before, 'Agent actions · root');
    before = frame;
    client.keys('i'); frame = await waitForScreen(before, 'Agent info · root');
    before = frame;
    client.keys('f'); frame = await waitForScreen(before, 'Agent Info visibility · all agents · CLIENT ONLY');
    for (let index = 0; index < 100 && !isExtensionAll(frame, ' '); index++) {
      before = frame;
      client.keys('\u001b[B');
      frame = await waitForFrame(before, 'next highlighted picker row while locating extension All', candidate => candidate.identity !== before.identity);
    }
    expect(isExtensionAll(frame, ' '), `Expected unchecked extension All row.\n${frame.screen}\n${client.diagnostics()}`).toBe(true);

    before = frame;
    client.keys('\u001b[B');
    frame = await waitForFrame(before, 'unchecked first extension field', candidate => candidate.selected === '[ ] first');
    const fieldAnchor = frame.viewportAnchor;
    before = frame;
    client.keys(' ');
    frame = await waitForFrame(before, 'first field checked while selection and viewport stay fixed', candidate =>
      candidate.selected === '[x] first' && candidate.identity === before.identity && candidate.viewportAnchor === fieldAnchor, 'screen');

    before = frame;
    client.keys('\u001b[B');
    frame = await waitForFrame(before, 'unchecked second extension field after scrolling it into view', candidate => candidate.selected === '[ ] second');
    expect(extensionFieldsAre(frame, 'x', ' '), `Both extension fields must be physically visible before returning to All.\n${frame.screen}\n${client.diagnostics()}`).toBe(true);
    const bothFieldsAnchor = frame.viewportAnchor;

    before = frame;
    client.keys('\u001b[A');
    frame = await waitForFrame(before, 'first extension field while returning to All without scrolling', candidate => candidate.selected === '[x] first');
    expect(frame.viewportAnchor).toBe(bothFieldsAnchor);
    before = frame;
    client.keys('\u001b[A');
    frame = await waitForFrame(before, 'extension All becomes mixed with both fields visible and viewport stable', candidate =>
      isExtensionAll(candidate, '~') && extensionFieldsAre(candidate, 'x', ' ')
      && candidate.viewportAnchor === bothFieldsAnchor);
    expect(frame.viewportAnchor).toBe(bothFieldsAnchor);
    const allIdentity = frame.identity;
    const allViewportAnchor = frame.viewportAnchor;
    before = frame;
    client.keys(' ');
    frame = await waitForFrame(before, 'All on with both fields checked and selected All row and viewport anchor stable', candidate =>
      isExtensionAll(candidate, 'x') && extensionFieldsAre(candidate, 'x', 'x')
      && candidate.identity === allIdentity && candidate.viewportAnchor === allViewportAnchor, 'screen');
    before = frame;
    client.keys(' ');
    frame = await waitForFrame(before, 'All off with both fields unchecked and selected All row and viewport anchor stable', candidate =>
      isExtensionAll(candidate, ' ') && extensionFieldsAre(candidate, ' ', ' ')
      && candidate.identity === allIdentity && candidate.viewportAnchor === allViewportAnchor, 'screen');
    expect(frame.screen).toContain('Agent Info visibility · all agents · CLIENT ONLY');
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

test('Agent Info visibility opens from Agent Info and Settings, not the tree shortcut', async () => {
  const fixture = agent('root');
  const mock = await mockServer((socket, request) => {
    if (request.method === 'organization.snapshot') respond(socket, request.id, { seq: 0, agents: [fixture], operations: [] });
    else if (request.method === 'events.history') respond(socket, request.id, { events: [], oldestSeq: 0, latestSeq: 0, expired: false });
  });
  const client = terminalClient(mock.path, mock.directory);
  const readScreen = () => client.screen();
  const waitForFrame = async (before: string, description: string, predicate: (screen: string) => boolean) => {
    let latest = before;
    try {
      await waitFor(() => {
        latest = readScreen();
        return latest !== before && predicate(latest);
      }, 5000);
    } catch {
      throw new Error(`Timed out waiting for ${description}.\nBefore frame:\n${before}\nLatest frame:\n${latest}\nDiagnostics:\n${client.diagnostics()}`);
    }
    return latest;
  };
  try {
    try { await waitFor(() => client.screen().split('\n').some((line, row) => /^\s*root(?:\s|$)/.test(line) && client.cell(row, 0)?.getBgColor() === 4)); }
    catch { throw new Error(`Selected root readiness gate failed:\n${client.diagnostics()}`); }

    let before = readScreen();
    client.keys('f');
    client.keys('?');
    let frame = await waitForFrame(before, 'acknowledged tree help after f is a no-op', screen => screen.includes('Keys · tree'));
    expect(frame).not.toMatch(/(?:^|\n)\s*f\s+Agent Info visibility/m);
    before = frame;
    client.keys('\x1b');
    frame = await waitForFrame(before, 'return from tree help to the tree frame', screen => screen.includes('Enter prompt') && !screen.includes('Keys ·'));

    before = frame;
    client.keys('i');
    frame = await waitForFrame(before, 'Agent Info opened from the tree', screen => screen.includes('Agent info · root'));
    before = frame;
    client.keys('f');
    frame = await waitForFrame(before, 'picker opened from Agent Info', screen => screen.includes('Agent Info visibility · all agents · CLIENT ONLY'));
    before = frame;
    client.keys('\x1b');
    frame = await waitForFrame(before, 'return from picker to Agent Info', screen => screen.includes('Agent info · root') && !screen.includes('Agent Info visibility · all agents'));
    before = frame;
    client.keys('\x1b');
    frame = await waitForFrame(before, 'return from Agent Info to the tree', screen => screen.includes('Enter prompt') && !screen.includes('Agent info · root'));

    before = frame;
    client.keys('v');
    frame = await waitForFrame(before, 'Settings menu from the tree', screen => screen.includes('View settings'));
    expect(frame).toContain('f  Agent Info visibility (CLIENT ONLY)');
    before = frame;
    client.keys('f');
    frame = await waitForFrame(before, 'picker opened from Settings', screen => screen.includes('Agent Info visibility · all agents · CLIENT ONLY'));
  } finally { await client.close(); await mock.close(); }
}, 20_000);

test('opening and saving Agent Info fields leaves legacy visibility rules unchanged', async () => {
  const fixture = agent('root', null, { settings: {
    harness: 'fixture', model: 'fixture-model', cwd: '/work',
    extensions: { named: { value: 'extension-value' } },
  } });
  const mock = await mockServer((socket, request) => {
    if (request.method === 'organization.snapshot') respond(socket, request.id, { seq: 0, agents: [fixture], operations: [] });
    else if (request.method === 'events.history') respond(socket, request.id, { events: [], oldestSeq: 0, latestSeq: 0, expired: false });
  });
  const configPath = join(mock.directory, 'config.json');
  const rules = [
    { path: '', scope: 'category', categoryId: 'workspace', visible: false },
    { path: '', scope: 'category', categoryId: 'extensions', visible: false },
    { path: '/settings/extensions', scope: 'subtree', visible: false },
  ];
  await writeFile(configPath, JSON.stringify({ levels: {}, agentInfoVisibleFields: rules }), 'utf8');
  const client = terminalClient(mock.path, mock.directory);
  const readScreen = () => client.screen();
  const waitForFrame = async (before: string, description: string, predicate: (screen: string) => boolean) => {
    let latest = before;
    try {
      await waitFor(() => {
        latest = readScreen();
        return latest !== before && predicate(latest);
      }, 5000);
    } catch {
      throw new Error(`Timed out waiting for ${description}.\nBefore frame:\n${before}\nLatest frame:\n${latest}\nDiagnostics:\n${client.diagnostics()}`);
    }
    return latest;
  };
  try {
    try { await waitFor(() => client.screen().split('\n').some((line, row) => /^\s*root(?:\s|$)/.test(line) && client.cell(row, 0)?.getBgColor() === 4)); }
    catch { throw new Error(`Selected root readiness gate failed:\n${client.diagnostics()}`); }
    let before = readScreen();
    client.keys('i');
    let frame = await waitForFrame(before, 'Agent Info summary', screen => screen.includes('Agent info · root'));
    before = frame;
    client.keys('f');
    frame = await waitForFrame(before, 'Agent Info fields picker', screen => screen.includes('Agent Info visibility · all agents · CLIENT ONLY'));
    before = frame;
    client.keys('s');
    frame = await waitForFrame(before, 'return to Agent Info after saving without changes', screen =>
      screen.includes('Agent info · root') && !screen.includes('Agent Info visibility · all agents'));
    expect(frame).toContain('Agent info · root');
    await client.visible('Saved');
    const saved = JSON.parse(await readFile(configPath, 'utf8'));
    expect(saved.agentInfoVisibleFields).toEqual(rules);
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
