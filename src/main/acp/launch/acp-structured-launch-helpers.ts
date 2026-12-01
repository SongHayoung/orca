import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionProviderHandleChainHead } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { agentSessionProviderHandleKey } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import {
  nothingExchangedOn,
  type SavedProviderTurnReads
} from '../../native-chat/agent-session-journal/journal-provider-turn-saved'
import type { AcpInstructionsLaunch } from './acp-instructions'
import type { AcpLaunchSpec, AcpWorkspaceTrustContext } from './acp-launch-contract'

export async function preTrustAcpSpawnWorkspace(input: {
  spec: AcpLaunchSpec
  forSpawn?: boolean
  readOnly: unknown
  toolFree: boolean
  resolveWorkspaceTrustContext?: (
    record: AgentSessionRecord
  ) => Promise<AcpWorkspaceTrustContext | null> | AcpWorkspaceTrustContext | null
  record: AgentSessionRecord
  accountHome: AgentSessionAccountHome
  cwd: string
  env: Readonly<Record<string, string | undefined>>
}): Promise<void> {
  if (
    input.forSpawn === false ||
    input.readOnly ||
    input.toolFree ||
    !input.spec.preTrustWorkspace
  ) {
    return
  }
  const trust = await input.resolveWorkspaceTrustContext?.(input.record)
  if (!trust) {
    return
  }
  await input.spec.preTrustWorkspace({
    workspacePath: input.cwd,
    accountHome: input.accountHome,
    env: input.env,
    settings: trust.settings,
    repoDecision: trust.repoDecision
  })
}

export function acpInstructionLaunchFields(instructions: AcpInstructionsLaunch | null | undefined) {
  const { sessionMeta, takesSessionMeta, sessionMetaOptional } = instructions ?? {}
  return {
    ...(sessionMeta ? { sessionMeta, takesSessionMeta } : {}),
    ...(sessionMeta && sessionMetaOptional ? { sessionMetaOptional: true as const } : {}),
    ...(instructions?.aroundSessionOpen
      ? { aroundSessionOpen: instructions.aroundSessionOpen }
      : {}),
    ...(instructions?.release ? { release: instructions.release } : {})
  }
}

export function acpResumeTarget(
  record: AgentSessionRecord,
  sessionId: string,
  savedSession: SavedProviderTurnReads
) {
  const head = agentSessionProviderHandleChainHead(record.providerHandleChain)
  if (!head) {
    return null
  }
  const lossKeys = record.providerHandleChain.flatMap((link) =>
    link.replaces?.reason === 'restore-failed' ? [link.replaces.key] : []
  )
  return {
    sessionId: head.handle.nativeId,
    key: agentSessionProviderHandleKey(head.handle),
    mayBeUnsaved: async () =>
      head.origin === 'created' &&
      (await nothingExchangedOn(savedSession, sessionId, head.handle.nativeId)),
    lossKeys
  }
}
