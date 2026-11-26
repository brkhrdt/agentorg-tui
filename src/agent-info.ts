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
export const agentInfoFields = (agent: Agent): { path: string; label: string }[] => {
  const result: { path: string; label: string }[] = [];
  const visit = (value: unknown, parts: string[]): void => {
    if (value !== null && typeof value === 'object') {
      const entries = Array.isArray(value) ? value.map((item, index) => [String(index), item] as const) : Object.entries(value);
      if (!entries.length) result.push({ path: agentInfoPath(parts), label: parts.join('.') || 'Agent' });
      else for (const [key, child] of entries) visit(child, [...parts, key]);
    } else result.push({ path: agentInfoPath(parts), label: parts.join('.') });
  };
  for (const [key, value] of Object.entries(agent)) visit(value, [key]);
  return result;
};
export function defaultAgentInfoFields(agent: Agent): string[] {
  const fields = agentInfoFields(agent);
  return fields.filter(field => ['/settings/model', '/settings/harness', '/settings/provider', '/settings/cwd', '/parentId'].includes(field.path)).map(field => field.path);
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
export function renderAgentInfo(agent: Agent, raw = false, visibleFields?: readonly string[], showAll = false): string {
  if (raw) return jsonText(agent, 2);
  const lines: string[] = [];
  if (visibleFields) {
    const state = String(agent.state ?? 'unknown').toUpperCase();
    lines.push(`@${clean(agent.name)}  ● ${clean(state)}`, '─'.repeat(48));
    const allowed = new Set(visibleFields);
    const labels = new Map<string, string>(sections.flatMap(([, fields]) => fields.map(([key, label]) => [key, label])));
    const walk = (value: unknown, parts: string[], output: string[]): void => {
      const path = agentInfoPath(parts);
      if (value !== null && typeof value === 'object') {
        const entries = Array.isArray(value) ? value.map((item, i) => [String(i), item] as const) : Object.entries(value);
        if (!entries.length && (showAll || allowed.has(path))) output.push(`  ${parts.at(-1)}: ${Array.isArray(value) ? '[]' : '{}'}`);
        for (const [key, child] of entries) walk(child, [...parts, key], output);
      } else if (showAll || allowed.has(path)) {
        const nestedCore = parts[0] === 'settings' ? ({ model: 'Model', harness: 'Harness', provider: 'Provider', cwd: 'Working directory' } as Record<string, string>)[parts[1] ?? ''] : undefined;
        const label = parts.length === 1 ? `${labels.get(parts[0]!) ?? keyLabel(parts[0]!)}:` : `${nestedCore ?? parts.slice(1).map(keyLabel).join('.')}:`;
        output.push(...valueLines(value, 2, `${label.padEnd(22)} `));
      }
    };
    const sectionFor = (key: string): string => key === 'settings' ? 'WORKSPACE' : ['name', 'id', 'parentId', 'state'].includes(key) ? 'OVERVIEW' : sections.find(([, fields]) => fields.some(([field]) => field === key))?.[0] ?? `PLUGIN · ${key}`;
    const grouped = new Map<string, string[]>();
    for (const [key, value] of Object.entries(agent)) {
      const group = grouped.get(sectionFor(key)) ?? [];
      walk(value, [key], group);
      if (group.length) grouped.set(sectionFor(key), group);
    }
    const order = ['OVERVIEW', 'WORKSPACE', 'SESSION', 'AGENT', 'HARNESS SETTINGS', 'METADATA / PLUGIN STATE'];
    for (const heading of [...order, ...[...grouped.keys()].filter(key => !order.includes(key))]) {
      const rows = grouped.get(heading);
      if (rows?.length) { if (lines.length) lines.push(''); lines.push(heading, ...rows); }
    }
    const hidden = agentInfoFields(agent).filter(field => !allowed.has(field.path)).length;
    lines.push('', `${hidden} fields hidden · a show all · f choose fields`);
    return lines.join('\n');
  }
  for (const [heading, fields] of sections) {
    const present = fields.filter(([key]) => Object.hasOwn(agent, key));
    if (!present.length) continue;
    if (lines.length) lines.push('');
    lines.push(heading, ...present.flatMap(([key, label]) => valueLines(agent[key], 2, `${label}:`)));
  }
  const extra = Object.entries(agent).filter(([key]) => !known.has(key));
  if (extra.length) lines.push('', 'ADDITIONAL AGENT STATE', ...extra.flatMap(([key, value]) => valueLines(value, 2, `${keyLabel(key)}:`)));
  return lines.join('\n');
}
