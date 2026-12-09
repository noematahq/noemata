/**
 * Authored selectors for the skill hosts a project can pin via
 * `integrations.skills`. They're the short, user-facing names —
 * `claude` maps to the `claude_code` host id; `agents` is the universal
 * `.agents/skills/` location; `cursor` is Cursor's dir.
 */
export const SKILL_HOST_SELECTORS = ['claude', 'agents', 'cursor'] as const;
export type SkillHost = (typeof SKILL_HOST_SELECTORS)[number];

/**
 * Which skill hosts an integration's skill packs install to. `true`
 * installs to every detected host; `false` installs none; a selector (or
 * array of them) forces the install to exactly those hosts, regardless of
 * which are detected on PATH.
 */
export type SkillsSelection = boolean | SkillHost | SkillHost[];
