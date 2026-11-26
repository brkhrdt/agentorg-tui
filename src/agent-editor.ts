import { isDeepStrictEqual } from 'node:util';
import type { Agent, AgentProfile, ContainerProfile, Skill, SkillStates } from './protocol.js';
import { SkillSelectionDraft } from './skill-selection.js';
import { StructuredEditor, collection, parseTyped, valueText, type PluginField, type FieldSpec } from './structured-editor.js';

export const AGENT_FIELDS = ['name', 'harness', 'provider', 'model', 'cwd', 'metadata', 'env', 'options', 'extensions'] as const;
export const PODMAN_FIELDS = ['readOnlyDirs', 'readWriteDirs', 'readOnlyVolumes', 'readWriteVolumes'] as const;
export type AgentField = 'thinking' | 'container' | 'skills' | typeof AGENT_FIELDS[number] | typeof PODMAN_FIELDS[number] | `plugin:${string}:${string}`;
export type ImageScope = 'node' | 'inherited' | 'all';
const maps = new Set<AgentField>(['metadata', 'env', 'options', 'extensions']);

/** Keeps the revision and target captured at open; live updates never overwrite a draft. */
export class AgentEditor {
  readonly values: Record<AgentField, string>;
  private readonly original: Record<AgentField, string>;
  readonly agentId?: string;
  readonly revision?: number;
  private readonly baseFields: readonly AgentField[];
  get fields(): readonly AgentField[] {
    const pi = this.agentProfilesEnabled && this.values.harness === 'pi';
    return this.baseFields.filter(field => field === 'thinking' ? pi : field !== 'options' || !pi || !!this.agentId)
      .filter(field => !this.hostExecution || !(PODMAN_FIELDS as readonly string[]).includes(field));
  }
  private selectedProfile?: { profile: ContainerProfile; revision: number };
  private directoryExtras?: { readOnlyDirs: Set<string>; readWriteDirs: Set<string> };
  private directoryExtrasValid = true;
  private selectedAgentProfile?: AgentProfile;
  private agentBase?: { provider?: string; model?: string; options: Record<string, unknown> };
  private agentLabel = '';
  private skillNamespace?: string;
  private skillDraft?: SkillSelectionDraft;
  private skillsExplicit = false;
  private readonly podmanEnabled: boolean;
  private readonly hostExecutionEnabled: boolean;
  private hostExecution: boolean;
  private readonly volumesEnabled: boolean;
  private readonly pluginSpecs = new Map<AgentField, PluginField>();
  private readonly explicit = new Set<AgentField>();
  constructor(readonly parentId: string | null, agent?: Agent, podmanEnabled = false, pluginFields: PluginField[] = [], volumesEnabled = false, profilesEnabled = false, private readonly agentProfilesEnabled = false, options?: { skills?: { namespace: string; catalog: Skill[] } }, hostExecutionEnabled = false, private readonly directoryExtrasEnabled = false) {
    this.podmanEnabled = podmanEnabled || !!agent?.settings.extensions?.podman;
    this.hostExecutionEnabled = hostExecutionEnabled && parentId === null;
    this.hostExecution = agent ? (agent.settings.extensions?.podman as { executionEnvironment?: string } | undefined)?.executionEnvironment === 'host' : this.hostExecutionEnabled;
    const grants = agent?.settings.extensions?.podman as Record<string, unknown> | undefined;
    this.volumesEnabled = volumesEnabled || !!grants?.readOnlyVolumes || !!grants?.readWriteVolumes;
    for (const spec of pluginFields) {
      if (this.podmanEnabled && spec.namespace === 'podman' && ['image', 'readOnlyDirs', 'readWriteDirs', 'readOnlyVolumes', 'readWriteVolumes'].includes(spec.key)) continue;
      this.pluginSpecs.set(`plugin:${spec.namespace}:${spec.key}`, { ...spec });
    }
    this.skillNamespace = options?.skills?.namespace;
    if (options?.skills) {
      const extensions = agent?.settings.extensions;
      const extension = extensions && Object.hasOwn(extensions, options.skills.namespace) ? extensions[options.skills.namespace] : undefined;
      const existing = extension && typeof extension === 'object' && !Array.isArray(extension) ? extension as SkillStates : {};
      this.skillDraft = new SkillSelectionDraft(options.skills.catalog, existing);
    }
    this.baseFields = [...AGENT_FIELDS.flatMap(field => field === 'model' && agentProfilesEnabled ? [field, 'thinking' as const] : [field]), ...(this.skillDraft ? ['skills' as const] : []), ...((this.podmanEnabled && profilesEnabled || this.hostExecutionEnabled) ? ['container' as const] : []), ...(this.podmanEnabled ? PODMAN_FIELDS.filter(field => this.volumesEnabled || !field.endsWith('Volumes')) : []), ...this.pluginSpecs.keys()];
    this.agentId = agent?.id;
    this.revision = agent?.revision;
    this.values = Object.fromEntries(AGENT_FIELDS.map(field => {
      const value = field === 'name' ? agent?.name ?? 'agent' : field === 'metadata' ? agent?.metadata : agent?.settings[field];
      return [field, maps.has(field) ? JSON.stringify(value ?? {}) : String(value ?? '')];
    })) as Record<AgentField, string>;
    if (this.skillDraft) this.values.skills = this.display('skills');
    const podman = agent?.settings.extensions?.podman as { image?: string | null; profile?: { id?: string; name?: string }; configGrants?: Record<string, unknown>; directoryExtras?: unknown; readOnlyDirs?: unknown; readWriteDirs?: unknown; readOnlyVolumes?: string[]; readWriteVolumes?: string[] } | undefined;
    this.values.thinking = String((agent?.settings.options as Record<string, unknown> | undefined)?.thinking ?? '');
    const piProfile = (agent?.settings.extensions?.pi as { profile?: { name?: string } } | undefined)?.profile;
    if (piProfile) this.agentLabel = `${agent?.settings.harness} — ${piProfile.name ?? 'Default'}`;
    this.values.container = this.hostExecution ? 'Host' : podman?.profile?.name ?? (podman?.image ? 'Custom / legacy' : this.parentId ? 'Inherited' : 'Default');
    this.values.readOnlyDirs = JSON.stringify(podman?.readOnlyDirs ?? []);
    this.values.readWriteDirs = JSON.stringify(podman?.readWriteDirs ?? []);
    this.values.readOnlyVolumes = JSON.stringify(podman?.readOnlyVolumes ?? []);
    this.values.readWriteVolumes = JSON.stringify(podman?.readWriteVolumes ?? []);
    const dirs = ['readOnlyDirs', 'readWriteDirs'] as const;
    const isPaths = (value: unknown): value is string[] => Array.isArray(value) && value.every(path => typeof path === 'string' && !!path.trim());
    const effective = Object.fromEntries(dirs.map(field => [field, podman?.[field] ?? []])) as Record<typeof dirs[number], unknown>;
    const metadata = podman?.directoryExtras as Record<string, unknown> | undefined;
    const metadataValid = metadata === undefined || (!!metadata && typeof metadata === 'object' && !Array.isArray(metadata) && isPaths(metadata.readOnlyDirs) && isPaths(metadata.readWriteDirs) &&
      metadata.readOnlyDirs.every(path => isPaths(effective.readOnlyDirs) && (effective.readOnlyDirs as string[]).includes(path)) &&
      metadata.readWriteDirs.every(path => isPaths(effective.readWriteDirs) && (effective.readWriteDirs as string[]).includes(path)));
    const config = podman?.configGrants as Record<string, unknown> | undefined;
    this.directoryExtrasValid = metadataValid && dirs.every(field => isPaths(effective[field]) && (config?.[field] === undefined || isPaths(config[field])));
    const legacyDefaults = podman?.profile && !config ? effective : undefined;
    const initialExtras = (field: typeof dirs[number]): Set<string> => {
      const validMetadata = metadataValid && metadata !== undefined && isPaths(metadata[field]) ? metadata[field] as string[] : undefined;
      if (this.directoryExtrasEnabled && validMetadata) return new Set(validMetadata);
      const baseline = config?.[field] ?? legacyDefaults?.[field] ?? [];
      return new Set(isPaths(effective[field]) && isPaths(baseline) ? (effective[field] as string[]).filter(path => !(baseline as string[]).includes(path)) : []);
    };
    this.directoryExtras = { readOnlyDirs: initialExtras('readOnlyDirs'), readWriteDirs: initialExtras('readWriteDirs') };
    for (const [field, spec] of this.pluginSpecs) {
      const extensions = agent?.settings.extensions;
      const namespace = extensions && Object.hasOwn(extensions, spec.namespace) ? extensions[spec.namespace] : undefined;
      const value = namespace && typeof namespace === 'object' && !Array.isArray(namespace) && Object.hasOwn(namespace, spec.key) ? (namespace as Record<string, unknown>)[spec.key] : undefined;
      this.values[field] = value === undefined ? this.empty(spec) : collection(spec.editor) ? JSON.stringify(value) : valueText(value);
    }
    this.original = { ...this.values };
  }
  selectAgentProfile(profile: AgentProfile): void {
    this.selectedAgentProfile = structuredClone(profile);
    this.agentBase = structuredClone(profile);
    this.agentLabel = `${profile.harness} — ${profile.name}`;
    this.values.harness = profile.harness;
    this.values.provider = profile.provider ?? '';
    this.values.model = profile.model ?? '';
    this.values.options = JSON.stringify(profile.options);
    this.values.thinking = String(profile.options.thinking ?? '');
  }
  inheritAgent(parent: Agent): void {
    const options = structuredClone((parent.settings.options ?? {}) as Record<string, unknown>);
    this.agentBase = { provider: parent.settings.provider as string | undefined, model: parent.settings.model, options };
    this.values.harness = parent.settings.harness;
    this.values.provider = String(parent.settings.provider ?? '');
    this.values.model = parent.settings.model ?? '';
    this.values.options = JSON.stringify(options);
    this.values.thinking = String(options.thinking ?? '');
    const pi = parent.settings.extensions?.pi as { profile?: { name?: string } } | undefined;
    this.agentLabel = `${parent.settings.harness} — ${pi?.profile?.name ?? 'Default'} (inherited)`;
  }
  display(field: AgentField): string {
    if (field === 'harness') return this.agentLabel || this.values.harness;
    if (field === 'skills') {
      const count = Object.values(this.skillDraft?.states ?? {}).filter(state => state !== 'unavailable').length;
      return count ? `${count} selected` : 'None selected';
    }
    return this.values[field];
  }
  grantSummary(field: AgentField): string | undefined {
    if (!(PODMAN_FIELDS as readonly string[]).includes(field)) return undefined;
    try {
      const value: unknown = JSON.parse(this.values[field]);
      if (!Array.isArray(value) || value.some(item => typeof item !== 'string' || !item.trim())) return '(invalid; Enter to edit)';
      const noun = field.endsWith('Dirs') ? 'directory' : 'volume';
      const plural = field.endsWith('Dirs') ? 'directories' : 'volumes';
      return `${value.length} ${value.length === 1 ? noun : plural}`;
    } catch { return '(invalid; Enter to edit)'; }
  }
  skillChoices(catalog?: readonly Skill[], states?: SkillStates) { return this.skillDraft?.choices(catalog, states) ?? []; }
  staleSkills(catalog: readonly Skill[]): string[] { return this.skillDraft?.staleSelections(catalog) ?? []; }
  skillStates(): SkillStates { return this.skillDraft?.states ?? {}; }
  stageSkillStates(states: SkillStates, catalog?: readonly Skill[]): void {
    if (!this.skillDraft) throw new Error('Skills plugin is not available');
    if (!isDeepStrictEqual(this.skillDraft.states, states)) this.skillsExplicit = true;
    this.skillDraft.replace(states, catalog);
  }
  setSkillState(name: string, state: 'available' | 'installed'): void {
    if (!this.skillDraft) throw new Error('Skills plugin is not available');
    const states = this.skillDraft.states;
    if (!Object.hasOwn(states, name) || states[name] !== state) this.skillsExplicit = true;
    this.skillDraft.setState(name, state);
  }
  removeSkill(name: string): void {
    if (!this.skillDraft) throw new Error('Skills plugin is not available');
    if (Object.hasOwn(this.skillDraft.states, name)) this.skillsExplicit = true;
    this.skillDraft.remove(name);
  }
  selectHost(): void {
    if (!this.hostExecutionEnabled) throw new Error('Host execution is available only for root agents');
    this.hostExecution = true; this.selectedProfile = undefined; this.values.container = 'Host';
    this.directoryExtras = { readOnlyDirs: new Set(), readWriteDirs: new Set() }; this.directoryExtrasValid = true;
    for (const field of PODMAN_FIELDS) this.values[field] = field.endsWith('Dirs') || field.endsWith('Volumes') ? '[]' : '';
  }
  selectProfile(profile: ContainerProfile, revision: number): void {
    if (!this.directoryExtrasValid) throw new Error('Saved directory grant data is invalid; review Podman directory grants before selecting a profile');
    const cloned = structuredClone(profile);
    const parseDirs = (text: string, field: typeof PODMAN_FIELDS[number]): string[] => {
      let value: unknown;
      try { value = JSON.parse(text); } catch { throw new Error(`${field} must be a JSON array of paths`); }
      if (!Array.isArray(value) || value.some(path => typeof path !== 'string' || !path.trim())) throw new Error(`${field} must be a JSON array of paths`);
      return value;
    };
    const dirs = ['readOnlyDirs', 'readWriteDirs'] as const;
    const current = Object.fromEntries(dirs.map(field => [field, parseDirs(this.values[field], field)])) as Record<typeof dirs[number], string[]>;
    for (const field of dirs) {
      if (!Array.isArray(cloned[field]) || cloned[field].some(path => typeof path !== 'string' || !path.trim())) throw new Error(`${field} must be a JSON array of paths`);
    }
    const prior = this.agentId ? (JSON.parse(this.original.extensions).podman ?? {}) as Record<string, unknown> : {};
    const baseline = this.selectedProfile?.profile ?? prior.configGrants ?? (prior.profile ? { readOnlyDirs: prior.readOnlyDirs, readWriteDirs: prior.readWriteDirs } : {});
    const extras = { ...this.directoryExtras! };
    for (const field of dirs) {
      const oldDefaults = this.selectedProfile ? this.selectedProfile.profile[field] : (baseline as any)[field] ?? [];
      const visible = new Set(current[field]);
      extras[field] = new Set([...extras[field]].filter(path => visible.has(path)));
      const oldSet = new Set(oldDefaults as string[]);
      for (const path of current[field]) if (!oldSet.has(path)) extras[field].add(path);
    }
    const next = Object.fromEntries(dirs.map(field => [field, [...new Set([...cloned[field], ...extras[field]])]])) as Record<typeof dirs[number], string[]>;

    this.hostExecution = false;
    this.selectedProfile = { profile: cloned, revision };
    this.directoryExtras = extras;
    this.values.container = profile.name;
    if (profile.cwd) this.values.cwd = profile.cwd;
    for (const field of dirs) this.values[field] = JSON.stringify(next[field]);
    for (const field of ['readOnlyVolumes', 'readWriteVolumes'] as const) this.values[field] = JSON.stringify(cloned[field]);
  }
  private computeDirectoryExtras(prior: Record<string, unknown>, readOnlyDirs: string[], readWriteDirs: string[]) {
    if (!this.directoryExtrasValid || !this.directoryExtras) throw new Error('Saved directory grant data is invalid; review Podman directory grants before saving');
    const values = { readOnlyDirs, readWriteDirs };
    const result = { readOnlyDirs: [] as string[], readWriteDirs: [] as string[] };
    for (const field of ['readOnlyDirs', 'readWriteDirs'] as const) {
      const config = prior.configGrants as Record<string, unknown> | undefined;
      const baseline = this.selectedProfile?.profile[field] ?? (Array.isArray(config?.[field]) ? config[field] as string[] :
        prior.profile ? Array.isArray(prior[field]) ? prior[field] as string[] : [] : []);
      const visible = new Set(values[field]);
      const extras = new Set([...this.directoryExtras[field]].filter(path => visible.has(path)));
      const defaults = new Set(baseline);
      for (const path of values[field]) if (!defaults.has(path)) extras.add(path);
      result[field] = [...extras];
    }
    return result;
  }
  private empty(spec: FieldSpec): string {
    return spec.editor.endsWith('-map') ? '{}' : collection(spec.editor) ? '[]' : spec.editor === 'number' ? '0' : spec.editor === 'boolean' ? 'false' : '';
  }
  label(field: AgentField): string {
    if (field === 'skills') return 'Skills:';
    const spec = this.pluginSpecs.get(field);
    return spec ? `${spec.namespace}.${spec.label ?? spec.key}` : field === 'harness' ? 'Agent' : field === 'thinking' ? 'Thinking' : field === 'container' ? (this.hostExecutionEnabled ? 'Execution environment' : 'Container') : field;
  }
  stage(field: AgentField, text: string): void {
    const spec = this.pluginSpecs.get(field);
    if (field === 'thinking') {
      if (text && !['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(text)) throw new Error('Invalid thinking level');
      const options = JSON.parse(this.values.options);
      if (text) options.thinking = text;
      else if (this.agentBase?.options.thinking !== undefined) options.thinking = this.agentBase.options.thinking;
      else delete options.thinking;
      this.values.options = JSON.stringify(options);
      text = String(options.thinking ?? '');
    }
    if (field === 'options') this.values.thinking = String(JSON.parse(text).thinking ?? '');
    if (spec && ['number', 'boolean'].includes(spec.editor)) parseTyped(text, spec.editor as 'number' | 'boolean');
    this.values[field] = text;
    if (spec) this.explicit.add(field);
  }
  spec(field: AgentField): FieldSpec {
    if (field === 'skills') return { editor: 'text' };
    if (this.pluginSpecs.has(field)) return this.pluginSpecs.get(field)!;
    if (field === 'env') return { editor: 'string-map', sensitive: true };
    if (maps.has(field)) return { editor: 'object-map' };
    if (['readOnlyDirs', 'readWriteDirs'].includes(field)) return { editor: 'directories' };
    if (['readOnlyVolumes', 'readWriteVolumes'].includes(field)) return { editor: 'list' };
    return { editor: 'text' };
  }
  select(field: 'harness' | 'provider' | 'model', value: string): void {
    if (this.values[field] === value) return;
    this.values[field] = value;
    if (field === 'harness') {
      this.values.provider = ''; this.agentLabel = ''; this.selectedAgentProfile = undefined; this.agentBase = undefined;
      this.values.thinking = ''; this.values.options = '{}';
    }
    if (field !== 'model') this.values.model = '';
  }
  get imageChanged(): boolean {
    try {
      if (this.hostExecution !== ((JSON.parse(this.original.extensions).podman?.executionEnvironment) === 'host')) return false;
      const old = JSON.parse(this.original.extensions).podman?.image ?? null;
      const next = this.selectedProfile?.profile.image ?? JSON.parse(this.values.extensions).podman?.image ?? null;
      return next !== old;
    } catch { return false; }
  }
  params(): Record<string, unknown> {
    const params: Record<string, unknown> = this.agentId ? { agentId: this.agentId, expectedRevision: this.revision } : { parentId: this.parentId };
    const settings: Record<string, unknown> = {};
    for (const field of AGENT_FIELDS) {
      if (this.agentId && this.values[field] === this.original[field] && !(this.selectedAgentProfile && ['harness', 'provider', 'model', 'options'].includes(field))) continue;
      if (this.agentBase && (field === 'provider' || field === 'model') && this.values[field] === (this.agentBase[field] ?? '')) continue;
      const text = this.values[field].trim();
      if (!maps.has(field) && !text) {
        if (field === 'name' || field === 'harness' || this.agentId) throw new Error(`${field} cannot be blank (the API cannot unset scalar settings)`);
        continue;
      }
      let value: unknown = text;
      if (maps.has(field)) {
        try { value = JSON.parse(text); } catch { throw new Error(`${field} must be a JSON object`); }
        if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${field} must be a JSON object`);
        if (field === 'env' && Object.values(value).some(v => typeof v !== 'string')) throw new Error('env values must be strings');
      }
      if (field === 'options' && this.agentBase) {
        value = Object.fromEntries(Object.entries(value as Record<string, unknown>).filter(([key, entry]) =>
          JSON.stringify(entry) !== JSON.stringify(this.agentBase!.options[key])));
      }
      if (field === 'name' || field === 'metadata') params[field] = value;
      else settings[field] = value;
    }
    if (this.podmanEnabled && (!this.agentId || this.selectedProfile !== undefined || this.hostExecution !== ((JSON.parse(this.original.extensions).podman?.executionEnvironment) === 'host') || PODMAN_FIELDS.some(field => this.values[field] !== this.original[field]))) {
      if (!this.directoryExtrasValid) throw new Error('Saved directory grant data is invalid; review Podman directory grants before saving');
      const grants = (field: typeof PODMAN_FIELDS[number]): string[] => {
        let value: unknown;
        const message = `${field} must be a JSON array of ${field.endsWith('Volumes') ? 'volume names' : 'paths'}`;
        try { value = JSON.parse(this.values[field]); } catch { throw new Error(message); }
        if (!Array.isArray(value) || value.some(p => typeof p !== 'string' || !p.trim())) throw new Error(message);
        return value;
      };
      const extensions = (settings.extensions ?? JSON.parse(this.values.extensions)) as Record<string, unknown>;
      if (this.agentId && this.values.extensions !== this.original.extensions && Object.hasOwn(extensions, 'podman')) throw new Error('Edit Podman fields or extensions.podman, not both');
      const prior = !this.agentId ? {} : { ...(JSON.parse(this.original.extensions).podman ?? {}) as Record<string, unknown> };
      // This launch snapshot is server-owned; never echo it back in an edit.
      delete prior.configVolumeDestinations;
      const selected = this.selectedProfile;
      const { directoryExtras: _oldExtras, ...priorWithoutExtras } = prior;
      settings.extensions = { ...extensions, podman: this.hostExecution ? { executionEnvironment: 'host' } : { ...priorWithoutExtras,
        executionEnvironment: 'container',
        ...(selected && { profile: { id: selected.profile.id, name: selected.profile.name, revision: selected.revision },
          runtime: { network: selected.profile.network, containerUid: selected.profile.containerUid, containerGid: selected.profile.containerGid, env: [...selected.profile.env], ...(selected.profile.options !== undefined && { options: selected.profile.options }) },
          image: selected.profile.image, imageInherited: false,
          configGrants: { readOnlyDirs: [...selected.profile.readOnlyDirs], readWriteDirs: [...selected.profile.readWriteDirs],
            readOnlyVolumes: [...selected.profile.readOnlyVolumes], readWriteVolumes: [...selected.profile.readWriteVolumes] } }),
        readOnlyDirs: grants('readOnlyDirs'), readWriteDirs: grants('readWriteDirs'),
        ...(this.directoryExtrasEnabled && { directoryExtras: this.computeDirectoryExtras(prior, grants('readOnlyDirs'), grants('readWriteDirs')) }),
        ...(this.volumesEnabled && { readOnlyVolumes: grants('readOnlyVolumes'), readWriteVolumes: grants('readWriteVolumes') }) } };
    }
    const originalExtensions = JSON.parse(this.original.extensions) as Record<string, unknown>;
    const rawExtensions = JSON.parse(this.values.extensions) as Record<string, unknown>;
    if (this.skillDraft && (this.skillDraft.dirty || (!this.agentId && this.skillsExplicit))) {
      if (this.values.extensions !== this.original.extensions && Object.hasOwn(rawExtensions, this.skillNamespace!) &&
          !isDeepStrictEqual(rawExtensions[this.skillNamespace!], originalExtensions[this.skillNamespace!]))
        throw new Error(`Edit Skills or extensions.${this.skillNamespace}, not both`);
      const extensions = (settings.extensions ?? rawExtensions) as Record<string, unknown>;
      settings.extensions = { ...extensions, [this.skillNamespace!]: this.skillDraft.states };
    }
    for (const [field, spec] of this.pluginSpecs) {
      const prior = Object.hasOwn(originalExtensions, spec.namespace) ? originalExtensions[spec.namespace] : undefined;
      const present = prior && typeof prior === 'object' && !Array.isArray(prior) && Object.hasOwn(prior, spec.key);
      if (this.values[field] === this.original[field] && (present || !this.explicit.has(field))) continue;
      if (this.values.extensions !== this.original.extensions && Object.hasOwn(rawExtensions, spec.namespace)) throw new Error(`Edit ${spec.namespace} fields or extensions.${spec.namespace}, not both`);
      if (prior !== undefined && (!prior || typeof prior !== 'object' || Array.isArray(prior))) throw new Error(`${spec.namespace} is not an object; use extensions raw editing`);
      const text = this.values[field];
      let value: unknown;
      try {
        value = collection(spec.editor) ? JSON.parse(text) : parseTyped(text, ['number', 'boolean'].includes(spec.editor) ? spec.editor as 'number' | 'boolean' : 'string');
        if (collection(spec.editor)) new StructuredEditor(spec, text);
      } catch (error) { throw new Error(`${this.label(field)}: ${(error as Error).message}`); }
      const extensions = (settings.extensions ?? {}) as Record<string, unknown>;
      const namespace = { ...(Object.hasOwn(extensions, spec.namespace) ? extensions[spec.namespace] : prior ?? {}) as Record<string, unknown> };
      Object.defineProperty(namespace, spec.key, { value, enumerable: true, configurable: true, writable: true });
      settings.extensions = { ...extensions, [spec.namespace]: namespace };
    }
    if (this.selectedAgentProfile) {
      const extensions = (settings.extensions ?? JSON.parse(this.values.extensions)) as Record<string, unknown>;
      if (this.selectedAgentProfile.harness === 'pi' && this.values.extensions !== this.original.extensions && Object.hasOwn(JSON.parse(this.values.extensions), 'pi')) throw new Error('Select an Agent profile or edit extensions.pi, not both');
      if (this.selectedAgentProfile.harness === 'pi') settings.extensions = { ...extensions,
        pi: { profile: { id: this.selectedAgentProfile.id, ...(this.selectedAgentProfile.revision !== undefined && { revision: this.selectedAgentProfile.revision }) }, snapshot: false } };
    }
    const outboundExtensions = settings.extensions;
    if (outboundExtensions && typeof outboundExtensions === 'object' && !Array.isArray(outboundExtensions)) {
      const extensions = { ...outboundExtensions as Record<string, unknown> };
      const podman = extensions.podman;
      if (podman && typeof podman === 'object' && !Array.isArray(podman)) {
        const cleanPodman = { ...podman as Record<string, unknown> };
        delete cleanPodman.configVolumeDestinations;
        extensions.podman = cleanPodman;
        settings.extensions = extensions;
      }
    }
    if (!this.agentId || Object.keys(settings).length) params.settings = settings;
    if (this.agentId && Object.keys(params).length === 2) throw new Error('No changes to save');
    return params;
  }
}
