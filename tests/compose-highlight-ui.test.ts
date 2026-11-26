import { PassThrough } from 'node:stream';
import blessed from 'blessed';
import { afterEach, expect, test, vi } from 'vitest';
import { UI } from '../src/ui.js';
import { ComposeCompletionController, composeWindow } from '../src/compose-completion.js';

// Invoke the production refresh state transition and record rows/styles from real Blessed panel widgets (not terminal output).
test('path refinement paints the retained selected candidate throughout the debounce', async () => {
  vi.useFakeTimers();
  const input = new PassThrough(), output = new PassThrough();
  const screen = blessed.screen({ input, output, terminal: 'xterm-256color', smartCSR: false, fullUnicode: true, warnings: false });
  screen.program.cols = 80; screen.program.rows = 24;
  const panel = blessed.list({ parent: screen, bottom: 4, height: 4, width: 80, keys: false, tags: false, style: { selected: { bg: 'blue', fg: 'white', bold: true } } });
  const frames: Array<{ rows: string[]; selected: number; selectedText?: string; selectedStyle?: { bg: unknown; fg: unknown; bold: unknown } }> = [];
  let resolveLookup!: (result: { entries: Array<{ name: string; path: string; kind: 'file' }>; isDirectory: boolean }) => void;
  const pending = new Promise<{ entries: Array<{ name: string; path: string; kind: 'file' }>; isDirectory: boolean }>(resolve => { resolveLookup = resolve; });
  const ui = Object.create(UI.prototype) as any;
  let draft = './foo';
  Object.assign(ui, {
    view: 'chat', closing: false, composeSpan: { kind: 'path', start: 0, query: './f' },
    composeCandidates: [{ name: 'foo.txt', path: '/root/foo.txt', kind: 'file' }, { name: 'foobar.txt', path: '/root/foobar.txt', kind: 'file' }, { name: 'food.txt', path: '/root/food.txt', kind: 'file' }],
    composeSelection: 2, composeCandidateSnapshot: undefined, composeResultDraft: './f', composeResultContext: { recipient: 'root', cwd: '/root', sourceId: 'source' },
    composeStatus: undefined, composeDismissed: undefined, composeAcceptedFile: undefined, composeLookupKey: 'previous-key',
    composeRecipient: 'root', composeRequest: 1, composeTimer: undefined, composeQueued: undefined, composeInFlight: false,
    composeController: new ComposeCompletionController(), composePathSource: { id: 'source', complete: () => pending },
    session: { pathCompletion: true, status: 'connected', store: { agents: new Map([['root', { settings: { cwd: '/root' } }]]) } },
    composer: { getValue: () => draft }, currentMentionRecipient: () => 'root', mentionOpen: false,
    mentionPanel: { hide() {} },
    drawFrames: frames,
    draw() {
      const window = composeWindow(this.composeCandidates, this.composeSelection);
      const rows = window.items.map((item: { name: string; kind: string }, index: number) => `${window.start + index === this.composeSelection ? '›' : ' '} ${item.name}${item.kind === 'directory' ? '/' : '  [file]'}`);
      panel.setItems(rows.length ? rows : [this.composeStatus ?? 'No matching paths']);
      panel.select(rows.length ? this.composeSelection - window.start : 0);
      screen.render();
      const selected = panel.selected;
      const cell = panel.items[selected];
      frames.push({ rows, selected, selectedText: rows[selected], selectedStyle: cell && {
        bg: cell.style.bg(cell), fg: cell.style.fg(cell), bold: cell.style.bold(cell),
      } });
    },
  });
  try {
    // Initial state represents the last committed result with a selected row.
    ui.draw();
    expect(frames.at(-1)).toMatchObject({ selectedText: '› food.txt  [file]', selectedStyle: { bg: 'blue', fg: 'white', bold: true } });
    ui.refreshComposeCompletion();
    // The composer redraws immediately after refresh, before the 75ms lookup debounce fires.
    ui.draw();
    const refinedFrame = frames.at(-1);
    expect(ui.composeStatus).toBeUndefined(); // Provisional rows do not flash Loading or replace current status.
    expect(refinedFrame?.rows).toEqual(['  foo.txt  [file]', '  foobar.txt  [file]', '› food.txt  [file]']);
    expect(refinedFrame?.selected).toBe(2);
    expect(refinedFrame?.selectedText).toBe('› food.txt  [file]');
    expect(refinedFrame?.selectedStyle).toEqual({ bg: 'blue', fg: 'white', bold: true });
    ui.acceptComposePath(); // Visible provisional rows are not eligible for Tab.
    expect(ui.composer.getValue()).toBe('./foo');
    await vi.advanceTimersByTimeAsync(75);
    expect(ui.composeInFlight).toBe(true);
    ui.draw(); // Lookup has begun but response is deliberately held.
    expect(frames.at(-1)?.rows).toEqual(['  foo.txt  [file]', '  foobar.txt  [file]', '› food.txt  [file]']);
    expect(frames.at(-1)?.selectedStyle).toEqual({ bg: 'blue', fg: 'white', bold: true });
    resolveLookup({ entries: [
      { name: 'foobar.txt', path: '/root/foobar.txt', kind: 'file' },
      { name: 'food.txt', path: '/root/food.txt', kind: 'file' },
      { name: 'foo.txt', path: '/root/foo.txt', kind: 'file' },
    ], isDirectory: false });
    await vi.advanceTimersByTimeAsync(0);
    expect(ui.composeSelection).toBe(1);
    ui.draw();
    expect(frames.at(-1)?.rows).toEqual(['  foobar.txt  [file]', '› food.txt  [file]', '  foo.txt  [file]']);
    expect(frames.at(-1)?.selectedStyle).toEqual({ bg: 'blue', fg: 'white', bold: true });
    draft = './foo/';
    ui.refreshComposeCompletion();
    ui.draw();
    expect(ui.composeCandidates).toEqual([]); // Slash changes the lookup directory; don't reuse provisional siblings.
  } finally {
    resolveLookup({ entries: [], isDirectory: false });
    screen.destroy(); input.destroy(); output.destroy(); vi.useRealTimers();
  }
});
