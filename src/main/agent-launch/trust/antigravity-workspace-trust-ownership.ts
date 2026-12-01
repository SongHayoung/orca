import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createAgentTrustOwnershipLedger } from './agent-trust-ownership-ledger'
import { getOrcaUserDataPath } from '../../codex/configuration/homes/codex-home-paths'

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Orca's record of the Antigravity entries it created; also the key serializing their edits. */
export function getAntigravityTrustLedgerPath(): string {
  return join(getOrcaUserDataPath(), 'antigravity-workspace-trust-created.json')
}

// Why resolve, not realpath: removal runs after the worktree directory is gone.
const antigravityTrustOwnership = createAgentTrustOwnershipLedger(
  getAntigravityTrustLedgerPath,
  (projectPath) => resolve(projectPath)
)

/** Records the `trustedWorkspaces` entry Orca appended for `workspacePath`. */
export function recordOrcaCreatedAntigravityTrust(
  settingsPath: string,
  workspacePath: string,
  entry: string
): void {
  try {
    antigravityTrustOwnership.record(settingsPath, workspacePath, entry)
  } catch (error) {
    // Why: the grant already landed; an unrecorded entry only loses cleanup, never safety.
    console.warn('[antigravity-trust] Failed to record the created workspace trust entry:', error)
  }
}

/** Reads the `trustedWorkspaces` values Orca recorded specifically for `settingsPath`. */
export async function readOrcaCreatedAntigravityTrustEntries(
  settingsPath: string
): Promise<ReadonlySet<string>> {
  const raw = await readFile(getAntigravityTrustLedgerPath(), 'utf8').catch(() => null)
  if (!raw) {
    return new Set()
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!isPlainRecord(parsed) || !isPlainRecord(parsed.created)) {
      return new Set()
    }
    const entries = parsed.created[settingsPath]
    if (!Array.isArray(entries)) {
      return new Set()
    }
    const written = new Set<string>()
    for (const entry of entries) {
      if (isPlainRecord(entry) && typeof entry.written === 'string') {
        written.add(entry.written)
      }
    }
    return written
  } catch {
    return new Set()
  }
}
