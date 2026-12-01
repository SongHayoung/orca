import { existsSync, realpathSync } from 'node:fs'
import { realpath } from 'node:fs/promises'
import { resolve } from 'node:path'

/** Strips Windows `\\?\UNC\` and `\\?\` verbatim prefixes while preserving `\\server\share` UNC roots. */
export function stripWindowsVerbatimPathPrefix(value: string): string {
  return value.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\/, '')
}

/** Match agent trust lookups that compare realpaths, including macOS /tmp symlinks. */
export function canonicalizeAgentTrustPath(p: string): string {
  try {
    if (existsSync(p)) {
      return realpathSync.native(p)
    }
  } catch {}
  return p
}

/** Async counterpart of `canonicalizeAgentTrustPath` for main-process launch resolution. */
export async function canonicalizeAgentTrustPathAsync(
  target: string,
  platform: NodeJS.Platform = process.platform
): Promise<string> {
  const resolved = resolve(target)
  const nativeReal = await realpath(resolved).catch(() => resolved)
  return platform === 'win32' ? stripWindowsVerbatimPathPrefix(nativeReal) : nativeReal
}
