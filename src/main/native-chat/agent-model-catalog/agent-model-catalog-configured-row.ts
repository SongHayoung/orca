import type { AgentSessionModelOption } from '../../../shared/agent-session/options/model-catalog/agent-session-model-option'

/** The listed row a configured model runs: an exact row first, else the row a configured alias
 *  resolves to. Its alias rows run the same model, so a chat saved on one shows the configured effort. */
export function configuredCatalogChoice(
  models: readonly AgentSessionModelOption[],
  configuredModel: string | undefined
): { modelId: string; sameModelIds?: string[] } | undefined {
  if (!configuredModel) {
    return undefined
  }
  const namedRow =
    models.find((row) => row.id === configuredModel) ??
    models.find((row) => row.resolvedModel === configuredModel)
  const configuredRow =
    (namedRow?.resolvedModel && namedRow.resolvedModel !== namedRow.id
      ? models.find((row) => row.id === namedRow.resolvedModel)
      : undefined) ?? namedRow
  const modelId = configuredRow?.id ?? configuredModel
  const sameModelIds = models
    .filter((row) => row.id !== modelId && row.resolvedModel === modelId)
    .map((row) => row.id)
  return { modelId, ...(sameModelIds.length > 0 ? { sameModelIds } : {}) }
}

/** Resolves a discovery probe's configured model and effort for non-independent catalog agents. */
export function discoveryConfiguredChoice(
  agent: string,
  source: 'discovery' | 'live',
  models: readonly AgentSessionModelOption[],
  configured: { model?: string; effort?: string } | undefined
): { modelId: string; effort?: string | null } | undefined {
  const modelId = configured?.model
  if (
    source !== 'discovery' ||
    !modelId ||
    (agent !== 'pi' && !(agent === 'antigravity' && models.some((row) => row.id === modelId)))
  ) {
    return undefined
  }
  return {
    modelId,
    effort: agent === 'antigravity' ? (configured.effort ?? null) : configured.effort
  }
}

/** Preserve effort for the same model when a session pick obscures its configured value. */
export function configuredDefaultFacts(
  choice: { modelId: string; sameModelIds?: string[]; effort?: string | null } | null,
  previous: { modelId: string; sameModelIds?: string[]; effort?: string } | null = null
): { modelId: string; sameModelIds?: string[]; effort?: string } | null {
  if (!choice) {
    return null
  }
  const effort =
    choice.effort === undefined
      ? previous?.modelId === choice.modelId
        ? previous.effort
        : undefined
      : (choice.effort ?? undefined)
  return {
    modelId: choice.modelId,
    ...(choice.sameModelIds?.length ? { sameModelIds: [...choice.sameModelIds] } : {}),
    ...(effort ? { effort } : {})
  }
}

/** Clones incoming catalog rows and preserves handshake-resolved Antigravity live declarations across non-handshake updates. */
export function successBaseCatalogModels(
  identity: { agent: string; fingerprint: string },
  source: 'discovery' | 'live',
  models: readonly AgentSessionModelOption[],
  previous:
    | { agent: string; fingerprint: string; live: { models: AgentSessionModelOption[] } | null }
    | undefined
): AgentSessionModelOption[] {
  const cloned = models.map((model) => ({ ...model }))
  if (
    identity.agent !== 'antigravity' ||
    source !== 'live' ||
    previous?.agent !== 'antigravity' ||
    previous.fingerprint !== identity.fingerprint ||
    !previous.live?.models.length
  ) {
    return cloned
  }
  const byId = new Map(previous.live.models.map((row) => [row.id, row.declaredDefaultEffort]))
  return cloned.map((row) => {
    if (row.declaredDefaultEffort !== undefined) {
      return row
    }
    const prior = byId.get(row.id)
    return prior !== undefined ? { ...row, declaredDefaultEffort: prior } : row
  })
}
