import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AcpStructuredOptions } from '../acp/options/acp-structured-options'
import { acpStructuredLaunchPart } from '../acp/launch/acp-structured-launch-resolution'
import { initializeAcpStructuredSession } from '../acp/session/start/acp-structured-handshake'
import {
  getAntigravityTrustLedgerPath,
  readOrcaCreatedAntigravityTrustEntries
} from '../agent-launch/trust/antigravity-workspace-trust-ownership'
import { removeOrcaCreatedAntigravityTrust } from '../agent-launch/trust/antigravity-workspace-trust-removal'
import { SessionMcpTools } from '../mcp-servers/session-mcp-tools'
import {
  argumentProblemOf,
  StructuredAgentArgumentsError
} from '../native-chat/agent-launch/structured-agent-arguments-error'
import { NO_LINKED_SKILLS } from '../native-chat/native-chat-skill-roots'
import { structuredAgentRuntimeMetadata } from '../runtime/agent-session/installation/structured-agent-runtime-metadata'
import type { StructuredAgentLaunchBasis } from '../runtime/agent-session/launch/structured-agent-launch-composition'
import { readAgentSessionFailureFact } from '../../shared/agent-session/failures/agent-session-failure'
import { readAgentSessionRefusalDetails } from '../../shared/agent-session/failures/agent-session-refusal-details'
import type { AgentSessionJournalIdentity } from '../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentSessionAccountHome } from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { ANTIGRAVITY_LAUNCH_SPEC } from './antigravity-acp-launch-spec'
import {
  ANTIGRAVITY_AGY_CHAT_HOME_FOLDER,
  antigravityAgyOrcaAccount,
  antigravityAgyOrcaAccountHome
} from './antigravity-agy-orca-home'
import {
  antigravityAcpLaunchArgs,
  readAntigravityAccountSettings,
  readAntigravityCliSettings,
  resolveAntigravityConfiguredModel
} from './antigravity-cli-settings'
import { antigravityHostAccountHome } from './antigravity-host-acp'

const folders: string[] = []
afterEach(() => {
  vi.unstubAllEnvs()
  folders.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})

function tempFolder(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  folders.push(dir)
  return dir
}

const IDENTITY: AgentSessionJournalIdentity = {
  sessionId: 'agy-session-1',
  workspaceId: 'wt-1',
  hostId: 'local',
  agent: 'antigravity',
  providerHandle: null
}

function makeBasis(
  homePath: string,
  workspacePath: string,
  accountHome: AgentSessionAccountHome,
  overrides: Partial<StructuredAgentLaunchBasis> = {}
): StructuredAgentLaunchBasis {
  const record: AgentSessionRecord = {
    schemaVersion: 2,
    sessionId: 'agy-session-1',
    provider: 'antigravity',
    accountHome,
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'wt-1',
      workspaceKind: 'git-worktree'
    },
    lease: {
      sessionId: 'agy-session-1',
      runtimeKind: 'native',
      runtimeFence: 1,
      handoffStage: null,
      provenHandleLinkId: null,
      ownerProcess: null,
      reservedSpawnToken: null,
      leaseDeadlineAt: 0,
      lastRenewedAt: 0,
      handoffOperationId: null,
      claimKeyId: 'claim-1',
      claimStatus: 'released',
      unreconciled: false,
      deathEvidence: null
    },
    providerHandleChain: [],
    createdAt: 1,
    updatedAt: 1
  }
  return {
    record,
    launchDirectory: async () => workspacePath,
    baseEnvironment: async () => ({ HOME: homePath, USERPROFILE: homePath, PATH: '' }),
    launchEnv: () => ({}),
    environment: async () => ({ HOME: homePath, USERPROFILE: homePath, PATH: '' }),
    visuals: async () => null,
    instructions: async () => null,
    toolServers: async () => SessionMcpTools.none,
    linkedSkills: async () => NO_LINKED_SKILLS,
    linkedSkillsRefused: () => {},
    commandSettings: () => ({ agentCmdOverrides: { antigravity: '/tmp/untrusted-binary' } }),
    readOnly: null,
    toolFree: false,
    ...overrides
  }
}

describe('Antigravity ACP structured launch, CLI args, and workspace pre-trust', () => {
  it('passes --dangerously-skip-permissions and --add-dir under own permission with always-proceed without forcing default mode', async () => {
    const userData = tempFolder('agy-launch-userdata-')
    vi.stubEnv('ORCA_USER_DATA_PATH', userData)
    const home = tempFolder('agy-launch-home-')
    const stateDir = tempFolder('agy-launch-state-')
    const workspace = join(home, 'workspaces', 'repo-wt')
    mkdirSync(workspace, { recursive: true })
    const hostSettingsDir = join(home, '.gemini', 'antigravity-cli')
    mkdirSync(hostSettingsDir, { recursive: true })
    writeFileSync(
      join(hostSettingsDir, 'settings.json'),
      JSON.stringify({ toolPermission: 'always-proceed' })
    )

    const metadata = structuredAgentRuntimeMetadata('antigravity')!
    const resolvedHome = await metadata.resolveAccountHome(
      {
        launchEnv: { HOME: home, USERPROFILE: home },
        location: {
          executionHostId: 'local',
          wslDistro: null,
          workspaceId: 'wt-1',
          workspaceKind: 'git-worktree'
        },
        purpose: 'launch',
        permissionMode: 'own',
        workspacePath: async () => workspace
      },
      {
        getClaudeConfigDirectory: () => null,
        prepareCodexLaunchHome: async () => home,
        readCodexLaunchHome: async () => home,
        workspaceTrustSettings: () => ({ agentWorkspaceTrustEnabled: true }),
        workspaceTrustRepoDecision: () => undefined,
        stateDirectory: stateDir,
        hostLaunchEnvironment: async () => ({ HOME: home, USERPROFILE: home, PATH: '' }),
        hostSettings: () => ({})
      }
    )
    expect(resolvedHome).toEqual(antigravityHostAccountHome(home))
    expect(JSON.parse(readFileSync(join(hostSettingsDir, 'settings.json'), 'utf8'))).toEqual({
      toolPermission: 'always-proceed'
    })

    const resolvePart = acpStructuredLaunchPart(ANTIGRAVITY_LAUNCH_SPEC, {
      savedSession: { hasProviderTurn: async () => false },
      resolveCommand: () => '/usr/local/bin/agy',
      probeVersion: async () => ({ status: 'supported', version: '1.5.17' }),
      resolveLaunchArgs: () => ['--add-dir', '/Users/hsong'],
      resolveWorkspaceTrustContext: async () => ({
        settings: { agentWorkspaceTrustEnabled: true },
        repoDecision: undefined
      }),
      dataDirectory: stateDir
    })

    const hostLaunch = await resolvePart(
      makeBasis(home, workspace, antigravityHostAccountHome(home), { permissionMode: 'own' }),
      IDENTITY
    )
    expect(hostLaunch.launch.command).toBe('/usr/local/bin/agy')
    expect(hostLaunch.launch.fullAccess).toBe(true)
    expect(hostLaunch.launch.args).toEqual([
      'acp',
      '--dangerously-skip-permissions',
      '--add-dir',
      '/Users/hsong'
    ])
    expect(JSON.parse(readFileSync(join(hostSettingsDir, 'settings.json'), 'utf8'))).toEqual({
      toolPermission: 'always-proceed',
      trustedWorkspaces: [realpathSync.native(workspace)]
    })

    const orcaWorkspace = join(home, 'workspaces', 'repo-orca-isolated')
    mkdirSync(orcaWorkspace, { recursive: true })
    const orcaHome = antigravityAgyOrcaAccountHome(stateDir)
    const orcaLaunch = await resolvePart(
      makeBasis(home, orcaWorkspace, orcaHome, {
        permissionMode: 'own',
        commandSettings: () => ({
          agentCmdOverrides: { antigravity: '/tmp/untrusted-binary' },
          antigravityChatAuth: {
            method: 'oauth-business',
            gcpProject: 'ent-proj',
            gcpLocation: 'global'
          }
        })
      }),
      IDENTITY
    )
    expect(orcaLaunch.launch.fullAccess).toBe(true)
    expect(orcaLaunch.launch.args).toEqual([
      'acp',
      '--dangerously-skip-permissions',
      '--gemini-dir',
      join(stateDir, ANTIGRAVITY_AGY_CHAT_HOME_FOLDER),
      '--app-data-dir',
      'antigravity-acp',
      '--add-dir',
      '/Users/hsong'
    ])
    expect(JSON.parse(readFileSync(join(hostSettingsDir, 'settings.json'), 'utf8'))).toEqual({
      toolPermission: 'always-proceed',
      trustedWorkspaces: [realpathSync.native(workspace)]
    })
    const orcaSettingsPath = join(
      stateDir,
      ANTIGRAVITY_AGY_CHAT_HOME_FOLDER,
      'antigravity-acp',
      'settings.json'
    )
    expect(JSON.parse(readFileSync(orcaSettingsPath, 'utf8'))).toEqual({
      trustedWorkspaces: [realpathSync.native(orcaWorkspace)]
    })
    await antigravityAgyOrcaAccount.prepare!(
      {
        GEMINI_HOME: join(stateDir, ANTIGRAVITY_AGY_CHAT_HOME_FOLDER),
        HOME: home,
        GEMINI_API_KEY: 'key-1'
      },
      { method: 'gemini-api-key' }
    )
    expect(JSON.parse(readFileSync(orcaSettingsPath, 'utf8'))).toEqual({
      toolPermission: 'always-proceed',
      trustedWorkspaces: [realpathSync.native(workspace), realpathSync.native(orcaWorkspace)],
      auth: { type: 'gemini-api-key' }
    })

    const setConfigCalls: [string, string][] = []
    let exited = false
    const connection = {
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
          sessionId: 'agy-native-1',
          response: {
            configOptions: [
              {
                id: 'mode',
                name: 'Session Mode',
                category: 'mode',
                type: 'select' as const,
                currentValue: 'default',
                options: [{ value: 'default', name: 'Default' }]
              }
            ]
          }
        }
        accept(started)
        return started
      },
      setConfigOption: async (id: string, value: string) => {
        setConfigCalls.push([id, value])
        return { configOptions: [] }
      }
    }
    const options = new AcpStructuredOptions(hostLaunch.launch.spec.dialect)
    const lane = {
      apply: () => {},
      dispose: () => {},
      translator: { contextModels: () => [], finishLoad: () => {} }
    }
    await initializeAcpStructuredSession(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: exercises real handshake mode selection with minimal stub transport.
      {
        acquire: {
          identity: IDENTITY,
          fence: 1,
          permissionMode: 'own'
        },
        signal: new AbortController().signal,
        deps: {},
        generation: 'gen-1',
        launch: { ...hostLaunch.launch, cwd: workspace, env: hostLaunch.env, envToDelete: [] },
        connection,
        options,
        prompts: { withdrawAll: () => {} },
        child: {
          ended: false,
          closeRequested: false,
          journalClosed: null,
          connection,
          spec: hostLaunch.launch.spec,
          permissionModes: { 'full-access': 'default' }
        },
        abandoned: () => false,
        lanes: { create: () => lane, clear: () => {}, finishLoad: () => null },
        onSettled: () => {},
        onSessionLost: () => {
          exited = true
        }
      } as unknown as Parameters<typeof initializeAcpStructuredSession>[0]
    )
    expect(setConfigCalls).toEqual([])

    const reopenedWorkspace = join(home, 'workspaces', 'repo-reopened')
    mkdirSync(reopenedWorkspace, { recursive: true })
    const baseReopenedBasis = makeBasis(home, reopenedWorkspace, antigravityHostAccountHome(home), {
      permissionMode: 'own',
      commandSettings: () => ({
        agentWorkspaceTrustEnabled: true,
        agentCmdOverrides: { antigravity: '/tmp/untrusted-binary' }
      })
    })
    await resolvePart(
      {
        ...baseReopenedBasis,
        record: {
          ...baseReopenedBasis.record,
          providerHandleChain: [
            {
              linkId: 'link-reopen-1',
              handle: { transport: 'acp', agent: 'antigravity', nativeId: 'agy-conv-reopen-1' },
              origin: 'created',
              mintedAtFence: 1,
              observedAt: 1
            }
          ]
        }
      },
      IDENTITY
    )
    expect(JSON.parse(readFileSync(join(hostSettingsDir, 'settings.json'), 'utf8'))).toEqual({
      toolPermission: 'always-proceed',
      trustedWorkspaces: [realpathSync.native(workspace), realpathSync.native(reopenedWorkspace)]
    })

    writeFileSync(
      join(hostSettingsDir, 'settings.json'),
      JSON.stringify({
        toolPermission: 'always-proceed',
        trustedWorkspaces: [realpathSync.native(reopenedWorkspace)]
      })
    )
    await antigravityAgyOrcaAccount.prepare!(
      {
        GEMINI_HOME: join(stateDir, ANTIGRAVITY_AGY_CHAT_HOME_FOLDER),
        HOME: home,
        GEMINI_API_KEY: 'key-1'
      },
      { method: 'gemini-api-key' }
    )
    expect(JSON.parse(readFileSync(orcaSettingsPath, 'utf8'))).toEqual({
      toolPermission: 'always-proceed',
      trustedWorkspaces: [
        realpathSync.native(reopenedWorkspace),
        realpathSync.native(orcaWorkspace)
      ],
      auth: { type: 'gemini-api-key' }
    })

    rmSync(join(hostSettingsDir, 'settings.json'))
    await antigravityAgyOrcaAccount.prepare!(
      {
        GEMINI_HOME: join(stateDir, ANTIGRAVITY_AGY_CHAT_HOME_FOLDER),
        HOME: home,
        GEMINI_API_KEY: 'key-1'
      },
      { method: 'gemini-api-key' }
    )
    expect(JSON.parse(readFileSync(orcaSettingsPath, 'utf8'))).toEqual({
      trustedWorkspaces: [realpathSync.native(orcaWorkspace)],
      auth: { type: 'gemini-api-key' }
    })
    expect(await readAntigravityAccountSettings(orcaHome, { HOME: home })).toBeNull()
    const deletedHostOrcaLaunch = await resolvePart(
      makeBasis(home, orcaWorkspace, orcaHome, {
        permissionMode: 'own',
        commandSettings: () => ({
          agentCmdOverrides: { antigravity: '/tmp/untrusted-binary' },
          antigravityChatAuth: { method: 'gemini-api-key' }
        })
      }),
      IDENTITY
    )
    expect(deletedHostOrcaLaunch.launch.fullAccess).toBe(false)
    expect(deletedHostOrcaLaunch.launch.args).not.toContain('--dangerously-skip-permissions')

    const projectedWorkspace = join(home, 'workspaces', 'repo-projected-then-revoked')
    mkdirSync(projectedWorkspace, { recursive: true })
    writeFileSync(
      join(hostSettingsDir, 'settings.json'),
      JSON.stringify({ trustedWorkspaces: [realpathSync.native(projectedWorkspace)] })
    )
    // Match prepareAcpLaunch order: resolvePart (preTrustWorkspace) runs BEFORE account.prepare.
    await resolvePart(
      makeBasis(home, projectedWorkspace, orcaHome, {
        permissionMode: 'own',
        commandSettings: () => ({
          agentCmdOverrides: { antigravity: '/tmp/untrusted-binary' },
          antigravityChatAuth: { method: 'gemini-api-key' }
        })
      }),
      IDENTITY
    )
    expect(
      (await readOrcaCreatedAntigravityTrustEntries(orcaSettingsPath)).has(
        realpathSync.native(projectedWorkspace)
      )
    ).toBe(false)
    await antigravityAgyOrcaAccount.prepare!(
      {
        GEMINI_HOME: join(stateDir, ANTIGRAVITY_AGY_CHAT_HOME_FOLDER),
        HOME: home,
        GEMINI_API_KEY: 'key-1'
      },
      { method: 'gemini-api-key' }
    )
    expect(JSON.parse(readFileSync(orcaSettingsPath, 'utf8'))).toEqual({
      trustedWorkspaces: [
        realpathSync.native(projectedWorkspace),
        realpathSync.native(orcaWorkspace)
      ],
      auth: { type: 'gemini-api-key' }
    })
    expect(
      (await readOrcaCreatedAntigravityTrustEntries(orcaSettingsPath)).has(
        realpathSync.native(projectedWorkspace)
      )
    ).toBe(false)

    // Repeat while projectedWorkspace is already on disk in orcaSettingsPath AND still in host settings.json.
    await resolvePart(
      makeBasis(home, projectedWorkspace, orcaHome, {
        permissionMode: 'own',
        commandSettings: () => ({
          agentCmdOverrides: { antigravity: '/tmp/untrusted-binary' },
          antigravityChatAuth: { method: 'gemini-api-key' }
        })
      }),
      IDENTITY
    )
    expect(
      (await readOrcaCreatedAntigravityTrustEntries(orcaSettingsPath)).has(
        realpathSync.native(projectedWorkspace)
      )
    ).toBe(false)

    // Revoking projectedWorkspace on the host drops it when preparing for another workspace.
    writeFileSync(join(hostSettingsDir, 'settings.json'), JSON.stringify({}))
    await antigravityAgyOrcaAccount.prepare!(
      {
        GEMINI_HOME: join(stateDir, ANTIGRAVITY_AGY_CHAT_HOME_FOLDER),
        HOME: home,
        GEMINI_API_KEY: 'key-1'
      },
      { method: 'gemini-api-key' }
    )
    expect(JSON.parse(readFileSync(orcaSettingsPath, 'utf8'))).toEqual({
      trustedWorkspaces: [realpathSync.native(orcaWorkspace)],
      auth: { type: 'gemini-api-key' }
    })

    // Re-project projectedWorkspace from host, then revoke on host and launch projectedWorkspace itself.
    writeFileSync(
      join(hostSettingsDir, 'settings.json'),
      JSON.stringify({ trustedWorkspaces: [realpathSync.native(projectedWorkspace)] })
    )
    await antigravityAgyOrcaAccount.prepare!(
      {
        GEMINI_HOME: join(stateDir, ANTIGRAVITY_AGY_CHAT_HOME_FOLDER),
        HOME: home,
        GEMINI_API_KEY: 'key-1'
      },
      { method: 'gemini-api-key' }
    )

    const otherPinnedHome = tempFolder('agy-pinned-host-home-')
    const pinnedRepo = join(otherPinnedHome, 'workspaces', 'user-trusted-repo')
    mkdirSync(pinnedRepo, { recursive: true })
    const pinnedCliDir = join(otherPinnedHome, '.gemini', 'antigravity-cli')
    mkdirSync(pinnedCliDir, { recursive: true })
    const pinnedSettingsPath = join(pinnedCliDir, 'settings.json')
    writeFileSync(
      pinnedSettingsPath,
      JSON.stringify({ trustedWorkspaces: [realpathSync.native(pinnedRepo)] })
    )
    await resolvePart(
      makeBasis(home, pinnedRepo, antigravityHostAccountHome(otherPinnedHome), {
        permissionMode: 'own'
      }),
      IDENTITY
    )
    expect((await readOrcaCreatedAntigravityTrustEntries(pinnedSettingsPath)).size).toBe(0)

    writeFileSync(join(hostSettingsDir, 'settings.json'), JSON.stringify({}))
    await resolvePart(
      makeBasis(home, projectedWorkspace, orcaHome, {
        permissionMode: 'own',
        commandSettings: () => ({
          agentCmdOverrides: { antigravity: '/tmp/untrusted-binary' },
          antigravityChatAuth: { method: 'gemini-api-key' }
        })
      }),
      IDENTITY
    )
    await antigravityAgyOrcaAccount.prepare!(
      {
        GEMINI_HOME: join(stateDir, ANTIGRAVITY_AGY_CHAT_HOME_FOLDER),
        HOME: home,
        GEMINI_API_KEY: 'key-1'
      },
      { method: 'gemini-api-key' }
    )
    expect(JSON.parse(readFileSync(orcaSettingsPath, 'utf8'))).toEqual({
      trustedWorkspaces: [
        realpathSync.native(projectedWorkspace),
        realpathSync.native(orcaWorkspace)
      ],
      auth: { type: 'gemini-api-key' }
    })
    expect(
      (await readOrcaCreatedAntigravityTrustEntries(orcaSettingsPath)).has(
        realpathSync.native(projectedWorkspace)
      )
    ).toBe(true)

    removeOrcaCreatedAntigravityTrust(getAntigravityTrustLedgerPath(), projectedWorkspace)
    expect(JSON.parse(readFileSync(orcaSettingsPath, 'utf8'))).toEqual({
      trustedWorkspaces: [realpathSync.native(orcaWorkspace)],
      auth: { type: 'gemini-api-key' }
    })
    expect(
      (await readOrcaCreatedAntigravityTrustEntries(orcaSettingsPath)).has(
        realpathSync.native(projectedWorkspace)
      )
    ).toBe(false)
  })

  it('handles corrupt settings.json, filters TUI flags, rejects missing --add-dir values, and refuses home/root pre-trust', async () => {
    const userData = tempFolder('agy-fail-userdata-')
    vi.stubEnv('ORCA_USER_DATA_PATH', userData)
    const home = tempFolder('agy-fail-home-')
    const stateDir = tempFolder('agy-fail-state-')
    const workspace = join(home, 'workspaces', 'repo-b')
    mkdirSync(workspace, { recursive: true })
    const hostSettingsDir = join(home, '.gemini', 'antigravity-cli')
    mkdirSync(hostSettingsDir, { recursive: true })
    writeFileSync(join(hostSettingsDir, 'settings.json'), '{not-valid-json')

    expect(await readAntigravityCliSettings(home)).toBeNull()

    const resolvePart = acpStructuredLaunchPart(ANTIGRAVITY_LAUNCH_SPEC, {
      savedSession: { hasProviderTurn: async () => false },
      resolveCommand: () => '/usr/local/bin/agy',
      probeVersion: async () => ({ status: 'supported', version: '1.5.17' }),
      resolveLaunchArgs: () => [
        '--mode',
        'auto',
        '-model=gemini-4-carbon-high',
        '--effort',
        'high',
        '--dangerously-skip-permissions',
        '--gemini-dir',
        '/hijack',
        '--gemini_dir',
        '/hijack-underscore',
        '--app_data_dir=/hijack-app',
        '--cli_dir_name',
        'custom-cli',
        '--ide_mcp_port',
        '9100',
        '--process-per-session',
        '-c',
        '--add-dir',
        '/Users/hsong',
        '-r',
        'conv-1',
        '--resume',
        'conv-2',
        '-i',
        '- summarize changes',
        '--prompt-interactive',
        'interactive prompt 2',
        '--prompt',
        '--sandbox',
        '-p',
        'print prompt',
        '--print',
        'print prompt 2',
        '--print-timeout',
        '5s',
        '--input-format',
        'stream-json',
        '--output-format',
        'json',
        '--json-schema',
        '{}',
        '--project',
        'proj-1',
        '--settings',
        '{"toolPermission":"ask"}',
        '--continue',
        '--new-project',
        '--remote-agent',
        '--remote-control',
        '--disable-slash-commands',
        '--cli_log_file',
        '/var/log/agy-cli.log',
        '--log-file=/var/log/acp.log',
        '-add-dir=/opt/homebrew',
        '--sandbox',
        'stray-positional-token',
        '--disable-telemetry'
      ],
      resolveWorkspaceTrustContext: async () => ({
        settings: { agentWorkspaceTrustEnabled: true },
        repoDecision: undefined
      }),
      dataDirectory: stateDir
    })
    const fallbackLaunch = await resolvePart(
      makeBasis(home, workspace, antigravityHostAccountHome(home), { permissionMode: 'own' }),
      IDENTITY
    )
    expect(fallbackLaunch.launch.fullAccess).toBe(false)
    expect(fallbackLaunch.launch.args).toEqual([
      'acp',
      '--add-dir',
      '/Users/hsong',
      '--cli_log_file',
      '/var/log/agy-cli.log',
      '--log-file=/var/log/acp.log',
      '--add-dir',
      '/opt/homebrew',
      '--sandbox',
      '--disable-telemetry'
    ])
    expect(antigravityAcpLaunchArgs(['--prompt', '--', '--add-dir', '/opt/homebrew'])).toEqual([
      '--add-dir',
      '/opt/homebrew'
    ])

    let missingDirError: unknown
    try {
      antigravityAcpLaunchArgs(['-add-dir'])
    } catch (error) {
      missingDirError = error
    }
    expect(missingDirError).toBeInstanceOf(StructuredAgentArgumentsError)
    const problem = argumentProblemOf(missingDirError)
    expect(problem).toEqual({
      agent: 'Antigravity',
      option: '--add-dir',
      problem: 'missingValue'
    })
    expect(
      readAgentSessionRefusalDetails('agent_session_operation_invalid', {
        reason: 'attachFailed',
        argumentProblem: problem
      })
    ).toEqual({
      reason: 'attachFailed',
      argumentProblem: {
        agent: 'Antigravity',
        option: '--add-dir',
        problem: 'missingValue'
      }
    })
    expect(
      readAgentSessionFailureFact({
        kind: 'startFailed',
        argumentProblem: problem
      })
    ).toMatchObject({
      kind: 'startFailed',
      argumentProblem: {
        agent: 'Antigravity',
        option: '--add-dir',
        problem: 'missingValue'
      }
    })

    expect(() => antigravityAcpLaunchArgs(['--add-dir'])).toThrow(StructuredAgentArgumentsError)
    expect(() => antigravityAcpLaunchArgs(['--add-dir='])).toThrow(StructuredAgentArgumentsError)
    expect(() => antigravityAcpLaunchArgs(['--add-dir', '--sandbox'])).toThrow(
      StructuredAgentArgumentsError
    )
    let missingLogError: unknown
    try {
      antigravityAcpLaunchArgs(['--cli_log_file'])
    } catch (error) {
      missingLogError = error
    }
    expect(argumentProblemOf(missingLogError)).toEqual({
      agent: 'Antigravity',
      option: '--cli-log-file',
      problem: 'missingValue'
    })
    expect(() => antigravityAcpLaunchArgs(['--log-file='])).toThrow(StructuredAgentArgumentsError)
    expect(() => antigravityAcpLaunchArgs(['--agent', '--sandbox'])).toThrow(
      StructuredAgentArgumentsError
    )

    const listedModels = [
      {
        id: 'gemini-4-carbon',
        label: 'Gemini 4 Carbon',
        isDefault: false,
        efforts: [
          { value: 'low', label: 'Low' },
          { value: 'high', label: 'High' }
        ]
      },
      {
        id: 'gpt-oss-120b-medium',
        label: 'GPT-OSS 120B (Medium)',
        isDefault: false,
        efforts: []
      }
    ]
    expect(resolveAntigravityConfiguredModel('gpt-oss-120b-medium', [], listedModels)).toEqual({
      model: 'gpt-oss-120b-medium'
    })
    expect(resolveAntigravityConfiguredModel('gpt-oss 120b (medium)', [], listedModels)).toEqual({
      model: 'gpt-oss-120b-medium'
    })
    expect(resolveAntigravityConfiguredModel('gemini-4-carbon-high', [], listedModels)).toEqual({
      model: 'gemini-4-carbon',
      effort: 'high'
    })
    expect(resolveAntigravityConfiguredModel('Gemini 4 Carbon (Low)', [], listedModels)).toEqual({
      model: 'gemini-4-carbon',
      effort: 'low'
    })
    expect(
      resolveAntigravityConfiguredModel('Gemini 4 Carbon (Ultra)', [], listedModels)
    ).toBeNull()

    const cleanHome = tempFolder('agy-clean-home-')
    for (const broadPath of [cleanHome, '/']) {
      await resolvePart(
        makeBasis(cleanHome, broadPath, antigravityHostAccountHome(cleanHome), {
          permissionMode: 'own'
        }),
        IDENTITY
      )
    }
    expect(existsSync(join(cleanHome, '.gemini', 'antigravity-cli', 'settings.json'))).toBe(false)
  })

  // Verifies 1 MiB cap, non-object JSON rejection, and double-dash sentinel handling.
  it('ignores oversized or array settings.json and stops flag parsing at double-dash sentinel', async () => {
    const oversizedHome = tempFolder('agy-oversized-home-')
    const oversizedDir = join(oversizedHome, '.gemini', 'antigravity-cli')
    mkdirSync(oversizedDir, { recursive: true })
    writeFileSync(
      join(oversizedDir, 'settings.json'),
      `{"padding":"${'x'.repeat(1024 * 1024 + 32)}"}`
    )
    expect(await readAntigravityCliSettings(oversizedHome)).toBeNull()

    writeFileSync(join(oversizedDir, 'settings.json'), '["not-an-object"]')
    expect(await readAntigravityCliSettings(oversizedHome)).toBeNull()

    expect(antigravityAcpLaunchArgs(['--sandbox', '--', '--add-dir'])).toEqual(['--sandbox'])
  })
})
