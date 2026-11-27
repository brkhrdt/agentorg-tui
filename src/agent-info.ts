import type { Agent } from './protocol.js';
import { clean } from './render.js';

const sections = [
  ['AGENT', [
    ['name', 'Name'], ['id', 'ID'], ['parentId', 'Parent ID'], ['state', 'State'],
    ['revision', 'Revision'], ['createdAt', 'Created'], ['updatedAt', 'Updated'],
    ['removedAt', 'Removed'], ['error', 'Error'],
  ]],
  ['SESSION', [['sessionId', 'Session ID'], ['sessionNumber', 'Session number'], ['generation', 'Generation']]],
  ['HARNESS SETTINGS', [['settings', 'Settings']]],
  ['METADATA / PLUGIN STATE', [['metadata', 'Metadata']]],
] as const;
const known = new Set<string>(sections.flatMap(([, fields]) => fields.map(([key]) => key)));

// Keep plugin/map keys intact, including keys that would otherwise look like
// several lines or an empty label. Values are never clipped or summarized.
const jsonText = (value: unknown, indent?: number): string => JSON.stringify(value, null, indent)
  .replace(/[\x7f-\x9f]/g, ch => `\\u${ch.charCodeAt(0).toString(16).padStart(4, '0')}`);
const keyLabel = (key: string): string => /^[\w.:/-]+$/.test(key) ? key : jsonText(key);
/** Stable, unambiguous paths: JSON Pointer escaping for arbitrary plugin keys. */
export const agentInfoPath = (parts: readonly string[]): string => parts.map(part => `/${part.replace(/~/g, '~0').split('/').join('~1')}`).join('');
/** Restore a Blessed scrollable list's viewport without moving its selected item. */
export function restoreListViewportOrigin(list: { childBase: number; childOffset: number }, origin: number, selectedRow?: number, visibleRows?: number, totalRows?: number): void {
  const maxOrigin = visibleRows !== undefined && visibleRows > 0 && totalRows !== undefined ? Math.max(0, totalRows - visibleRows) : Infinity;
  let top = Math.min(maxOrigin, Math.max(0, origin));
  if (selectedRow !== undefined && visibleRows !== undefined && visibleRows > 0) {
    if (selectedRow < top) top = selectedRow;
    else if (selectedRow >= top + visibleRows) top = Math.min(maxOrigin, selectedRow - visibleRows + 1);
  }
  list.childBase = top;
  list.childOffset = 0;
}
export function agentInfoSectionRunKey(group: string, ordinal: number): string {
  return `header:${group}:run:${ordinal}`;
}
export function resolveInfoPickerAnchor(rowKeys: readonly string[], anchorKey: string, sectionFields: readonly string[] = []): string | undefined {
  if (!anchorKey.startsWith('header:')) return rowKeys.includes(anchorKey) ? anchorKey : undefined;
  for (const field of sectionFields) {
    const index = rowKeys.indexOf(field);
    if (index < 0) continue;
    for (let row = index; row >= 0; row--) if (rowKeys[row]!.startsWith('header:')) return rowKeys[row];
  }
  return undefined;
}
function blessedLiteral(text: string): string {
  return text.replace(/[{}]/g, character => character === '{' ? '{open}' : '{close}');
}
export const agentInfoFields = (agent: Agent): { path: string; label: string }[] => {
  const result: { path: string; label: string }[] = [];
  const visit = (value: unknown, parts: string[]): void => {
    if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
      const entries = Object.entries(value);
      if (!entries.length) result.push({ path: agentInfoPath(parts), label: parts.join('.') || 'Agent' });
      else for (const [key, child] of entries) visit(child, [...parts, key]);
    } else result.push({ path: agentInfoPath(parts), label: parts.join('.') });
  };
  for (const [key, value] of Object.entries(agent)) visit(value, [key]);
  return result;
};
export interface AgentInfoCatalogNode { path: string; label: string; kind: 'group' | 'field'; renderable?: boolean }
export function agentInfoCatalog(agents: Iterable<Agent>): AgentInfoCatalogNode[] {
  const nodes = new Map<string, AgentInfoCatalogNode>();
  const core = ['name','id','parentId','state','revision','createdAt','updatedAt','removedAt','error','sessionId','sessionNumber','generation','settings.model','settings.harness','settings.provider','settings.cwd','settings.extensions'];
  for (const field of core) {
    const parts = field.split('.');
    for (let i = 1; i <= parts.length; i++) { const pathParts = parts.slice(0, i); const path = agentInfoPath(pathParts); nodes.set(path, { path, label: pathParts.map(keyLabel).join(' · '), kind: i === parts.length && field !== 'settings.extensions' ? 'field' : 'group', renderable: false }); }
  }
  const visit = (value: unknown, parts: string[]): void => {
    const path = agentInfoPath(parts);
    const kind = value !== null && typeof value === 'object' && !Array.isArray(value) ? 'group' : 'field';
    const prior = nodes.get(path);
    const renderable = kind === 'group' ? Object.keys(value as Record<string, unknown>).length === 0 : true;
    nodes.set(path, { path, label: parts.map(keyLabel).join(' · '), kind: prior?.kind === 'group' || kind === 'group' ? 'group' : 'field', renderable: !!prior?.renderable || renderable });
    if (kind === 'group') for (const [key, child] of Object.entries(value as Record<string, unknown>)) visit(child, [...parts, key]);
  };
  for (const agent of agents) for (const [key, value] of Object.entries(agent)) visit(value, [key]);
  return [...nodes.values()].sort((a, b) => a.path.localeCompare(b.path));
}
export interface AgentInfoRule { path: string; scope: 'exact' | 'subtree'; visible: boolean }
/** Legacy strings were exact paths; never infer wildcard semantics from their spelling. */
export function normalizeAgentInfoRules(value: readonly (string | AgentInfoRule)[]): AgentInfoRule[] {
  return value.map(rule => typeof rule === 'string'
    ? { path: rule, scope: 'exact', visible: true }
    : { path: rule.path, scope: rule.scope, visible: rule.visible });
}
export function agentInfoRuleState(path: string, rules: readonly (string | AgentInfoRule)[], defaults: readonly string[] = []): boolean {
  let best = -1, bestScope = -1, visible = defaults.some(item => item === path || path.startsWith(`${item}/`));
  for (let i = 0; i < rules.length; i++) {
    const candidate = rules[i]!;
    const rule: AgentInfoRule = typeof candidate === 'string' ? { path: candidate, scope: 'exact', visible: true } : candidate;
    const match = rule.scope === 'subtree' ? (path === rule.path || path.startsWith(`${rule.path}/`)) : path === rule.path;
    const scopeRank = rule.scope === 'exact' ? 1 : 0;
    if (match && (rule.path.length > best || (rule.path.length === best && scopeRank >= bestScope))) { best = rule.path.length; bestScope = scopeRank; visible = rule.visible; }
  }
  return visible;
}
export function agentInfoCatalogGroupState(node: AgentInfoCatalogNode, nodes: readonly AgentInfoCatalogNode[], rules: readonly (string | AgentInfoRule)[]): 'all' | 'none' | 'mixed' {
  const scope = node.kind === 'group' ? nodes.filter(candidate => candidate.path === node.path || candidate.path.startsWith(`${node.path}/`)) : [node];
  const candidates = scope.filter(candidate => candidate.kind === 'field' || candidate.renderable === true);
  const states = (candidates.length ? candidates : [node]).map(candidate => agentInfoRuleState(candidate.path, rules));
  return states.every(Boolean) ? 'all' : states.some(Boolean) ? 'mixed' : 'none';
}
export function defaultAgentInfoFields(_agent?: Agent): AgentInfoRule[] {
  return ['/settings/model', '/settings/harness', '/settings/provider', '/settings/cwd'].map(path => ({ path, scope: 'exact', visible: true }));
}
function valueLines(value: unknown, indent: number, label: string): string[] {
  const prefix = ' '.repeat(indent) + label;
  if (value !== null && typeof value === 'object') {
    const entries = Array.isArray(value)
      ? value.map(item => ['•', item] as const)
      : Object.entries(value).map(([key, child]) => [`${keyLabel(key)}:`, child] as const);
    if (!entries.length) return [`${prefix} ${Array.isArray(value) ? '[]' : '{}'}`];
    return [prefix, ...entries.flatMap(([key, child]) => valueLines(child, indent + 2, key))];
  }
  const text = typeof value === 'string' ? clean(value) : String(value);
  if (!text) return [`${prefix} ""`];
  const lines = text.split('\n');
  return lines.length === 1 ? [`${prefix} ${text}`] : [prefix, ...lines.map(line => ' '.repeat(indent + 2) + line)];
}

/** Complete public agent record from the snapshot, including unknown fields. */
export function renderAgentInfo(agent: Agent, raw = false, visibleFields?: readonly (string | AgentInfoRule)[], showAll = false, colors?: { heading: string; status: string }): string {
  const style = (text: string): string => {
    if (!colors) return text;
    const headings = new Set(['OVERVIEW', 'WORKSPACE', 'SESSION', 'AGENT', 'HARNESS SETTINGS', 'METADATA / PLUGIN STATE']);
    return text.split('\n').map((line, index) => {
      if (!line) return '';
      const literal = blessedLiteral(line);
      if (index === 0) return `{${colors.status}-fg}{bold}${literal}{/bold}{/${colors.status}-fg}`;
      if (headings.has(line) || line.startsWith('EXTENSION · ') || line.startsWith('PLUGIN · ')) return `{${colors.heading}-fg}{bold}${literal}{/bold}{/${colors.heading}-fg}`;
      return literal;
    }).join('\n');
  };
  if (raw) return jsonText(agent, 2);
  const lines: string[] = [];
  if (visibleFields) {
    const state = String(agent.state ?? 'unknown').toUpperCase();
    lines.push(`@${clean(agent.name).replace(/[\r\n]/g, ' ')}  ● ${clean(state).replace(/[\r\n]/g, ' ')}`, '─'.repeat(48));
    const defaults = visibleFields === undefined ? defaultAgentInfoFields(agent).map(rule => rule.path) : [];
    const visible = (path: string): boolean => agentInfoRuleState(path, visibleFields, defaults);
    const labels = new Map<string, string>(sections.flatMap(([, fields]) => fields.map(([key, label]) => [key, label])));
    const walk = (value: unknown, parts: string[], output: string[]): void => {
      const path = agentInfoPath(parts);
      if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
        const entries = Object.entries(value);
        if (!entries.length && (showAll || visible(path))) output.push(`  ${parts.at(-1)}: ${Array.isArray(value) ? '[]' : '{}'}`);
        for (const [key, child] of entries) walk(child, [...parts, key], output);
      } else if (showAll || visible(path)) {
        const nestedCore = parts[0] === 'settings' ? ({ model: 'Model', harness: 'Harness', provider: 'Provider', cwd: 'Working directory' } as Record<string, string>)[parts[1] ?? ''] : undefined;
        const label = parts.length === 1 ? `${labels.get(parts[0]!) ?? keyLabel(parts[0]!)}:` : `${nestedCore ?? (parts[0] === 'settings' && parts[1] === 'extensions' ? parts.slice(3) : parts.slice(1)).map(keyLabel).join('.')}:`;
        output.push(...valueLines(value, 2, `${label.padEnd(22)} `));
      }
    };
    const sectionFor = (parts: string[]): string => {
      if (parts[0] === 'settings' && parts[1] === 'extensions' && parts[2]) return `EXTENSION · ${clean(parts[2]).replace(/[\r\n]/g, ' ')}`;
      if (parts[0] === 'settings' && parts[1] === 'cwd') return 'WORKSPACE';
      if (parts[0] === 'settings' && ['model', 'harness', 'provider'].includes(parts[1] ?? '')) return 'OVERVIEW';
      if (parts[0] === 'settings') return 'HARNESS SETTINGS';
      if (['name', 'id', 'parentId', 'state'].includes(parts[0]!)) return 'OVERVIEW';
      return sections.find(([, fields]) => fields.some(([field]) => field === parts[0]))?.[0] ?? `PLUGIN · ${clean(parts[0]!).replace(/[\r\n]/g, ' ')}`;
    }
    const grouped = new Map<string, string[]>();
    const add = (heading: string, row: string): void => { grouped.set(heading, [...(grouped.get(heading) ?? []), row]); };
    const collect = (node: unknown, parts: string[]): void => {
      if (node !== null && typeof node === 'object' && !Array.isArray(node)) {
        const entries = Object.entries(node);
        if (!entries.length && (showAll || visible(agentInfoPath(parts)))) add(sectionFor(parts), `  ${keyLabel(parts.at(-1)!)}: ${Array.isArray(node) ? '[]' : '{}'}`);
        for (const [childKey, child] of entries) collect(child, [...parts, childKey]);
      } else if (showAll || visible(agentInfoPath(parts))) {
        const rows: string[] = []; walk(node, parts, rows);
        for (const row of rows) add(sectionFor(parts), row);
      }
    };
    for (const [key, value] of Object.entries(agent)) collect(value, [key]);
    const order = ['OVERVIEW', 'WORKSPACE', 'SESSION', 'AGENT', 'HARNESS SETTINGS', 'METADATA / PLUGIN STATE'];
    for (const heading of [...order, ...[...grouped.keys()].filter(key => !order.includes(key))]) {
      const rows = grouped.get(heading);
      if (rows?.length) { if (lines.length) lines.push(''); lines.push(heading, ...rows); }
    }
    const hidden = showAll ? 0 : agentInfoFields(agent).filter(field => !visible(field.path)).length;
    lines.push('', showAll ? '0 fields hidden · all fields shown temporarily · a hide again · f choose fields' : `${hidden} fields hidden · a show all · f choose fields`);
    return style(lines.join('\n'));
  }
  for (const [heading, fields] of sections) {
    const present = fields.filter(([key]) => Object.hasOwn(agent, key));
    if (!present.length) continue;
    if (lines.length) lines.push('');
    lines.push(heading, ...present.flatMap(([key, label]) => valueLines(agent[key], 2, `${label}:`)));
  }
  const extra = Object.entries(agent).filter(([key]) => !known.has(key));
  if (extra.length) lines.push('', 'ADDITIONAL AGENT STATE', ...extra.flatMap(([key, value]) => valueLines(value, 2, `${keyLabel(key)}:`)));
  return style(lines.join('\n'));
}
