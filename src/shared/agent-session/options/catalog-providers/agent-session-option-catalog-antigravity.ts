import { agentChoiceCliApply } from '../../../agent-launch/choices/agent-choice-cli-apply'
import type { AgentSessionOptionCatalog, CatalogOption } from './agent-session-option-catalog-types'

/** agy lists each level of a model family as "<family>-<level>", e.g. gemini-3.8-flash-low. */
export const ANTIGRAVITY_EFFORT_LEVELS = [
  'none',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max'
] as const

export const ANTIGRAVITY_LEVEL_SUFFIX = new RegExp(
  `^(.+)-(${ANTIGRAVITY_EFFORT_LEVELS.join('|')})$`
)

export const ANTIGRAVITY_DISPLAY_LEVEL_LABEL = /^(.+?)\s*\(([^()]+)\)$/

const ANTIGRAVITY_EFFORT_LEVEL_SET: ReadonlySet<string> = new Set(ANTIGRAVITY_EFFORT_LEVELS)

/** True when `model` names an Antigravity leveled slug or `"Family (Level)"` display label. */
export function isAntigravityLeveledModelSelection(model: string): boolean {
  const trimmed = model.trim()
  if (ANTIGRAVITY_LEVEL_SUFFIX.test(trimmed)) {
    return true
  }
  const levelLabel = ANTIGRAVITY_DISPLAY_LEVEL_LABEL.exec(trimmed)?.[2]?.trim().toLowerCase()
  return levelLabel !== undefined && ANTIGRAVITY_EFFORT_LEVEL_SET.has(levelLabel)
}

export type ListedAntigravityModelLike = {
  id: string
  label?: string
  efforts: readonly { value: string; label: string }[]
}

/** Folds an Antigravity leveled slug or `"Family (Level)"` display label to its listed family row and effort. */
export function foldAntigravityListedModel(
  raw: string,
  listed: readonly ListedAntigravityModelLike[]
): { model: string; effort: string } | null {
  const [, slugFamily, slugLevel] = ANTIGRAVITY_LEVEL_SUFFIX.exec(raw) ?? []
  if (slugFamily && slugLevel) {
    const familyRow = listed.find((model) => model.id === slugFamily)
    return familyRow?.efforts.some((choice) => choice.value === slugLevel)
      ? { model: familyRow.id, effort: slugLevel }
      : null
  }
  const [, familyLabel, levelLabel] = ANTIGRAVITY_DISPLAY_LEVEL_LABEL.exec(raw) ?? []
  if (!familyLabel || !levelLabel) {
    return null
  }
  const familyLower = familyLabel.trim().toLowerCase()
  const levelLower = levelLabel.trim().toLowerCase()
  const familyRow = listed.find(
    (model) =>
      (typeof model.label === 'string' && model.label.toLowerCase() === familyLower) ||
      model.id.toLowerCase() === familyLower
  )
  const matchedLevel = familyRow?.efforts.find(
    (choice) =>
      choice.label.toLowerCase() === levelLower || choice.value.toLowerCase() === levelLower
  )?.value
  return familyRow && matchedLevel ? { model: familyRow.id, effort: matchedLevel } : null
}

/** agy's TUI runs its default model for a leveled id that conflicts with --effort (#39556). */
export function composeAntigravityLaunchModel(modelId: string, effort: unknown): string {
  const match = ANTIGRAVITY_LEVEL_SUFFIX.exec(modelId)
  return typeof effort === 'string' && match && match[2] !== effort ? match[1] : modelId
}

const ANTIGRAVITY_EFFORT: CatalogOption = {
  id: 'effort',
  label: 'Reasoning effort',
  category: 'thought_level',
  kind: {
    type: 'select',
    choices: [
      { value: 'low', label: 'Low' },
      { value: 'medium', label: 'Medium' },
      { value: 'high', label: 'High' }
    ],
    defaultValue: 'high'
  },
  apply: {
    ...agentChoiceCliApply(
      'antigravity',
      [
        {
          kind: 'value',
          names: ['--effort'],
          lift: 'separate-and-long-equals'
        }
      ],
      '--effort'
    ),
    midSession: { kind: 'command', build: (value) => `/effort ${String(value)}` }
  }
}

export const ANTIGRAVITY_SESSION_OPTION_CATALOG: AgentSessionOptionCatalog = {
  supportsWorkerLaunchPreferences: true,
  // Model availability is account-scoped; worker-start accepts the slug reported by `agy models`.
  models: [],
  modelApply: {
    ...agentChoiceCliApply(
      'antigravity',
      [
        {
          kind: 'value',
          names: ['--model'],
          lift: 'separate-and-long-equals'
        }
      ],
      '--model'
    ),
    midSession: { kind: 'agent-picker', command: '/model' }
  },
  unknownModelOptions: [ANTIGRAVITY_EFFORT],
  composeModelValue: (modelId, values) => composeAntigravityLaunchModel(modelId, values.effort)
}
