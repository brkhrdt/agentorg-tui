import { describe, expect, test, vi } from 'vitest';
import stripAnsi from 'strip-ansi';
import stringWidth from 'string-width';
import { chatGroups, clean, clip, eventText, renderEvent, renderTreeEvent } from '../src/render.js';
import { Settings } from '../src/settings.js';
import { IDLE_QUEUE_PRESENTATION_GRACE_MS, QueuedPromptPresentation, Store } from '../src/store.js';
import { renderTable } from '../src/table.js';
import { agent, event, operation } from './helpers.js';

describe('state and transcripts', () => {
  test('idle grace starts on matching queue admission; delayed queues surface after expiry', () => {
    vi.useFakeTimers();
    const onChange = vi.fn();
    const presentation = new QueuedPromptPresentation(onChange);
    try {
      const existing = { ...operation('queued'), id: 'existing', agentId: 'root', input: { text: 'new idle text' } };
      const skipped = presentation.deferIdleAdmission('root', 'new idle text', [existing]);
      const collision = { ...operation('queued'), id: 'collision', agentId: 'root', input: { text: 'new idle text' } };
      // Known queue prevents any idle grace, even if same-agent state is idle.
      expect(presentation.queuedCount('root', [existing, collision])).toBe(2);
      skipped.cancel();

      const idle = presentation.deferIdleAdmission('root', 'new idle text', []);
      const unrelated = { ...operation('queued'), id: 'unrelated', agentId: 'root', input: { text: 'other' } };
      expect(presentation.queuedCount('root', [unrelated])).toBe(1);
      vi.advanceTimersByTime(5000); // RPC admission has not arrived, so no grace has elapsed.
      expect(onChange).not.toHaveBeenCalled();
      const queued = { ...operation('queued'), id: 'idle-op', agentId: 'root', input: { text: 'new idle text' } };
      expect(presentation.queuedCount('root', [unrelated, queued])).toBe(1);
      idle.associate(queued); // exact RPC operation ID replaces the provisional text match
      expect(presentation.queuedCount('root', [unrelated, queued])).toBe(1);
      vi.advanceTimersByTime(IDLE_QUEUE_PRESENTATION_GRACE_MS);
      expect(onChange).toHaveBeenCalledTimes(1); // redraw makes a global-capacity wait visible
      expect(presentation.queuedCount('root', [unrelated, queued])).toBe(2);
    } finally {
      presentation.dispose();
      vi.useRealTimers();
    }
  });
  test('RPC ID corrects a provisional collision even if that provisional operation starts first', () => {
    vi.useFakeTimers();
    const presentation = new QueuedPromptPresentation();
    try {
      const store = new Store();
      store.install({ seq: 0, agents: [agent('root')], operations: [] });
      const admission = presentation.deferIdleAdmission('root', 'same text', []);
      const unrelated = { ...operation('queued'), id: 'unrelated-same-text', agentId: 'root', input: { text: 'same text' } };
      const intended = { ...operation('queued'), id: 'intended-op', agentId: 'root', input: { text: 'same text' } };
      store.ingest(event(1, 'operation.changed', unrelated));
      store.ingest(event(2, 'operation.changed', intended));
      expect(presentation.queuedCount('root', store.operations.values())).toBe(1); // provisional match
      store.ingest(event(3, 'operation.changed', { ...unrelated, status: 'running' }));
      expect(presentation.queuedCount('root', store.operations.values())).toBe(1); // provisional is unhidden, request remains pending
      admission.associate(intended); // RPC acknowledgement identifies the exact queued ID
      expect(presentation.queuedCount('root', store.operations.values())).toBe(0);
      vi.advanceTimersByTime(IDLE_QUEUE_PRESENTATION_GRACE_MS);
      expect(presentation.queuedCount('root', store.operations.values())).toBe(1);
    } finally {
      presentation.dispose();
      vi.useRealTimers();
    }
  });
  test('late RPC confirmation does not re-hide an expired ID; a different ID gets its own grace', () => {
    vi.useFakeTimers();
    const presentation = new QueuedPromptPresentation();
    try {
      const late = presentation.deferIdleAdmission('root', 'late', []);
      const provisional = { ...operation('queued'), id: 'provisional', agentId: 'root', input: { text: 'late' } };
      expect(presentation.queuedCount('root', [provisional])).toBe(0);
      vi.advanceTimersByTime(IDLE_QUEUE_PRESENTATION_GRACE_MS);
      expect(presentation.queuedCount('root', [provisional])).toBe(1);
      late.associate(provisional);
      expect(presentation.queuedCount('root', [provisional])).toBe(1); // same ID stays visible

      const separate = presentation.deferIdleAdmission('root', 'separate', []);
      const oldCandidate = { ...operation('queued'), id: 'old-candidate', agentId: 'root', input: { text: 'separate' } };
      expect(presentation.queuedCount('root', [provisional, oldCandidate])).toBe(1);
      vi.advanceTimersByTime(IDLE_QUEUE_PRESENTATION_GRACE_MS);
      expect(presentation.queuedCount('root', [provisional, oldCandidate])).toBe(2);
      const confirmed = { ...operation('queued'), id: 'confirmed-new-id', agentId: 'root', input: { text: 'separate' } };
      separate.associate(confirmed);
      expect(presentation.queuedCount('root', [provisional, oldCandidate, confirmed])).toBe(2); // old visible, new ID gets fresh grace
      vi.advanceTimersByTime(IDLE_QUEUE_PRESENTATION_GRACE_MS);
      expect(presentation.queuedCount('root', [provisional, oldCandidate, confirmed])).toBe(3);
    } finally {
      presentation.dispose();
      vi.useRealTimers();
    }
  });
  test('different RPC ID receives a fresh full grace after provisional matching', () => {
    vi.useFakeTimers();
    const presentation = new QueuedPromptPresentation();
    try {
      const admission = presentation.deferIdleAdmission('root', 'same', []);
      const provisional = { ...operation('queued'), id: 'provisional-A', agentId: 'root', input: { text: 'same' } };
      const confirmed = { ...operation('queued'), id: 'confirmed-B', agentId: 'root', input: { text: 'same' } };
      expect(presentation.queuedCount('root', [provisional])).toBe(0);
      vi.advanceTimersByTime(390);
      admission.associate(confirmed);
      expect(presentation.queuedCount('root', [confirmed])).toBe(0);
      vi.advanceTimersByTime(IDLE_QUEUE_PRESENTATION_GRACE_MS - 1);
      expect(presentation.queuedCount('root', [confirmed])).toBe(0);
      vi.advanceTimersByTime(1);
      expect(presentation.queuedCount('root', [confirmed])).toBe(1);
    } finally {
      presentation.dispose();
      vi.useRealTimers();
    }
  });
  test('idle admissions bind multiple IDs and retire on running, terminal, and rejection', () => {
    vi.useFakeTimers();
    const presentation = new QueuedPromptPresentation();
    try {
      const store = new Store();
      store.install({ seq: 0, agents: [agent('root')], operations: [] });
      const a = presentation.deferIdleAdmission('root', 'A', store.operations.values());
      const b = presentation.deferIdleAdmission('root', 'B', store.operations.values());
      const opA = { ...operation('queued'), id: 'op-A', agentId: 'root', input: { text: 'A' } };
      const opB = { ...operation('queued'), id: 'op-B', agentId: 'root', input: { text: 'B' } };
      store.ingest(event(1, 'operation.changed', opA));
      store.ingest(event(2, 'operation.changed', opB));
      expect(presentation.queuedCount('root', store.operations.values())).toBe(0);
      a.associate({ ...opA, status: 'running' });
      store.ingest(event(3, 'operation.changed', { ...opA, status: 'running' }));
      expect(presentation.queuedCount('root', store.operations.values())).toBe(0); // B only remains queued, and is suppressed
      b.associate(opB);
      store.ingest(event(4, 'operation.changed', { ...opB, status: 'completed' }));
      const later = { ...operation('queued'), id: 'later', agentId: 'root', input: { text: 'later' } };
      store.ingest(event(5, 'operation.changed', later));
      expect(presentation.queuedCount('root', store.operations.values())).toBe(1);
      expect(vi.getTimerCount()).toBe(0); // running/terminal cleanup cancels both admission timers

      const rejected = presentation.deferIdleAdmission('root', 'rejected', []);
      rejected.cancel();
      const unrelated = { ...operation('queued'), id: 'unrelated', agentId: 'root', input: { text: 'unrelated' } };
      expect(presentation.queuedCount('root', [unrelated])).toBe(1);
      // Busy Alt+Enter does not call deferIdleAdmission and is immediately visible.
      expect(new QueuedPromptPresentation().queuedCount('root', [unrelated])).toBe(1);
    } finally {
      presentation.dispose();
      vi.useRealTimers();
    }
  });
  test('queued prompt counts follow live operation transitions and resist stale snapshots', () => {
    const store = new Store();
    const first = { ...operation('queued'), id: 'first', agentId: 'root' };
    const second = { ...operation('queued'), id: 'second', agentId: 'root' };
    store.install({ seq: 0, agents: [agent('root')], operations: [first, second] });
    expect(store.queuedPromptCount('root')).toBe(2);
    store.putOperation({ ...first, status: 'running', cancelRequested: true });
    expect(store.queuedPromptCount('root')).toBe(1);
    store.install({ seq: 0, agents: [agent('root')], operations: [first, second] });
    expect(store.queuedPromptCount('root')).toBe(1);
    expect(store.operations.get('first')).toMatchObject({ status: 'running', cancelRequested: true });
    store.ingest(event(2, 'operation.changed', { ...second, status: 'completed' }));
    expect(store.queuedPromptCount('root')).toBe(0);
  });
  test('authoritative snapshots omit stale operations even after their event payloads are evicted', () => {
    const store = new Store();
    store.install({ seq: 0, agents: [agent('root')], operations: [] });
    store.configureHistory({ ...new Settings().history, recentEvents: 1, chatPageSize: 1 });
    const active = { ...operation('running'), id: 'active', agentId: 'root' };
    const queued = { ...operation('queued'), id: 'queued', agentId: 'root' };
    store.ingest(event(1, 'operation.changed', active));
    store.ingest(event(2, 'operation.changed', queued));
    store.ingest(event(3, 'plugin.custom', { marker: true }, { agentId: 'root' }));
    expect(store.events.has(1)).toBe(false);
    expect(store.events.has(2)).toBe(false);
    expect(store.queuedPromptCount('root')).toBe(1);

    store.install({ seq: 3, agents: [agent('root')], operations: [] });
    expect(store.operations.has('active')).toBe(false);
    expect(store.queuedPromptCount('root')).toBe(0);

    const newer = { ...queued, id: 'newer-queued' };
    store.ingest(event(4, 'operation.changed', newer));
    store.install({ seq: 3, agents: [agent('root')], operations: [] });
    expect(store.operations.get('newer-queued')?.status).toBe('queued');
    store.install({ seq: 4, agents: [agent('root')], operations: [] });
    expect(store.operations.has('newer-queued')).toBe(false);
  });
  test('terminal operation provenance blocks delayed unsequenced queued acknowledgements after snapshots omit it', () => {
    const store = new Store();
    store.install({ seq: 0, agents: [agent('root')], operations: [] });
    const terminalOperation = { ...operation('completed'), id: 'settled-queue', agentId: 'root' };
    store.ingest(event(1, 'operation.changed', terminalOperation));
    expect(store.operations.get('settled-queue')?.status).toBe('completed');

    store.install({ seq: 2, agents: [agent('root')], operations: [] });
    expect(store.operations.has('settled-queue')).toBe(false);
    store.putOperation({ ...terminalOperation, status: 'queued' }); // delayed RPC acceptance has no event sequence
    expect(store.operations.has('settled-queue')).toBe(false);
    expect(store.queuedPromptCount('root')).toBe(0);

    store.install({ seq: 3, agents: [agent('root')], operations: [] });
    expect(store.operations.has('settled-queue')).toBe(false);
    expect(store.queuedPromptCount('root')).toBe(0);
  });
  test('snapshot absence blocks delayed acknowledgements after a truncated terminal update', () => {
    const store = new Store();
    store.install({ seq: 0, agents: [agent('root')], operations: [] });
    const queued = { ...operation('queued'), id: 'missed-terminal', agentId: 'root' };
    store.ingest(event(1, 'operation.changed', queued));
    store.ingest(event(2, 'operation.changed', { truncated: true, originalBytes: 256, preview: '{"id":"missed-terminal","status":"completed"}' }));
    expect(store.queuedPromptCount('root')).toBe(1);

    store.install({ seq: 2, agents: [agent('root')], operations: [] });
    expect(store.operations.has('missed-terminal')).toBe(false);
    expect(store.queuedPromptCount('root')).toBe(0);
    store.putOperation(queued); // Delayed RPC acceptance has no sequence and predates the authoritative absence.
    expect(store.queuedPromptCount('root')).toBe(0);
    store.install({ seq: 3, agents: [agent('root')], operations: [] });
    store.putOperation(queued, 3);
    expect(store.queuedPromptCount('root')).toBe(0);
    expect(store.operations.has('missed-terminal')).toBe(false);

    store.install({ seq: 1, agents: [agent('root')], operations: [queued] });
    expect(store.queuedPromptCount('root')).toBe(0);
    expect(store.operations.has('missed-terminal')).toBe(false);
    expect(store.watermark).toBe(3);
  });
  test('tree is parent-first, indented, hides archived agents, handles orphan/cycle records', () => {
    const store = new Store();
    store.install({ seq: 5, agents: [agent('grandchild', 'child'), agent('child', 'root'), agent('root'), agent('removed', 'root', { removedAt: 'yesterday' }), agent('orphan', 'unknown')], operations: [] });
    expect(store.tree().map(row => [row.agent.id, row.depth])).toEqual([['orphan', 0], ['root', 0], ['child', 1], ['grandchild', 2]]);
    store.agents.set('cycle1', agent('cycle1', 'cycle2'));
    store.agents.set('cycle2', agent('cycle2', 'cycle1'));
    expect(store.tree()).toHaveLength(6);
  });
  test('usage snapshots retain self/subtree/reporting and absolute self updates recompute totals', () => {
    const store = new Store();
    store.install({ seq: 0, agents: [agent('root', null, { usage: {
      self: { 'tokens.input': 10, 'tokens.output': 3, 'metrics.future': 7 }, subtree: { 'tokens.input': 25, 'tokens.output': 9, 'tokens.total': 34, 'cost.total': 0.02, 'metrics.future': 16 }, reporting: { providers: 1 },
    } })], operations: [] });
    store.ingest(event(1, 'agent.usage', { version: 1, agentId: 'root', scope: 'self', metrics: { 'tokens.input': 14, 'tokens.output': 6, 'metrics.future': 11 }, reporting: { sources: 2 } }, { agentId: undefined }));
    expect(store.agents.get('root')!.usage).toEqual({
      self: { 'tokens.input': 14, 'tokens.output': 6, 'metrics.future': 11 },
      subtree: { 'tokens.input': 14, 'tokens.output': 6, 'metrics.future': 11 },
      reporting: { sources: 2 },
    });
    const table = stripAnsi(renderTable(store.tree(), store.latest(new Settings()), ['inputTokens', 'outputTokens', 'totalTokens', 'cost'], 90).items[0]!);
    expect(table).toContain('14');
    expect(table).toContain('6');
    expect(table).toContain('-');
    expect(table).not.toContain('25');
  });
  test('absolute self usage recomputes ancestor subtrees including removed descendants', () => {
    const store = new Store();
    expect(new Settings().visible('agent.usage')).toBe(false);
    store.install({ seq: 0, agents: [
      agent('root', null, { usage: { self: { 'tokens.input': 1, 'cost.total': 0.1 }, subtree: { stale: 999 } } }),
      agent('child', 'root', { usage: { self: { 'tokens.input': 2, 'tokens.output': 4 } } }),
      agent('archived', 'child', { removedAt: '2026-01-01', usage: { self: { 'tokens.input': 8, 'tokens.output': 3 } } }),
    ], operations: [] });
    store.ingest(event(1, 'agent.usage', { version: 1, agentId: 'child', scope: 'self', metrics: { 'tokens.input': 5, 'tokens.output': 6 } }, { agentId: 'child' }));

    expect(store.agents.get('child')!.usage?.subtree).toEqual({ 'tokens.input': 13, 'tokens.output': 9 });
    expect(store.agents.get('root')!.usage?.subtree).toEqual({ 'tokens.input': 14, 'tokens.output': 9, 'cost.total': 0.1 });
    expect(store.tree().map(row => row.agent.id)).toEqual(['root', 'child']); // archived is not a visible row
  });
  test('snapshot watermark does not discard transcript; buffered events replay after snapshot', () => {
    const store = new Store();
    store.ingest(event(3, 'agent.state', { state: 'running', revision: 1 }));
    store.ingest(event(1));
    store.install({ seq: 2, agents: [agent('root')], operations: [] });
    expect(store.agents.get('root')!.state).toBe('running');
    expect(store.orderedEvents().map(event => event.seq)).toEqual([1, 3]);
    expect(store.historyCursor).toBe(0);
    store.ingest(event(3));
    expect(store.events.size).toBe(2);
  });
  test('filters affect latest and chat, never control state; unknown events are tracked', () => {
    const store = new Store(); const settings = new Settings();
    store.install({ seq: 0, agents: [agent('root')], operations: [] });
    store.ingest(event(1));
    store.ingest(event(2, 'tool.update', { title: 'hidden' }));
    store.ingest(event(3, 'agent.state', { state: 'failed' }, { generation: undefined }));
    expect(store.agents.get('root')!.state).toBe('failed');
    expect(store.agents.get('root')!.generation).toBeNull();
    expect(store.latest(settings).get('root')!.seq).toBe(2);
    store.ingest(event(4, 'plugin.custom', { foo: 'bar' }));
    expect(store.latest(settings).get('root')!.seq).toBe(4);
    expect(settings.types(store.discovered)).toContain('plugin.custom');
    expect(store.transcript('root', settings)).toHaveLength(3);
    settings.levels['agent.message'] = settings.level('agent.message') === 0 ? 3 : 0;
    expect(store.transcript('root', settings)).toHaveLength(2);
  });
  test('latest message combines chunks per agent and keeps raw records intact', () => {
    const store = new Store(); const settings = new Settings();
    const chunk = (seq: number, text: string) => event(seq, 'agent.message', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
    store.ingest(chunk(1, 'The complete '));
    store.ingest(event(2, 'agent.message', undefined, { agentId: 'worker' }));
    store.ingest(chunk(3, 'answer'));
    store.ingest(chunk(4, '.'));
    settings.levels['prompt.finished'] = 0;
    store.ingest(event(5, 'prompt.finished', { status: 'completed' }));
    settings.levels['agent.message'] = 4; // Tree summaries are independent of chat levels.
    const latest = store.latest(settings).get('root')!;
    expect(latest.seq).toBe(4);
    expect(renderEvent(latest, 1, 80)).toBe('The complete answer.');
    expect(renderEvent(latest, 1, 12)).toBe('The complet…');
    expect(eventText(store.events.get(4)!)).toBe('.');
    expect(store.transcript('root', settings)).toHaveLength(3);
    store.ingest(chunk(6, 'New response'));
    expect(eventText(store.latest(settings).get('root')!)).toBe('New response');
  });
  test('message summaries handle late history, duplicate chunks and reset', () => {
    const store = new Store(); const settings = new Settings();
    const chunk = (seq: number, text: string) => event(seq, 'agent.message', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
    store.ingest(chunk(3, '.'));
    expect(eventText(store.latest(settings).get('root')!)).toBe('.');
    store.ingest(chunk(1, 'Hello '));
    store.ingest(chunk(2, 'world'));
    store.ingest(chunk(2, 'world'));
    expect(eventText(store.latest(settings).get('root')!)).toBe('Hello world.');
    store.ingest(chunk(4, ' More'));
    expect(eventText(store.latest(settings).get('root')!)).toBe('Hello world. More');
    store.reset();
    store.ingest(chunk(1, 'Fresh'));
    expect(eventText(store.latest(settings).get('root')!)).toBe('Fresh');
  });
  test('a compacted Unicode message does not append later chunks after its retained prefix', () => {
    const store = new Store(), settings = new Settings();
    store.install({ seq: 0, agents: [agent('root')], operations: [] });
    const chunk = (seq: number, text: string) => event(seq, 'agent.message', {
      sessionUpdate: 'agent_message_chunk', messageId: 'unicode', content: { type: 'text', text },
    });
    store.ingest(chunk(1, '👩‍💻'.repeat(50)));
    store.ingest(chunk(2, 'TAIL'));
    const row = stripAnsi(renderTable(store.tree(), store.latest(settings), ['event'], 80).items[0]!);
    expect(row).not.toContain('TAIL');
    expect(row.trimEnd()).toEndWith('…');
  });
  test('live message chunks do not merge across a prompt boundary when IDs are absent', () => {
    const store = new Store(), settings = new Settings();
    store.install({ seq: 0, agents: [agent('root')], operations: [] });
    const message = (seq: number, text: string) => event(seq, 'agent.message', {
      sessionUpdate: 'agent_message_chunk', content: { type: 'text', text },
    });
    store.ingest(message(1, 'OLD '));
    store.ingest(event(2, 'prompt.started', { operationId: 'prompt' }));
    store.ingest(message(3, 'NEW'));

    expect(eventText(store.latest(settings).get('root')!)).toBe('NEW');
  });
  test('late out-of-order chunks reconcile summaries even when they do not move the first sequence', () => {
    const store = new Store(), settings = new Settings();
    store.install({ seq: 0, agents: [agent('root')], operations: [] });
    const message = (seq: number, text: string) => event(seq, 'agent.message', {
      sessionUpdate: 'agent_message_chunk', messageId: 'same', content: { type: 'text', text },
    });
    store.ingest(message(1, 'Hello '));
    store.ingest(message(3, '.'));
    store.ingest(message(2, 'world'));
    expect(eventText(store.latest(settings).get('root')!)).toBe('Hello world.');
    store.ingest(message(4, ' More'));
    expect(eventText(store.latest(settings).get('root')!)).toBe('Hello world. More');
  });
  test('live message chunks retain historical prefix and reconcile out-of-order history', () => {
    const settings = new Settings();
    const message = (seq: number, text: string) => event(seq, 'agent.message', {
      sessionUpdate: 'agent_message_chunk', messageId: 'm', content: { type: 'text', text },
    });
    const seeded = new Store();
    seeded.install({ seq: 0, agents: [agent('root')], operations: [] });
    seeded.ingest(message(1, 'HEAD '), 'history');
    seeded.ingest(message(2, 'TAIL'));
    expect(eventText(seeded.latest(settings).get('root')!)).toBe('HEAD TAIL');

    const reordered = new Store();
    reordered.install({ seq: 0, agents: [agent('root')], operations: [] });
    reordered.ingest(message(3, '.'));
    reordered.ingest(message(1, 'Hello '));
    reordered.ingest(message(2, 'world'));
    reordered.ingest(message(4, ' More'));
    expect(eventText(reordered.latest(settings).get('root')!)).toBe('Hello world. More');
  });
  test('a late earlier chunk with a new message ID can extend the retained stream', () => {
    const store = new Store(), settings = new Settings();
    store.install({ seq: 0, agents: [agent('root')], operations: [] });
    const message = (seq: number, text: string, messageId: string) => event(seq, 'agent.message', {
      sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text },
    });
    store.ingest(message(3, 'TAIL', 'new'));
    store.ingest(message(4, ' MORE', 'new'));
    store.ingest(message(1, 'OLD ', 'old'));
    store.ingest(message(2, 'NEW ', 'new'));
    expect(eventText(store.latest(settings).get('root')!)).toBe('NEW TAIL MORE');
  });
  test('a late earlier assistant chunk can extend past an older thought chunk', () => {
    const store = new Store(), settings = new Settings();
    store.install({ seq: 0, agents: [agent('root')], operations: [] });
    const message = (seq: number, sessionUpdate: string, text: string) => event(seq, 'agent.message', {
      sessionUpdate, content: { type: 'text', text },
    });
    store.ingest(message(3, 'agent_message_chunk', 'TAIL'));
    store.ingest(message(4, 'agent_message_chunk', ' MORE'));
    store.ingest(message(1, 'agent_thought_chunk', 'OLD '));
    store.ingest(message(2, 'agent_message_chunk', 'NEW '));
    expect(eventText(store.latest(settings).get('root')!)).toBe('NEW TAIL MORE');
  });
  test('historical prompt boundaries separate later out-of-order live messages', () => {
    const store = new Store(), settings = new Settings();
    store.install({ seq: 0, agents: [agent('root')], operations: [] });
    const message = (seq: number, text: string) => event(seq, 'agent.message', {
      sessionUpdate: 'agent_message_chunk', content: { type: 'text', text },
    });
    store.ingest(event(2, 'prompt.started', { operationId: 'prompt' }), 'history');
    store.ingest(message(1, 'OLD '));
    store.ingest(message(3, 'NEW'));
    expect(eventText(store.latest(settings).get('root')!)).toBe('NEW');
  });
  test('historical message prefixes seed streams after earlier live prompts', () => {
    const store = new Store(), settings = new Settings();
    store.install({ seq: 0, agents: [agent('root')], operations: [] });
    const message = (seq: number, text: string) => event(seq, 'agent.message', {
      sessionUpdate: 'agent_message_chunk', content: { type: 'text', text },
    });
    store.ingest(message(2, 'HEAD '), 'history');
    store.ingest(event(1, 'prompt.started', { operationId: 'prompt' }));
    store.ingest(message(3, 'TAIL'));
    expect(eventText(store.latest(settings).get('root')!)).toBe('HEAD TAIL');
  });
  test('late prompt boundaries reconcile retained previews immediately', () => {
    const store = new Store(), settings = new Settings();
    store.install({ seq: 0, agents: [agent('root')], operations: [] });
    const message = (seq: number, text: string) => event(seq, 'agent.message', {
      sessionUpdate: 'agent_message_chunk', content: { type: 'text', text },
    });
    store.ingest(message(3, 'NEW'));
    store.ingest(message(1, 'OLD '));
    store.ingest(event(2, 'prompt.started', { operationId: 'prompt' }));
    expect(eventText(store.latest(settings).get('root')!)).toBe('NEW');
    store.ingest(message(4, ' TAIL'));
    expect(eventText(store.latest(settings).get('root')!)).toBe('NEW TAIL');
  });
  test('compatible historical chunks are not treated as tree-preview boundaries', () => {
    const store = new Store(), settings = new Settings();
    store.install({ seq: 0, agents: [agent('root')], operations: [] });
    const message = (seq: number, text: string) => event(seq, 'agent.message', {
      sessionUpdate: 'agent_message_chunk', messageId: 'same', content: { type: 'text', text },
    });
    store.ingest(message(1, 'HEAD '));
    store.ingest(message(2, 'MID '), 'history');
    store.ingest(message(3, 'TAIL '));
    expect(eventText(store.latest(settings).get('root')!)).toBe('HEAD MID TAIL ');
    store.ingest(message(4, 'MORE'));
    expect(eventText(store.latest(settings).get('root')!)).toBe('HEAD MID TAIL MORE');
  });
  test('backfilled old chunks cannot cross a retained prompt boundary after eviction', () => {
    const store = new Store(), settings = new Settings();
    store.configureHistory({ ...settings.history, recentEvents: 2 });
    store.install({ seq: 0, agents: [agent('root'), agent('other')], operations: [] });
    const message = (seq: number, text: string) => event(seq, 'agent.message', {
      sessionUpdate: 'agent_message_chunk', content: { type: 'text', text },
    });
    store.ingest(message(1, 'OLD '));
    store.ingest(event(2, 'prompt.started', { operationId: 'prompt' }));
    store.ingest(event(3, 'operation.changed', { id: 'other-1', status: 'running' }, { agentId: 'other' }));
    store.ingest(event(4, 'operation.changed', { id: 'other-2', status: 'running' }, { agentId: 'other' }));
    expect(store.events.has(1)).toBe(false);
    expect(store.events.has(2)).toBe(false);
    store.setActiveChat('root');
    store.ingest(message(1, 'OLD '), 'history');
    store.ingest(message(1, 'OLD '), 'history');
    store.ingest(message(5, 'NEW'));
    expect(eventText(store.latest(settings).get('root')!)).toBe('NEW');
  });
  test('an earlier historical chunk can move a mixed-source message start backward', () => {
    const store = new Store(), settings = new Settings();
    store.install({ seq: 0, agents: [agent('root')], operations: [] });
    const message = (seq: number, text: string, messageId: string) => event(seq, 'agent.message', {
      sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text },
    });
    store.ingest(message(1, 'OLD ', 'old'));
    store.ingest(message(3, 'TAIL', 'new'), 'history');
    store.ingest(message(4, ' MORE', 'new'));
    store.ingest(message(2, 'NEW ', 'new'), 'history');
    expect(eventText(store.latest(settings).get('root')!)).toBe('NEW TAIL MORE');
  });
  test('an earlier historical assistant chunk moves a mixed thought-to-message start backward', () => {
    const store = new Store(), settings = new Settings();
    store.install({ seq: 0, agents: [agent('root')], operations: [] });
    const message = (seq: number, sessionUpdate: string, text: string) => event(seq, 'agent.message', {
      sessionUpdate, content: { type: 'text', text },
    });
    store.ingest(message(1, 'agent_thought_chunk', 'OLD '));
    store.ingest(message(3, 'agent_message_chunk', 'TAIL'), 'history');
    store.ingest(message(4, 'agent_message_chunk', ' MORE'));
    store.ingest(message(2, 'agent_message_chunk', 'NEW '), 'history');
    expect(eventText(store.latest(settings).get('root')!)).toBe('NEW TAIL MORE');
  });
  test('history backfill preserves an evicted custom sidecar after a thought-to-message transition', () => {
    const store = new Store(), settings = new Settings();
    store.configureHistory({ ...settings.history, recentEvents: 2 });
    store.install({ seq: 0, agents: [agent('root'), agent('other')], operations: [] });
    const message = (seq: number, sessionUpdate: string, text: string) => event(seq, 'agent.message', {
      sessionUpdate, content: { type: 'text', text },
    });
    store.ingest(message(1, 'agent_thought_chunk', 'THOUGHT '));
    store.ingest(message(2, 'agent_message_chunk', 'IGNORE '));
    store.present(2, { rendererId: 'fixture', subtype: 'custom', summary: 'custom', extended: 'custom', full: 'custom' });
    store.ingest(message(3, 'agent_message_chunk', 'NEW '));
    store.ingest(event(4, 'operation.changed', { id: 'other-1', status: 'running' }, { agentId: 'other' }));
    store.ingest(event(5, 'operation.changed', { id: 'other-2', status: 'running' }, { agentId: 'other' }));
    expect(store.events.has(1)).toBe(false);
    expect(store.events.has(2)).toBe(false);
    expect(store.renderings.has(2)).toBe(false);
    store.setActiveChat('root');
    store.ingest(message(1, 'agent_thought_chunk', 'THOUGHT '), 'history');
    store.ingest(message(2, 'agent_message_chunk', 'IGNORE '), 'history');
    store.ingest(message(3, 'agent_message_chunk', 'NEW '), 'history');
    store.ingest(message(6, 'agent_message_chunk', 'TAIL'));
    expect(eventText(store.latest(settings).get('root')!)).toBe('NEW TAIL');
  });
  test('history backfill retains a sidecar boundary attached after streamed chunks merged', () => {
    const store = new Store(), settings = new Settings();
    store.configureHistory({ ...settings.history, recentEvents: 2 });
    store.install({ seq: 0, agents: [agent('root'), agent('other')], operations: [] });
    const message = (seq: number, text: string) => event(seq, 'agent.message', {
      sessionUpdate: 'agent_message_chunk', content: { type: 'text', text },
    });
    store.ingest(message(1, 'IGNORE '));
    store.ingest(message(2, 'NEW '));
    store.present(1, { rendererId: 'fixture', subtype: 'custom', summary: 'custom', extended: 'custom', full: 'custom' });
    store.ingest(event(3, 'operation.changed', { id: 'other-1', status: 'running' }, { agentId: 'other' }));
    store.ingest(event(4, 'operation.changed', { id: 'other-2', status: 'running' }, { agentId: 'other' }));
    expect(store.events.has(1)).toBe(false);
    expect(store.renderings.has(1)).toBe(false);
    store.setActiveChat('root');
    store.ingest(message(1, 'IGNORE '), 'history');
    store.ingest(message(2, 'NEW '), 'history');
    store.ingest(message(5, 'TAIL'));
    expect(eventText(store.latest(settings).get('root')!)).toBe('NEW TAIL');
  });
  test('history backfill retains a sidecar boundary that prevented the first join', () => {
    const store = new Store(), settings = new Settings();
    store.configureHistory({ ...settings.history, recentEvents: 2 });
    store.install({ seq: 0, agents: [agent('root'), agent('other')], operations: [] });
    const message = (seq: number, text: string) => event(seq, 'agent.message', {
      sessionUpdate: 'agent_message_chunk', content: { type: 'text', text },
    });
    store.ingest(message(1, 'IGNORE '));
    store.present(1, { rendererId: 'fixture', subtype: 'custom', summary: 'custom', extended: 'custom', full: 'custom' });
    store.ingest(message(2, 'NEW '));
    store.ingest(event(3, 'operation.changed', { id: 'other-1', status: 'running' }, { agentId: 'other' }));
    store.ingest(event(4, 'operation.changed', { id: 'other-2', status: 'running' }, { agentId: 'other' }));
    expect(store.events.has(1)).toBe(false);
    expect(store.events.has(2)).toBe(false);
    expect(store.renderings.has(1)).toBe(false);
    store.setActiveChat('root');
    store.ingest(message(1, 'IGNORE '), 'history');
    store.ingest(message(2, 'NEW '), 'history');
    store.ingest(message(5, 'TAIL'));
    expect(eventText(store.latest(settings).get('root')!)).toBe('NEW TAIL');
  });
  test('repeated old backfills cannot revive a response before an evicted prompt boundary', () => {
    const store = new Store(), settings = new Settings();
    store.configureHistory({ ...settings.history, recentEvents: 2 });
    store.install({ seq: 0, agents: [agent('root'), agent('other')], operations: [] });
    const message = (seq: number, text: string) => event(seq, 'agent.message', {
      sessionUpdate: 'agent_message_chunk', content: { type: 'text', text },
    });
    store.ingest(message(1, 'OLD '));
    store.ingest(event(2, 'prompt.started', { operationId: 'prompt' }));
    store.ingest(event(3, 'operation.changed', { id: 'other-1', status: 'running' }, { agentId: 'other' }));
    store.ingest(event(4, 'operation.changed', { id: 'other-2', status: 'running' }, { agentId: 'other' }));
    expect(store.events.has(1)).toBe(false);
    expect(store.events.has(2)).toBe(false);
    store.setActiveChat('root');
    store.ingest(message(1, 'OLD '), 'history');
    store.ingest(message(1, 'OLD '), 'history');
    store.ingest(message(5, 'NEW '));
    expect(eventText(store.latest(settings).get('root')!)).toBe('NEW ');
    store.ingest(message(1, 'OLD '), 'history');
    store.ingest(message(6, 'TAIL'));
    expect(eventText(store.latest(settings).get('root')!)).toBe('NEW TAIL');
  });
  test('history backfill after eviction preserves the observed beginning of a live stream', () => {
    const store = new Store(), settings = new Settings();
    store.configureHistory({ ...settings.history, recentEvents: 2 });
    store.install({ seq: 0, agents: [agent('root')], operations: [] });
    const message = (seq: number, text: string) => event(seq, 'agent.message', {
      sessionUpdate: 'agent_message_chunk', messageId: 'm', content: { type: 'text', text },
    });
    store.ingest(message(1, 'HEAD '));
    store.ingest(message(2, 'MID '));
    store.ingest(message(3, 'TAIL '));
    store.ingest(message(3, 'TAIL '), 'history');
    store.ingest(message(4, 'MORE'));
    expect(eventText(store.latest(settings).get('root')!)).toBe('HEAD MID TAIL MORE');
  });
  test('an older backfilled prompt cannot invalidate a preserved stream beginning', () => {
    const store = new Store(), settings = new Settings();
    store.configureHistory({ ...settings.history, recentEvents: 2 });
    store.install({ seq: 0, agents: [agent('root')], operations: [] });
    const message = (seq: number, text: string) => event(seq, 'agent.message', {
      sessionUpdate: 'agent_message_chunk', messageId: 'm', content: { type: 'text', text },
    });
    store.ingest(message(1, 'HEAD '));
    store.ingest(message(2, 'MID '));
    store.ingest(message(3, 'TAIL '));
    store.ingest(event(0, 'prompt.started', { operationId: 'old-prompt' }), 'history');
    expect(eventText(store.latest(settings).get('root')!)).toBe('HEAD MID TAIL ');
  });
  test('history message prefix seeds a live continuation after a live prompt boundary', () => {
    const store = new Store(), settings = new Settings();
    store.install({ seq: 0, agents: [agent('root')], operations: [] });
    const message = (seq: number, text: string) => event(seq, 'agent.message', {
      sessionUpdate: 'agent_message_chunk', messageId: 'continuation', content: { type: 'text', text },
    });
    store.ingest(event(1, 'prompt.started', { operationId: 'prompt' }));
    store.ingest(message(2, 'HEAD '), 'history');
    store.ingest(message(3, 'TAIL'));
    expect(eventText(store.latest(settings).get('root')!)).toBe('HEAD TAIL');
  });
  test('historical prompt boundary prevents an old live message from joining a new response', () => {
    const store = new Store(), settings = new Settings();
    store.install({ seq: 0, agents: [agent('root')], operations: [] });
    const message = (seq: number, text: string) => event(seq, 'agent.message', {
      sessionUpdate: 'agent_message_chunk', content: { type: 'text', text },
    });
    store.ingest(message(1, 'OLD '));
    store.ingest(event(2, 'prompt.started', { operationId: 'prompt' }), 'history');
    store.ingest(message(3, 'NEW'));
    expect(eventText(store.latest(settings).get('root')!)).toBe('NEW');
  });
  test('history sidecar breaks a message join before the next live chunk', () => {
    const store = new Store(), settings = new Settings();
    store.install({ seq: 0, agents: [agent('root')], operations: [] });
    store.ingest(event(1, 'agent.message', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'IGNORE ' } }), 'history');
    store.present(1, { rendererId: 'fixture', summary: 'custom summary', extended: 'custom summary', full: 'custom summary' });
    store.ingest(event(2, 'agent.message', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'NEW' } }));
    expect(eventText(store.latest(settings).get('root')!)).toBe('NEW');
  });
  test('Store-to-table Unicode previews end on a grapheme boundary with an ellipsis', () => {
    const store = new Store(), settings = new Settings();
    store.install({ seq: 0, agents: [agent('root')], operations: [] });
    store.ingest(event(1, 'agent.message', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '👩‍💻'.repeat(50) } }));
    const summary = stripAnsi(renderTable(store.tree(), store.latest(settings), ['event'], 80).items[0]!).slice(2).trimEnd();
    expect(summary).toEndWith('…');
    expect([...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(summary.slice(0, -1))].every(({ segment }) => segment === '👩‍💻')).toBe(true);
  });
  test('history after a live boundary supplies the authoritative continuation prefix', () => {
    const store = new Store(), settings = new Settings();
    store.install({ seq: 0, agents: [agent('root')], operations: [] });
    const message = (seq: number, text: string) => event(seq, 'agent.message', {
      sessionUpdate: 'agent_message_chunk', messageId: 'm', content: { type: 'text', text },
    });
    store.ingest(event(1, 'prompt.started', { operationId: 'prompt' }));
    store.ingest(message(2, 'NEW '), 'history');
    store.ingest(message(3, 'TAIL'));
    expect(eventText(store.latest(settings).get('root')!)).toBe('NEW TAIL');
  });
  test('a late historical boundary replaces an already merged speculative prefix', () => {
    const store = new Store(), settings = new Settings();
    store.install({ seq: 0, agents: [agent('root')], operations: [] });
    const message = (seq: number, text: string) => event(seq, 'agent.message', {
      sessionUpdate: 'agent_message_chunk', messageId: 'm', content: { type: 'text', text },
    });
    store.ingest(message(1, 'OLD '));
    store.ingest(message(3, 'NEW '));
    store.ingest(event(2, 'prompt.started', { operationId: 'prompt' }), 'history');
    store.ingest(message(4, 'TAIL'));
    expect(eventText(store.latest(settings).get('root')!)).toBe('NEW TAIL');
  });
  test('a late rendering sidecar invalidates merged live chunks before the next chunk', () => {
    const store = new Store(), settings = new Settings();
    store.install({ seq: 0, agents: [agent('root')], operations: [] });
    const message = (seq: number, text: string) => event(seq, 'agent.message', {
      sessionUpdate: 'agent_message_chunk', messageId: 'm', content: { type: 'text', text },
    });
    store.ingest(message(1, 'IGNORE '));
    store.ingest(message(2, 'NEW '));
    store.present(1, { rendererId: 'fixture', subtype: 'custom', summary: 'custom summary', extended: 'custom summary', full: 'custom summary' });
    expect(eventText(store.latest(settings).get('root')!)).toBe('NEW ');
    store.ingest(message(3, 'TAIL'));
    expect(eventText(store.latest(settings).get('root')!)).toBe('NEW TAIL');
  });
  test('history reconciles a retained streamed message despite a later hidden event', () => {
    const store = new Store(), settings = new Settings();
    settings.levels['operation.changed'] = 0;
    store.install({ seq: 0, agents: [agent('root')], operations: [] });
    const message = (seq: number, text: string) => event(seq, 'agent.message', {
      sessionUpdate: 'agent_message_chunk', messageId: 'm', content: { type: 'text', text },
    });
    store.ingest(message(3, '.'));
    store.ingest(event(4, 'operation.changed', { id: 'hidden', status: 'running' }));
    store.ingest(message(1, 'Hello '), 'history');
    store.ingest(message(2, 'world'), 'history');
    expect(eventText(store.latest(settings).get('root')!)).toBe('Hello world.');
  });
  test('a late sidecar reconciles a retained message despite a later hidden event', () => {
    const store = new Store(), settings = new Settings();
    settings.levels['operation.changed'] = 0;
    store.install({ seq: 0, agents: [agent('root')], operations: [] });
    const message = (seq: number, text: string) => event(seq, 'agent.message', {
      sessionUpdate: 'agent_message_chunk', messageId: 'm', content: { type: 'text', text },
    });
    store.ingest(message(1, 'IGNORE '));
    store.ingest(message(2, 'NEW '));
    store.ingest(event(3, 'operation.changed', { id: 'hidden', status: 'running' }));
    store.present(1, { rendererId: 'fixture', subtype: 'custom', summary: 'custom summary', extended: 'custom summary', full: 'custom summary' });
    expect(eventText(store.latest(settings).get('root')!)).toBe('NEW ');
  });
  test('history arrival reconciles a pending live preview immediately', () => {
    const store = new Store(), settings = new Settings();
    store.install({ seq: 0, agents: [agent('root')], operations: [] });
    const message = (seq: number, text: string) => event(seq, 'agent.message', {
      sessionUpdate: 'agent_message_chunk', messageId: 'm', content: { type: 'text', text },
    });
    store.ingest(message(3, '.'));
    store.ingest(message(1, 'Hello '), 'history');
    store.ingest(message(2, 'world'), 'history');
    expect(eventText(store.latest(settings).get('root')!)).toBe('Hello world.');
  });
  test('reconciled tree boundaries do not retain oversized history payloads after eviction', () => {
    const store = new Store(), settings = new Settings();
    store.configureHistory({ ...settings.history, recentEvents: 2 });
    store.install({ seq: 0, agents: [agent('root'), agent('other')], operations: [] });
    const message = (seq: number, text: string) => event(seq, 'agent.message', {
      sessionUpdate: 'agent_message_chunk', messageId: 'm', content: { type: 'text', text },
    });
    store.ingest(message(1, 'LARGE_ANCHOR ' + 'x'.repeat(100_000)), 'history');
    store.ingest(message(3, 'TAIL'));
    store.ingest(message(2, 'MID'));
    expect(store.events.has(1)).toBe(false);
    const retained = (store as any).livePreviewBoundaries.get('root').event;
    expect(Buffer.byteLength(JSON.stringify(retained))).toBeLessThan(2048);
  });
  test('reinstalling a same-generation snapshot does not replay message chunks twice', () => {
    const store = new Store(), settings = new Settings();
    const snapshot = { seq: 2, agents: [agent('root')], operations: [] };
    store.install(snapshot);
    store.ingest(event(1, 'agent.message', { sessionUpdate: 'agent_message_chunk', content: { text: 'Hello ' } }));
    store.ingest(event(2, 'agent.message', { sessionUpdate: 'agent_message_chunk', content: { text: 'world' } }));
    expect(eventText(store.latest(settings).get('root')!)).toBe('Hello world');
    store.install(snapshot);
    expect(eventText(store.latest(settings).get('root')!)).toBe('Hello world');
  });
  test('same-sequence live candidates do not replace complete cached non-message events', () => {
    const store = new Store(), settings = new Settings();
    store.install({ seq: 0, agents: [agent('root')], operations: [] });
    store.ingest(event(1, 'tool.call', { title: 'write', rawInput: { path: 'src/file.ts', content: 'x'.repeat(1500) } }));
    const row = renderTable(store.tree(), store.latest(settings), ['event'], 60).items[0]!;
    expect(stripAnsi(row)).toContain('> src/file.ts');
    expect(stripAnsi(row)).not.toContain('TRUNCATED');
  });
  test('long message beginnings survive bounded IDs and raw-history eviction', () => {
    const store = new Store(), settings = new Settings();
    store.install({ seq: 0, agents: [agent('root')], operations: [] });
    const message = (seq: number, text: string) => event(seq, 'agent.message', {
      sessionUpdate: 'agent_message_chunk', messageId: 'i'.repeat(97), content: { type: 'text', text },
    });
    store.ingest(message(1, 'IDENTITY_ANCHOR '));
    for (let seq = 2; seq <= 2001; seq++) store.ingest(message(seq, 'x'));
    expect(store.events.size).toBeLessThanOrEqual(2000);
    expect(stripAnsi(renderTable(store.tree(), store.latest(settings), ['event'], 60).items[0]!).slice(2)).toStartWith('IDENTITY_ANCHOR');
  });
  test('long CJK authenticated prompt cues and attribution survive compacting and raw-event eviction', () => {
    const store = new Store(), settings = new Settings();
    store.install({ seq: 0, agents: [agent('root'), agent('worker')], operations: [] });
    const sender = '界'.repeat(140), recipient = 'Worker', mention = `@${sender} `;
    const queued = event(1, 'prompt.queued', {
      operationId: 'long-name-prompt', effect: 'queue', text: `${mention}${'body remains visible '.repeat(30)}`,
      promptCue: { version: 1, bodyStart: mention.length },
      promptAttribution: { version: 1, sender, recipient },
    });
    store.ingest(queued);
    for (let seq = 2; seq <= 2001; seq++) store.ingest(event(seq, 'agent.message', {
      sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `worker ${seq}` },
    }, { agentId: 'worker' }));
    expect(store.events.has(1)).toBe(false);
    const preview = store.latest(settings).get('root')!;
    const data = preview.data as any;
    expect(data.promptCue).toEqual({ version: 1, bodyStart: mention.length });
    expect(data.text.slice(0, mention.length)).toBe(mention);
    expect(data.promptAttribution).toEqual({ version: 1, sender, recipient });
    expect(data.effect).toBe('queue');
    const rendered = stripAnsi(renderTreeEvent(preview, 500));
    expect(rendered).toContain(`${sender}: @${recipient}`);
    expect(rendered).toContain('body remains visible');
    expect(rendered).not.toContain('YOU ·');
    const row = stripAnsi(renderTable(store.tree(), store.latest(settings), ['event'], 500).items[0]!);
    expect(row).toContain(`${sender}: @${recipient}`);
    expect(row).not.toContain('YOU ·');
  });
  test('tree table retains the beginning of a long live message after raw events are evicted', () => {
    const store = new Store(), settings = new Settings();
    store.install({ seq: 0, agents: [agent('root')], operations: [] });
    for (let seq = 1; seq <= 2001; seq++) {
      const text = seq === 1 ? 'TREE_ANCHOR ' : 'x';
      store.ingest(event(seq, 'agent.message', {
        sessionUpdate: 'agent_message_chunk', messageId: 'long-message', content: { type: 'text', text },
      }));
    }

    expect(store.events.size).toBeLessThanOrEqual(2000);
    const row = renderTable(store.tree(), store.latest(settings), ['event'], 60).items[0]!;
    expect(stripAnsi(row).slice(2)).toStartWith('TREE_ANCHOR');
  });
  test('message summaries respect generation, kind, message ID and hidden boundaries', () => {
    const settings = new Settings(); settings.levels['prompt.started'] = 0;
    const first = event(1, 'agent.message', { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'Old ' } });
    const next = event(3, 'agent.message', { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: 'New' } });
    for (const boundary of [
      { ...next, generation: 'g2' },
      { ...next, data: { ...next.data as any, sessionUpdate: 'agent_thought_chunk' } },
      { ...next, data: { ...next.data as any, messageId: 'm2' } },
      event(2, 'prompt.started'),
      event(2, 'agent.message', { content: { type: 'image', data: 'payload' } }),
    ]) {
      const store = new Store();
      store.ingest(first); store.ingest(boundary);
      if (boundary.seq === 2) store.ingest(next);
      expect(eventText(store.latest(settings).get('root')!)).toBe('New');
    }
  });
  test('late acceptance responses cannot regress completed or interrupted operations', () => {
    const store = new Store();
    store.install({ seq: 0, agents: [], operations: [] });
    store.ingest(event(1, 'operation.changed', operation('completed')));
    store.putOperation(operation('queued'));
    expect(store.operations.get('op')!.status).toBe('completed');
    const interrupted = { ...operation('interrupted'), id: 'interrupted-op' };
    store.ingest(event(2, 'operation.changed', interrupted));
    store.putOperation({ ...interrupted, status: 'queued' });
    expect(store.operations.get('interrupted-op')!.status).toBe('interrupted');
  });
  test('truncated and partial lifecycle events request reconciliation', () => {
    const store = new Store(); let refreshes = 0;
    store.on('refresh', () => refreshes++);
    store.install({ seq: 0, agents: [], operations: [] });
    store.ingest(event(1, 'agent.created', { truncated: true, originalBytes: 100, preview: '{' }));
    store.ingest(event(2, 'agent.session_replaced', { sessionNumber: 2 }));
    expect(refreshes).toBe(2);
    expect(store.agents.size).toBe(0);
  });
});

describe('static tree previews', () => {
  const message = (text: string, sessionUpdate = 'agent_message_chunk') => event(1, 'agent.message', { sessionUpdate, content: { type: 'text', text } });
  test('renders Markdown emphasis in bounded text tree previews', () => {
    const rendered = renderTreeEvent(message('**TREE_MD_SENTINEL**'), 80);
    expect(stripAnsi(rendered)).toBe('TREE_MD_SENTINEL');
    expect(rendered).toContain('\x1b[1mTREE_MD_SENTINEL\x1b[0m');
  });
  test('renders only a sidecar summary as Markdown in tree previews', () => {
    const rendering = { rendererId: 'fixture', summary: '**TREE_SIDECAR**', extended: 'ignored', full: 'ignored' };
    const rendered = renderTreeEvent(message('ignored source'), 80, rendering);
    expect(stripAnsi(rendered)).toBe('TREE_SIDECAR');
    expect(rendered).toContain('\x1b[1mTREE_SIDECAR\x1b[0m');
    expect(stripAnsi(rendered)).not.toContain('ignored');
  });
  test('renders Markdown and folds blocks into one line without an assistant label', () => {
    const rendered = renderTreeEvent(message('# Heading\n\n**bold** and _italic_ with `code`\n\n- item\n\n```ts\nconst x = 1;\n```'), 120);
    expect(rendered.split('\n')).toHaveLength(1);
    const text = stripAnsi(rendered);
    expect(text).toContain('Heading bold and italic with code * item const x = 1;');
    expect(text).not.toContain('assistant:');
  });
  test('thinking chunks keep their beginning fixed as streamed Markdown completes', () => {
    const first = stripAnsi(renderTreeEvent(message('[THINKING_ANCHOR', 'agent_thought_chunk'), 80));
    const completed = stripAnsi(renderTreeEvent(message('[THINKING_ANCHOR](https://example.test) and more', 'agent_thought_chunk'), 80));
    expect(first).toBe('thinking: [THINKING_ANCHOR');
    expect(completed).toBe('thinking: THINKING_ANCHOR (https://example.test) and more');
  });
  test('right-clips rendered summaries by terminal cells', () => {
    const rendered = renderTreeEvent(message('Hello world'), 8);
    expect(stripAnsi(rendered)).toBe('Hello w…');
    expect(stringWidth(rendered)).toBe(8);
    expect(renderTreeEvent(message('bold'), 0)).toBe('');
    expect(stripAnsi(renderTreeEvent(message('bold'), 1))).toBe('…');
    for (const text of ['🦊🦊🦊', '👩‍💻👩‍💻👩‍💻', 'e\u0301e\u0301e\u0301']) {
      const preview = renderTreeEvent(message(text), 5);
      expect(stripAnsi(preview)).toBe(clip(text, 5));
      expect(stringWidth(preview)).toBeLessThanOrEqual(5);
    }
  });
  test('renders other event types and sanitizes remote terminal commands before styling', () => {
    const tool = event(1, 'tool.call', { title: '**Search**', status: 'pending' });
    expect(stripAnsi(renderTreeEvent(tool, 80))).toBe('• **Search**');
    expect(renderTreeEvent(tool, 80, undefined, { toolCall: 'magenta' })).toContain('\x1b[35m•\x1b[0m');
    const rendered = renderTreeEvent(message('\x1b[2J**safe**\x07'), 80);
    expect(stripAnsi(rendered)).toBe('safe');
    expect(rendered).not.toContain('\x1b[2J');
    expect(rendered).not.toContain('\x07');
    expect(renderTreeEvent(event(1, 'plugin.\ncustom\x1b[2J', 'payload'), 80)).not.toContain('\n');
    expect(stripAnsi(renderTreeEvent(message('[docs](https://example.com)'), 80))).toBe('docs (https://example.com)');
    expect(stripAnsi(renderTreeEvent(event(1, 'agent.message', { truncated: true, originalBytes: 1000, preview: '**partial**' }), 80))).toContain('TRUNCATED');
  });
});

describe('four non-hidden rendering levels', () => {
  const message = event(1, 'agent.message', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '# Heading\n\n**bold** and _italic_\n\n- list entry\n\n```ts\nconst x = 1;\n```\n' } });
  test('summary is one terminal-width-aware line; indentation and Unicode are preserved', () => {
    const summary = renderEvent(message, 1, 24);
    expect(summary.split('\n')).toHaveLength(1);
    expect(stringWidth(summary)).toBeLessThanOrEqual(24);
    expect(summary).toBe('# Heading  **bold** and…');
    expect(summary).not.toContain('assistant:');
    expect(renderEvent(event(2, 'agent.message', { sessionUpdate: 'user_message_chunk', content: { text: 'Hello' } }), 1, 80)).toBe('Hello');
    expect(clip('  child', 20)).toBe('  child');
    expect(clip('🦊🦊🦊', 5)).toBe('🦊🦊…');
    expect(clip('test', 0)).toBe('');
  });
  test('chat level-one sidecar summaries retain Markdown rendering', () => {
    const sidecar = { rendererId: 'fixture', summary: '**Hello** from sidecar', extended: '**Hello** from sidecar', full: '**Hello** from sidecar' };
    const rendered = renderEvent(event(1, 'agent.message', { sessionUpdate: 'agent_message_chunk', content: { text: 'ignored' } }), 1, 80, sidecar);
    expect(stripAnsi(rendered)).toBe('Hello from sidecar');
    expect(rendered).toContain('\x1b[1mHello\x1b[0m');
  });
  test('extended is at most two wrapped lines', () => {
    const extended = renderEvent(message, 2, 20);
    expect(extended.split('\n')).toHaveLength(2);
    for (const line of extended.split('\n')) expect(stringWidth(line)).toBeLessThanOrEqual(20);
    expect(extended).toEndWith('…');
  });
  test('agent prompt cue is accented while its untouched Markdown body parses at block start in chat and tree', () => {
    const body = '# Heading\n\n- item with `code`';
    const text = `@Research lead ${body}`;
    const queued = event(3, 'prompt.queued', { operationId: 'op', text, effect: 'queue', promptCue: { version: 1, bodyStart: '@Research lead '.length } });
    const full = renderEvent(queued, 3, 80, undefined, { agentTarget: 'magenta' });
    expect(stripAnsi(full)).toContain('YOU · QUEUE · @Research lead');
    expect(stripAnsi(full)).toContain('Heading');
    expect(full).toContain('\x1b[35mYOU · QUEUE · @Research lead\x1b[0m');
    expect(stripAnsi(full)).toContain('item with code');
    expect(stripAnsi(full)).not.toContain('# Heading');
    const tree = renderTreeEvent(queued, 80, undefined, { agentTarget: 'magenta' });
    const compact = new Store(); compact.install({ seq: 0, agents: [agent('root')], operations: [] }); compact.ingest(queued);
    expect(compact.events.get(3)?.data).toMatchObject({ effect: 'queue' });
    expect(stripAnsi(renderEvent(compact.events.get(3)!, 3, 80))).toContain('QUEUE');
    expect(stripAnsi(tree)).toContain('QUEUE');
    expect(stripAnsi(tree)).toContain('@Research lead');
    expect(stripAnsi(tree)).toContain('Heading');
    expect(tree).toContain('\x1b[35mYOU · QUEUE · @Research lead\x1b[0m');
    const forged = event(4, 'prompt.queued', { text: '@Human # literal', promptCue: { version: 1, bodyStart: 8 } });
    expect(stripAnsi(renderEvent(forged, 3, 80))).toContain('@Human # literal');
  });
  test('prompt.queued attribution renders sender and recipient in chat and tree, with Markdown body and flush-left wrapping', () => {
    const body = '# Body heading\n\n- **bold** and `code`\n\nAn automatic wrapping line that continues beyond the available body width.\nExact\nnewline';
    const mention = '@Old sender ';
    const queued = event(25, 'prompt.queued', {
      operationId: 'op', text: `${mention}${body}`, promptCue: { version: 1, bodyStart: mention.length },
      promptAttribution: { version: 1, sender: 'Sender', recipient: 'Receiver' },
    });
    const colors = { agentTarget: 'magenta' };
    const summary = renderEvent(queued, 1, 80, undefined, colors);
    expect(stripAnsi(summary)).toStartWith('Sender: @Receiver Body heading');
    expect(summary).toContain('\x1b[35mSender: \x1b[0m\x1b[35m@Receiver\x1b[0m');
    expect(summary).not.toContain('\x1b[35mBody heading');
    const extended = renderEvent(queued, 2, 80, undefined, colors);
    expect(stripAnsi(extended)).toContain('Sender: @Receiver Body heading');
    expect(stripAnsi(extended)).toContain('bold');
    const full = renderEvent(queued, 3, 36, undefined, colors);
    expect(stripAnsi(full)).toContain('Sender: @Receiver');
    expect(stripAnsi(full)).toContain('Body heading');
    expect(full).toContain('\x1b[1mbold\x1b[0m');
    expect(full).toContain('\x1b[33mcode\x1b[0m');
    expect(stripAnsi(full)).toContain('\nExact\nnewline');
    const lines = stripAnsi(full).split('\n');
    expect(lines.some(line => line.startsWith('continues beyond'))).toBe(true);
    expect(lines.some(line => line.startsWith('  continues'))).toBe(false);
    for (const line of full.split('\n')) expect(stringWidth(stripAnsi(line))).toBeLessThanOrEqual(36);
    const tree = renderTreeEvent(queued, 80, undefined, colors);
    expect(stripAnsi(tree)).toStartWith('Sender: @Receiver Body heading');
    expect(tree).toContain('\x1b[35mSender: \x1b[0m\x1b[35m@Receiver\x1b[0m');
    expect(tree).not.toContain('\x1b[35mBody heading');
  });
  test('effect-bearing attributed prompts show authenticated sender/target in chat and tree; human effects stay labeled', () => {
    const mention = '@Previous sender ';
    const body = 'First line\nSecond line\n\nThird line';
    for (const effect of ['normal', 'queue', 'interrupt'] as const) {
      const queued = event(27, 'prompt.queued', {
        effect, text: `${mention}${body}`, promptCue: { version: 1, bodyStart: mention.length },
        promptAttribution: { version: 1, sender: 'Sender', recipient: 'Receiver' },
      });
      for (const level of [1, 2, 3] as const) {
        const rendered = stripAnsi(renderEvent(queued, level, 100));
        expect(rendered).toContain('Sender: @Receiver');
        expect(rendered).not.toContain('YOU ·');
        if (level === 3) expect(rendered).toContain(body);
      }
      const tree = stripAnsi(renderTreeEvent(queued, 100));
      expect(tree).toContain('Sender: @Receiver');
      expect(tree).toContain('First line');
      expect(tree).not.toContain('YOU ·');

      const humanText = '@Sender sender: @target human body';
      const human = event(30, 'prompt.queued', { effect, text: humanText });
      const label = effect === 'queue' ? 'QUEUE' : effect === 'interrupt' ? 'INTERRUPT' : 'PROMPT';
      for (const level of [1, 2, 3] as const) expect(stripAnsi(renderEvent(human, level, 100))).toContain(`YOU · ${label}`);
      expect(stripAnsi(renderTreeEvent(human, 100))).toContain(`YOU · ${label}`);
    }
  });
  test('attributed effect prompts keep sender and target when selected sidecars include or omit the cue', () => {
    const mention = '@Source name ';
    const queued = event(31, 'prompt.queued', {
      effect: 'queue', text: `${mention}wire body`, promptCue: { version: 1, bodyStart: mention.length },
      promptAttribution: { version: 1, sender: 'Authenticated sender', recipient: 'Actual target' },
    });
    const cases = [
      { summary: '@Source name summary body', extended: '@Source name extended body', full: '@Source name full body' },
      { summary: 'custom summary body', extended: 'custom extended body', full: 'custom full body' },
    ];
    for (const sidecar of cases) {
      for (const [level, body] of [[1, sidecar.summary], [2, sidecar.extended], [3, sidecar.full]] as const) {
        const rendered = stripAnsi(renderEvent(queued, level, 120, { rendererId: 'custom', ...sidecar }));
        expect(rendered).toContain(`Authenticated sender: @Actual target ${body.replace('@Source name ', '')}`);
        expect(rendered).not.toContain('YOU ·');
      }
      const tree = stripAnsi(renderTreeEvent(queued, 120, { rendererId: 'custom', ...sidecar }));
      expect(tree).toContain(`Authenticated sender: @Actual target ${sidecar.summary.replace('@Source name ', '')}`);
      expect(tree).not.toContain('YOU ·');
    }
  });
  test('receiver attribution preserves complete multiline Markdown blocks at extended and full levels', () => {
    const body = [
      '**Strong text starts here',
      'and continues across a source newline.** *Italic survives too.* See [reference][docs].',
      '',
      '[docs]: https://example.com/reference',
      '',
      '```ts',
      'const fenced = true;',
      '```',
      '',
      '| Name | Value |',
      '| --- | --- |',
      '| answer | **42** |',
      '',
      '- outer item',
      '  - nested item with `code`',
    ].join('\n');
    const mention = '@Previous sender ';
    const queued = event(28, 'prompt.queued', {
      text: `${mention}${body}`, promptCue: { version: 1, bodyStart: mention.length },
      promptAttribution: { version: 1, sender: 'Sender', recipient: 'Receiver' },
    });
    for (const level of [2, 3] as const) {
      const rendered = renderEvent(queued, level, 100, undefined, { agentTarget: 'magenta' });
      expect(stripAnsi(rendered)).toContain('Sender: @Receiver');
      expect(stripAnsi(rendered)).toContain('Strong text starts here');
      expect(rendered).toContain('\x1b[1mStrong text starts here');
      expect(rendered).toContain('\x1b[3m');
      expect(stripAnsi(rendered)).not.toContain('**Strong');
      if (level === 3) {
        expect(stripAnsi(rendered)).toContain('and continues across a source newline.');
        expect(stripAnsi(rendered)).toContain('reference');
        expect(stripAnsi(rendered)).toContain('const fenced = true;');
        expect(stripAnsi(rendered)).toContain('Name');
        expect(stripAnsi(rendered)).toContain('nested item');
        expect(stripAnsi(rendered)).not.toContain('[reference][docs]');
      }
    }
  });
  test('receiver attribution remains visible when Markdown body has no rendered rows', () => {
    for (const body of ['   ', '[docs]: https://example.com']) {
      const mention = '@Previous sender ';
      const queued = event(29, 'prompt.queued', {
        text: `${mention}${body}`, promptCue: { version: 1, bodyStart: mention.length },
        promptAttribution: { version: 1, sender: 'Sender', recipient: 'Receiver' },
      });
      for (const level of [2, 3] as const) {
        const rendered = renderEvent(queued, level, 100, undefined, { agentTarget: 'magenta' });
        expect(stripAnsi(rendered)).toContain('Sender: @Receiver');
        expect(rendered).toContain('\x1b[35mSender: \x1b[0m\x1b[35m@Receiver\x1b[0m');
      }
    }
  });
  test('attributed prefixes wrap safely at narrow widths; human prompts remain unprefixed', () => {
    const mention = '@Previous ';
    const body = 'Human **bold** starts with @Someone';
    const human = event(26, 'prompt.queued', { text: body });
    expect(stripAnsi(renderEvent(human, 3, 80))).toContain('Human bold starts with @Someone');
    expect(stripAnsi(renderTreeEvent(human, 80))).toBe(body);
    expect(renderEvent(human, 3, 80)).not.toContain('agentTarget');
    const attributed = event(27, 'prompt.queued', {
      text: `${mention}tiny width body`, promptCue: { version: 1, bodyStart: mention.length },
      promptAttribution: { version: 1, sender: 'A Very Long Sender', recipient: '界界 Receiver' },
    });
    const full = renderEvent(attributed, 3, 8, undefined, { agentTarget: 'magenta' });
    const compactFull = stripAnsi(full).replace(/\s+/g, ' ');
    expect(compactFull).toContain('A Very Long Sender:');
    expect(compactFull).toContain('@界界 Receiver');
    expect(compactFull).toContain('tiny width body');
    for (const line of full.split('\n')) expect(stringWidth(stripAnsi(line))).toBeLessThanOrEqual(8);
  });
  test('prompt sidecars keep summary/extended/full selection and only accent a validated cue', () => {
    const text = '@Root Coordinator ignored source';
    const queued = event(5, 'prompt.queued', { text, promptCue: { version: 1, bodyStart: '@Root Coordinator '.length } });
    const sidecar = { rendererId: 'custom.prompt', summary: '@Root Coordinator **Custom summary**', extended: '@Root Coordinator Custom extended detail', full: '@Root Coordinator Custom full body\nsecond line' };
    const summary = renderEvent(queued, 1, 80, sidecar, { agentTarget: 'magenta' });
    expect(stripAnsi(summary)).toBe('YOU · PROMPT · @Root Coordinator — Custom summary');
    expect(summary).toContain('\x1b[35mYOU · PROMPT · @Root Coordinator\x1b[0m');
    expect(stripAnsi(renderEvent(queued, 2, 80, sidecar))).toContain('Custom extended detail');
    expect(stripAnsi(renderEvent(queued, 3, 80, sidecar))).toContain('Custom full body');
    const treeSidecar = renderTreeEvent(queued, 80, sidecar);
    expect(stripAnsi(treeSidecar)).toBe('YOU · PROMPT · @Root Coordinator — Custom summary');
    expect(treeSidecar).toContain('\x1b[1mCustom summary\x1b[0m');
    const noCue = { ...sidecar, summary: 'Custom summary without a cue' };
    expect(renderEvent(queued, 1, 80, noCue)).not.toContain('\x1b[35m');
    expect(stripAnsi(renderEvent(queued, 1, 80, noCue))).toBe('YOU · PROMPT — Custom summary without a cue');
  });
  test('interrupt prompt effects are distinct in chat and tree rendering', () => {
    const text = '@Root Coordinator Return only a float';
    const interrupted = event(8, 'prompt.queued', { operationId: 'interrupt-op', text, effect: 'interrupt', promptCue: { version: 1, bodyStart: '@Root Coordinator '.length } });
    expect(stripAnsi(renderEvent(interrupted, 1, 100))).toStartWith('YOU · INTERRUPT · @Root Coordinator');
    expect(stripAnsi(renderTreeEvent(interrupted, 100))).toStartWith('YOU · INTERRUPT · @Root Coordinator');
    const store = new Store(); store.install({ seq: 0, agents: [agent('root')], operations: [] }); store.ingest(interrupted);
    expect(store.events.get(8)?.data).toMatchObject({ effect: 'interrupt' });
    expect(stripAnsi(renderEvent(store.events.get(8)!, 3, 100))).toContain('YOU · INTERRUPT · @Root Coordinator');
  });
  test('narrow full prompt cues wrap without losing issuer or body, including wide graphemes', () => {
    for (const mention of ['@Long Parent Name', '@界界界界']) {
      const body = 'Body remains fully visible after a long cue.';
      const text = `${mention} ${body}`;
      const queued = event(6, 'prompt.queued', { text, promptCue: { version: 1, bodyStart: mention.length + 1 } });
      const full = renderEvent(queued, 3, 8, undefined, { agentTarget: 'magenta' });
      const visible = stripAnsi(full).replace(/\s+/g, ' ');
      expect(visible.replace(/\s/g, '')).toContain(mention.replace(/\s/g, ''));
      expect(visible).toContain(body);
      for (const line of full.split('\n')) expect(stringWidth(line)).toBeLessThanOrEqual(8);
    }
    const text = '@Parent 界界Z';
    const queued = event(7, 'prompt.queued', { text, promptCue: { version: 1, bodyStart: '@Parent '.length } });
    const full = renderEvent(queued, 3, 9, undefined, { agentTarget: 'magenta' });
    const visible = stripAnsi(full);
    expect(visible).toContain('@Parent');
    expect(visible.replace(/\s/g, '')).toContain('界界Z');
    for (const line of full.split('\n')) expect(stringWidth(line)).toBeLessThanOrEqual(9);
  });
  test('child prompt chat and tree show only the validated issuer cue', () => {
    const text = '@Root Coordinator # Review the plan';
    const queued = event(4, 'prompt.queued', { operationId: 'op', text, promptCue: { version: 1, bodyStart: '@Root Coordinator '.length } }, { agentId: 'child-id' });
    const full = renderEvent(queued, 3, 100, undefined, { agentTarget: 'magenta' });
    expect(stripAnsi(full)).toContain('YOU · PROMPT · @Root Coordinator');
    expect(stripAnsi(full)).toContain('Review the plan');
    expect(stripAnsi(full)).not.toContain('Child Reviewer');
    expect(full).toContain('\x1b[35mYOU · PROMPT · @Root Coordinator\x1b[0m');
    const tree = renderTreeEvent(queued, 100, undefined, { agentTarget: 'magenta' });
    expect(stripAnsi(tree)).toBe('YOU · PROMPT · @Root Coordinator — # Review the plan');
    expect(stripAnsi(tree)).not.toContain('Child Reviewer');
    expect(tree).toContain('\x1b[35mYOU · PROMPT · @Root Coordinator\x1b[0m');
  });
  test('full renders Markdown without dropping text, raw retains the complete wire event', () => {
    const full = renderEvent(message, 3, 80);
    expect(full).toContain('\x1b[');
    expect(stripAnsi(full)).toContain('Heading');
    expect(stripAnsi(full)).not.toContain('# Heading');
    expect(stripAnsi(full)).not.toContain('`code`');
    expect(stripAnsi(full)).toContain('bold');
    expect(stripAnsi(full)).not.toContain('**bold**');
    expect(stripAnsi(full)).toContain('const x = 1;');
    expect(JSON.parse(renderEvent(message, 4, 1000))).toEqual(message);
  });
  test('inline code styling is token-aware, not applied to fenced or escaped backticks', () => {
    const text = 'Inline `code` remains styled.\n\n```js\nconst template = `raw ${value}`;\n```\n\nEscaped \\`tick\\` remains literal.';
    const rendered = renderEvent(event(7, 'agent.message', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }), 3, 120);
    expect(rendered).toContain(String.fromCharCode(27) + '[33mcode' + String.fromCharCode(27) + '[0m');
    expect(rendered).not.toContain(String.fromCharCode(27) + '[33m`raw ${value}`' + String.fromCharCode(27) + '[0m');
    expect(rendered).not.toContain(String.fromCharCode(27) + '[33m`tick`' + String.fromCharCode(27) + '[0m');
    expect(stripAnsi(rendered)).toContain('const template = `raw ${value}`;');
    expect(stripAnsi(rendered)).toContain('Escaped `tick` remains literal.');
    const literalBacktick = renderEvent(event(8, 'agent.message', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Double ticks `` `x` `` preserve the literal delimiters.' } }), 3, 80);
    expect(stripAnsi(literalBacktick)).toContain('`x`');
    expect(literalBacktick).toContain(String.fromCharCode(27) + '[33m`x`' + String.fromCharCode(27) + '[0m');
  });
  test('inline emphasis and code render inside tight Markdown lists', () => {
    const list = event(5, 'agent.message', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '- **Markdown Researcher** found `docs/tui.md`.' } });
    const rendered = renderEvent(list, 3, 120);
    expect(rendered).toContain('\x1b[1mMarkdown Researcher\x1b[0m');
    expect(rendered).toContain('\x1b[33mdocs/tui.md\x1b[0m');
    expect(stripAnsi(rendered)).not.toContain('**Markdown Researcher**');
    expect(stripAnsi(rendered)).toContain('Markdown Researcher found docs/tui.md.');
  });
  test('nontext/unknown/truncated content is tolerant and marked incomplete', () => {
    const unknown = event(1, 'plugin.custom', { mystery: 42 });
    expect(renderEvent(unknown, 3, 80)).toContain('mystery');
    expect(eventText(event(2, 'agent.message', { content: { type: 'image', data: 'payload' } }))).toContain('image');
    expect(eventText(event(3, 'agent.message', { truncated: true, originalBytes: 1000, preview: '{partial' }))).toContain('TRUNCATED');
    expect(eventText(event(4, 'operation.changed', { ...operation('completed'), result: { text: 'DO NOT DUPLICATE' } }))).not.toContain('DO NOT DUPLICATE');
    expect(clean('\x1b[2Junsafe\x07')).toBe('unsafe');
  });
  test('text chunks coalesce by generation/type, never across hidden boundaries or in raw mode', () => {
    const settings = new Settings();
    const a = event(1, 'agent.message', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hello ' } });
    const b = event(2, 'agent.message', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'world' } });
    const groups = chatGroups([a, b], settings);
    expect(groups).toHaveLength(1);
    expect(eventText(groups[0]!)).toBe('Hello world');
    expect(eventText(a)).toBe('Hello '); // Original records remain intact for raw.
    const history = new Store();
    history.ingest(event(20, 'agent.message', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'History **bo' } }), 'history');
    history.ingest(event(21, 'agent.message', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ld** with `code`.' } }), 'history');
    const historyGroup = chatGroups(history.orderedEvents(), settings)[0]!;
    const historyRendered = renderEvent(historyGroup, 3, 80);
    expect(historyRendered).toContain(String.fromCharCode(27) + '[1mbold' + String.fromCharCode(27) + '[0m');
    expect(historyRendered).toContain(String.fromCharCode(27) + '[33mcode' + String.fromCharCode(27) + '[0m');
    expect(chatGroups([a, { ...b, generation: 'g2' }], settings)).toHaveLength(2);
    settings.levels['prompt.started'] = 0;
    expect(chatGroups([a, event(3, 'prompt.started'), b], settings)).toHaveLength(2);
    settings.levels['agent.message'] = 4;
    expect(chatGroups([a, b], settings)).toHaveLength(2);
  });
});
