/** Maximum persisted Agent Info JSON Pointer path length in JavaScript string code units. */
export const MAX_AGENT_INFO_PATH_LENGTH = 16_384;

/** Validate legacy string rules and typed Agent Info rules before load or persistence. */
export function validateAgentInfoVisibleFields(value: unknown): void {
  const valid = Array.isArray(value) && value.every((field: unknown) =>
    typeof field === 'string' ? field.length <= MAX_AGENT_INFO_PATH_LENGTH
      : !!field && typeof field === 'object'
        && typeof (field as any).path === 'string'
        && (field as any).path.length <= MAX_AGENT_INFO_PATH_LENGTH
        && ['exact', 'subtree', 'category'].includes((field as any).scope)
        && typeof (field as any).visible === 'boolean'
        && ((field as any).scope !== 'category' || typeof (field as any).categoryId === 'string'));
  if (!valid) throw new Error('Invalid agentInfoVisibleFields setting');
}
