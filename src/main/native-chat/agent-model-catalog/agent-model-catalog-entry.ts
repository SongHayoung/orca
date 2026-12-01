import {
  configuredDeclarationModels,
  mergedAgentModelCatalogModels
} from './agent-model-catalog-models'
import {
  configuredCatalogChoice,
  configuredDefaultFacts,
  discoveryConfiguredChoice,
  successBaseCatalogModels
} from './agent-model-catalog-configured-row'
import { withSeenRows, type SeenAgentModelRows } from './agent-model-catalog-seen-rows'
import * as modelCatalogOwnership from '../../../shared/agent-session/options/model-catalog/agent-model-catalog-ownership'
import { fillUnknownModelEfforts } from '../../../shared/agent-session/options/model-catalog/agent-session-model-efforts'
import type { AgentSessionUnavailable } from '../../../shared/agent-session/failures/agent-session-availability'
import type {
  AgentSessionFastModeSupport,
  AgentSessionModelCatalogResult
} from '../../../shared/agent-session/agent-session-wire'
import type { AgentSessionModelOption } from '../../../shared/agent-session/options/model-catalog/agent-session-model-option'

/** Discovery owns configured defaults/freshness; live listings supply membership and effort menus. */
export type AgentModelCatalogSource = 'discovery' | 'live'

export type AgentModelCatalogSuccess = {
  models: AgentSessionModelOption[]
  /** Transient probe progress; unvisited demands remain eligible for the next batch. */
  attemptedModels?: readonly string[]
  fastModeSupport?: AgentSessionFastModeSupport
  origin: 'live-session' | 'probe'
  complete?: boolean
  configured?: { model?: string; effort?: string }
  /** Launch-injected rows require independent account-catalog membership. */
  launchOnlyModelId?: string
  /** Successful model listings can still report that chats cannot start. */
  unavailable?: AgentSessionUnavailable
}

export type AgentModelCatalogListing = {
  models: AgentSessionModelOption[]
  fastModeSupport?: AgentSessionFastModeSupport
  origin: 'live-session' | 'probe'
  at: number
  complete?: boolean
}

// Keep wire types independent of the store's Node-only persistence.
export type AgentModelCatalogLiveListing = {
  models: AgentSessionModelOption[]
  fastModeSupport?: AgentSessionFastModeSupport
  /** Launch-injected rows require independent account-catalog membership. */
  launchOnlyModelId?: string
  /** null invalidates a stale default; absent means the session cannot resolve one. */
  configuredDefault?: AgentModelCatalogConfiguredChoice | null
}

/** null effort means config sets none; absent means a session pick obscured config. */
export type AgentModelCatalogConfiguredChoice = {
  modelId: string
  sameModelIds?: string[]
  effort?: string | null
}

/** CLI-resolved account default from a workspace without project overrides. */
export type AgentModelCatalogConfiguredDefault = {
  modelId: string
  sameModelIds?: string[]
  effort?: string
  at: number
}

/** Report defaults only for config-resolved launches; undefined is unknown, null is unlisted. */
export function unpickedSessionConfiguredChoice(session: {
  resolvesConfig: boolean
  picked?: ReadonlySet<string>
  models: readonly { id: string }[]
  current: { model?: string; effort?: string }
}): AgentModelCatalogConfiguredChoice | null | undefined {
  const { models, current } = session
  // Empty/signed-out listings cannot establish catalog membership.
  if (!session.resolvesConfig || session.picked?.has('model') || !current.model || !models.length) {
    return undefined
  }
  if (!models.some((model) => model.id === current.model)) {
    return null
  }
  // Session effort picks do not establish configured defaults.
  return {
    modelId: current.model,
    ...(session.picked?.has('effort') ? {} : { effort: current.effort ?? null })
  }
}

export function withLiveCatalogListing<
  T extends Pick<AgentModelCatalogLiveListing, 'models' | 'fastModeSupport'>
>(
  options: T,
  configuredDefault?: AgentModelCatalogConfiguredChoice | null
): T & { catalogListing: AgentModelCatalogLiveListing } {
  const { models, fastModeSupport } = options
  const catalogListing: AgentModelCatalogLiveListing = {
    models,
    ...(fastModeSupport ? { fastModeSupport } : {}),
    ...(configuredDefault !== undefined ? { configuredDefault } : {})
  }
  return { ...options, catalogListing }
}

export type AgentModelCatalogEntry = {
  agent: string
  fingerprint: string
  discovered: AgentModelCatalogListing | null
  live: AgentModelCatalogListing | null
  configured: AgentModelCatalogConfiguredDefault | null
  models: AgentSessionModelOption[]
  fastModeSupport?: AgentSessionFastModeSupport
  origin: 'live-session' | 'probe'
  fetchedAt: number
  /** In memory only: rows listed in this process that the listings may lack. */
  seen?: SeenAgentModelRows
}

export function agentModelCatalogResultFromEntry(
  entry: AgentModelCatalogEntry,
  namesDefault: boolean,
  listingNamesConfiguredModel: boolean,
  useConfigured = true
): Exclude<AgentSessionModelCatalogResult, { origin: 'unknown' }> {
  const namesConfigured =
    listingNamesConfiguredModel || (useConfigured && entry.configured !== null)
  const models = useConfigured ? entry.models : (entry.discovered?.models ?? entry.models)
  return {
    origin: entry.origin,
    models: models.map((model) => (namesDefault ? { ...model } : { ...model, isDefault: false })),
    ...(entry.fastModeSupport ? { fastModeSupport: entry.fastModeSupport } : {}),
    fetchedAt: entry.fetchedAt,
    listingNamesConfiguredModel: namesDefault && namesConfigured
  }
}

export function agentModelCatalogEntry(
  agent: string,
  fingerprint: string,
  discovered: AgentModelCatalogListing | null,
  live: AgentModelCatalogListing | null,
  configured: AgentModelCatalogConfiguredDefault | null
): AgentModelCatalogEntry | null {
  const newer = live && (!discovered || live.at >= discovered.at) ? live : discovered
  if (!newer) {
    return null
  }
  const older = newer === live ? discovered : live
  const fastModeSupport = newer.fastModeSupport ?? older?.fastModeSupport
  return {
    agent,
    fingerprint,
    discovered,
    live,
    configured,
    models: mergedAgentModelCatalogModels(
      discovered,
      live,
      configured,
      modelCatalogOwnership.usesModelSpecificAcpEfforts(agent)
    ).map((model) =>
      modelCatalogOwnership.independentAgentModelCatalog(agent) && discovered?.complete !== true
        ? { ...model, isDefault: false }
        : model
    ),
    ...(fastModeSupport ? { fastModeSupport } : {}),
    origin: newer.origin,
    fetchedAt: newer.at
  }
}

export function agentModelCatalogEntryWithSuccess(
  previous: AgentModelCatalogEntry | undefined,
  identity: { agent: string; fingerprint: string },
  success: AgentModelCatalogSuccess,
  source: AgentModelCatalogSource,
  at: number
): AgentModelCatalogEntry | null {
  if (modelCatalogOwnership.independentAgentModelCatalog(identity.agent)) {
    if (source !== 'discovery' || success.models.length === 0) {
      return null
    }
    if (success.complete !== true && previous?.discovered?.complete === true) {
      return previous
    }
    const choice = configuredCatalogChoice(
      success.models,
      success.complete === true ? success.configured?.model : undefined
    )
    const discoveredListing: AgentModelCatalogListing = {
      models: configuredDeclarationModels(
        success.models.map((row) => ({ ...row })),
        choice ? { ...choice, effort: success.configured?.effort } : undefined
      ),
      origin: success.origin,
      at,
      complete: success.complete === true,
      ...(success.fastModeSupport ? { fastModeSupport: success.fastModeSupport } : {})
    }
    const configuredDefault = choice
      ? {
          ...choice,
          at,
          ...(success.configured?.effort ? { effort: success.configured.effort } : {})
        }
      : null
    return agentModelCatalogEntry(
      identity.agent,
      identity.fingerprint,
      discoveredListing,
      null,
      configuredDefault
    )
  }
  // A later listing must not forget a menu a chat confirmed; probes stay model-specific-only.
  const models =
    modelCatalogOwnership.usesModelSpecificAcpEfforts(identity.agent) ||
    modelCatalogOwnership.confirmsListedEffortAtSend(identity.agent)
      ? fillUnknownModelEfforts(success.models, previous?.models ?? [])
      : success.models
  if (models.length === 0) {
    return null
  }
  const { agent, fingerprint } = identity
  const cfgChoice = discoveryConfiguredChoice(agent, source, models, success.configured)
  const listing: AgentModelCatalogListing = {
    models: configuredDeclarationModels(
      successBaseCatalogModels(identity, source, models, previous),
      cfgChoice,
      { clearNullEffort: agent === 'antigravity' }
    ),
    ...(success.fastModeSupport ? { fastModeSupport: success.fastModeSupport } : {}),
    origin: success.origin,
    at
  }
  const prevCfg = previous?.configured ?? null
  const nextFacts = cfgChoice ? configuredDefaultFacts(cfgChoice, prevCfg) : null
  const configured =
    (agent === 'pi' || agent === 'antigravity') && source === 'discovery'
      ? cfgChoice
        ? nextFacts && { ...nextFacts, at }
        : agent === 'antigravity'
          ? null
          : prevCfg
      : prevCfg
  const liveSide =
    agent === 'pi' && source === 'discovery'
      ? null
      : agent === 'antigravity' && source === 'discovery'
        ? serializedAgentModelCatalogListing(previous?.live ?? null)
        : (previous?.live ?? null)
  return source === 'discovery'
    ? agentModelCatalogEntry(agent, fingerprint, listing, liveSide, configured)
    : agentModelCatalogEntry(agent, fingerprint, previous?.discovered ?? null, listing, configured)
}

export function entryWithConfiguredDefault(
  entry: AgentModelCatalogEntry,
  choice: AgentModelCatalogConfiguredChoice | null,
  at: number,
  source: AgentModelCatalogListing | null = entry.live
): AgentModelCatalogEntry | null {
  const { agent, fingerprint, discovered, live } = entry
  if (
    modelCatalogOwnership.independentAgentModelCatalog(agent) ||
    (agent === 'antigravity' && source && discovered && discovered.at > source.at)
  ) {
    return null
  }
  const next = configuredDefaultFacts(choice, entry.configured)
  const samePolicy =
    JSON.stringify(next) === JSON.stringify(configuredDefaultFacts(entry.configured))
  const nextDiscovered =
    agent === 'antigravity' && !samePolicy
      ? serializedAgentModelCatalogListing(discovered)
      : discovered
  const baseLive =
    agent === 'antigravity' && !samePolicy ? serializedAgentModelCatalogListing(live) : live
  const models =
    baseLive && (live === source || agent === 'antigravity')
      ? configuredDeclarationModels(baseLive.models, choice, {
          clearNullEffort: agent === 'antigravity'
        })
      : live?.models
  if (samePolicy && models === live?.models) {
    return null
  }
  const rebuilt = agentModelCatalogEntry(
    agent,
    fingerprint,
    nextDiscovered,
    live && models && models !== live.models ? { ...live, models } : live,
    samePolicy ? entry.configured : next && { ...next, at }
  )
  return withSeenRows(rebuilt, entry.seen)
}

/** Display observations share listing lifetime but are never durable facts. */
export function serializedAgentModelCatalogListing(
  listing: AgentModelCatalogListing | null
): AgentModelCatalogListing | null {
  if (!listing) {
    return null
  }
  const models = listing.models.map(({ declaredDefaultEffort: _d, ...model }) => model)
  return { ...listing, models }
}

/** Exclude clocks so unchanged catalog facts do not trigger disk writes. */
export function agentModelCatalogListingKey(entry: AgentModelCatalogEntry): string {
  const facts = (l: AgentModelCatalogListing | null): unknown =>
    l && [
      l.origin,
      serializedAgentModelCatalogListing(l)?.models,
      l.fastModeSupport ?? null,
      l.complete ?? null
    ]
  return JSON.stringify([
    facts(entry.discovered),
    facts(entry.live),
    configuredDefaultFacts(entry.configured)
  ])
}
