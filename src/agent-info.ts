import type { Agent } from './protocol.js';
import { clean } from './render.js';
import { MAX_AGENT_INFO_PATH_LENGTH } from './agent-info-settings.js';

const sections = [
  ['AGENT', 'agent', [
    ['name', 'Name'], ['id', 'ID'], ['parentId', 'Parent ID'], ['state', 'State'],
    ['revision', 'Revision'], ['createdAt', 'Created'], ['updatedAt', 'Updated'],
    ['removedAt', 'Removed'], ['error', 'Error'],
  ]],
  ['SESSION', 'session', [['sessionId', 'Session ID'], ['sessionNumber', 'Session number'], ['generation', 'Generation']]],
  ['HARNESS SETTINGS', 'harness-settings', [['settings', 'Settings']]],
  ['METADATA / PLUGIN STATE', 'metadata', [['metadata', 'Metadata']]],
] as const;
const known = new Set<string>(sections.flatMap(([, , fields]) => fields.map(([key]) => key)));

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
export interface AgentInfoCategory { id: string; label: string; scopePath?: string }
export function agentInfoCategoryForParts(parts: readonly string[]): AgentInfoCategory {
  const root = parts[0] ?? '';
  const field = parts[1] ?? '';
  if (root === 'settings') {
    if (field === 'cwd') return { id: 'overview', label: 'OVERVIEW' };
    if (field === 'extensions' && parts.length >= 3) { const scopePath = agentInfoPath(parts.slice(0, 3)); return { id: `extension:${scopePath}`, label: `EXTENSION · ${parts[2] || '(empty namespace)'}`, scopePath }; }
    if (field === 'extensions') return { id: 'extensions', label: 'EXTENSIONS' };
    if (['model', 'harness', 'provider'].includes(field) || parts.length === 1) return { id: 'overview', label: 'OVERVIEW' };
    return { id: 'harness-settings', label: 'HARNESS SETTINGS' };
  }
  if (['name', 'id', 'parentId', 'state'].includes(root)) return { id: 'overview', label: 'OVERVIEW' };
  if (['sessionId', 'sessionNumber', 'generation'].includes(root)) return { id: 'session', label: 'SESSION' };
  if (root === 'metadata') return { id: 'metadata', label: 'METADATA / PLUGIN STATE', scopePath: agentInfoPath([root]) };
  const coreSection = sections.find(([ , , fields ]) => fields.some(([key]) => key === root));
  if (coreSection) return { id: `core:${coreSection[1]}`, label: coreSection[0] };
  const scopePath = agentInfoPath([root]);
  return { id: `agent-field:${scopePath}`, label: `PLUGIN · ${root}`, scopePath };
}
function agentInfoPathParts(path: string): string[] {
  return path.split('/').slice(1).map(part => part.replace(/~1/g, '/').replace(/~0/g, '~'));
}
function isLegacyWorkspacePathParts(parts: readonly string[]): boolean {
  return parts[0] === 'settings' && parts[1] === 'cwd';
}
function isEmptyExtensionNamespacePathParts(parts: readonly string[]): boolean {
  return parts[0] === 'settings' && parts[1] === 'extensions' && parts.length >= 3 && parts[2] === '';
}
export function agentInfoCategoryForPath(path: string): AgentInfoCategory {
  return agentInfoCategoryForParts(agentInfoPathParts(path));
}
/** Return the category ID only when every path below this JSON Pointer stays in that category. */
export function agentInfoSubtreeOwner(path: string): string | undefined {
  const parts = agentInfoPathParts(path);
  if (!parts.length || (parts[0] === 'settings' && parts.length === 1)) return undefined;
  if (parts[0] === 'settings' && parts[1] === 'extensions' && parts.length === 2) return undefined;
  return agentInfoCategoryForParts(parts).id;
}
export function agentInfoCategories(nodes: readonly AgentInfoCatalogNode[] = []): AgentInfoCategory[] {
  const defaults = [['name'], ['settings', 'cwd'], ['sessionId'], ['revision'], ['settings', 'env'], ['metadata'], ['settings', 'extensions']]
    .map(parts => agentInfoCategoryForParts(parts));
  const categories = [...new Map([...defaults, ...nodes.map(node => node.category)].map(category => [category.id, category])).values()];
  const priority = ['overview', 'session', 'core:agent', 'harness-settings', 'metadata', 'extensions'];
  return categories.sort((a, b) => {
    const ai = priority.indexOf(a.id), bi = priority.indexOf(b.id);
    return (ai < 0 ? priority.length : ai) - (bi < 0 ? priority.length : bi) || a.id.localeCompare(b.id);
  });
}
export interface AgentInfoCatalogNode { path: string; label: string; kind: 'group' | 'field'; renderable?: boolean; category: AgentInfoCategory }
export function agentInfoCatalog(agents: Iterable<Agent>): AgentInfoCatalogNode[] {
  const nodes = new Map<string, AgentInfoCatalogNode>();
  const core = ['name','id','parentId','state','revision','createdAt','updatedAt','removedAt','error','sessionId','sessionNumber','generation','settings.model','settings.harness','settings.provider','settings.cwd','settings.extensions'];
  for (const field of core) {
    const parts = field.split('.');
    for (let i = 1; i <= parts.length; i++) { const pathParts = parts.slice(0, i); const path = agentInfoPath(pathParts); nodes.set(path, { path, label: pathParts.map(keyLabel).join(' · '), kind: i === parts.length && field !== 'settings.extensions' ? 'field' : 'group', renderable: false, category: agentInfoCategoryForParts(pathParts) }); }
  }
  const visit = (value: unknown, parts: string[]): void => {
    const path = agentInfoPath(parts);
    const kind = value !== null && typeof value === 'object' && !Array.isArray(value) ? 'group' : 'field';
    const prior = nodes.get(path);
    const renderable = kind === 'group' ? Object.keys(value as Record<string, unknown>).length === 0 : true;
    nodes.set(path, { path, label: parts.map(keyLabel).join(' · '), kind: prior?.kind === 'group' || kind === 'group' ? 'group' : 'field', renderable: !!prior?.renderable || renderable, category: agentInfoCategoryForParts(parts) });
    if (kind === 'group') for (const [key, child] of Object.entries(value as Record<string, unknown>)) visit(child, [...parts, key]);
  };
  for (const agent of agents) for (const [key, value] of Object.entries(agent)) visit(value, [key]);
  return [...nodes.values()].sort((a, b) => a.path.localeCompare(b.path));
}
export interface AgentInfoPickerSection {
  category: AgentInfoCategory;
  nodes: AgentInfoCatalogNode[];
  equivalentSubtreePath?: string;
  exactValuePaths: string[];
  relativeRootPath?: string;
}
export function agentInfoPickerSections(nodes: readonly AgentInfoCatalogNode[]): AgentInfoPickerSection[] {
  return agentInfoCategories(nodes).filter(category => category.id !== 'extensions').map(category => {
    const categoryNodes = nodes.filter(node => node.category.id === category.id);
    const scopeNodes = category.scopePath ? nodes.filter(node => node.path === category.scopePath || node.path.startsWith(`${category.scopePath}/`)) : [];
    const selectableScopeNodes = scopeNodes.filter(node => node.kind === 'field' || node.renderable === true);
    const equivalentSubtreePath = category.scopePath && (!selectableScopeNodes.length || selectableScopeNodes.every(node => node.category.id === category.id))
      ? category.scopePath : undefined;
    const rootNode = equivalentSubtreePath ? categoryNodes.find(node => node.path === equivalentSubtreePath && node.kind === 'group') : undefined;
    const exactValuePath = rootNode?.renderable ? rootNode.path : undefined;
    const sectionNodes = categoryNodes.filter(node => !(node.path === equivalentSubtreePath && node.kind === 'group' && !exactValuePath));
    const paths = categoryNodes.map(node => agentInfoPathParts(node.path));
    let common: string[] = [];
    if (paths.length) {
      const shortest = Math.min(...paths.map(parts => parts.length));
      while (common.length < shortest && paths.every(parts => parts[common.length] === paths[0]![common.length])) common.push(paths[0]![common.length]!);
    }
    let relativeRootPath = equivalentSubtreePath;
    if (!relativeRootPath && common.length) {
      const commonPath = agentInfoPath(common);
      const commonNode = nodes.find(node => node.path === commonPath);
      relativeRootPath = commonNode?.kind === 'group' ? commonPath : agentInfoPath(common.slice(0, -1));
    }
    return {
      category,
      nodes: sectionNodes,
      ...(equivalentSubtreePath ? { equivalentSubtreePath } : {}),
      exactValuePaths: exactValuePath ? [exactValuePath] : [],
      ...(relativeRootPath ? { relativeRootPath } : {}),
    };
  });
}
export function agentInfoPickerRowScope(section: AgentInfoPickerSection, node: AgentInfoCatalogNode): 'exact' | 'subtree' {
  return section.exactValuePaths.includes(node.path) ? 'exact' : node.kind === 'group' ? 'subtree' : 'exact';
}
export function agentInfoPickerRowSuffix(section: AgentInfoPickerSection, node: AgentInfoCatalogNode): string {
  return section.exactValuePaths.includes(node.path) ? ' (exact)' : node.kind === 'group' ? ' (all)' : '';
}
export function agentInfoPickerRelativeParts(section: AgentInfoPickerSection, node: AgentInfoCatalogNode): string[] {
  const parts = agentInfoPathParts(node.path);
  const root = section.relativeRootPath ? agentInfoPathParts(section.relativeRootPath) : [];
  const relative = root.length && root.every((part, index) => parts[index] === part) ? parts.slice(root.length) : parts.slice(-1);
  return relative.length ? relative : parts.slice(-1);
}
export function agentInfoPickerRelativeLabels(section: AgentInfoPickerSection, node: AgentInfoCatalogNode, friendlyLabels: Readonly<Record<string, string>> = {}): string[] {
  return agentInfoPickerRelativeParts(section, node).map(part => clean(Object.hasOwn(friendlyLabels, part) ? friendlyLabels[part]! : keyLabel(part)).replace(/\//g, '／').replace(/[\r\n]/g, ' '));
}
export interface AgentInfoRule { path: string; scope: 'exact' | 'subtree' | 'category'; visible: boolean; categoryId?: string }
/** Legacy strings were exact paths; never infer wildcard semantics from their spelling. */
export function normalizeAgentInfoRules(value: readonly (string | AgentInfoRule)[]): AgentInfoRule[] {
  return value.map(rule => typeof rule === 'string'
    ? { path: rule, scope: 'exact', visible: true }
    : { path: rule.path, scope: rule.scope, visible: rule.visible, ...(rule.categoryId ? { categoryId: rule.categoryId } : {}) });
}
export function agentInfoNextRuleVisibility(scope: AgentInfoRule['scope'], path: string, rules: readonly (string | AgentInfoRule)[], currentState: 'all' | 'none' | 'mixed', categoryId?: string): boolean {
  const existing = [...rules].reverse().map(candidate => typeof candidate === 'string'
    ? { path: candidate, scope: 'exact' as const, visible: true } : candidate)
    .find(rule => rule.scope === scope && (scope === 'category' ? rule.categoryId === categoryId : rule.path === path));
  if (existing) return !existing.visible;
  return currentState !== 'all';
}
export function toggleAgentInfoPathRule(path: string, scope: 'exact' | 'subtree', rules: readonly AgentInfoRule[], currentState: 'all' | 'none' | 'mixed'): AgentInfoRule[] {
  if (path.length > MAX_AGENT_INFO_PATH_LENGTH) throw new RangeError(`Agent Info path exceeds ${MAX_AGENT_INFO_PATH_LENGTH} characters`);
  const visible = agentInfoNextRuleVisibility(scope, path, rules, currentState);
  return [...rules.filter(rule => rule.path !== path || rule.scope !== scope), { path, scope, visible }];
}
export function toggleAgentInfoCategoryRule(categoryId: string, _equivalentSubtreePath: string | undefined, rules: readonly AgentInfoRule[], currentState: 'all' | 'none' | 'mixed'): AgentInfoRule[] {
  const visible = currentState !== 'all';
  const retained = rules.filter(rule => {
    if (rule.scope === 'category') return rule.categoryId !== categoryId && !(categoryId === 'overview' && rule.categoryId === 'workspace');
    if (rule.scope === 'exact') return agentInfoCategoryForPath(rule.path).id !== categoryId;
    return agentInfoSubtreeOwner(rule.path) !== categoryId;
  });
  return [...retained, { path: '', scope: 'category', categoryId, visible }];
}
export function agentInfoRuleState(path: string, rules: readonly (string | AgentInfoRule)[], defaults: readonly string[] = [], categoryId = agentInfoCategoryForPath(path).id, _categoryScopePath?: string): boolean {
  let best = -1, bestScope = -1;
  let bestRule: AgentInfoRule | undefined;
  let visible = defaults.some(item => item === path || path.startsWith(`${item}/`));
  let categoryVisible: boolean | undefined;
  let legacyWorkspaceVisible: boolean | undefined;
  let legacyExtensionsVisible: boolean | undefined;
  const pathParts = agentInfoPathParts(path);
  const legacyWorkspacePath = isLegacyWorkspacePathParts(pathParts);
  const emptyExtensionPath = isEmptyExtensionNamespacePathParts(pathParts);
  for (let i = 0; i < rules.length; i++) {
    const candidate = rules[i]!;
    const rule: AgentInfoRule = typeof candidate === 'string' ? { path: candidate, scope: 'exact', visible: true } : candidate;
    if (rule.scope === 'category') {
      if (rule.categoryId === categoryId) categoryVisible = rule.visible;
      if (legacyWorkspacePath && rule.categoryId === 'workspace') legacyWorkspaceVisible = rule.visible;
      if (emptyExtensionPath && rule.categoryId === 'extensions') legacyExtensionsVisible = rule.visible;
      continue;
    }
    const match = rule.scope === 'subtree' ? (path === rule.path || path.startsWith(`${rule.path}/`)) : path === rule.path;
    const scopeRank = rule.scope === 'exact' ? 1 : 0;
    if (match && (rule.path.length > best || (rule.path.length === best && scopeRank >= bestScope))) { best = rule.path.length; bestScope = scopeRank; visible = rule.visible; bestRule = rule; }
  }
  // Exact and category-owned subtree rules are path-local exceptions above all category policy.
  if (bestRule?.scope === 'exact') return visible;
  if (bestRule?.scope === 'subtree' && agentInfoSubtreeOwner(bestRule.path) === categoryId) return visible;
  // Persisted category IDs remain valid fallbacks, scoped to their decoded legacy branches.
  if (legacyWorkspaceVisible !== undefined) return legacyWorkspaceVisible;
  if (categoryVisible !== undefined) return categoryVisible;
  if (legacyExtensionsVisible !== undefined) return legacyExtensionsVisible;
  // Current category policy outranks broad cross-category subtree/default inheritance.
  return categoryVisible ?? visible;
}
export function agentInfoCategoryState(category: AgentInfoCategory, nodes: readonly AgentInfoCatalogNode[], rules: readonly (string | AgentInfoRule)[], defaults: readonly string[] = []): 'all' | 'none' | 'mixed' {
  const fields = nodes.filter(candidate => candidate.category.id === category.id && (candidate.kind === 'field' || candidate.renderable === true));
  if (!fields.length) return agentInfoRuleState(category.scopePath ?? '', rules, defaults, category.id, category.scopePath) ? 'all' : 'none';
  const states = fields.map(field => agentInfoRuleState(field.path, rules, defaults, category.id, category.scopePath));
  return states.every(Boolean) ? 'all' : states.some(Boolean) ? 'mixed' : 'none';
}
export function agentInfoCatalogGroupState(node: AgentInfoCatalogNode, nodes: readonly AgentInfoCatalogNode[], rules: readonly (string | AgentInfoRule)[], defaults: readonly string[] = []): 'all' | 'none' | 'mixed' {
  const scope = node.kind === 'group' ? nodes.filter(candidate => candidate.path === node.path || candidate.path.startsWith(`${node.path}/`)) : [node];
  const candidates = scope.filter(candidate => candidate.kind === 'field' || candidate.renderable === true);
  const states = (candidates.length ? candidates : [node]).map(candidate => agentInfoRuleState(candidate.path, rules, defaults));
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
export function renderAgentInfo(agent: Agent, raw = false, visibleFields?: readonly (string | AgentInfoRule)[], showAll = false, colors?: { heading: string; status: string }, defaultFields: readonly string[] = []): string {
  const style = (text: string): string => {
    if (!colors) return text;
    const headings = new Set(['OVERVIEW', 'SESSION', 'AGENT', 'HARNESS SETTINGS', 'METADATA / PLUGIN STATE']);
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
    const defaults = visibleFields === undefined ? defaultAgentInfoFields(agent).map(rule => rule.path) : defaultFields;
    const visible = (path: string): boolean => agentInfoRuleState(path, visibleFields, defaults);
    const labels = new Map<string, string>(sections.flatMap(([, , fields]) => fields.map(([key, label]) => [key, label])));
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
    const grouped = new Map<string, { category: AgentInfoCategory; rows: string[] }>();
    const add = (category: AgentInfoCategory, row: string): void => {
      const group = grouped.get(category.id) ?? { category, rows: [] };
      group.rows.push(row); grouped.set(category.id, group);
    };
    const collect = (node: unknown, parts: string[]): void => {
      if (node !== null && typeof node === 'object' && !Array.isArray(node)) {
        const entries = Object.entries(node);
        if (!entries.length && (showAll || visible(agentInfoPath(parts)))) add(agentInfoCategoryForParts(parts), `  ${keyLabel(parts.at(-1)!)}: ${Array.isArray(node) ? '[]' : '{}'}`);
        for (const [childKey, child] of entries) collect(child, [...parts, childKey]);
      } else if (showAll || visible(agentInfoPath(parts))) {
        const rows: string[] = []; walk(node, parts, rows);
        for (const row of rows) add(agentInfoCategoryForParts(parts), row);
      }
    };
    for (const [key, value] of Object.entries(agent)) collect(value, [key]);
    for (const category of agentInfoCategories(agentInfoCatalog([agent]))) {
      const group = grouped.get(category.id);
      if (group?.rows.length) { if (lines.length) lines.push(''); lines.push(clean(group.category.label).replace(/[\r\n]/g, ' '), ...group.rows); }
    }
    const hidden = showAll ? 0 : agentInfoFields(agent).filter(field => !visible(field.path)).length;
    lines.push('', showAll ? '0 fields hidden · all fields shown temporarily · a hide again · f choose fields' : `${hidden} fields hidden · a show all · f choose fields`);
    return style(lines.join('\n'));
  }
  for (const [heading, , fields] of sections) {
    const present = fields.filter(([key]) => Object.hasOwn(agent, key));
    if (!present.length) continue;
    if (lines.length) lines.push('');
    lines.push(heading, ...present.flatMap(([key, label]) => valueLines(agent[key], 2, `${label}:`)));
  }
  const extra = Object.entries(agent).filter(([key]) => !known.has(key));
  if (extra.length) lines.push('', 'ADDITIONAL AGENT STATE', ...extra.flatMap(([key, value]) => valueLines(value, 2, `${keyLabel(key)}:`)));
  return style(lines.join('\n'));
}
