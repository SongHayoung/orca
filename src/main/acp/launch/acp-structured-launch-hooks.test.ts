import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SessionMcpTools } from '../../mcp-servers/session-mcp-tools'
import { NO_LINKED_SKILLS } from '../../native-chat/native-chat-skill-roots'
import { stripWindowsVerbatimPathPrefix } from '../../agent-launch/trust/agent-trust-path-canonicalization'
import { getAntigravityTrustLedgerPath } from '../../agent-launch/trust/antigravity-workspace-trust-ownership'
import { applyStructuredAntigravityWorkspaceTrust } from '../../agent-launch/trust/agent-workspace-trust-spawn'
import { acpRunningPermission } from '../options/acp-live-permission-mode'
import { AcpStructuredOptions } from '../options/acp-structured-options'
import { keptAcpLaunchPermission } from '../process/acp-kept-launch-permission'
import type { StructuredAgentLaunchBasis } from '../../runtime/agent-session/launch/structured-agent-launch-composition'
import type { AgentSessionJournalIdentity } from '../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import type { AcpLaunchSpec } from './acp-launch-contract'
import { acpStructuredLaunchPart } from './acp-structured-launch-resolution'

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
  sessionId: 'session-1',
  workspaceId: 'wt-1',
  hostId: 'local',
  agent: 'antigravity',
  providerHandle: null
}

function createStubSpec(overrides: Partial<AcpLaunchSpec> = {}): AcpLaunchSpec {
  return {
    agent: 'antigravity',
    command: 'agy',
    ignoreAgentCommandSetting: true,
    args: ({ fullAccess }) => ['acp', ...(fullAccess ? ['--dangerously-skip-permissions'] : [])],
    env: {},
    dialect: {},
    loginCommand: [],
    modelDiscovery: { kind: 'unavailable', reason: 'stub' },
    account: {
      pin: { accountHomeVariable: 'GEMINI_HOME' },
      resolve: async () => ({ variable: 'GEMINI_HOME', path: '/stub/.gemini' }),
      environment: (_home, env) => env
    },
    installDirectories: () => [],
    transcriptImport: null,
    sessionHistory: {
      rowAgents: ['antigravity'],
      rowSessionId: () => '',
      parseResumeArgs: () => null
    },
    ...overrides
  }
}

function createLaunchBasis(
  homePath: string,
  workspacePath: string,
  overrides: Partial<StructuredAgentLaunchBasis> = {}
): StructuredAgentLaunchBasis {
  const record: AgentSessionRecord = {
    schemaVersion: 2,
    sessionId: 'session-1',
    provider: 'antigravity',
    accountHome: { variable: 'GEMINI_HOME', path: join(homePath, '.gemini') },
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'wt-1',
      workspaceKind: 'git-worktree'
    },
    lease: {
      sessionId: 'session-1',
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
    commandSettings: () => ({}),
    readOnly: null,
    toolFree: false,
    ...overrides
  }
}

describe('ACP structured launch hooks and Antigravity workspace pre-trust', () => {
  it('grants launch fullAccess under own permission when ownPermissionGrantsFullAccess is true and appends userLaunchArgs', async () => {
    const home = tempFolder('acp-hooks-home-')
    const workspace = tempFolder('acp-hooks-ws-')
    const spec = createStubSpec({
      ownPermissionGrantsFullAccess: async () => true,
      userLaunchArgs: (tokens) => tokens.filter((token) => token !== '--ignored')
    })
    const deps = {
      savedSession: { hasProviderTurn: async () => false },
      resolveCommand: () => '/usr/local/bin/agy',
      probeVersion: async () => ({ status: 'supported' as const, version: '1.5.17' }),
      resolveLaunchArgs: () => ['--add-dir', '/Users/shared', '--ignored'],
      dataDirectory: tempFolder('acp-hooks-data-')
    }
    const resolvePart = acpStructuredLaunchPart(spec, deps)

    const ownResult = await resolvePart(
      createLaunchBasis(home, workspace, { permissionMode: 'own' }),
      IDENTITY
    )
    expect(ownResult.launch.fullAccess).toBe(true)
    expect(ownResult.launch.args).toEqual([
      'acp',
      '--dangerously-skip-permissions',
      '--add-dir',
      '/Users/shared'
    ])

    const askResult = await resolvePart(
      createLaunchBasis(home, workspace, { permissionMode: 'ask' }),
      IDENTITY
    )
    expect(askResult.launch.fullAccess).toBe(false)
    expect(askResult.launch.args).toEqual(['acp', '--add-dir', '/Users/shared'])
  })

  it('withholds ownPermissionGrantsFullAccess, ownMcpServers, and userLaunchArgs when basis.readOnly or basis.toolFree is active', async () => {
    const home = tempFolder('acp-readonly-home-')
    const workspace = tempFolder('acp-readonly-ws-')
    let ownPermissionQueries = 0
    let ownServerQueries = 0
    const spec = createStubSpec({
      ownPermissionGrantsFullAccess: async () => {
        ownPermissionQueries += 1
        return true
      },
      ownMcpServers: async () => {
        ownServerQueries += 1
        return [{ name: 'agy-own', command: 'agy-mcp', args: [], env: [] }]
      },
      userLaunchArgs: (tokens) => [...tokens]
    })
    const deps = {
      savedSession: { hasProviderTurn: async () => false },
      resolveCommand: () => '/usr/local/bin/agy',
      probeVersion: async () => ({ status: 'supported' as const, version: '1.5.17' }),
      resolveLaunchArgs: () => ['--add-dir', '/Users/shared'],
      dataDirectory: tempFolder('acp-readonly-data-')
    }
    const resolvePart = acpStructuredLaunchPart(spec, deps)
    const readOnlyResult = await resolvePart(
      createLaunchBasis(home, workspace, { permissionMode: 'own', readOnly: 'look-around' }),
      IDENTITY
    )
    expect(readOnlyResult.launch.fullAccess).toBe(false)
    expect(readOnlyResult.launch.args).toEqual(['acp'])
    expect(readOnlyResult.launch.mcpServers).toBeUndefined()

    const toolFreeResult = await resolvePart(
      createLaunchBasis(home, workspace, { permissionMode: 'own', toolFree: true }),
      IDENTITY
    )
    expect(toolFreeResult.launch.fullAccess).toBe(false)
    expect(toolFreeResult.launch.args).toEqual(['acp'])
    expect(toolFreeResult.launch.mcpServers).toBeUndefined()
    expect(ownPermissionQueries).toBe(0)
    expect(ownServerQueries).toBe(0)

    const fullAccessReadOnly = await resolvePart(
      createLaunchBasis(home, workspace, {
        permissionMode: 'full-access',
        readOnly: 'look-around'
      }),
      IDENTITY
    )
    expect(fullAccessReadOnly.launch.fullAccess).toBe(false)
    expect(fullAccessReadOnly.launch.args).toEqual(['acp'])

    const fullAccessToolFree = await resolvePart(
      createLaunchBasis(home, workspace, { permissionMode: 'full-access', toolFree: true }),
      IDENTITY
    )
    expect(fullAccessToolFree.launch.fullAccess).toBe(false)
    expect(fullAccessToolFree.launch.args).toEqual(['acp'])
  })

  it('pre-trusts normal workspaces and refuses home, root, or opted-out workspaces', async () => {
    const userData = tempFolder('acp-trust-userdata-')
    vi.stubEnv('ORCA_USER_DATA_PATH', userData)
    const home = tempFolder('acp-trust-home-')
    const repoDir = join(home, 'projects', 'orca-wt')
    mkdirSync(repoDir, { recursive: true })
    const settingsPath = join(home, '.gemini', 'antigravity-cli', 'settings.json')

    await applyStructuredAntigravityWorkspaceTrust({
      workspacePath: home,
      launchEnv: { HOME: home, USERPROFILE: home },
      settings: { agentWorkspaceTrustEnabled: true },
      repoDecision: undefined
    })
    expect(existsSync(settingsPath)).toBe(false)

    await applyStructuredAntigravityWorkspaceTrust({
      workspacePath: '/',
      launchEnv: { HOME: home, USERPROFILE: home },
      settings: { agentWorkspaceTrustEnabled: true },
      repoDecision: undefined
    })
    expect(existsSync(settingsPath)).toBe(false)

    await applyStructuredAntigravityWorkspaceTrust({
      workspacePath: repoDir,
      launchEnv: { HOME: home, USERPROFILE: home },
      settings: { agentWorkspaceTrustEnabled: true },
      repoDecision: 'agent-asks'
    })
    expect(existsSync(settingsPath)).toBe(false)

    await applyStructuredAntigravityWorkspaceTrust({
      workspacePath: repoDir,
      launchEnv: { HOME: home, USERPROFILE: home },
      settings: { agentWorkspaceTrustEnabled: true },
      repoDecision: undefined
    })
    expect(JSON.parse(readFileSync(settingsPath, 'utf8'))).toMatchObject({
      trustedWorkspaces: [realpathSync.native(repoDir)]
    })
  })

  // Verifies concurrent pre-trust calls serialize through the ledger queue without duplicate entries.
  it('serializes concurrent Antigravity workspace trust writes without duplicating entries', async () => {
    const userData = tempFolder('acp-concurrent-userdata-')
    vi.stubEnv('ORCA_USER_DATA_PATH', userData)
    const home = tempFolder('acp-concurrent-home-')
    const repoA = join(home, 'projects', 'repo-a')
    const repoB = join(home, 'projects', 'repo-b')
    mkdirSync(repoA, { recursive: true })
    mkdirSync(repoB, { recursive: true })
    const launchEnv = { HOME: home, USERPROFILE: home }
    const settings = { agentWorkspaceTrustEnabled: true }

    await Promise.all([
      applyStructuredAntigravityWorkspaceTrust({
        workspacePath: repoA,
        launchEnv,
        settings,
        repoDecision: undefined
      }),
      applyStructuredAntigravityWorkspaceTrust({
        workspacePath: repoA,
        launchEnv,
        settings,
        repoDecision: undefined
      }),
      applyStructuredAntigravityWorkspaceTrust({
        workspacePath: repoB,
        launchEnv,
        settings,
        repoDecision: undefined
      })
    ])

    const settingsPath = join(home, '.gemini', 'antigravity-cli', 'settings.json')
    expect(JSON.parse(readFileSync(settingsPath, 'utf8'))).toEqual({
      trustedWorkspaces: [realpathSync.native(repoA), realpathSync.native(repoB)]
    })
  })

  it('pre-trusts reopened or forked sessions on spawn, skips launch reads/read-only/tool-free runs, and fails closed when trust context is unavailable', async () => {
    const home = tempFolder('acp-reopen-home-')
    const workspace = tempFolder('acp-reopen-ws-')
    const dataDirectory = tempFolder('acp-reopen-data-')
    const preTrusted: {
      workspacePath: string
      repoDecision: 'pre-trust' | 'agent-asks' | undefined
    }[] = []
    const spec = createStubSpec({
      preTrustWorkspace: async ({ workspacePath, repoDecision }) => {
        preTrusted.push({ workspacePath, repoDecision })
      }
    })
    const baseBasis = createLaunchBasis(home, workspace)
    const reopenedBasis: StructuredAgentLaunchBasis = {
      ...baseBasis,
      record: {
        ...baseBasis.record,
        providerHandleChain: [
          {
            linkId: 'link-1',
            handle: { transport: 'acp', agent: 'antigravity', nativeId: 'conv-existing-1' },
            origin: 'created',
            mintedAtFence: 1,
            observedAt: 1
          }
        ]
      }
    }
    const commonDeps = {
      savedSession: { hasProviderTurn: async () => true },
      resolveCommand: () => '/usr/local/bin/agy',
      probeVersion: async () => ({ status: 'supported' as const, version: '1.5.17' }),
      resolveWorkspaceTrustContext: async () => ({
        settings: { agentWorkspaceTrustEnabled: true },
        repoDecision: 'pre-trust' as const
      }),
      dataDirectory
    }

    const readPart = acpStructuredLaunchPart(spec, { ...commonDeps, forSpawn: false })
    await readPart(reopenedBasis, IDENTITY)
    expect(preTrusted).toEqual([])

    const spawnPart = acpStructuredLaunchPart(spec, commonDeps)
    await spawnPart({ ...reopenedBasis, readOnly: 'look-around' }, IDENTITY)
    expect(preTrusted).toEqual([])

    await spawnPart({ ...reopenedBasis, toolFree: true }, IDENTITY)
    expect(preTrusted).toEqual([])

    const unresolvedPart = acpStructuredLaunchPart(spec, {
      ...commonDeps,
      resolveWorkspaceTrustContext: async () => null
    })
    await unresolvedPart(reopenedBasis, IDENTITY)
    expect(preTrusted).toEqual([])

    const omittedPart = acpStructuredLaunchPart(spec, {
      savedSession: { hasProviderTurn: async () => true },
      resolveCommand: () => '/usr/local/bin/agy',
      probeVersion: async () => ({ status: 'supported' as const, version: '1.5.17' }),
      dataDirectory
    })
    await omittedPart(reopenedBasis, IDENTITY)
    expect(preTrusted).toEqual([])

    const launched = await spawnPart(reopenedBasis, IDENTITY)
    expect(launched.launch.resume?.sessionId).toBe('conv-existing-1')
    expect(preTrusted).toEqual([{ workspacePath: workspace, repoDecision: 'pre-trust' }])

    const forkedWorkspace = tempFolder('acp-forked-ws-')
    const forkedBasis = createLaunchBasis(home, forkedWorkspace, {
      record: {
        ...baseBasis.record,
        providerHandleChain: [
          {
            linkId: 'link-fork-1',
            handle: { transport: 'acp', agent: 'antigravity', nativeId: 'conv-forked-1' },
            origin: 'forked',
            mintedAtFence: 2,
            observedAt: 2
          }
        ]
      }
    })
    const forkedLaunch = await spawnPart(forkedBasis, IDENTITY)
    expect(forkedLaunch.launch.resume?.sessionId).toBe('conv-forked-1')
    expect(preTrusted).toEqual([
      { workspacePath: workspace, repoDecision: 'pre-trust' },
      { workspacePath: forkedWorkspace, repoDecision: 'pre-trust' }
    ])
  })

  it('honors Windows HOMEDRIVE+HOMEPATH, strips verbatim UNC prefixes cleanly, and keeps POSIX free of USERPROFILE fallback', async () => {
    expect(stripWindowsVerbatimPathPrefix('\\\\?\\UNC\\server\\share\\repo')).toBe(
      '\\\\server\\share\\repo'
    )
    expect(stripWindowsVerbatimPathPrefix('\\\\?\\unc\\wsl.localhost\\Ubuntu\\home\\user')).toBe(
      '\\\\wsl.localhost\\Ubuntu\\home\\user'
    )
    expect(stripWindowsVerbatimPathPrefix('\\\\?\\C:\\Users\\alice\\repo')).toBe(
      'C:\\Users\\alice\\repo'
    )
    expect(stripWindowsVerbatimPathPrefix('C:\\Users\\alice\\repo')).toBe('C:\\Users\\alice\\repo')

    const userData = tempFolder('acp-winhome-userdata-')
    vi.stubEnv('ORCA_USER_DATA_PATH', userData)
    const driveRoot = tempFolder('acp-winhome-drive-')
    const winHome = join(driveRoot, 'Users', 'alice')
    const repoDir = join(winHome, 'code', 'project-a')
    mkdirSync(repoDir, { recursive: true })
    const launchEnv = {
      HOME: '',
      USERPROFILE: '',
      HOMEDRIVE: driveRoot,
      HOMEPATH: join('/Users', 'alice')
    }
    const settingsPath = join(winHome, '.gemini', 'antigravity-cli', 'settings.json')

    await applyStructuredAntigravityWorkspaceTrust({
      workspacePath: winHome,
      launchEnv,
      platform: 'win32',
      settings: { agentWorkspaceTrustEnabled: true },
      repoDecision: undefined
    })
    expect(existsSync(settingsPath)).toBe(false)

    await applyStructuredAntigravityWorkspaceTrust({
      workspacePath: repoDir,
      launchEnv,
      platform: 'win32',
      settings: { agentWorkspaceTrustEnabled: true },
      repoDecision: undefined
    })
    expect(JSON.parse(readFileSync(settingsPath, 'utf8'))).toEqual({
      trustedWorkspaces: [realpathSync.native(repoDir)]
    })
    if (process.platform !== 'win32') {
      expect(statSync(settingsPath).mode & 0o777).toBe(0o600)
      const ignoredUserProfile = tempFolder('acp-posix-ignored-userprofile-')
      const posixHome = tempFolder('acp-posix-home-')
      const posixRepo = join(posixHome, 'workspace')
      mkdirSync(posixRepo, { recursive: true })
      await applyStructuredAntigravityWorkspaceTrust({
        workspacePath: posixRepo,
        launchEnv: { HOME: posixHome, USERPROFILE: ignoredUserProfile },
        platform: 'darwin',
        settings: { agentWorkspaceTrustEnabled: true },
        repoDecision: undefined
      })
      expect(
        existsSync(join(ignoredUserProfile, '.gemini', 'antigravity-cli', 'settings.json'))
      ).toBe(false)
      expect(
        JSON.parse(
          readFileSync(join(posixHome, '.gemini', 'antigravity-cli', 'settings.json'), 'utf8')
        )
      ).toEqual({
        trustedWorkspaces: [realpathSync.native(posixRepo)]
      })
    }
    expect(JSON.parse(readFileSync(getAntigravityTrustLedgerPath(), 'utf8'))).toMatchObject({
      version: 1,
      created: {
        [settingsPath]: [{ path: repoDir, written: realpathSync.native(repoDir) }]
      }
    })

    const oversizedPayload = `{"padding":"${'x'.repeat(1024 * 1024 + 32)}"}`
    writeFileSync(settingsPath, oversizedPayload)
    const repoB = join(winHome, 'code', 'project-b')
    mkdirSync(repoB, { recursive: true })
    await applyStructuredAntigravityWorkspaceTrust({
      workspacePath: repoB,
      launchEnv,
      platform: 'win32',
      settings: { agentWorkspaceTrustEnabled: true },
      repoDecision: undefined
    })
    expect(readFileSync(settingsPath, 'utf8')).toBe(oversizedPayload)
  })

  it('reports mismatched kept relay fullAccess under own permission so next send restarts', async () => {
    const spec = createStubSpec({
      permissionModeConfig: {
        values: { ask: 'default', 'accept-edits': 'accept-edits', 'full-access': 'default' },
        fullAccessAtLaunch: true
      }
    })
    const noted = (launchNote: string) => ({
      reattached: true,
      child: { pid: 77, attachResult: { launchNote } }
    })
    const adoptedModeOptions = () => {
      const options = new AcpStructuredOptions({})
      options.adoptConfigOptions([
        {
          id: 'mode',
          name: 'Session Mode',
          category: 'mode',
          type: 'select',
          currentValue: 'default',
          options: [{ value: 'default', name: 'Default' }]
        }
      ])
      return options
    }

    const stalePlain = await keptAcpLaunchPermission(
      spec,
      noted('ask tools='),
      { fullAccess: true },
      { permissionMode: 'own' }
    )
    expect(stalePlain.permission).toBe('ask')
    expect(
      acpRunningPermission({
        spec,
        options: adoptedModeOptions(),
        permissionModes: stalePlain.permissionModes,
        permission: stalePlain.permission
      })
    ).toBe('ask')

    const staleFull = await keptAcpLaunchPermission(
      spec,
      noted('full-access tools='),
      { fullAccess: false },
      { permissionMode: 'own' }
    )
    expect(staleFull.permission).toBe('full-access')
    expect(
      acpRunningPermission({
        spec,
        options: adoptedModeOptions(),
        permissionModes: staleFull.permissionModes,
        permission: staleFull.permission
      })
    ).toBe('full-access')

    const matchingOwn = await keptAcpLaunchPermission(
      spec,
      noted('full-access tools='),
      { fullAccess: true },
      { permissionMode: 'own' }
    )
    expect(matchingOwn.permission).toBe('own')
  })
})
