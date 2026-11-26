import { afterEach, describe, expect, test, vi } from 'vitest';
import { acceptedDirectoryPath, composeLookupDraftIsCurrent, composeSpan, decodePathQuery, escapePathInsertion, hasUnescapedWhitespace, matchComposeCandidates, matchesPathCandidate, replaceComposeSpan, scheduleComposeLoading, suppressInvalidPathForProse } from '../src/compose-completion.js';

describe('compose completion spans', () => {
  afterEach(() => vi.useRealTimers());
  test('only ./ activates paths at a boundary; path segments support parent and root traversal', () => {
    expect(composeSpan('look ./src')).toEqual({ kind: 'path', start: 5, query: './src' });
    expect(composeSpan('../a')).toBeUndefined();
    expect(composeSpan('/')).toBeUndefined();
    expect(composeSpan('/home/podman')).toBeUndefined();
    expect(composeSpan('./../a')).toEqual({ kind: 'path', start: 0, query: './../a' });
    expect(composeSpan('.//home')).toEqual({ kind: 'path', start: 0, query: './/home' });
    expect(composeSpan('https://host/a')).toBeUndefined();
    expect(composeSpan('text foo/bar')).toBeUndefined();
    expect(composeSpan('hi /')).toBeUndefined();
    expect(composeSpan('hi /h')).toBeUndefined();
    expect(composeSpan('@../parent')).toEqual({ kind: 'mention', start: 0, query: '@../parent' });
  });
  test('moves path completion to a later ./ trigger instead of extending the persisted span', () => {
    const initial = composeSpan('./notafile')!;
    expect(initial).toEqual({ kind: 'path', start: 0, query: './notafile' });

    const updated = './notafile ./';
    const fresh = composeSpan(updated);
    expect(fresh).toEqual({ kind: 'path', start: 11, query: './' });
    expect(composeSpan(updated, initial)).toEqual(fresh);
    expect(composeSpan('./notafile ./src', initial)).toEqual({ kind: 'path', start: 11, query: './src' });
    expect(composeSpan('./notafile ordinary text', initial)).toBeUndefined();
    expect(composeSpan('./notafile x./src', initial)).toBeUndefined();
    expect(composeSpan('embedded x./src')).toBeUndefined();
  });
  test('escaped spaces stay in the active path, decode for lookup, and preserve prompt prefix on replacement', () => {
    const draft = 'inspect ./space\\ dir/你好';
    const span = composeSpan(draft)!;
    expect(span).toEqual({ kind: 'path', start: 8, query: './space\\ dir/你好' });
    expect(replaceComposeSpan(draft, span, './space dir/file name ')).toBe('inspect ./space dir/file name ');
    expect(composeSpan('inspect ./space\\ dir/file', span)).toEqual({ kind: 'path', start: 8, query: './space\\ dir/file' });
    expect(composeSpan('inspect .', span)).toBeUndefined();
  });
  test('escaped paths round-trip spaces and backslashes and Tab inserts the exact escaped draft', () => {
    const candidate = 'my \\folder.txt';
    const encoded = escapePathInsertion(candidate);
    expect(decodePathQuery(encoded)).toBe(candidate);
    const span = composeSpan('./my\\ fo')!;
    expect(replaceComposeSpan('./my\\ fo', span, `./${encoded} `)).toBe(`./${encoded} `);
    expect(hasUnescapedWhitespace('./my\\ folder')).toBe(false);
    expect(hasUnescapedWhitespace('./my folder')).toBe(true);
  });
  test('loading indicator is suppressed for fast empty results and stale request timers', () => {
    vi.useFakeTimers();
    let active = true, visible = false;
    const timer = scheduleComposeLoading(() => active, () => { visible = true; });
    vi.advanceTimersByTime(100);
    clearTimeout(timer); // Fast empty response settles before the deferred indicator.
    vi.advanceTimersByTime(500);
    expect(visible).toBe(false);

    scheduleComposeLoading(() => active, () => { visible = true; });
    active = false; // Draft crossed an unescaped space before this stale request timer fires.
    vi.advanceTimersByTime(250);
    expect(visible).toBe(false);
    expect(composeLookupDraftIsCurrent(1, 2, './ok', './ok ')).toBe(false); // Late success/error after an unescaped space is stale.
    expect(composeLookupDraftIsCurrent(2, 2, './ok', './ok')).toBe(true);
    const span = composeSpan('./ok')!;
    expect(replaceComposeSpan('./ok', span, './ok.txt ')).toBe('./ok.txt '); // Current result remains Tab-acceptable.
  });
  test('escaped whitespace does not create a later ./ boundary inside a path', () => {
    const active = composeSpan('./dir\\')!;
    expect(composeSpan('./dir\\ ./foo', active)).toEqual({ kind: 'path', start: 0, query: './dir\\ ./foo' });
    expect(acceptedDirectoryPath('./src/ prose', 0)).toBeUndefined();
    expect(acceptedDirectoryPath('./src/child', 0)).toBe('./src/child');
    expect(acceptedDirectoryPath('./src/\u0000child', 0)).toBeUndefined();
    expect(suppressInvalidPathForProse('./src file')).toBe(true);
    expect(suppressInvalidPathForProse('./src\\ file')).toBe(false);
  });
  test('candidate matching decodes only the typed prefix, not raw candidate names', () => {
    expect(matchesPathCandidate('./folder\\ name', './folder\\ ', 'name')).toBe(true);
    expect(matchesPathCandidate('./folder\\\\name', './', 'folder\\name')).toBe(true);
  });
  test('an unescaped space ends an active path token while an escaped space stays in it', () => {
    const active = composeSpan('./folder')!;
    expect(composeSpan('./folder next', active)).toBeUndefined();
    expect(composeSpan('./folder\\ next', active)).toEqual({ kind: 'path', start: 0, query: './folder\\ next' });
  });
  test('fuzzy matching ranks contiguous case-insensitive candidates before ties', () => {
    expect(matchComposeCandidates([{ name: 'foo-bar' }, { name: 'fbar' }, { name: 'food' }], './fb').map(x => x.name)).toEqual(['fbar', 'foo-bar']);
  });
});
