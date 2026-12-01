import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { createAcpModelCatalogProbe } from '../discovery/acp-model-catalog-probe'
import {
  agentModelCatalogEntry,
  agentModelCatalogEntryWithSuccess,
  agentModelCatalogResultFromEntry,
  entryWithConfiguredDefault,
  serializedAgentModelCatalogListing,
  type AgentModelCatalogEntry
} from '../../native-chat/agent-model-catalog/agent-model-catalog-entry'
import { AgentModelCatalogStore } from '../../native-chat/agent-model-catalog/agent-model-catalog-store'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../antigravity/antigravity-acp-launch-spec'
import { antigravityAgyOrcaAccountHome } from '../../antigravity/antigravity-agy-orca-home'
import { antigravityHostAccountHome } from '../../antigravity/antigravity-host-acp'
import { parseAgyModelListing } from '../../antigravity/antigravity-model-listing'
import { ANTIGRAVITY_SESSION_OPTION_CATALOG } from '../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import { GROK_SESSION_OPTION_CATALOG } from '../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-grok'
import { OPENCODE_LAUNCH_OPTION_CATALOG } from '../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-opencode'
import {
  applyStructuredAgentSessionModelCatalog,
  commitStructuredAgentSessionOptionValues,
  createStructuredAgentSessionOptionState
} from '../../../shared/agent-session/options/structured-agent-session-options'
import { structuredAgentSessionShownSnapshot } from '../../../shared/agent-session/options/view/structured-agent-session-option-view'
import { structuredLaunchSeedOptions } from '../../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import type { AcpStructuredSession } from '../session/acp-structured-session-contract'
import { applyAcpMessageOptions } from '../turns/acp-message-execution-options'
import { ANTIGRAVITY_ACP_DIALECT, antigravityListedFamilySelection } from './antigravity-dialect'

const folders: string[] = []
afterEach(() => {
  folders.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})

function tempFolder(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  folders.push(dir)
  return dir
}

// `agy models` 1.5.14: gemini-3.5-flash is a model itself, so its levels stay their own rows.
const LISTED = parseAgyModelListing(
  [
    'gemini-4-argon-high\tGemini 4 Argon (High)',
    'gemini-4-argon-medium\tGemini 4 Argon (Medium)',
    'gemini-4-argon-low\tGemini 4 Argon (Low)',
    'gemini-3.5-flash-medium\tGemini 3.5 Flash (Medium)',
    'gemini-3.5-flash\tGemini 3.5 Flash (High)',
    'gemini-3.5-flash-low\tGemini 3.5 Flash (Low)',
    'gpt-oss-120b-medium\tGPT-OSS 120B (Medium)'
  ].join('\n')
)

it('folds only a level id the listing groups into its family', () => {
  const pick = (model: string, effort?: string) =>
    antigravityListedFamilySelection({ model, ...(effort ? { effort } : {}) }, LISTED)
  expect(pick('gemini-4-argon-medium', 'medium')).toEqual({
    model: 'gemini-4-argon',
    effort: 'medium'
  })
  expect(pick('gemini-4-argon-medium')).toEqual({ model: 'gemini-4-argon', effort: 'medium' })
  expect(pick('gemini-4-argon-medium', 'high')).toEqual({ model: 'gemini-4-argon', effort: 'high' })
  expect(pick('gemini-4-argon-medium', 'xhigh')).toBeNull()
  expect(pick('gemini-3.5-flash-medium', 'medium')).toBeNull()
  expect(pick('gpt-oss-120b-medium', 'medium')).toBeNull()
})

it('keeps a listed level id even when its family row offers that level', () => {
  // A live ACP menu with gemini-3.5-flash current gives that row the session's level picker.
  const argon = LISTED.find((model) => model.id === 'gemini-4-argon')
  const live = LISTED.map((model) =>
    model.id === 'gemini-3.5-flash' ? { ...model, efforts: argon?.efforts ?? [] } : model
  )
  expect(
    antigravityListedFamilySelection({ model: 'gemini-3.5-flash-medium', effort: 'medium' }, live)
  ).toBeNull()
})

it('folds display labels into listed family or direct slug while rejecting unknown labels', () => {
  const pick = (model: string, effort?: string) =>
    antigravityListedFamilySelection({ model, ...(effort ? { effort } : {}) }, LISTED)
  expect(pick('Gemini 4 Argon (High)')).toEqual({ model: 'gemini-4-argon', effort: 'high' })
  expect(pick('Gemini 4 Argon (Low)', 'high')).toEqual({ model: 'gemini-4-argon', effort: 'high' })
  expect(pick('Gemini 4 Argon')).toEqual({ model: 'gemini-4-argon' })
  expect(pick('  gemini-4-argon  ')).toEqual({ model: 'gemini-4-argon' })
  expect(pick('gemini-4-argon')).toBeNull()
  expect(pick('Gemini 3.5 Flash (Medium)')).toEqual({ model: 'gemini-3.5-flash-medium' })
  expect(pick('GPT-OSS 120B (Medium)')).toEqual({ model: 'gpt-oss-120b-medium' })
  expect(pick('Gemini 4 Argon (Ultra)')).toBeNull()
})

it('tracks settings.json in inputStamp, resolves configured display/slug models, and honors explicit user overrides', async () => {
  const home = tempFolder('agy-catalog-home-')
  const dataDirectory = tempFolder('agy-catalog-data-')
  const settingsDir = join(home, '.gemini', 'antigravity-cli')
  mkdirSync(settingsDir, { recursive: true })
  const settingsPath = join(settingsDir, 'settings.json')
  writeFileSync(settingsPath, JSON.stringify({ model: 'Gemini 4 Carbon (High)' }))

  const connectSession = vi.fn(() => {
    const exitListeners = new Set<() => void>()
    let exited = false
    return {
      initialize: async () => ({
        protocolVersion: 1,
        agentInfo: { name: 'Antigravity ACP Server', version: '1.5.17' },
        agentCapabilities: { sessionCapabilities: { delete: {} } }
      }),
      start: async () => ({
        kind: 'new' as const,
        sessionId: '1b17d8f7-7efa-4b20-8476-7d9ce7b27848',
        response: {
          sessionId: '1b17d8f7-7efa-4b20-8476-7d9ce7b27848',
          configOptions: [
            {
              id: 'model',
              name: 'Model',
              category: 'model',
              type: 'select' as const,
              currentValue: 'gemini-4-carbon',
              options: [
                { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
                { value: 'gemini-4-argon', name: 'Gemini 4 Argon' }
              ]
            },
            {
              id: 'thinking_level',
              name: 'Thinking Level',
              category: 'thought_level',
              type: 'select' as const,
              currentValue: 'medium',
              options: [
                { value: 'low', name: 'Low' },
                { value: 'medium', name: 'Medium' },
                { value: 'high', name: 'High' }
              ]
            }
          ],
          models: {
            currentModelId: 'gemini-4-carbon-medium',
            availableModels: [
              { modelId: 'gemini-4-carbon-low', name: 'Gemini 4 Carbon (Low)' },
              { modelId: 'gemini-4-carbon-medium', name: 'Gemini 4 Carbon (Medium)' },
              { modelId: 'gemini-4-carbon-high', name: 'Gemini 4 Carbon (High)' },
              { modelId: 'gemini-4-argon-low', name: 'Gemini 4 Argon (Low)' },
              { modelId: 'gemini-4-argon-high', name: 'Gemini 4 Argon (High)' }
            ]
          }
        }
      }),
      setConfigOption: async () => ({ configOptions: [] }),
      deleteSession: async () => ({}),
      close: async () => {
        exited = true
        exitListeners.forEach((listener) => listener())
        return true
      },
      onExit: (listener: () => void) => {
        if (exited) {
          listener()
          return
        }
        exitListeners.add(listener)
      }
    }
  })

  const probe = createAcpModelCatalogProbe(ANTIGRAVITY_LAUNCH_SPEC, {
    homePath: home,
    dataDirectory,
    resolveCommand: () => '/usr/local/bin/agy',
    resolveEnvironment: async () => ({ HOME: home, USERPROFILE: home, PATH: '' }),
    probeVersion: async () => ({ status: 'supported', version: '1.5.17' }),
    connectSession
  })

  const accountHome = antigravityHostAccountHome(home)
  const resolvedDisplay = await probe.resolve!(accountHome, '', 'recover')
  expect(connectSession).not.toHaveBeenCalled()

  const displaySuccess = await resolvedDisplay.run()
  expect(displaySuccess).toMatchObject({
    origin: 'probe',
    configured: { model: 'gemini-4-carbon', effort: 'high' }
  })

  const entryDisplay = agentModelCatalogEntryWithSuccess(
    undefined,
    { agent: 'antigravity', fingerprint: 'fp-agy' },
    displaySuccess,
    'discovery',
    100
  )!
  const catalogDisplay = agentModelCatalogResultFromEntry(entryDisplay, true, false)
  expect(catalogDisplay.listingNamesConfiguredModel).toBe(true)
  expect(catalogDisplay.models.find((row) => row.id === 'gemini-4-carbon')).toMatchObject({
    id: 'gemini-4-carbon',
    isDefault: true,
    defaultEffort: 'high',
    declaredDefaultEffort: 'high'
  })
  expect(catalogDisplay.models.find((row) => row.id === 'gemini-4-argon')?.isDefault).toBe(false)

  writeFileSync(
    settingsPath,
    JSON.stringify({ model: 'Gemini 4 Carbon (High)', trustedWorkspaces: ['/Users/hsong/repo'] })
  )
  const resolvedWithTrust = await probe.resolve!(accountHome, '', 'recover')
  expect(resolvedWithTrust.inputStamp).toBe(resolvedDisplay.inputStamp)

  writeFileSync(settingsPath, JSON.stringify({ model: 'Gemini 4 Carbon' }))
  const unleveledSuccess = await (await probe.resolve!(accountHome, '', 'recover')).run()
  expect(unleveledSuccess.configured).toEqual({ model: 'gemini-4-carbon' })
  const unleveledEntry = agentModelCatalogEntryWithSuccess(
    entryDisplay,
    { agent: 'antigravity', fingerprint: 'fp-agy' },
    unleveledSuccess,
    'discovery',
    150
  )!
  expect(unleveledEntry.configured).toEqual({ modelId: 'gemini-4-carbon', at: 150 })
  expect(
    agentModelCatalogResultFromEntry(unleveledEntry, true, false).models.find(
      (row) => row.id === 'gemini-4-carbon'
    )?.defaultEffort
  ).toBeUndefined()

  const piModels = [
    {
      id: 'anthropic/claude-sonnet-4-5',
      label: 'Claude Sonnet 4.5',
      isDefault: false,
      efforts: [
        { value: 'low', label: 'Low' },
        { value: 'high', label: 'High' }
      ]
    }
  ]
  const piWithEffort = agentModelCatalogEntryWithSuccess(
    undefined,
    { agent: 'pi', fingerprint: 'fp-pi' },
    {
      models: piModels,
      origin: 'probe',
      configured: { model: 'anthropic/claude-sonnet-4-5', effort: 'high' }
    },
    'discovery',
    100
  )!
  const piOmittedEffort = agentModelCatalogEntryWithSuccess(
    piWithEffort,
    { agent: 'pi', fingerprint: 'fp-pi' },
    {
      models: piModels,
      origin: 'probe',
      configured: { model: 'anthropic/claude-sonnet-4-5' }
    },
    'discovery',
    150
  )!
  expect(piOmittedEffort.configured).toEqual({
    modelId: 'anthropic/claude-sonnet-4-5',
    effort: 'high',
    at: 150
  })

  writeFileSync(settingsPath, JSON.stringify({ model: 'gemini-4-argon-low' }))
  const resolvedSlug = await probe.resolve!(accountHome, '', 'recover')
  expect(resolvedSlug.inputStamp).not.toBe(resolvedDisplay.inputStamp)

  const slugSuccess = await resolvedSlug.run()
  expect(slugSuccess.configured).toEqual({ model: 'gemini-4-argon', effort: 'low' })

  const isolatedProbe = createAcpModelCatalogProbe(ANTIGRAVITY_LAUNCH_SPEC, {
    homePath: home,
    dataDirectory,
    resolveCommand: () => '/usr/local/bin/agy',
    resolveEnvironment: async () => ({
      HOME: home,
      USERPROFILE: home,
      GEMINI_API_KEY: 'test-key',
      PATH: ''
    }),
    resolveCommandSettings: () => ({ antigravityChatAuth: { method: 'gemini-api-key' } }),
    probeVersion: async () => ({ status: 'supported', version: '1.5.17' }),
    connectSession
  })
  const isolatedHome = antigravityAgyOrcaAccountHome(dataDirectory)
  const isolatedBefore = await isolatedProbe.resolve!(isolatedHome, '', 'recover')
  await isolatedBefore.run()
  const isolatedAfter = await isolatedProbe.resolve!(isolatedHome, '', 'recover')
  expect(isolatedAfter.inputStamp).toBe(isolatedBefore.inputStamp)

  writeFileSync(settingsPath, JSON.stringify({ toolPermission: 'always-proceed' }))
  const clearedSuccess = await (await probe.resolve!(accountHome, '', 'recover')).run()
  expect(clearedSuccess.configured).toBeUndefined()
  const clearedEntry = agentModelCatalogEntryWithSuccess(
    entryDisplay,
    { agent: 'antigravity', fingerprint: 'fp-agy' },
    clearedSuccess,
    'discovery',
    200
  )!
  expect(clearedEntry.configured).toBeNull()
  expect(
    agentModelCatalogResultFromEntry(clearedEntry, true, false).listingNamesConfiguredModel
  ).toBe(false)

  expect(structuredLaunchSeedOptions({ agentPermissionDefault: 'auto' }, 'antigravity')).toEqual({
    permissionMode: 'own'
  })
  expect(
    structuredLaunchSeedOptions(
      {
        agentPermissionDefault: 'auto',
        nativeChatSessionOptions: {
          antigravity: {
            model: 'gemini-4-argon',
            valuesByModel: { 'gemini-4-argon': { effort: 'low' } }
          }
        }
      },
      'antigravity'
    )
  ).toEqual({
    model: 'gemini-4-argon',
    effort: 'low',
    permissionMode: 'own'
  })
})

it('folds cold-start leveled slugs and display labels against live session models at send time', async () => {
  const options = new AcpStructuredOptions(ANTIGRAVITY_ACP_DIALECT)
  options.adoptSession(
    {
      configOptions: [
        {
          id: 'model',
          name: 'Model',
          category: 'model',
          type: 'select',
          currentValue: 'gemini-4-carbon',
          options: [
            { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
            { value: 'gemini-4-argon', name: 'Gemini 4 Argon' }
          ]
        },
        {
          id: 'thinking_level',
          name: 'Thinking Level',
          category: 'thought_level',
          type: 'select',
          currentValue: 'medium',
          options: [
            { value: 'low', name: 'Low' },
            { value: 'medium', name: 'Medium' },
            { value: 'high', name: 'High' }
          ]
        }
      ],
      models: {
        currentModelId: 'gemini-4-carbon-medium',
        availableModels: [
          { modelId: 'gemini-4-argon-low', name: 'Gemini 4 Argon (Low)' },
          { modelId: 'gemini-4-argon-high', name: 'Gemini 4 Argon (High)' }
        ]
      }
    },
    'new'
  )
  const writes: [string, string][] = []
  const session = {
    spec: { agent: 'antigravity', dialect: ANTIGRAVITY_ACP_DIALECT },
    options
  }
  const send = async (requested: { model?: string; effort?: string }) => {
    writes.length = 0
    await applyAcpMessageOptions(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: applyAcpMessageOptions reads only spec and options on listed paths.
      session as unknown as AcpStructuredSession,
      requested,
      async (key, value) => {
        writes.push([key, value])
        const id = key === 'effort' ? 'thinking_level' : key
        options.adoptConfigOptions(
          options.configOptions.map((opt) =>
            opt.type === 'select' && opt.id === id ? { ...opt, currentValue: value } : opt
          )
        )
        options.adoptOwnWrite(key, value)
      },
      () => true
    )
    return [...writes]
  }
  expect(await send({ model: 'Gemini 4 Argon (High)' })).toEqual([
    ['model', 'gemini-4-argon'],
    ['effort', 'high']
  ])
  expect(await send({ model: 'Gemini 4 Carbon' })).toEqual([['model', 'gemini-4-carbon']])
  expect(await send({ model: 'gemini-4-argon-low' })).toEqual([
    ['model', 'gemini-4-argon'],
    ['effort', 'low']
  ])
  await send({ model: 'Gemini 4 Carbon' })
  expect(await send({ model: 'gemini-4-argon-low', effort: 'high' })).toEqual([
    ['model', 'gemini-4-argon'],
    ['effort', 'high']
  ])
})

it('clears stale declaredDefaultEffort across discovered and live catalog sides in both refresh directions', () => {
  const baseModels = [
    {
      id: 'gemini-4-carbon',
      label: 'Gemini 4 Carbon',
      isDefault: false,
      efforts: [
        { value: 'low', label: 'Low' },
        { value: 'medium', label: 'Medium' },
        { value: 'high', label: 'High' }
      ]
    },
    {
      id: 'gemini-4-argon',
      label: 'Gemini 4 Argon',
      isDefault: false,
      efforts: [
        { value: 'low', label: 'Low' },
        { value: 'high', label: 'High' }
      ]
    }
  ]
  const shownEffortFor = (entry: AgentModelCatalogEntry, pickedModel?: string) => {
    const catalog = agentModelCatalogResultFromEntry(entry, true, false)
    let state = applyStructuredAgentSessionModelCatalog(
      createStructuredAgentSessionOptionState('antigravity', ANTIGRAVITY_SESSION_OPTION_CATALOG),
      ANTIGRAVITY_SESSION_OPTION_CATALOG,
      catalog,
      { newLaunch: true }
    )
    if (pickedModel) {
      state = commitStructuredAgentSessionOptionValues(state, { model: pickedModel })
    }
    const effort = structuredAgentSessionShownSnapshot(state).find((row) => row.id === 'effort')
    return effort?.kind.type === 'select' ? effort.kind.currentValue : undefined
  }

  const withDiscoveryHigh = agentModelCatalogEntryWithSuccess(
    undefined,
    { agent: 'antigravity', fingerprint: 'fp-both' },
    {
      models: baseModels,
      origin: 'probe',
      configured: { model: 'gemini-4-carbon', effort: 'high' }
    },
    'discovery',
    100
  )!
  const withLiveRaw = agentModelCatalogEntryWithSuccess(
    withDiscoveryHigh,
    { agent: 'antigravity', fingerprint: 'fp-both' },
    { models: baseModels, origin: 'live-session' },
    'live',
    110
  )!
  const bothSidesHigh =
    entryWithConfiguredDefault(
      withLiveRaw,
      { modelId: 'gemini-4-carbon', effort: 'high' },
      110,
      withLiveRaw.live
    ) ?? withLiveRaw
  expect(shownEffortFor(bothSidesHigh)).toBe('high')

  // Direction 1: Discovery refreshes after both discovered and live sides held 'high'.
  const discoveryUnleveled = agentModelCatalogEntryWithSuccess(
    bothSidesHigh,
    { agent: 'antigravity', fingerprint: 'fp-both' },
    {
      models: baseModels,
      origin: 'probe',
      configured: { model: 'gemini-4-carbon' }
    },
    'discovery',
    200
  )!
  expect(
    discoveryUnleveled.models.find((row) => row.id === 'gemini-4-carbon')?.declaredDefaultEffort
  ).toBeNull()
  expect(shownEffortFor(discoveryUnleveled)).toBeUndefined()

  const discoverySwitched = agentModelCatalogEntryWithSuccess(
    bothSidesHigh,
    { agent: 'antigravity', fingerprint: 'fp-both' },
    {
      models: baseModels,
      origin: 'probe',
      configured: { model: 'gemini-4-argon', effort: 'low' }
    },
    'discovery',
    210
  )!
  expect(
    discoverySwitched.models.find((row) => row.id === 'gemini-4-carbon')?.declaredDefaultEffort
  ).toBeUndefined()
  expect(shownEffortFor(discoverySwitched)).toBe('low')
  expect(shownEffortFor(discoverySwitched, 'gemini-4-carbon')).toBeUndefined()

  const discoveryCleared = agentModelCatalogEntryWithSuccess(
    bothSidesHigh,
    { agent: 'antigravity', fingerprint: 'fp-both' },
    { models: baseModels, origin: 'probe' },
    'discovery',
    220
  )!
  expect(
    discoveryCleared.models.find((row) => row.id === 'gemini-4-carbon')?.declaredDefaultEffort
  ).toBeUndefined()
  expect(shownEffortFor(discoveryCleared, 'gemini-4-carbon')).toBeUndefined()

  // Direction 2: Live handshake updates configuredDefault after both sides held 'high'.
  const liveUnleveled = entryWithConfiguredDefault(
    bothSidesHigh,
    { modelId: 'gemini-4-carbon', effort: null },
    300,
    bothSidesHigh.live
  )!
  expect(
    liveUnleveled.models.find((row) => row.id === 'gemini-4-carbon')?.declaredDefaultEffort
  ).toBeNull()
  expect(shownEffortFor(liveUnleveled)).toBeUndefined()

  const liveSwitched = entryWithConfiguredDefault(
    bothSidesHigh,
    { modelId: 'gemini-4-argon', effort: 'low' },
    310,
    bothSidesHigh.live
  )!
  expect(
    liveSwitched.models.find((row) => row.id === 'gemini-4-carbon')?.declaredDefaultEffort
  ).toBeUndefined()
  expect(shownEffortFor(liveSwitched)).toBe('low')
  expect(shownEffortFor(liveSwitched, 'gemini-4-carbon')).toBeUndefined()

  const liveCleared = entryWithConfiguredDefault(bothSidesHigh, null, 320, bothSidesHigh.live)!
  expect(
    liveCleared.models.find((row) => row.id === 'gemini-4-carbon')?.declaredDefaultEffort
  ).toBeUndefined()
  expect(shownEffortFor(liveCleared, 'gemini-4-carbon')).toBeUndefined()

  // Non-Antigravity ACP agents without a thought_level select keep provider declaredDefaultEffort on { effort: null }.
  const grokLiveModels = [
    {
      id: 'grok-4.7',
      label: 'Grok 4.7',
      isDefault: true,
      declaredDefaultEffort: 'high' as const,
      efforts: [
        { value: 'low', label: 'Low' },
        { value: 'high', label: 'High' }
      ]
    }
  ]
  const grokSaved = agentModelCatalogEntryWithSuccess(
    undefined,
    { agent: 'grok', fingerprint: 'fp-grok' },
    { models: grokLiveModels, origin: 'live-session' },
    'live',
    400
  )!
  const grokAfterHandshake =
    entryWithConfiguredDefault(
      grokSaved,
      { modelId: 'grok-4.7', effort: null },
      401,
      grokSaved.live
    ) ?? grokSaved
  expect(grokAfterHandshake.models[0]?.declaredDefaultEffort).toBe('high')
  const grokState = applyStructuredAgentSessionModelCatalog(
    createStructuredAgentSessionOptionState('grok', GROK_SESSION_OPTION_CATALOG),
    GROK_SESSION_OPTION_CATALOG,
    agentModelCatalogResultFromEntry(grokAfterHandshake, true, false),
    { newLaunch: true }
  )
  const grokEffort = structuredAgentSessionShownSnapshot(grokState).find(
    (row) => row.id === 'effort'
  )
  expect(grokEffort?.kind.type === 'select' ? grokEffort.kind.currentValue : undefined).toBe('high')

  const opencodeDiscovered = agentModelCatalogEntryWithSuccess(
    undefined,
    { agent: 'opencode', fingerprint: 'fp-opencode' },
    {
      models: [
        {
          id: 'anthropic/claude-sonnet-4-5',
          label: 'Claude Sonnet 4.5',
          isDefault: true,
          declaredDefaultEffort: 'high',
          efforts: [
            { value: 'low', label: 'Low' },
            { value: 'high', label: 'High' }
          ]
        }
      ],
      origin: 'probe'
    },
    'discovery',
    500
  )!
  const opencodeWithLive = agentModelCatalogEntryWithSuccess(
    opencodeDiscovered,
    { agent: 'opencode', fingerprint: 'fp-opencode' },
    {
      models: [
        {
          id: 'anthropic/claude-sonnet-4-5',
          label: 'Claude Sonnet 4.5',
          isDefault: true,
          efforts: [
            { value: 'low', label: 'Low' },
            { value: 'high', label: 'High' }
          ]
        }
      ],
      origin: 'live-session'
    },
    'live',
    510
  )!
  const opencodeAfterHandshake =
    entryWithConfiguredDefault(
      opencodeWithLive,
      { modelId: 'anthropic/claude-sonnet-4-5', effort: null },
      511,
      opencodeWithLive.live
    ) ?? opencodeWithLive
  expect(opencodeAfterHandshake.models[0]?.declaredDefaultEffort).toBe('high')
  const opencodeState = applyStructuredAgentSessionModelCatalog(
    createStructuredAgentSessionOptionState('opencode', OPENCODE_LAUNCH_OPTION_CATALOG),
    OPENCODE_LAUNCH_OPTION_CATALOG,
    agentModelCatalogResultFromEntry(opencodeAfterHandshake, true, false),
    { newLaunch: true }
  )
  const opencodeEffort = structuredAgentSessionShownSnapshot(opencodeState).find(
    (row) => row.id === 'effort'
  )
  expect(
    opencodeEffort?.kind.type === 'select' ? opencodeEffort.kind.currentValue : undefined
  ).toBe('high')

  // Subsequent live saves without configuredDefault preserve handshake-resolved declarations on the same fingerprint only.
  const liveOnlyInitial = agentModelCatalogEntryWithSuccess(
    undefined,
    { agent: 'antigravity', fingerprint: 'fp-live-only' },
    { models: baseModels, origin: 'live-session' },
    'live',
    600
  )!
  const liveOnlyHigh = entryWithConfiguredDefault(
    liveOnlyInitial,
    { modelId: 'gemini-4-carbon', effort: 'high' },
    601,
    liveOnlyInitial.live
  )!
  expect(shownEffortFor(liveOnlyHigh)).toBe('high')

  const liveOnlyFollowUp = agentModelCatalogEntryWithSuccess(
    liveOnlyHigh,
    { agent: 'antigravity', fingerprint: 'fp-live-only' },
    { models: baseModels, origin: 'live-session' },
    'live',
    610
  )!
  expect(
    liveOnlyFollowUp.models.find((row) => row.id === 'gemini-4-carbon')?.declaredDefaultEffort
  ).toBe('high')
  expect(shownEffortFor(liveOnlyFollowUp)).toBe('high')

  const liveOnlyNull = entryWithConfiguredDefault(
    liveOnlyFollowUp,
    { modelId: 'gemini-4-carbon', effort: null },
    620,
    liveOnlyFollowUp.live
  )!
  const liveOnlyNullFollowUp = agentModelCatalogEntryWithSuccess(
    liveOnlyNull,
    { agent: 'antigravity', fingerprint: 'fp-live-only' },
    { models: baseModels, origin: 'live-session' },
    'live',
    630
  )!
  expect(
    liveOnlyNullFollowUp.models.find((row) => row.id === 'gemini-4-carbon')?.declaredDefaultEffort
  ).toBeNull()
  expect(shownEffortFor(liveOnlyNullFollowUp)).toBeUndefined()

  const changedFingerprintLive = agentModelCatalogEntryWithSuccess(
    liveOnlyHigh,
    { agent: 'antigravity', fingerprint: 'fp-changed-account' },
    { models: baseModels, origin: 'live-session' },
    'live',
    640
  )!
  expect(
    changedFingerprintLive.models.find((row) => row.id === 'gemini-4-carbon')?.declaredDefaultEffort
  ).toBeUndefined()

  // Interleaved non-handshake live saves before async recordConfiguredDefault resolves (`live !== source`).
  const handshakeSwitchedSaved = agentModelCatalogEntryWithSuccess(
    liveOnlyHigh,
    { agent: 'antigravity', fingerprint: 'fp-live-only' },
    { models: baseModels, origin: 'live-session' },
    'live',
    650
  )!
  const interleavedBeforeSwitch = agentModelCatalogEntryWithSuccess(
    handshakeSwitchedSaved,
    { agent: 'antigravity', fingerprint: 'fp-live-only' },
    { models: baseModels, origin: 'live-session' },
    'live',
    651
  )!
  expect(interleavedBeforeSwitch.live).not.toBe(handshakeSwitchedSaved.live)

  const switchedAfterInterleave = entryWithConfiguredDefault(
    interleavedBeforeSwitch,
    { modelId: 'gemini-4-argon', effort: 'low' },
    652,
    handshakeSwitchedSaved.live
  )!
  expect(
    switchedAfterInterleave.models.find((row) => row.id === 'gemini-4-carbon')
      ?.declaredDefaultEffort
  ).toBeUndefined()
  expect(
    switchedAfterInterleave.models.find((row) => row.id === 'gemini-4-argon')?.declaredDefaultEffort
  ).toBe('low')
  expect(shownEffortFor(switchedAfterInterleave)).toBe('low')
  expect(shownEffortFor(switchedAfterInterleave, 'gemini-4-carbon')).toBeUndefined()

  const clearedAfterInterleave = entryWithConfiguredDefault(
    interleavedBeforeSwitch,
    null,
    653,
    handshakeSwitchedSaved.live
  )!
  expect(clearedAfterInterleave.configured).toBeNull()
  expect(
    clearedAfterInterleave.models.find((row) => row.id === 'gemini-4-carbon')?.declaredDefaultEffort
  ).toBeUndefined()
  expect(shownEffortFor(clearedAfterInterleave, 'gemini-4-carbon')).toBeUndefined()

  // Hydrated persistence entry (`samePolicy === true`) with an interleaved live save before recordConfiguredDefault finishes.
  const hydratedEntry = agentModelCatalogEntry(
    'antigravity',
    'fp-live-only',
    null,
    serializedAgentModelCatalogListing(liveOnlyHigh.live),
    liveOnlyHigh.configured
  )!
  const hydratedHandshakeSaved = agentModelCatalogEntryWithSuccess(
    hydratedEntry,
    { agent: 'antigravity', fingerprint: 'fp-live-only' },
    { models: baseModels, origin: 'live-session' },
    'live',
    660
  )!
  const hydratedInterleaved = agentModelCatalogEntryWithSuccess(
    hydratedHandshakeSaved,
    { agent: 'antigravity', fingerprint: 'fp-live-only' },
    { models: baseModels, origin: 'live-session' },
    'live',
    661
  )!
  expect(hydratedInterleaved.live).not.toBe(hydratedHandshakeSaved.live)
  const hydratedResolved = entryWithConfiguredDefault(
    hydratedInterleaved,
    { modelId: 'gemini-4-carbon', effort: 'high' },
    662,
    hydratedHandshakeSaved.live
  )!
  expect(
    hydratedResolved.models.find((row) => row.id === 'gemini-4-carbon')?.declaredDefaultEffort
  ).toBe('high')
  expect(shownEffortFor(hydratedResolved)).toBe('high')

  // Discovery refresh completing after `saved.live` (even within the same clock ms) wins over delayed recordConfiguredDefault.
  const raceStore = new AgentModelCatalogStore({ now: () => 700 })
  const staleHandshake = raceStore.recordSuccess(
    'fp-discovery-race',
    'antigravity',
    { models: baseModels, origin: 'live-session' },
    'live'
  )!
  const newerDiscovery = raceStore.recordSuccess(
    'fp-discovery-race',
    'antigravity',
    {
      models: baseModels,
      origin: 'probe',
      configured: { model: 'gemini-4-argon', effort: 'low' }
    },
    'discovery'
  )!
  expect(newerDiscovery.discovered!.at).toBeGreaterThan(staleHandshake.live!.at)
  raceStore.recordConfiguredDefault(
    'fp-discovery-race',
    { modelId: 'gemini-4-carbon', effort: 'high' },
    staleHandshake.live
  )
  const keptDiscovery = raceStore.get('fp-discovery-race')!
  expect(keptDiscovery.configured).toEqual({
    modelId: 'gemini-4-argon',
    effort: 'low',
    at: newerDiscovery.discovered!.at
  })
  expect(
    keptDiscovery.models.find((row) => row.id === 'gemini-4-argon')?.declaredDefaultEffort
  ).toBe('low')
  expect(
    keptDiscovery.models.find((row) => row.id === 'gemini-4-carbon')?.declaredDefaultEffort
  ).toBeUndefined()
  expect(shownEffortFor(keptDiscovery)).toBe('low')
  expect(shownEffortFor(keptDiscovery, 'gemini-4-carbon')).toBeUndefined()
})
