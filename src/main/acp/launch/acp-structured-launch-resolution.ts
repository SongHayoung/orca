import {
  antigravityChatAuthEnvironment,
  launchAntigravityChatAuth
} from '../../antigravity/antigravity-chat-auth-environment'
import { checkAcpLaunchVersion } from './acp-launch-version'
import type { McpServer } from '../generated/acp-protocol.generated'
import { botToolsOffInstruction } from '../../bots/bot-launch-tools'
import { withSessionMcpToolsEnv } from '../../mcp-servers/session-mcp-tools'
import { deliverHostMcpServersBesideConfig } from '../../mcp-servers/session-host-mcp-delivery'
import { acpLaunchServers } from '../../bots/bot-tools-acp'
import { acpSpecRelays } from '../process/acp-relay-work-markers'
import { overlayEnvironmentVariables } from '../../../shared/shell/launch/environment-overlay'

import {
  assertStructuredAgentResolutionCurrent,
  resolveAgainAfterRefreshOnMissingProgram,
  type StructuredAgentCommand,
  type StructuredAgentCommandSettings,
  type StructuredAgentResolutionOperation
} from '../../native-chat/agent-launch/structured-agent-command-resolution'
// Launch from durable record values for the working directory, pinned account and resume session.

import type { AntigravityChatAuthConfig } from '../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { agentSessionProviderHandleChainHead } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { AgentSessionAccountHome } from '../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { resolveCliCommand } from '../../../shared/shell/command-resolution/node-cli-command-resolution'
import type { AgentCliVersionReader } from '../../agent-launch/preflight/agent-cli-version-probe'
import { AgentCliInstallationError } from '../../native-chat/agent-launch/agent-cli-installation-error'
import type { StructuredAgentLaunchPartResolver } from '../../runtime/agent-session/launch/structured-agent-launch-composition'
import {
  LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV,
  NATIVE_CHAT_SCRATCH_DIR_ENV,
  withNativeChatVisualsEnv
} from '../../native-chat/conversation-files/native-chat-visuals-delivery'
import type {
  AcpLaunchSpec,
  AcpPreparedAccount,
  AcpWorkspaceTrustContext
} from './acp-launch-contract'
import {
  acpInstructionLaunchFields,
  acpResumeTarget,
  preTrustAcpSpawnWorkspace
} from './acp-structured-launch-helpers'
import { acpLaunchSpecForAccount, resolveAcpLaunchCommand } from './acp-launch-command'
import { homeBeforeFirstTurn } from './acp-launch-home-before-first-turn'
import type { SavedProviderTurnReads } from '../../native-chat/agent-session-journal/journal-provider-turn-saved'
import {
  childEnvironmentView,
  loadAcpSkillRoots,
  type AcpLaunchVisualsDeps
} from './acp-structured-launch-skill-roots'
import { linkedSkillsSection } from '../../native-chat/native-chat-skill-roots'
import { noteManagedServerUse } from '../../node-runtime/managed-runtime-release'
import { acpInstructionsWithVisuals, visualsByInstructions } from './acp-visuals-instructions'
import { withAcpToolFreeFolder } from '../session/acp-tool-free-run'
import { withoutCallerIdentity } from '../../runtime/agent-session/environment/structured-session-child-env'

/** The environment a launch's process gets; see `AcpLaunchSpec.sharedToolProcess`. */
export function acpProcessEnvironment(
  launch: Pick<AcpStructuredLaunch, 'spec' | 'env' | 'envToDelete'>
): { env: Record<string, string>; envToDelete: string[] } {
  return launch.spec.sharedToolProcess
    ? withoutCallerIdentity(launch.env, launch.envToDelete)
    : { env: launch.env, envToDelete: launch.envToDelete }
}

export type AcpStructuredLaunch = StructuredAgentCommand &
  ReturnType<typeof acpInstructionLaunchFields> & {
    spec: AcpLaunchSpec
    antigravityChatAuth?: AntigravityChatAuthConfig
    args: string[]
    cwd: string
    /** Sealed for spawns; recovery reads use the unsealed agent environment. */
    env: Record<string, string>
    envToDelete: string[]
    fullAccess: boolean
    /** A tool-free run (`StructuredAgentLaunchBasis.toolFree`) and the empty folder it starts in. */
    toolFree?: { cwd: string }
    /** The bot's own tools and `spec.ownMcpServers`, opened with each session; absent: none. */
    mcpServers?: McpServer[]
    /** Carries grants that end with this app (a bot's tool-relay token), so it can't outlive it. */
    appBoundGrants?: true
    /** `mcpServerSetKey` of the servers Orca delivered, not the agent's own (its config's). */
    toolsKey?: string
    /** The saved model the launch line carries. */
    launchModel?: string
    /** Whether the session record already holds an explicit user-saved model selection. */
    hasSavedModelSelection?: boolean
    /** The resolved account home this launch runs against. */
    accountHome?: AgentSessionAccountHome
    /** Set by the account's preparation (`prepareAcpLaunch`). */
    preparedAccount?: AcpPreparedAccount
    /** A reattached kept agent's saved account, from its spawn's note (null: a login no saved account
     *  names): this launch's preparation says nothing of the login that agent runs on. */
    keptAccount?: string | null
    /** The launched program's version, when its check or managed release names it. */
    version?: string
    /** The home this launch moved the chat to, which the chat keeps from now on. */
    launchedAccountHome?: AgentSessionAccountHome
    resume: ReturnType<typeof acpResumeTarget>
  }

export type AcpStructuredLaunchPartDeps = {
  savedSession: SavedProviderTurnReads
  resolveCommand?: typeof resolveCliCommand
  resolveLaunchArgs?: () => Promise<string[]> | string[]
  /** False for launch reads that spawn no child process. */
  forSpawn?: boolean
  resolveWorkspaceTrustContext?: (
    record: AgentSessionRecord
  ) => Promise<AcpWorkspaceTrustContext | null> | AcpWorkspaceTrustContext | null
  homePath?: string
  inheritedEnv?: NodeJS.ProcessEnv
  probeVersion?: AgentCliVersionReader
  dataDirectory: string
} & Pick<AcpLaunchVisualsDeps, 'logger'>

export type AcpLaunchSettings = StructuredAgentCommandSettings &
  Partial<Pick<GlobalSettings, 'antigravityChatAuth'>>

export type AcpLaunchInvocationDeps = {
  operation?: StructuredAgentResolutionOperation
  /** Reread per acquisition. */
  resolveEnvironment: () => Promise<Record<string, string>>
  resolveLaunchEnv?: (agent: string) => Record<string, string>
  /** Reread per acquisition; absent uses the stock command. */
  resolveCommandSettings?: () => AcpLaunchSettings
  /** Optional environment refresh after a missing-program lookup. */
  refreshEnvironmentAfterMiss?: (askedAt: number) => Promise<void>
  /** Resolves relative PATH entries against the launch directory. */
  resolveWorkingDirectory?: () => Promise<string> | string
} & Pick<
  AcpStructuredLaunchPartDeps,
  'resolveCommand' | 'homePath' | 'inheritedEnv' | 'dataDirectory'
>

/** What a launch runs, and the spec of the backend the account home pins. */
export type AcpLaunchInvocation = StructuredAgentCommand & {
  /** The managed release's version, when the launch runs one. */
  version?: string
  env: Record<string, string>
  envToDelete: string[]
  spec: AcpLaunchSpec
  antigravityChatAuth?: AntigravityChatAuthConfig
}

/** Resolve chats and probes consistently; optionally refresh once after a missing-program lookup. */
export function resolveAcpLaunchInvocation(
  spec: AcpLaunchSpec,
  accountHome: AgentSessionAccountHome,
  deps: AcpLaunchInvocationDeps
): Promise<AcpLaunchInvocation> {
  return resolveAgainAfterRefreshOnMissingProgram(
    () => readAcpLaunchInvocation(spec, accountHome, deps),
    deps.refreshEnvironmentAfterMiss,
    { env: ({ env }) => env, cwd: deps.resolveWorkingDirectory },
    deps.operation
  )
}

async function readAcpLaunchInvocation(
  agentSpec: AcpLaunchSpec,
  accountHome: AgentSessionAccountHome,
  deps: AcpLaunchInvocationDeps
): Promise<AcpLaunchInvocation> {
  const baseSpec = acpLaunchSpecForAccount(agentSpec, accountHome)
  assertStructuredAgentResolutionCurrent(deps.operation)
  const base = await deps.resolveEnvironment()
  assertStructuredAgentResolutionCurrent(deps.operation)
  const env: Record<string, string> = baseSpec.account.environment(
    accountHome,
    overlayEnvironmentVariables(base, deps.resolveLaunchEnv?.(baseSpec.agent), process.platform)
  )
  const commandSettings = deps.resolveCommandSettings?.()
  const auth = launchAntigravityChatAuth(baseSpec, commandSettings?.antigravityChatAuth)
  const spec = baseSpec.dialectForAuth
    ? { ...baseSpec, dialect: baseSpec.dialectForAuth(auth) }
    : baseSpec
  const envToDelete = spec.scrubEnvironment?.(env, deps.inheritedEnv ?? process.env, auth) ?? []
  if (auth) {
    Object.assign(env, await antigravityChatAuthEnvironment(auth, env))
    assertStructuredAgentResolutionCurrent(deps.operation)
  }
  Object.assign(env, spec.env)
  const invocation = resolveAcpLaunchCommand(spec, env, { ...deps, commandSettings })
  return { ...invocation, env, envToDelete, spec, ...(auth ? { antigravityChatAuth: auth } : {}) }
}

export function acpStructuredLaunchPart(
  agentSpec: AcpLaunchSpec,
  deps: AcpStructuredLaunchPartDeps
): StructuredAgentLaunchPartResolver<AcpStructuredLaunch> {
  return withAcpToolFreeFolder(deps, async (basis, identity) => {
    const { record } = basis
    const movedHome = await homeBeforeFirstTurn(agentSpec, record, basis, deps.dataDirectory)
    const accountHome = movedHome ?? record.accountHome
    const invocationDeps = {
      resolveEnvironment: basis.baseEnvironment,
      resolveLaunchEnv: () => basis.launchEnv(),
      resolveCommandSettings: basis.commandSettings,
      refreshEnvironmentAfterMiss: basis.refreshAfterMissingProgram,
      resolveWorkingDirectory: basis.launchDirectory,
      ...(deps.resolveCommand ? { resolveCommand: deps.resolveCommand } : {}),
      ...(deps.homePath ? { homePath: deps.homePath } : {}),
      ...(deps.inheritedEnv ? { inheritedEnv: deps.inheritedEnv } : {}),
      dataDirectory: deps.dataDirectory
    }
    const { env, envToDelete, command, prefixArgs, spec, antigravityChatAuth, version } =
      await resolveAcpLaunchInvocation(agentSpec, accountHome, invocationDeps)
    noteManagedServerUse(spec.agent, spec.managedRuntime, version)
    const cwd = await basis.launchDirectory()
    await preTrustAcpSpawnWorkspace({
      spec,
      forSpawn: deps.forSpawn,
      readOnly: basis.readOnly,
      toolFree: basis.toolFree,
      resolveWorkspaceTrustContext: deps.resolveWorkspaceTrustContext,
      record,
      accountHome,
      cwd,
      env
    })
    const visuals = spec.skillRoots || visualsByInstructions(spec) ? await basis.visuals() : null
    const linked = await basis.linkedSkills()
    // Only a folder with skills: these agents read it once, so a later link reaches them as a list.
    const linkedRoot = linked.projects.length > 0 ? linked.root : null
    const roots = [...(visuals ? [visuals.skill] : []), ...(linkedRoot ? [linkedRoot] : [])]
    // PATH may have changed since chat creation.
    const checkInput = { command, prefixArgs, cwd, env, chat: identity.sessionId }
    const launchVersion = await checkAcpLaunchVersion(
      spec,
      checkInput,
      roots.length > 0,
      deps.probeVersion
    )
    if (launchVersion.status === 'tooOld') {
      throw AgentCliInstallationError.tooOld(spec.agent, launchVersion)
    }
    const inherited = deps.inheritedEnv ?? process.env
    const skillInput = { sessionId: identity.sessionId, roots, visualsRoot: visuals?.skill ?? null }
    const skill = await loadAcpSkillRoots(spec, deps, {
      ...skillInput,
      version: launchVersion.version,
      env,
      envToDelete,
      inherited
    })
    const loaded = skill?.loaded ?? []
    const skillLoaded = visuals && loaded.includes(visuals.skill) ? visuals : null
    // A managed release's receipt names its version; other programs answer the check.
    const launchedVersion = version ?? launchVersion.version
    // The agent's own servers, which a same-named server from the host's list leaves running. Like
    // its other tools, a read-only session gets none.
    const ownEnv = childEnvironmentView(env, inherited, envToDelete)
    const ownServers =
      basis.readOnly || basis.toolFree
        ? []
        : ((await spec.ownMcpServers?.({ cwd, env: ownEnv, version: launchedVersion })) ?? [])
    // An agent that ignores a session's servers gets none of the host list's; a bot's own are noted off.
    const also = ownServers.map((one) => one.name)
    const named = { env, cwd, also, hostOff: !!spec.botToolsOff, relays: acpSpecRelays(spec) }
    const tools = await deliverHostMcpServersBesideConfig(basis, spec.agent, named)
    // Why a bot's tools are off for this agent; its chat starts without them and is told so.
    const toolsOff = tools.servers.length > 0 ? spec.botToolsOff : undefined
    const unloaded = linkedRoot && loaded.includes(linkedRoot) ? [] : linked.projects
    const own = await basis.instructions(linkedSkillsSection(linked.projects, unloaded))
    const instructionsText = toolsOff
      ? [own, botToolsOffInstruction(toolsOff)].filter(Boolean).join('\n\n')
      : own
    const instructionEnv = childEnvironmentView({ ...env, ...skill?.env }, inherited, envToDelete)
    const instructionInput = {
      sessionId: identity.sessionId,
      text: instructionsText,
      env: instructionEnv,
      cwd,
      version: launchVersion.version
    }
    const delivered = await acpInstructionsWithVisuals(
      spec,
      deps,
      instructionInput,
      visuals && !skillLoaded ? visuals.skill : null
    )
    const instructions = delivered.launch
    const visualsLoaded = skillLoaded ?? (delivered.visuals ? visuals : null)
    const allowUserOverrides = !basis.readOnly && !basis.toolFree
    const ownFullAccess =
      allowUserOverrides &&
      basis.permissionMode === 'own' &&
      (await spec.ownPermissionGrantsFullAccess?.({ accountHome, env })) === true
    const fullAccess =
      allowUserOverrides && (basis.permissionMode === 'full-access' || ownFullAccess)
    // The host list's never shares a name with the agent's own (above).
    // A loader that needs the agent's version reads nothing without it (a kept agent's launch).
    const ownRead = !spec.ownMcpServers || (launchedVersion ?? null) !== null
    const { mcpServers, toolsKey } = await acpLaunchServers(tools, ownServers, toolsOff, ownRead)
    const head = agentSessionProviderHandleChainHead(record.providerHandleChain)
    // A load restores the conversation's own model, and a stale role there would stop the agent
    // before it opens; resumed chats apply their model through the session instead.
    const model = spec.launchesWithModel && !head ? record.options?.model : undefined
    const rawUserArgs =
      allowUserOverrides && deps.resolveLaunchArgs ? await deps.resolveLaunchArgs() : []
    const userArgs =
      allowUserOverrides && spec.userLaunchArgs ? spec.userLaunchArgs(rawUserArgs) : []
    const args = [
      ...spec.args({ fullAccess, pluginDirs: skill?.pluginDirs ?? [], model }),
      ...userArgs,
      ...(skill?.args ?? []),
      ...(instructions?.args ?? [])
    ]
    const resume = acpResumeTarget(record, identity.sessionId, deps.savedSession)
    return {
      launch: {
        spec,
        accountHome,
        ...(record.options?.model ? { hasSavedModelSelection: true as const } : {}),
        ...(antigravityChatAuth ? { antigravityChatAuth } : {}),
        command,
        prefixArgs,
        args: [...prefixArgs, ...args],
        fullAccess,
        ...acpInstructionLaunchFields(instructions),
        ...(mcpServers.length > 0 ? { mcpServers } : {}),
        ...(toolsKey ? { toolsKey } : {}),
        // A token this app's tool relay issued for this run ends with it, so the agent does too.
        ...(tools.appBound ? { appBoundGrants: true as const } : {}),
        ...(model ? { launchModel: model } : {}),
        ...(launchedVersion ? { version: launchedVersion } : {}),
        ...(movedHome ? { launchedAccountHome: movedHome } : {}),
        resume
      },
      env: withNativeChatVisualsEnv(
        withSessionMcpToolsEnv({ ...env, ...skill?.env, ...instructions?.env }, tools),
        visualsLoaded
      ),
      inheritedEnvToDelete: [
        ...envToDelete,
        // An inherited scratch directory belongs to a different chat.
        ...(visualsLoaded ? [] : [NATIVE_CHAT_SCRATCH_DIR_ENV]),
        LEGACY_NATIVE_CHAT_VISUALS_DIR_ENV
      ]
    }
  })
}
