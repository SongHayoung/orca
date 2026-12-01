import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { ModelInfo } from '../acp/generated/acp-protocol.generated'
import { StructuredAgentArgumentsError } from '../native-chat/agent-launch/structured-agent-arguments-error'
import {
  isLegacyAgentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionModelOption } from '../../shared/agent-session/options/model-catalog/agent-session-model-option'
import {
  ANTIGRAVITY_LEVEL_SUFFIX,
  foldAntigravityListedModel
} from '../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'
import { antigravityUserHome } from './antigravity-chat-user-skills'
import { isAntigravityHostAccountHome } from './antigravity-host-acp'

const SETTINGS_MAX_BYTES = 1024 * 1024

// TUI-only or Orca-owned value flags that must never be forwarded from saved Arguments to `agy acp`.
const STRIPPED_VALUE_FLAGS = new Set(
  [
    'app-data-dir app_data_dir cli-dir-name cli_dir_name conversation effort gemini-dir gemini_dir',
    'i ide-mcp-port ide_mcp_port input-format json-schema mode model output-format p print',
    'print-timeout project prompt prompt-interactive r resume settings'
  ].flatMap((row) => row.split(' '))
)

const STRIPPED_BOOLEAN_FLAGS = new Set(
  [
    'c continue dangerously-skip-permissions dangerously_skip_permissions disable-slash-commands',
    'h help login new-project process-per-session process_per_session remote-agent remote-control',
    'stdio v version worker'
  ].flatMap((row) => row.split(' '))
)

const ACP_BOOLEAN_FLAGS = new Set(
  [
    'disable-telemetry disable_telemetry include-default-customizations',
    'is_google3_workspace is_google_internal sandbox use_stubby_auth'
  ].flatMap((row) => row.split(' '))
)

const ACP_VALUE_FLAGS = new Set(
  'agent cli_log_file cloud_code_endpoint log-file override_user_agent_name'.split(' ')
)

export type AntigravityCliUserSettings = {
  allowNonWorkspaceAccess?: boolean
  model?: string
  permissions?: Record<string, unknown>
  security?: Record<string, unknown>
  toolPermission?: string
  trustedWorkspaces?: string[]
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isMissingFileError(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    (error.code === 'ENOENT' || error.code === 'ENOTDIR')
  )
}

function errorSummary(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function readSettingsAtPath(filePath: string): Promise<AntigravityCliUserSettings | null> {
  const stats = await stat(filePath).catch((error: unknown) => {
    if (isMissingFileError(error)) {
      return null
    }
    console.warn('[antigravity] could not stat settings.json:', filePath, errorSummary(error))
    return null
  })
  if (!stats) {
    return null
  }
  if (!stats.isFile() || stats.size > SETTINGS_MAX_BYTES) {
    console.warn('[antigravity] ignoring oversized or non-file settings.json:', filePath)
    return null
  }
  const text = await readFile(filePath, 'utf8').catch((error: unknown) => {
    if (!isMissingFileError(error)) {
      console.warn('[antigravity] could not read settings.json:', filePath, errorSummary(error))
    }
    return null
  })
  if (text === null) {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error) {
    console.warn('[antigravity] ignoring malformed settings.json:', filePath, errorSummary(error))
    return null
  }
  if (!isPlainRecord(parsed)) {
    console.warn('[antigravity] ignoring non-object settings.json:', filePath)
    return null
  }
  const settings: AntigravityCliUserSettings = {}
  if (typeof parsed.allowNonWorkspaceAccess === 'boolean') {
    settings.allowNonWorkspaceAccess = parsed.allowNonWorkspaceAccess
  }
  if (typeof parsed.model === 'string' && parsed.model.trim().length > 0) {
    settings.model = parsed.model.trim()
  }
  if (isPlainRecord(parsed.permissions)) {
    settings.permissions = parsed.permissions
  }
  if (isPlainRecord(parsed.security)) {
    settings.security = parsed.security
  }
  if (typeof parsed.toolPermission === 'string' && parsed.toolPermission.trim().length > 0) {
    settings.toolPermission = parsed.toolPermission.trim()
  }
  if (Array.isArray(parsed.trustedWorkspaces)) {
    settings.trustedWorkspaces = parsed.trustedWorkspaces.filter(
      (entry): entry is string => typeof entry === 'string'
    )
  }
  return settings
}

export function antigravityHostCliSettingsPath(homePath: string): string {
  return join(homePath, '.gemini', 'antigravity-cli', 'settings.json')
}

export async function readAntigravitySettingsFile(
  filePath: string
): Promise<AntigravityCliUserSettings | null> {
  return readSettingsAtPath(filePath)
}

export async function readAntigravityCliSettings(
  homePath: string
): Promise<AntigravityCliUserSettings | null> {
  return readSettingsAtPath(antigravityHostCliSettingsPath(homePath))
}

export async function readAntigravityAccountSettings(
  accountHome: AgentSessionAccountHome,
  env: Readonly<Record<string, string | undefined>>
): Promise<AntigravityCliUserSettings | null> {
  if (isAntigravityHostAccountHome(accountHome) && isLegacyAgentSessionAccountHome(accountHome)) {
    return readSettingsAtPath(join(accountHome.path, 'antigravity-cli', 'settings.json'))
  }
  return readAntigravityCliSettings(antigravityUserHome(env))
}

/** Stamps only model-relevant host settings so trust or isolated-home projection writes do not expire catalogs. */
export async function antigravityModelConfigStamp(
  accountHome: AgentSessionAccountHome,
  env: Readonly<Record<string, string | undefined>>
): Promise<{ model: string | null }> {
  const settings = await readAntigravityAccountSettings(accountHome, env)
  return { model: settings?.model ?? null }
}

/** Extracts `agy acp`-compatible flags from saved Arguments while stripping TUI-only and Orca-owned flags. */
export function antigravityAcpLaunchArgs(tokens: readonly string[]): string[] {
  const forwarded: string[] = []
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index]!
    if (token === '--') {
      break
    }
    if (!token.startsWith('-') || token === '-') {
      continue
    }
    const separator = token.indexOf('=')
    const rawFlag = separator === -1 ? token : token.slice(0, separator)
    const flag = rawFlag.replace(/^--?/, '')
    if (!flag || STRIPPED_BOOLEAN_FLAGS.has(flag)) {
      continue
    }
    if (STRIPPED_VALUE_FLAGS.has(flag)) {
      if (separator === -1 && index + 1 < tokens.length) {
        index += 1
      }
      continue
    }
    if (ACP_BOOLEAN_FLAGS.has(flag)) {
      forwarded.push(token)
      continue
    }
    if (flag === 'add-dir' || flag === 'add_dir' || ACP_VALUE_FLAGS.has(flag)) {
      const canonical = `--${flag.replaceAll('_', '-')}`
      const value =
        separator === -1
          ? tokens[index + 1] && !tokens[index + 1]!.startsWith('-')
            ? tokens[++index]
            : ''
          : token.slice(separator + 1)
      if (!value || !value.trim()) {
        throw new StructuredAgentArgumentsError('Antigravity', canonical, 'missingValue')
      }
      if (flag === 'add-dir' || flag === 'add_dir') {
        forwarded.push('--add-dir', value)
      } else if (separator === -1) {
        forwarded.push(token, value)
      } else {
        forwarded.push(token)
      }
      continue
    }
    forwarded.push(token)
    if (separator === -1 && tokens[index + 1] && !tokens[index + 1]!.startsWith('-')) {
      forwarded.push(tokens[++index]!)
    }
  }
  return forwarded
}

/** Maps a host `settings.json` model display name or slug to the catalog's listed model id and effort. */
export function resolveAntigravityConfiguredModel(
  configuredModel: string | undefined,
  availableModels: readonly Pick<ModelInfo, 'modelId' | 'name'>[],
  listedModels: readonly AgentSessionModelOption[]
): { model: string; effort?: string } | null {
  const raw = configuredModel?.trim()
  if (!raw) {
    return null
  }
  const rawLower = raw.toLowerCase()
  const direct = listedModels.find(
    (row) => row.id === raw || row.label === raw || row.label.toLowerCase() === rawLower
  )
  if (direct) {
    return { model: direct.id }
  }

  const variant = availableModels.find(
    (entry) => entry.modelId === raw || entry.name === raw || entry.name.toLowerCase() === rawLower
  )
  if (variant) {
    const exactListed = listedModels.find((row) => row.id === variant.modelId)
    if (exactListed) {
      return { model: exactListed.id }
    }
    const leveled = ANTIGRAVITY_LEVEL_SUFFIX.exec(variant.modelId)
    if (leveled) {
      const [, family, level] = leveled
      const familyRow = listedModels.find((row) => row.id === family)
      if (familyRow) {
        return familyRow.efforts.some((effort) => effort.value === level)
          ? { model: familyRow.id, effort: level }
          : { model: familyRow.id }
      }
    }
  }

  return foldAntigravityListedModel(raw, listedModels)
}
