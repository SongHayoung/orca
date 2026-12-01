import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../antigravity/antigravity-acp-launch-spec'
import { antigravityHostAccountHome } from '../../../antigravity/antigravity-host-acp'
import type { SessionConfigOption } from '../../generated/acp-protocol.generated'
import { AcpStructuredOptions } from '../../options/acp-structured-options'
import { initializeAcpStructuredSession } from './acp-structured-handshake'
import { applyAcpHandshakeConfiguredModel } from './acp-structured-handshake-options'

const folders: string[] = []
afterEach(() => {
  folders.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})

function tempFolder(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  folders.push(dir)
  return dir
}

async function openAntigravitySession(input: {
  settingsJson?: Record<string, unknown>
  hasSavedModelSelection?: boolean
  omitAccountHome?: boolean
  keptConnection?: boolean
}) {
  const home = tempFolder('agy-handshake-home-')
  const workspace = tempFolder('agy-handshake-ws-')
  if (input.settingsJson) {
    const cliDir = join(home, '.gemini', 'antigravity-cli')
    mkdirSync(cliDir, { recursive: true })
    writeFileSync(join(cliDir, 'settings.json'), JSON.stringify(input.settingsJson))
  }

  let currentModel = 'gemini-4-argon'
  let currentEffort = 'medium'
  const buildConfigOptions = (): SessionConfigOption[] => [
    {
      id: 'mode',
      name: 'Session Mode',
      category: 'mode',
      type: 'select',
      currentValue: 'default',
      options: [{ value: 'default', name: 'Default' }]
    },
    {
      id: 'model',
      name: 'Model',
      category: 'model',
      type: 'select',
      currentValue: currentModel,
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
      currentValue: currentEffort,
      options: [
        { value: 'low', name: 'Low' },
        { value: 'medium', name: 'Medium' },
        { value: 'high', name: 'High' }
      ]
    }
  ]

  const setConfigCalls: [string, string][] = []
  let exited = false
  const connection = {
    ...(input.keptConnection ? { kept: true } : {}),
    get exited() {
      return exited
    },
    closed: false,
    stderrTail: () => '',
    initialize: async () => ({
      protocolVersion: 1,
      agentInfo: { name: 'Antigravity ACP Server', version: '1.5.17' },
      agentCapabilities: { loadSession: true }
    }),
    start: async (_params: unknown, accept: (started: unknown) => void) => {
      const started = {
        kind: 'new' as const,
        sessionId: 'agy-session-open-1',
        response: {
          configOptions: buildConfigOptions(),
          models: {
            currentModelId: 'gemini-4-argon-medium',
            availableModels: [
              { modelId: 'gemini-4-carbon-low', name: 'Gemini 4 Carbon (Low)' },
              { modelId: 'gemini-4-carbon-medium', name: 'Gemini 4 Carbon (Medium)' },
              { modelId: 'gemini-4-carbon-high', name: 'Gemini 4 Carbon (High)' },
              { modelId: 'gemini-4-argon-low', name: 'Gemini 4 Argon (Low)' },
              { modelId: 'gemini-4-argon-medium', name: 'Gemini 4 Argon (Medium)' },
              { modelId: 'gemini-4-argon-high', name: 'Gemini 4 Argon (High)' }
            ]
          }
        }
      }
      accept(started)
      return started
    },
    setConfigOption: async (configId: string, value: string) => {
      setConfigCalls.push([configId, value])
      if (configId === 'model') {
        currentModel = value
      } else if (configId === 'thinking_level') {
        currentEffort = value
      }
      return { configOptions: buildConfigOptions() }
    },
    setModel: async () => ({})
  }

  const spec = ANTIGRAVITY_LAUNCH_SPEC.hostBackend.spec
  const options = new AcpStructuredOptions(spec.dialect)
  const lane = {
    apply: () => {},
    dispose: () => {},
    translator: { contextModels: () => [], finishLoad: () => {} }
  }
  const opened = await initializeAcpStructuredSession(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: exercises real handshake against minimal ACP connection stub.
    {
      acquire: {
        identity: { sessionId: 'chat-agy-1' },
        fence: 1,
        permissionMode: 'own'
      },
      signal: new AbortController().signal,
      deps: {},
      generation: 'gen-1',
      launch: {
        spec,
        ...(input.omitAccountHome ? {} : { accountHome: antigravityHostAccountHome(home) }),
        ...(input.hasSavedModelSelection ? { hasSavedModelSelection: true as const } : {}),
        command: '/usr/local/bin/agy',
        prefixArgs: [],
        args: ['acp'],
        cwd: workspace,
        env: { HOME: home, USERPROFILE: home, PATH: '' },
        envToDelete: [],
        fullAccess: false,
        resume: null
      },
      connection,
      options,
      prompts: { withdrawAll: () => {} },
      child: {
        ended: false,
        closeRequested: false,
        journalClosed: null,
        connection,
        spec,
        permissionModes: {
          ask: 'default',
          'accept-edits': 'accept-edits',
          'full-access': 'default'
        }
      },
      abandoned: () => false,
      lanes: { create: () => lane, clear: () => {}, finishLoad: () => null },
      onSettled: () => {},
      onSessionLost: () => {
        exited = true
      }
    } as unknown as Parameters<typeof initializeAcpStructuredSession>[0]
  )
  return { opened, options, setConfigCalls }
}

describe('ACP handshake configured model alignment', () => {
  it('applies display-named settings.json model and effort on new unpicked Antigravity sessions', async () => {
    const { opened, options, setConfigCalls } = await openAntigravitySession({
      settingsJson: { model: 'Gemini 4 Carbon (High)' }
    })
    expect(setConfigCalls).toEqual([
      ['model', 'gemini-4-carbon'],
      ['thinking_level', 'high']
    ])
    expect(options.picked.size).toBe(0)
    expect(opened.reportedOptions).toMatchObject({
      model: 'gemini-4-carbon',
      effort: 'high'
    })
    expect(opened.catalogListing?.configuredDefault).toEqual({
      modelId: 'gemini-4-carbon',
      effort: 'high'
    })
  })

  it('records null effort on unleveled family defaults without adopting initial server thinking_level', async () => {
    const { opened, setConfigCalls } = await openAntigravitySession({
      settingsJson: { model: 'Gemini 4 Carbon' }
    })
    expect(setConfigCalls).toEqual([['model', 'gemini-4-carbon']])
    expect(opened.reportedOptions).toMatchObject({
      model: 'gemini-4-carbon',
      effort: 'medium'
    })
    expect(opened.catalogListing?.configuredDefault).toEqual({
      modelId: 'gemini-4-carbon',
      effort: null
    })
  })

  it('withholds configuredDefault when saved selection is present, accountHome is absent, or connection is kept', async () => {
    const picked = await openAntigravitySession({
      settingsJson: { model: 'Gemini 4 Carbon (High)' },
      hasSavedModelSelection: true
    })
    expect(picked.setConfigCalls).toEqual([])
    expect(picked.opened.catalogListing?.configuredDefault).toBeUndefined()

    const homeless = await openAntigravitySession({
      settingsJson: { model: 'Gemini 4 Carbon (High)' },
      omitAccountHome: true
    })
    expect(homeless.setConfigCalls).toEqual([])
    expect(homeless.opened.catalogListing?.configuredDefault).toBeUndefined()

    const kept = await openAntigravitySession({
      settingsJson: { model: 'Gemini 4 Carbon (High)' },
      keptConnection: true
    })
    expect(kept.setConfigCalls).toEqual([])
    expect(kept.opened.catalogListing?.configuredDefault).toBeUndefined()
  })

  it('returns null configuredDefault when settings.json names no valid model so stale catalog defaults clear', async () => {
    const missing = await openAntigravitySession({})
    expect(missing.setConfigCalls).toEqual([])
    expect(missing.opened.catalogListing?.configuredDefault).toBeNull()

    const unknown = await openAntigravitySession({
      settingsJson: { model: 'nonexistent-model-v9' }
    })
    expect(unknown.setConfigCalls).toEqual([])
    expect(unknown.opened.catalogListing?.configuredDefault).toBeNull()
  })

  it('falls back to setModel when no model configOption is advertised', async () => {
    const home = tempFolder('agy-handshake-setmodel-home-')
    const workspace = tempFolder('agy-handshake-setmodel-ws-')
    const cliDir = join(home, '.gemini', 'antigravity-cli')
    mkdirSync(cliDir, { recursive: true })
    writeFileSync(
      join(cliDir, 'settings.json'),
      JSON.stringify({ model: 'Gemini 4 Carbon (High)' })
    )

    const setModelCalls: string[] = []
    const spec = ANTIGRAVITY_LAUNCH_SPEC.hostBackend.spec
    const options = new AcpStructuredOptions(spec.dialect)
    const connection = {
      exited: false,
      closed: false,
      stderrTail: () => '',
      initialize: async () => ({
        protocolVersion: 1,
        agentInfo: { name: 'Antigravity ACP Server', version: '1.5.17' },
        agentCapabilities: { loadSession: true }
      }),
      start: async (_params: unknown, accept: (started: unknown) => void) => {
        const started = {
          kind: 'new' as const,
          sessionId: 'agy-setmodel-1',
          response: {
            configOptions: [],
            models: {
              currentModelId: 'gemini-4-argon-low',
              availableModels: [
                { modelId: 'gemini-4-carbon-low', name: 'Gemini 4 Carbon (Low)' },
                { modelId: 'gemini-4-carbon-high', name: 'Gemini 4 Carbon (High)' },
                { modelId: 'gemini-4-argon-low', name: 'Gemini 4 Argon (Low)' },
                { modelId: 'gemini-4-argon-high', name: 'Gemini 4 Argon (High)' }
              ]
            }
          }
        }
        accept(started)
        return started
      },
      setConfigOption: async () => ({ configOptions: [] }),
      setModel: async (modelId: string) => {
        setModelCalls.push(modelId)
        return {}
      }
    }
    const lane = {
      apply: () => {},
      dispose: () => {},
      translator: { contextModels: () => [], finishLoad: () => {} }
    }
    const opened = await initializeAcpStructuredSession(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: exercises setModel fallback against minimal ACP stub.
      {
        acquire: { identity: { sessionId: 'chat-setmodel-1' }, fence: 1, permissionMode: 'own' },
        signal: new AbortController().signal,
        deps: {},
        generation: 'gen-1',
        launch: {
          spec,
          accountHome: antigravityHostAccountHome(home),
          command: '/usr/local/bin/agy',
          prefixArgs: [],
          args: ['acp'],
          cwd: workspace,
          env: { HOME: home, USERPROFILE: home, PATH: '' },
          envToDelete: [],
          fullAccess: false,
          resume: null
        },
        connection,
        options,
        prompts: { withdrawAll: () => {} },
        child: {
          ended: false,
          closeRequested: false,
          journalClosed: null,
          connection,
          spec
        },
        abandoned: () => false,
        lanes: { create: () => lane, clear: () => {}, finishLoad: () => null },
        onSettled: () => {},
        onSessionLost: () => {}
      } as unknown as Parameters<typeof initializeAcpStructuredSession>[0]
    )
    expect(setModelCalls).toEqual(['gemini-4-carbon-high'])
    expect(opened.reportedOptions.model).toBe('gemini-4-carbon-high')
    expect(opened.catalogListing?.configuredDefault).toEqual({
      modelId: 'gemini-4-carbon-high',
      effort: null
    })
  })

  // Verifies non-fatal RPC rejection on model or partial effort failure degrades gracefully, while exited/closed rethrows.
  it('handles full or partial setConfigOption rejection gracefully and rethrows when connection exited', async () => {
    const home = tempFolder('agy-handshake-reject-home-')
    const workspace = tempFolder('agy-handshake-reject-ws-')
    const cliDir = join(home, '.gemini', 'antigravity-cli')
    mkdirSync(cliDir, { recursive: true })
    writeFileSync(
      join(cliDir, 'settings.json'),
      JSON.stringify({ model: 'Gemini 4 Carbon (High)' })
    )

    const spec = ANTIGRAVITY_LAUNCH_SPEC.hostBackend.spec
    const runWithSetConfig = async (
      onSetConfig: (
        configId: string,
        value: string,
        state: { currentModel: string; exited: boolean }
      ) => Promise<void>
    ) => {
      const warnings: string[] = []
      const state = { currentModel: 'gemini-4-argon', exited: false }
      const buildOptions = (): SessionConfigOption[] => [
        {
          id: 'model',
          name: 'Model',
          category: 'model',
          type: 'select',
          currentValue: state.currentModel,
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
      ]
      const options = new AcpStructuredOptions(spec.dialect)
      const connection = {
        get exited() {
          return state.exited
        },
        closed: false,
        stderrTail: () => '',
        initialize: async () => ({
          protocolVersion: 1,
          agentInfo: { name: 'Antigravity ACP Server', version: '1.5.17' },
          agentCapabilities: { loadSession: true }
        }),
        start: async (_params: unknown, accept: (started: unknown) => void) => {
          const started = {
            kind: 'new' as const,
            sessionId: 'agy-reject-1',
            response: {
              configOptions: buildOptions(),
              models: {
                currentModelId: 'gemini-4-argon-medium',
                availableModels: [
                  { modelId: 'gemini-4-carbon-low', name: 'Gemini 4 Carbon (Low)' },
                  { modelId: 'gemini-4-carbon-high', name: 'Gemini 4 Carbon (High)' }
                ]
              }
            }
          }
          accept(started)
          return started
        },
        setConfigOption: async (configId: string, value: string) => {
          await onSetConfig(configId, value, state)
          return { configOptions: buildOptions() }
        },
        setModel: async () => ({})
      }
      const lane = {
        apply: () => {},
        dispose: () => {},
        translator: { contextModels: () => [], finishLoad: () => {} }
      }
      const opened = await initializeAcpStructuredSession(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: exercises real handshake error fallback with minimal stub transport.
        {
          acquire: { identity: { sessionId: 'chat-reject-1' }, fence: 1, permissionMode: 'own' },
          signal: new AbortController().signal,
          deps: {
            logger: {
              info: () => {},
              warn: (event: string) => warnings.push(event),
              error: () => {}
            }
          },
          generation: 'gen-1',
          launch: {
            spec,
            accountHome: antigravityHostAccountHome(home),
            command: '/usr/local/bin/agy',
            prefixArgs: [],
            args: ['acp'],
            cwd: workspace,
            env: { HOME: home, USERPROFILE: home, PATH: '' },
            envToDelete: [],
            fullAccess: false,
            resume: null
          },
          connection,
          options,
          prompts: { withdrawAll: () => {} },
          child: {
            ended: false,
            closeRequested: false,
            journalClosed: null,
            connection,
            spec
          },
          abandoned: () => false,
          lanes: { create: () => lane, clear: () => {}, finishLoad: () => null },
          onSettled: () => {},
          onSessionLost: () => {}
        } as unknown as Parameters<typeof initializeAcpStructuredSession>[0]
      )
      return { opened, warnings }
    }

    const modelRejected = await runWithSetConfig(async () => {
      throw new Error('server refused model switch')
    })
    expect(modelRejected.warnings).toEqual(['acp_configured_model_skipped'])
    expect(modelRejected.opened.catalogListing?.configuredDefault).toBeUndefined()
    expect(modelRejected.opened.reportedOptions.model).toBe('gemini-4-argon')

    const partialEffortRejected = await runWithSetConfig(async (configId, value, state) => {
      if (configId === 'model') {
        state.currentModel = value
        return
      }
      throw new Error('server refused thinking_level switch')
    })
    expect(partialEffortRejected.warnings).toEqual(['acp_configured_model_skipped'])
    expect(partialEffortRejected.opened.reportedOptions.model).toBe('gemini-4-carbon')
    expect(partialEffortRejected.opened.catalogListing?.configuredDefault).toBeUndefined()

    await expect(
      runWithSetConfig(async (_configId, _value, state) => {
        state.exited = true
        throw new Error('server exited mid-config')
      })
    ).rejects.toThrow('agy closed while starting')

    const directOptions = new AcpStructuredOptions(spec.dialect)
    directOptions.adoptSession(
      {
        configOptions: [
          {
            id: 'model',
            name: 'Model',
            category: 'model',
            type: 'select',
            currentValue: 'gemini-4-argon',
            options: [
              { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
              { value: 'gemini-4-argon', name: 'Gemini 4 Argon' }
            ]
          }
        ],
        models: {
          currentModelId: 'gemini-4-argon-medium',
          availableModels: [
            { modelId: 'gemini-4-carbon-low', name: 'Gemini 4 Carbon (Low)' },
            { modelId: 'gemini-4-carbon-high', name: 'Gemini 4 Carbon (High)' }
          ]
        }
      },
      'new'
    )
    let closedMidCall = false
    await expect(
      applyAcpHandshakeConfiguredModel({
        spec,
        accountHome: antigravityHostAccountHome(home),
        env: { HOME: home, USERPROFILE: home, PATH: '' },
        availableModels: [
          { modelId: 'gemini-4-carbon-low', name: 'Gemini 4 Carbon (Low)' },
          { modelId: 'gemini-4-carbon-high', name: 'Gemini 4 Carbon (High)' }
        ],
        options: directOptions,
        connection: {
          exited: false,
          get closed() {
            return closedMidCall
          },
          setConfigOption: async () => {
            closedMidCall = true
            throw new Error('server exited mid-config')
          },
          setModel: async () => ({})
        },
        assertStarting: () => {}
      })
    ).rejects.toThrow('server exited mid-config')
  })
})
