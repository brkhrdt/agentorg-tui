import { fuzzyNameScore } from './mention-completion.js';

export interface ComposeSpan { kind: 'path' | 'mention'; start: number; query: string }
export interface ComposeCandidate { name: string; path: string; kind: 'directory' | 'file'; token?: string }

export function hasUnescapedWhitespace(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    if (value[index] === '\\' && (value[index + 1] === '\\' || /[ \t]/u.test(value[index + 1] ?? ''))) { index++; continue; }
    if (/\s/u.test(value[index])) return true;
  }
  return false;
}

function pathTriggers(value: string): RegExpMatchArray[] {
  return [...value.matchAll(/(?:^|\s)(\.\/)/gu)].filter(match => {
    if (!match.index) return true;
    const boundary = match.index + match[0].length - match[1].length - 1;
    let slashes = 0;
    for (let i = boundary - 1; i >= 0 && value[i] === '\\'; i--) slashes++;
    return slashes % 2 === 0;
  });
}

export function decodePathQuery(query: string): string {
  return query.replace(/\\([\\ \t])/gu, '$1');
}

export function escapePathInsertion(value: string): string {
  return value.replace(/([\\ \t])/gu, '\\$1');
}

export function sameLookupDirectory(left: string, right: string): boolean {
  const directory = (query: string) => query.slice(0, query.lastIndexOf('/') + 1);
  return directory(left) === directory(right);
}

export function matchesPathCandidate(query: string, typedPrefix: string, rawName: string): boolean {
  return decodePathQuery(query) === decodePathQuery(typedPrefix) + rawName;
}

export function acceptedDirectoryPath(value: string, start: number): string | undefined {
  const query = value.slice(start);
  return query.startsWith('./') && !hasUnescapedWhitespace(query.slice(2)) && !/[\r\n\u0000-\u001f]/u.test(query) ? query : undefined;
}

export function suppressInvalidPathForProse(query: string): boolean {
  return hasUnescapedWhitespace(query);
}

export interface ComposeLookupToken { request: number; draft: string }

export class ComposeCompletionController {
  private currentRequest = 0;
  private currentDraft = '';
  private observedDraft?: string;
  private loadingTimer?: ReturnType<typeof setTimeout>;

  refresh(draft: string): void {
    if (draft === this.observedDraft) return;
    this.observedDraft = draft; this.invalidate();
  }

  begin(request: number, draft: string): ComposeLookupToken {
    this.cancelLoading();
    this.currentRequest = request; this.currentDraft = draft;
    return { request, draft };
  }

  invalidate(): void { this.currentRequest++; this.currentDraft = ''; this.cancelLoading(); }

  isCurrent(token: ComposeLookupToken, currentDraft: string): boolean {
    return token.request === this.currentRequest && token.draft === this.currentDraft && token.draft === currentDraft;
  }

  scheduleLoading(token: ComposeLookupToken, currentDraft: () => string, isContextCurrent: () => boolean, show: () => void, delay = 200): void {
    this.cancelLoading();
    this.loadingTimer = setTimeout(() => {
      this.loadingTimer = undefined;
      if (this.isCurrent(token, currentDraft()) && isContextCurrent()) show();
    }, delay);
  }

  settle(token: ComposeLookupToken): void {
    if (token.request === this.currentRequest) this.cancelLoading();
  }

  runIfCurrent<T>(token: ComposeLookupToken, currentDraft: string, apply: () => T): T | undefined {
    if (!this.isCurrent(token, currentDraft)) return;
    return apply();
  }

  private cancelLoading(): void {
    if (this.loadingTimer) clearTimeout(this.loadingTimer);
    this.loadingTimer = undefined;
  }
}

/** Completion is deliberately end-of-draft only, matching Blessed's composer behavior. */
export function composeSpan(value: string, active?: ComposeSpan): ComposeSpan | undefined {
  const match = pathTriggers(value).at(-1);
  if (match && match.index !== undefined) {
    const start = match.index + match[0].length - match[1].length;
    if (active?.kind === 'path' && start > active.start) {
      const query = value.slice(start);
      if (query && !hasUnescapedWhitespace(query.slice(2)) && !/[\r\n\u0000-\u001f]/u.test(query)) return { kind: 'path', start, query };
    }
  }
  if (active?.kind === 'path' && active.start <= value.length) {
    const suffix = value.slice(active.start);
    const marker = active.query.startsWith('../') ? '../' : active.query.startsWith('./') ? './' : '/';
    if (suffix.startsWith(marker) && !hasUnescapedWhitespace(suffix.slice(marker.length)) && !/[\r\n\u0000-\u001f]/u.test(suffix)) return { kind: 'path', start: active.start, query: suffix };
  }
  if (match && match.index !== undefined) {
    const start = match.index + match[0].length - match[1].length;
    const query = value.slice(start);
    if (query && !hasUnescapedWhitespace(query.slice(2)) && !/[\r\n\u0000-\u001f]/u.test(query)) return { kind: 'path', start, query };
  }
  const mention = value.match(/(?:^|\s)(@[\p{L}\p{N}_./-]*)$/u);
  if (mention) return { kind: 'mention', start: value.length - mention[1].length, query: mention[1] };
}

export function pathLookupInput(query: string): string { return decodePathQuery(query); }

export function matchComposeCandidates<T extends { name: string }>(items: T[], query: string): T[] {
  const component = decodePathQuery(query).slice(decodePathQuery(query).lastIndexOf('/') + 1);
  return items.map((item, index) => ({ item, index, score: fuzzyNameScore(item.name, component) }))
    .filter((x): x is { item: T; index: number; score: number } => x.score !== undefined)
    .sort((a, b) => a.score - b.score || a.index - b.index).map(x => x.item);
}

export function replaceComposeSpan(value: string, span: ComposeSpan, insertion: string): string | undefined {
  if (span.start < 0 || span.start > value.length || !value.slice(span.start).startsWith(span.query)) return;
  return value.slice(0, span.start) + insertion;
}

export function composeWindow<T>(items: T[], selected: number, size = 4): { items: T[]; start: number } {
  const count = Math.max(0, Math.min(size, items.length));
  const start = Math.max(0, Math.min(items.length - count, selected - Math.floor((count - 1) / 2)));
  return { items: items.slice(start, start + count), start };
}
