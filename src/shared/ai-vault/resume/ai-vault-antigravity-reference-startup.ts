import { antigravityTranscriptReferencePrompt } from '../../agent-session/lifecycle/provider-handles/antigravity-session-origin'
import { resolveAgentStartupPlanInputs } from '../../agent-launch/startup/agent-startup-plan-inputs'
import { buildAgentStartupPlan } from '../../agent-launch/startup/tui-agent-startup'
import {
  quoteStartupArg,
  resolveStartupShell,
  type AgentStartupShell
} from '../../agent-launch/startup/tui-agent-startup-shell'
import { parseExecutionHostId } from '../../execution-host/execution-host'
import { isWindowsAbsolutePathLike } from '../../file-access/cross-platform-path'
import { getHostShellForProjectRuntime } from '../../shell/launch/local-windows-terminal-runtime'
import { quotePowerShellLiteral } from '../../shell/launch/powershell-native-argument'
import { buildAiVaultResumeShellCommand } from './ai-vault-resume-command'
import { normalizeAiVaultResumeFilePath } from './ai-vault-resume-path'
import type { AiVaultResumeLaunchSettings, AiVaultResumeStartup } from './ai-vault-resume-startup'

/** References are fresh launches, so preserve normal model arguments and environment. */
export function buildAntigravityReferenceStartup(args: {
  session: { sessionId: string; filePath?: string; executionHostId?: string | null }
  cwd: string | null
  platform: NodeJS.Platform
  shell?: AgentStartupShell
  isRemote?: boolean
  commandOverride?: string | null
  settings?: AiVaultResumeLaunchSettings | null
}): AiVaultResumeStartup | null {
  const referencePath = normalizeAiVaultResumeFilePath(args.session.filePath?.trim(), args.platform)
  if (!referencePath) {
    return null
  }
  const executionHost = parseExecutionHostId(args.session.executionHostId)
  const isRemote = args.isRemote ?? executionHost?.kind === 'ssh'
  const planInputs = resolveAgentStartupPlanInputs({
    agent: 'antigravity',
    platform: args.platform,
    shell: args.shell,
    isRemote,
    suppressStartupUpdatePrompt: true,
    settings: {
      ...args.settings,
      ...(args.platform === 'win32' && args.settings?.terminalWindowsShell
        ? {
            terminalWindowsShell: getHostShellForProjectRuntime(
              undefined,
              args.settings.terminalWindowsShell
            )
          }
        : {}),
      agentCmdOverrides: {
        ...args.settings?.agentCmdOverrides,
        ...(args.commandOverride?.trim() ? { antigravity: args.commandOverride } : {})
      }
    }
  })
  const plan = buildAgentStartupPlan({
    ...planInputs,
    prompt: '',
    allowEmptyPromptLaunch: true
  })
  if (!plan) {
    return null
  }
  const resolvedShell = resolveStartupShell(args.platform, planInputs.shell)
  const resumeCommand = buildAntigravityReferenceInvocation({
    baseCommand: plan.launchCommand,
    referencePath,
    platform: args.platform,
    shell: resolvedShell
  })
  return {
    command: buildAiVaultResumeShellCommand({
      resumeCommand,
      cwd: args.cwd,
      platform: args.platform,
      shell: resolvedShell
    }),
    ...(plan.env ? { env: plan.env } : {}),
    launchConfig: plan.launchConfig
  }
}

export function buildAntigravityReferenceInvocation(args: {
  baseCommand: string
  referencePath: string
  platform: NodeJS.Platform
  shell?: AgentStartupShell
}): string {
  const logDir = quoteAntigravityReferenceArg(
    referenceTranscriptDirectory(args.referencePath, args.platform),
    args.platform,
    args.shell,
    args.baseCommand
  )
  const prompt = quoteAntigravityReferenceArg(
    antigravityTranscriptReferencePrompt(args.referencePath),
    args.platform,
    args.shell,
    args.baseCommand
  )
  return `${args.baseCommand} --add-dir ${logDir} --prompt-interactive ${prompt}`
}

function referenceTranscriptDirectory(referencePath: string, platform: NodeJS.Platform): string {
  const windows = platform === 'win32' || isWindowsAbsolutePathLike(referencePath)
  const trimmed = windows ? referencePath.replace(/[\\/]+$/, '') : referencePath.replace(/\/+$/, '')
  const separator = windows
    ? Math.max(trimmed.lastIndexOf('\\'), trimmed.lastIndexOf('/'))
    : trimmed.lastIndexOf('/')
  if (separator < 0) {
    return '.'
  }
  if (separator === 0) {
    return trimmed[0] ?? '/'
  }
  if (windows && separator === 2 && /^[A-Za-z]:/.test(trimmed)) {
    return trimmed.slice(0, 3)
  }
  return trimmed.slice(0, separator)
}

function quoteAntigravityReferenceArg(
  value: string,
  platform: NodeJS.Platform,
  shell: AgentStartupShell | undefined,
  baseCommand: string
): string {
  if (shell === 'cmd' || (!shell && platform === 'win32')) {
    return quoteCmdReferenceArg(value)
  }
  if (shell === 'powershell') {
    return quotePowerShellReferenceArg(value, baseCommand)
  }
  return quoteStartupArg(value, shell ?? 'posix')
}

/** Windows PowerShell 5.1 and Legacy mode drop unescaped embedded quotes, while pwsh 7.3+ escapes them automatically. */
function quotePowerShellReferenceArg(value: string, baseCommand: string): string {
  const needsLegacyEscape = value.includes('"') || (/\s/.test(value) && value.endsWith('\\'))
  if (!needsLegacyEscape) {
    return quotePowerShellLiteral(value)
  }
  const escapedQuotes = value.replace(/(\\*)"/g, '$1$1\\"')
  const legacyValue = /\s/.test(value) ? escapedQuotes.replace(/(\\+)$/, '$1$1') : escapedQuotes
  const batchCommand = /^['"]?[^\s'"]+\.(?:bat|cmd)(?=['"\s]|$)/i.test(baseCommand.trim())
  const modernModes = batchCommand ? "'Standard'" : "'Standard','Windows'"
  return `$(if ((Get-Variable PSNativeCommandArgumentPassing -ValueOnly -ErrorAction Ignore) -in ${modernModes}) { ${quotePowerShellLiteral(value)} } else { ${quotePowerShellLiteral(legacyValue)} })`
}

/** Encode for both cmd.exe quote/operator rules and Win32 CommandLineToArgvW (Go readNextArg). */
function quoteCmdReferenceArg(value: string): string {
  if (value === '') {
    return '""'
  }
  const evenEmbeddedQuotes = (value.split('"').length - 1) % 2 === 0
  let quoted = '"'
  let backslashes = 0
  let cmdInQuote = true
  for (const char of value) {
    if (char === '\\') {
      backslashes += 1
      continue
    }
    if (char === '"') {
      if (evenEmbeddedQuotes) {
        quoted += `${'\\'.repeat(backslashes * 2 + 1)}"`
        cmdInQuote = !cmdInQuote
      } else {
        quoted += `${'\\'.repeat(backslashes * 2)}""`
      }
      backslashes = 0
      continue
    }
    if (char === '%') {
      quoted += cmdInQuote ? `${'\\'.repeat(backslashes * 2)}"^%"` : `${'\\'.repeat(backslashes)}^%`
      backslashes = 0
      continue
    }
    quoted += '\\'.repeat(backslashes)
    backslashes = 0
    quoted += !cmdInQuote && /[&|<>^()]/.test(char) ? `^${char}` : char
  }
  return `${quoted}${'\\'.repeat(backslashes * 2)}"`
}
