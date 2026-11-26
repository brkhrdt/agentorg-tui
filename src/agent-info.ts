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
  return fields.filter(field => ['/settings/model', '/settings/harness', '/settings/provider', '/settings/cwd'].includes(field.path)).map(field => field.path);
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
export function renderAgentInfo(agent: Agent, raw = false, visibleFields?: readonly string[], showAll = false, colors?: { heading: string; status: string }): string {
  const style = (text: string): string => {
    if (!colors) return text;
    const headings = new Set(['OVERVIEW', 'WORKSPACE', 'SESSION', 'AGENT', 'HARNESS SETTINGS', 'METADATA / PLUGIN STATE']);
    return text.split('\n').map((line, index) => {
      const safe = line.replace(/\[/g, '[[');
      if (index === 0) return `{${colors.status}-fg}{bold}${safe}{/bold}{/${colors.status}-fg}`;
      if (headings.has(line) || line.startsWith('EXTENSION · ') || line.startsWith('PLUGIN · ')) return `{${colors.heading}-fg}{bold}${safe}{/bold}{/${colors.heading}-fg}`;
      return safe;
    }).join('\n');
  };
  if (raw) return style(jsonText(agent, 2));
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
        const label = parts.length === 1 ? `${labels.get(parts[0]!) ?? keyLabel(parts[0]!)}:` : `${nestedCore ?? (parts[0] === 'settings' && parts[1] === 'extensions' ? parts.slice(3) : parts.slice(1)).map(keyLabel).join('.')}:`;
        output.push(...valueLines(value, 2, `${label.padEnd(22)} `));
      }
    };
    const sectionFor = (parts: string[]): string => {
      if (parts[0] === 'settings' && parts[1] === 'extensions' && parts[2]) return `EXTENSION · ${parts[2]}`;
      if (parts[0] === 'settings' && parts[1] === 'cwd') return 'WORKSPACE';
      if (parts[0] === 'settings' && ['model', 'harness', 'provider'].includes(parts[1] ?? '')) return 'OVERVIEW';
      if (parts[0] === 'settings') return 'HARNESS SETTINGS';
      if (['name', 'id', 'parentId', 'state'].includes(parts[0]!)) return 'OVERVIEW';
      return sections.find(([, fields]) => fields.some(([field]) => field === parts[0]))?.[0] ?? `PLUGIN · ${parts[0]}`;
    }
    const grouped = new Map<string, string[]>();
    const add = (heading: string, row: string): void => { grouped.set(heading, [...(grouped.get(heading) ?? []), row]); };
    const collect = (node: unknown, parts: string[]): void => {
      if (node !== null && typeof node === 'object') {
        const entries = Array.isArray(node) ? node.map((child, index) => [String(index), child] as const) : Object.entries(node);
        if (!entries.length && (showAll || allowed.has(agentInfoPath(parts)))) add(sectionFor(parts), `  ${keyLabel(parts.at(-1)!)}: ${Array.isArray(node) ? '[]' : '{}'}`);
        for (const [childKey, child] of entries) collect(child, [...parts, childKey]);
      } else if (showAll || allowed.has(agentInfoPath(parts))) {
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
    const hidden = showAll ? 0 : agentInfoFields(agent).filter(field => !allowed.has(field.path)).length;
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
