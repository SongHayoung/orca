import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type {
  ModelInfo,
  SetSessionConfigOptionResponse,
  SetSessionModelResponse
} from '../../generated/acp-protocol.generated'
import type { AcpLaunchSpec } from '../../launch/acp-launch-contract'
import type { AcpStructuredOptions } from '../../options/acp-structured-options'

/** Aligns an unpicked new ACP session with the user's configured default model and effort. */
export async function applyAcpHandshakeConfiguredModel(input: {
  spec: AcpLaunchSpec
  accountHome: AgentSessionAccountHome | undefined
  env: Readonly<Record<string, string>>
  hasSavedModelSelection?: boolean
  availableModels: readonly ModelInfo[]
  options: AcpStructuredOptions
  connection: {
    readonly kept?: unknown
    readonly exited: boolean
    readonly closed: boolean
    setConfigOption: (configId: string, value: string) => Promise<SetSessionConfigOptionResponse>
    setModel: (modelId: string) => Promise<SetSessionModelResponse>
  }
  assertStarting: () => void
  onSkipped?: (error: string) => void
}): Promise<void> {
  const { spec, accountHome, env, availableModels, options, connection, assertStarting } = input
  if (!spec.resolveConfiguredModel) {
    return
  }
  if (!accountHome || connection.kept || input.hasSavedModelSelection) {
    options.adoptConfiguredDefault(undefined)
    return
  }
  const configured = await spec.resolveConfiguredModel({
    accountHome,
    env,
    availableModels,
    models: options.read().models
  })
  assertStarting()
  if (!configured) {
    options.adoptConfiguredDefault(null)
    return
  }
  try {
    if (configured.model !== options.read().current.model) {
      const modelWrite = options.write('model', configured.model)
      if (modelWrite?.method === 'config') {
        const reply = await connection.setConfigOption(modelWrite.configId, modelWrite.value)
        assertStarting()
        options.adoptConfigOptions(reply.configOptions)
      } else if (modelWrite?.method === 'model') {
        await connection.setModel(modelWrite.modelId)
        assertStarting()
        options.adoptModel(modelWrite.modelId)
      }
    }
    let appliedEffort: string | null = null
    if (configured.effort && options.offersEffort(configured.effort)) {
      if (configured.effort !== options.read().current.effort) {
        const effortWrite = options.write('effort', configured.effort)
        if (effortWrite?.method === 'config') {
          const reply = await connection.setConfigOption(effortWrite.configId, effortWrite.value)
          assertStarting()
          options.adoptConfigOptions(reply.configOptions)
        }
      }
      appliedEffort = options.read().current.effort === configured.effort ? configured.effort : null
    }
    options.adoptConfiguredDefault(
      options.read().current.model === configured.model
        ? { modelId: configured.model, effort: appliedEffort }
        : undefined
    )
  } catch (error) {
    assertStarting()
    if (connection.exited || connection.closed) {
      throw error
    }
    options.adoptConfiguredDefault(undefined)
    input.onSkipped?.(error instanceof Error ? error.message : String(error))
  }
}

export async function applyAcpNewSessionHandshakeModel(
  input: {
    launch: {
      spec: AcpLaunchSpec
      launchModel?: string
      accountHome?: AgentSessionAccountHome
      env: Readonly<Record<string, string>>
      hasSavedModelSelection?: boolean
    }
    options: AcpStructuredOptions
    connection: Parameters<typeof applyAcpHandshakeConfiguredModel>[0]['connection']
    deps: { logger?: StructuredAgentSessionLogger }
  },
  started: {
    kind: string
    response: { models?: { availableModels?: readonly ModelInfo[] } | null }
  },
  sessionId: string,
  assertStarting: () => void
): Promise<void> {
  if (started.kind !== 'new') {
    return
  }
  if (input.launch.launchModel) {
    input.options.adoptLaunchModel(input.launch.launchModel)
    return
  }
  await applyAcpHandshakeConfiguredModel({
    spec: input.launch.spec,
    accountHome: input.launch.accountHome,
    env: input.launch.env,
    hasSavedModelSelection: input.launch.hasSavedModelSelection,
    availableModels: started.response.models?.availableModels ?? [],
    options: input.options,
    connection: input.connection,
    assertStarting,
    onSkipped: (error) =>
      input.deps.logger?.warn('acp_configured_model_skipped', {
        scope: 'acp.handshake',
        sessionId,
        error
      })
  })
}
