import { afterEach, describe, expect, it, vi } from 'vitest'
import { acpStructuredAgentDefinition } from '../../../../../acp/session/acp-structured-agent-definitions'
import { ANTIGRAVITY_LAUNCH_SPEC } from '../../../../../antigravity/antigravity-acp-launch-spec'
import { HOST_TEST_NOW } from '../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import {
  createRestTestRig,
  type RestTestRig
} from '../../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-rest-test-rig.test-fixture'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { StructuredAgentSessionAdapter } from '../../../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { StructuredAgentRegistry } from '../../../../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { isAntigravityLeveledModelSelection } from '../../../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import { structuredLaunchModelSeedOptions } from '../../../../../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import {
  createStructuredWorkerSession,
  releaseStructuredWorkerSession
} from './orchestration-structured-worker-session'

let rig: RestTestRig | null = null
const createdSessionIds: string[] = []

afterEach(async () => {
  vi.useRealTimers()
  for (const sessionId of createdSessionIds.splice(0)) {
    releaseStructuredWorkerSession(sessionId)
  }
  setStructuredAgentSessionHost(null)
  await rig?.dispose()
  rig = null
})

describe('Antigravity structured worker model selection seeding', () => {
  it('replaces saved effort when given a leveled display label while preserving saved effort on unleveled family labels', async () => {
    vi.useFakeTimers({ now: HOST_TEST_NOW, toFake: ['Date'] })
    expect(isAntigravityLeveledModelSelection('Gemini 4 Carbon (High)')).toBe(true)
    expect(isAntigravityLeveledModelSelection('gemini-4-carbon-low')).toBe(true)
    expect(isAntigravityLeveledModelSelection('Gemini 4 Carbon')).toBe(false)
    expect(isAntigravityLeveledModelSelection('Claude Sonnet 4.6 (Thinking)')).toBe(false)

    const antigravityDef = acpStructuredAgentDefinition(ANTIGRAVITY_LAUNCH_SPEC)
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: at-rest worker creation reads only definition metadata without invoking adapter transport methods.
    const noOpAdapter = {} as StructuredAgentSessionAdapter
    const current = await createRestTestRig({
      agents: new StructuredAgentRegistry([
        {
          definition: {
            ...antigravityDef,
            capabilities: { ...antigravityDef.capabilities, fork: undefined, compact: false }
          },
          adapter: noOpAdapter
        }
      ]),
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: seedListedAntigravityFamily calls only modelCatalog.peek(sessionId).
      modelCatalog: {
        peek: () => ({
          origin: 'probe' as const,
          fetchedAt: 1,
          listingNamesConfiguredModel: false,
          models: [
            {
              id: 'gemini-4-carbon',
              label: 'Gemini 4 Carbon',
              isDefault: false,
              efforts: [
                { value: 'low', label: 'Low' },
                { value: 'medium', label: 'Medium' },
                { value: 'high', label: 'High' }
              ]
            }
          ]
        })
      } as never
    })
    rig = current
    setStructuredAgentSessionHost(current.host)

    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: createStructuredWorkerSession invokes only these three runtime hooks.
    const runtime = {
      ensureStructuredAgentSessionHost: async () => {},
      resolveStructuredAgentSessionCreateIntent: async () => ({
        agent: 'antigravity' as const,
        provider: 'antigravity' as const,
        location: {
          executionHostId: 'local',
          wslDistro: null,
          workspaceId: 'wt-1',
          workspaceKind: 'git-worktree' as const
        },
        accountHome: { variable: 'GEMINI_HOME', path: '/stub/.gemini' },
        options: {
          model: 'gemini-4-carbon',
          effort: 'low',
          permissionMode: 'own'
        }
      }),
      publishStructuredAgentSessionTab: async () => {}
    } as unknown as OrcaRuntimeService

    const settings = {
      nativeChatSessionOptions: {
        antigravity: {
          model: 'gemini-4-carbon',
          valuesByModel: {
            'gemini-4-carbon': { effort: 'low' },
            'Gemini 4 Carbon': { effort: 'low' },
            'Gemini 4 Carbon (High)': { effort: 'low' }
          }
        }
      },
      agentLaunchChoices: {
        antigravity: { options: { effort: 'low' } }
      }
    }

    const leveledSeed = structuredLaunchModelSeedOptions(settings, 'antigravity', {
      model: 'Gemini 4 Carbon (High)'
    })
    expect(leveledSeed).toEqual({ model: 'Gemini 4 Carbon (High)' })
    const leveled = await createStructuredWorkerSession({
      runtime,
      worktreeId: 'wt-1',
      agent: 'antigravity',
      dispatchId: 'ctx_leveled_display',
      options: leveledSeed
    })
    createdSessionIds.push(leveled.identity.sessionId)
    expect(leveled.options).toEqual({
      model: 'gemini-4-carbon',
      effort: 'high'
    })

    const unleveledSeed = structuredLaunchModelSeedOptions(settings, 'antigravity', {
      model: 'Gemini 4 Carbon'
    })
    expect(unleveledSeed).toEqual({ model: 'Gemini 4 Carbon', effort: 'low' })
    const unleveled = await createStructuredWorkerSession({
      runtime,
      worktreeId: 'wt-1',
      agent: 'antigravity',
      dispatchId: 'ctx_unleveled_display',
      options: unleveledSeed
    })
    createdSessionIds.push(unleveled.identity.sessionId)
    expect(unleveled.options).toEqual({
      model: 'gemini-4-carbon',
      effort: 'low'
    })
  })
})
