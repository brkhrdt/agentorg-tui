import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { homedir } from 'node:os';

export type Level = 0 | 1 | 2 | 3 | 4;
export const LEVEL_NAMES = ['hidden', 'summary', 'extended', 'full', 'raw'] as const;
export const TABLE_FIELDS = ['name', 'status', 'model', 'event', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'totalTokens', 'cost', 'error', 'harness', 'provider', 'cwd', 'session', 'revision'] as const;
export type BuiltinTableField = typeof TABLE_FIELDS[number];
export type TableField = BuiltinTableField | `metric:${string}`;
export const metricTableField = (id: string): TableField => `metric:${id}`;
const isMetricTableField = (value: unknown): value is `metric:${string}` => typeof value === 'string' && value.length <= 135 && /^metric:[a-z][a-z0-9_-]*\.[a-z][a-z0-9_.-]*$/.test(value);
export function availableTableFields(metrics: readonly { id: string }[], selected: readonly TableField[] = []): TableField[] {
  const builtinMetricIds = new Set(['tokens.input', 'tokens.output', 'tokens.cache_read', 'tokens.cache_write', 'tokens.total', 'cost.usd']);
  const fields = TABLE_FIELDS.filter(field => !['inputTokens','outputTokens','cacheReadTokens','cacheWriteTokens','totalTokens','cost'].includes(field));
  const builtins: Record<string, BuiltinTableField> = {
    'tokens.input':'inputTokens', 'tokens.output':'outputTokens', 'tokens.cache_read':'cacheReadTokens',
    'tokens.cache_write':'cacheWriteTokens', 'tokens.total':'totalTokens', 'cost.usd':'cost',
  };
  fields.splice(4, 0, ...[...builtinMetricIds].map(id => builtins[id]!));
  const extras = metrics.filter(metric => typeof metric?.id === 'string' && !builtinMetricIds.has(metric.id)).map(metric => metricTableField(metric.id));
  const retained = selected.filter(isMetricTableField).filter(field => !builtinMetricIds.has(field.slice('metric:'.length)));
  return [...new Set([...fields, ...extras, ...retained])];
}
export const DEFAULT_TABLE_FIELDS: readonly TableField[] = ['name', 'status', 'model', 'event'];
export const DEFAULT_LEVELS: Record<string, Level> = {
  'agent.created': 0, 'agent.error': 0, 'agent.modified': 0, 'agent.plan': 0, 'agent.removed': 0,
  'agent.session_replaced': 0, 'agent.state': 0, 'agent.update': 0, 'agent.usage': 0, 'operation.changed': 0,
  'agent.compaction': 3,
  'permission.requested': 0, 'permission.resolved': 0, 'plugin.error': 0, 'prompt.cancelling': 0,
  'prompt.finished': 0, 'prompt.started': 0, 'server.ready': 0, 'server.stopped': 0,
  'agent.message': 3,
  'prompt.queued': 3,
  'tool.update': 3,
  'tool.result': 2,
  'tool.call:mcp__agentorg__prompt_subagent': 3,
  // Retained only to display persisted historical events; not a registered/live tool.
  'tool.call:mcp__agentorg__prompt_parent': 3,
  'tool.call:cancel_operation': 2,
  'prompt.steer_submitted': 3, 'prompt.steer_pending': 3, 'prompt.steer_delivered': 3, 'prompt.steer_failed': 3, 'prompt.steering': 3, 'prompt.steered': 3,
  'tool.result:bash': 2,
  'tool.result:mcp__agentorg__modify_subagent': 2,
  'tool.result:mcp__agentorg__get_completion': 2,
  'tool.result:cancel_operation': 2,
  'tool.result:create_subagent': 2,
  'tool.result:get_completion': 2,
  'tool.result:get_operation': 2,
  'tool.result:get_subagent': 2,
  'tool.result:mcp__agentorg__cancel_operation': 2,
  'tool.result:mcp__agentorg__create_subagent': 2,
  'tool.result:mcp__agentorg__get_operation': 2,
  'tool.result:mcp__agentorg__get_subagent': 2,
  'tool.result:mcp__agentorg__prompt_subagent': 2,
  // Retained only to display persisted historical events; not a registered/live tool.
  'tool.result:mcp__agentorg__prompt_parent': 2,
  'tool.result:mcp__agentorg__remove_subagent': 2,
};
export const COLOR_OPTIONS = ['default', 'black', 'red', 'green', 'yellow', 'orange', 'blue', 'magenta', 'cyan', 'white', 'gray'] as const;
export const COLOR_SETTINGS = {
  selectionBg: 'Selection background', selectionFg: 'Selection text', title: 'Title', headings: 'Table headings',
  notice: 'Notices', footerBg: 'Footer background', footerFg: 'Footer text', border: 'Borders',
  eventHeading: 'Event headings', eventCode: 'Event code', eventLink: 'Event links', toolCall: 'Tool call',
  toolUpdate: 'Tool update', toolSuccess: 'Tool success', toolFailure: 'Tool failure', agentTarget: 'Agent target', diffAdd: 'Diff additions', diffRemove: 'Diff deletions', hiddenRows: 'Hidden event rows',
} as const;
export type ColorSetting = keyof typeof COLOR_SETTINGS;
export const DEFAULT_COLORS: Record<ColorSetting, string> = {
  selectionBg: 'blue', selectionFg: 'white', title: 'cyan', headings: 'gray', notice: 'yellow',
  footerBg: 'white', footerFg: 'black', border: 'cyan', eventHeading: 'cyan', eventCode: 'yellow',
  eventLink: 'blue', toolCall: 'yellow', toolUpdate: 'orange', toolSuccess: 'green', toolFailure: 'red', agentTarget: 'cyan',
  diffAdd: 'green', diffRemove: 'red', hiddenRows: 'gray',
};
export const ANSI_COLORS: Record<string, string> = { default: '39', black: '30', red: '31', green: '32', yellow: '33', orange: '38;5;208', blue: '34', magenta: '35', cyan: '36', white: '37', gray: '90' };
export function ansiColor(color: string, background = false): string {
  const code = ANSI_COLORS[color] ?? '39';
  if (!background) return code;
  if (code === '39') return '49';
  if (code.startsWith('38;')) return code.replace(/^38;/, '48;');
  return String(Number(code) + 10);
}
/** Use the same validated palette for widget styles and ANSI-rendered content. */
export function resolveColor(colors: Partial<Record<ColorSetting, string>>, key: ColorSetting): string {
  const color = colors[key];
  return COLOR_OPTIONS.includes(color as typeof COLOR_OPTIONS[number]) ? color! : DEFAULT_COLORS[key];
}
export function normalizeTableFields(value: unknown): TableField[] {
  const fields = Array.isArray(value)
    ? [...new Set(value.filter((field): field is TableField => typeof field === 'string' && (TABLE_FIELDS.includes(field as BuiltinTableField) || isMetricTableField(field))))]
    : [];
  return fields.length ? fields : [...DEFAULT_TABLE_FIELDS];
}
export const EVENT_TYPES = [
  'server.ready', 'server.stopped', 'agent.created', 'agent.state', 'agent.modified',
  'agent.removed', 'agent.session_replaced', 'agent.error', 'agent.usage', 'prompt.queued',
  'prompt.started', 'prompt.cancelling', 'prompt.finished', 'prompt.steer_submitted', 'prompt.steer_pending', 'prompt.steer_delivered', 'prompt.steer_failed', 'prompt.steering', 'prompt.steered', 'operation.changed',
  'agent.message', 'agent.compaction', 'tool.call', 'tool.update', 'tool.result', 'agent.plan',
  'agent.update', 'permission.requested', 'permission.resolved', 'plugin.error',
];
export const defaultConfigPath = () => join(process.env.XDG_CONFIG_HOME ?? join(homedir(), '.config'), 'org-tui', 'settings.json');

export const HISTORY_FIELDS = {
  recentEvents: 'Cached events (maximum)', chatPageSize: 'Chat page size (events)',
  cacheBytes: 'Cache payload budget (bytes)', idleMinutes: 'Inactive chat expiry (minutes)',
} as const;
export interface HistorySettings { recentEvents: number; chatPageSize: number; cacheBytes: number; idleMinutes: number }
export const DEFAULT_HISTORY: Readonly<HistorySettings> = { recentEvents: 2000, chatPageSize: 200, cacheBytes: 32 * 1024 * 1024, idleMinutes: 10 };
export function historySettings(value: unknown): HistorySettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid history settings');
  const settings = { ...DEFAULT_HISTORY, ...value };
  for (const key of Object.keys(settings)) {
    const v = settings[key as keyof HistorySettings];
    if (!Object.hasOwn(HISTORY_FIELDS, key) || !Number.isSafeInteger(v) || v < (key === 'cacheBytes' ? 1024 : 1)) throw new Error(`Invalid history setting: ${key}`);
  }
  return settings;
}

// JSON Pointer escaping can expand arbitrary plugin keys; keep a generous but bounded persisted path size.
const MAX_AGENT_INFO_PATH_LENGTH = 16_384;

export class Settings {
  history: HistorySettings = { ...DEFAULT_HISTORY };
  levels: Record<string, Level> = { ...DEFAULT_LEVELS };
  /** Subtype defaults explicitly set to inherit their parent level. */
  inheritedLevels = new Set<string>();
  tableFields: TableField[] = [...DEFAULT_TABLE_FIELDS];
  agentInfoVisibleFields?: { path: string; scope: 'exact' | 'subtree' | 'category'; visible: boolean; categoryId?: string }[];
  agentInfoDefaultsEnabled = true;
  compactToolCalls = false;
  colors: Record<ColorSetting, string> = { ...DEFAULT_COLORS };
  color(key: ColorSetting): string { return resolveColor(this.colors, key); }
  visible(type: string, subtype?: string): boolean { return this.level(type, subtype) !== 0; }
  level(type: string, subtype?: string): Level {
    const key = subtype ? `${type}:${subtype}` : type;
    const parent = type.split(':')[0]!;
    if (this.inheritedLevels.has(key)) return this.levels[parent] ?? 1;
    return this.levels[key] ?? this.levels[parent] ?? (type === 'agent.commands' ? 0 : 1);
  }
  types(discovered: Iterable<string>): string[] {
    return [...new Set([...EVENT_TYPES, ...discovered, ...Object.keys(this.levels), ...this.inheritedLevels])].sort();
  }
  static async load(path: string): Promise<Settings> {
    const settings = new Settings();
    try {
      const data = JSON.parse(await readFile(path, 'utf8'));
      if (!data.levels || typeof data.levels !== 'object' || Array.isArray(data.levels) ||
          (data.inheritedLevels !== undefined && (!Array.isArray(data.inheritedLevels) || !data.inheritedLevels.every((v: unknown) => typeof v === 'string' && v.length > 0 && v.length <= 256)))) throw new Error('Invalid settings format');
      if (data.history !== undefined) settings.history = historySettings(data.history);
      settings.tableFields = normalizeTableFields(data.tableFields);
      if (data.agentInfoDefaultsEnabled !== undefined && typeof data.agentInfoDefaultsEnabled !== 'boolean') throw new Error('Invalid agentInfoDefaultsEnabled setting');
      settings.agentInfoDefaultsEnabled = data.agentInfoDefaultsEnabled ?? data.agentInfoVisibleFields === undefined;
      if (data.agentInfoVisibleFields !== undefined) {
        if (!Array.isArray(data.agentInfoVisibleFields) || !data.agentInfoVisibleFields.every((field: unknown) => typeof field === 'string' ? field.length <= MAX_AGENT_INFO_PATH_LENGTH : !!field && typeof field === 'object' && typeof (field as any).path === 'string' && (field as any).path.length <= MAX_AGENT_INFO_PATH_LENGTH && ['exact', 'subtree', 'category'].includes((field as any).scope) && typeof (field as any).visible === 'boolean' && ((field as any).scope !== 'category' || typeof (field as any).categoryId === 'string'))) throw new Error('Invalid agentInfoVisibleFields setting');
        settings.agentInfoVisibleFields = data.agentInfoVisibleFields.map((field: unknown) => typeof field === 'string' ? { path: field, scope: 'exact' as const, visible: true } : field as { path: string; scope: 'exact' | 'subtree' | 'category'; visible: boolean; categoryId?: string });
      }
      if (data.compactToolCalls !== undefined && typeof data.compactToolCalls !== 'boolean') throw new Error('Invalid compactToolCalls setting');
      settings.compactToolCalls = data.compactToolCalls ?? false;
      if (data.colors !== undefined) {
        if (!data.colors || typeof data.colors !== 'object' || Array.isArray(data.colors)) throw new Error('Invalid colors setting');
        for (const key of Object.keys(DEFAULT_COLORS) as ColorSetting[]) {
          const color = data.colors[key];
          if (color !== undefined) {
            if (!COLOR_OPTIONS.includes(color)) throw new Error(`Invalid color for ${key}`);
            settings.colors[key] = color;
          }
        }
      }
      settings.levels = { ...DEFAULT_LEVELS };
      for (const [type, level] of Object.entries(data.levels)) {
        if (![0, 1, 2, 3, 4].includes(level as number)) throw new Error(`Invalid rendering level for ${type}`);
        settings.levels[type] = level as Level;
      }
      if (data.inheritedLevels !== undefined) settings.inheritedLevels = new Set(data.inheritedLevels);
      else {
        // Legacy configs had no tombstones. A missing per-tool override meant
        // inherit from its event type, so retain that behavior for old files.
        settings.inheritedLevels = new Set(Object.keys(DEFAULT_LEVELS).filter(type => type.includes(':') && !Object.hasOwn(data.levels, type)));
      }
      for (const type of settings.inheritedLevels) delete settings.levels[type];
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    return settings;
  }
  async save(path: string): Promise<void> {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const temporary = `${path}.${process.pid}.tmp`;
    await writeFile(temporary, JSON.stringify({ levels: this.levels, inheritedLevels: [...this.inheritedLevels].sort(), tableFields: this.tableFields, compactToolCalls: this.compactToolCalls, colors: this.colors, history: this.history, ...(this.agentInfoVisibleFields ? { agentInfoVisibleFields: this.agentInfoVisibleFields, agentInfoDefaultsEnabled: this.agentInfoDefaultsEnabled } : {}) }, null, 2) + '\n', { mode: 0o600 });
    await rename(temporary, path);
  }
}
