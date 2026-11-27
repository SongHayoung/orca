import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { getConnectionIdForFile } from '@/lib/workspace/ownership/connection-context'
import { editorTabFileAccess, isClientLocalReadOnlyTab } from '@/lib/files/access/local-file-access'
import {
  acquireEditorFileOperation,
  isSameEditorFileOperationIdentity
} from '@/lib/editor/file-operations/editor-file-operation-owner'
import { findFirstIndexedWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { readRuntimeFileContent } from '@/runtime/files/reads/runtime-file-read-client'
import { normalizeRuntimePathForComparison } from '../../../../../../shared/file-access/cross-platform-path'
import { getDiskBaselineSignature } from '../../../../../../shared/file-write/disk-baseline-signature'
import {
  notifyEditorExternalFileChange,
  ORCA_EDITOR_EXTERNAL_FILE_CHANGE_EVENT
} from '../../autosave/editor-autosave'
import type { FileContent } from '../../loading/editor-panel-content-types'
import {
  editorModelSiblingTabs,
  isEditorModelDirty
} from '../../save/queue/editor-save-disk-precondition'
import { setModelExternalMutation } from '../../save/queue/editor-save-rebaseline'
import { markFileChangedOnDisk } from '../editor-changed-on-disk-mark'
import { editorConflictReportCount } from '../editor-conflict-report-count'
import { getRecentSelfWrite } from '../editor-self-write-registry'
import { isPathSpecificMissingFileError } from '../editor-deleted-file-reload'

/** What the user sees as the result; the caller turns it into a toast, a status message or nothing. */
export type EditorReloadOutcome =
  | { kind: 'reloaded' }
  /** The file is gone; the reload turns the tab into its deleted state. */
  | { kind: 'deleted' }
  | { kind: 'unchanged' }
  | { kind: 'conflict-shown' }
  | { kind: 'conflict-elsewhere'; sourceTab: OpenFile }
  | { kind: 'cannot-check-dirty' }
  | { kind: 'read-failed'; error: unknown }
  | { kind: 'skipped' }

export type EditorReloadDeps = {
  /** The panel's explicit reload, used for a tab that is showing a load error (its own Retry). */
  retryFailedLoad?: (file: OpenFile) => void
  /** The silent paused-root check: only compare-and-reload text with a baseline; never re-read anything else. */
  background?: boolean
}

export function isEditorReloadEligible(file: OpenFile): boolean {
  return (
    (file.mode === 'edit' || file.mode === 'markdown-preview') &&
    !file.isUntitled &&
    file.externalMutation !== 'deleted' &&
    file.externalMutation !== 'renamed' &&
    !file.pendingOwnerMigration
  )
}

function liveTab(state: AppState, fileId: string): OpenFile | undefined {
  return state.openFiles.find((file) => file.id === fileId)
}

/** A preview renders its source tab's draft, so the source decides dirtiness, baseline and banner. */
function decisionTab(state: AppState, file: OpenFile): OpenFile {
  const sourceId = file.mode === 'markdown-preview' ? file.markdownPreviewSourceFileId : undefined
  const source = sourceId ? liveTab(state, sourceId) : undefined
  return source && source.filePath === file.filePath ? source : file
}

function modelBaseline(state: AppState, file: OpenFile): string | undefined {
  return editorModelSiblingTabs(state, file).find((tab) => tab.lastKnownDiskSignature !== undefined)
    ?.lastKnownDiskSignature
}

function isAbsolutePathTab(file: OpenFile): boolean {
  return file.filePath === file.relativePath
}

/** The host a tab's file lives on: its captured operation owner first, then an explicit SSH target. */
function hostIdentityOf(file: OpenFile): string {
  return (
    file.operationProvenance?.generation.route.executionHostId ??
    (file.externalSshTargetId?.trim() ? `ssh:${file.externalSshTargetId.trim()}` : 'unknown')
  )
}

/** Reload every same-owner view of this path exactly as a watcher event would. */
export function reloadEditorFileThroughWatcherPath(file: OpenFile): void {
  const state = useAppStore.getState()
  const worktreePath =
    findFirstIndexedWorktree(selectWorktreesByRepo(state), file.worktreeId)?.path ?? ''
  const owner = file.runtimeEnvironmentId?.trim() || null
  const host = hostIdentityOf(file)
  const pathKey = normalizeRuntimePathForComparison(file.filePath)
  notifyEditorExternalFileChange({
    worktreeId: file.worktreeId,
    worktreePath,
    relativePath: file.relativePath,
    runtimeEnvironmentId: owner,
    indexedOpenFiles: {
      matches: (openFiles) =>
        openFiles.filter(
          (tab) =>
            tab.worktreeId === file.worktreeId &&
            (tab.runtimeEnvironmentId?.trim() || null) === owner &&
            // A local and an SSH tab can name the same absolute path; never reach across hosts.
            hostIdentityOf(tab) === host &&
            // Same tab kinds a watcher event for this path reaches.
            (tab.mode === 'edit' ||
              tab.mode === 'markdown-preview' ||
              (tab.mode === 'diff' &&
                (tab.diffSource === 'unstaged' || tab.diffSource === 'staged'))) &&
            normalizeRuntimePathForComparison(tab.filePath) === pathKey
        )
    }
  })
}

async function readDisk(
  state: AppState,
  file: OpenFile,
  wakeWslDistro: boolean
): Promise<{ content: string; isBinary: boolean }> {
  const clientLocal = isClientLocalReadOnlyTab(file) && file.runtimeEnvironmentId === undefined
  // Route exactly like the content loader: the file's captured owner, not the workspace's current host.
  const acquisition = clientLocal ? null : acquireEditorFileOperation(useAppStore.getState, file)
  const result = await readRuntimeFileContent({
    target: acquisition ? acquisition.context.target : { kind: 'local' },
    filePath: file.filePath,
    relativePath: file.relativePath,
    worktreeId: file.worktreeId,
    connectionId: acquisition?.context.connectionId,
    expectedExternalSshTargetId: file.externalSshTargetId,
    access: editorTabFileAccess(state, file),
    terminalArtifactGrantId: file.terminalArtifactGrantId,
    // Only an explicit reload is a user act that may start a stopped WSL distro.
    wakeWslDistro
  })
  // An owner that changed during the read makes these bytes another host's.
  acquisition?.assertCurrent()
  return result
}

/** True when the tab still names the same file on the same host as when the read started. */
function stillSameTab(before: OpenFile): OpenFile | null {
  const live = liveTab(useAppStore.getState(), before.id)
  // A tab that became deleted, renamed or re-owned during the read keeps that state.
  return live && isSameEditorFileOperationIdentity(before, live) && isEditorReloadEligible(live)
    ? live
    : null
}

/**
 * Read the disk and reconcile one editor tab with it. Never discards unsaved edits: a differing
 * disk under a dirty model raises the existing conflict banner instead.
 */
export async function reloadEditorFileFromDisk(
  fileId: string,
  shown: FileContent | undefined,
  deps: EditorReloadDeps = {}
): Promise<EditorReloadOutcome> {
  const state = useAppStore.getState()
  const file = liveTab(state, fileId)
  if (!file || !isEditorReloadEligible(file)) {
    return { kind: 'skipped' }
  }
  const decider = decisionTab(state, file)
  if (isEditorModelDirty(state, decider)) {
    return reconcileDirtyModel(decider, file, !deps.background)
  }
  const comparable =
    shown &&
    !shown.loadError &&
    !shown.isStale &&
    !shown.isBinary &&
    !shown.csvPreview &&
    modelBaseline(state, decider) !== undefined
  if (deps.background && !comparable) {
    return { kind: 'skipped' }
  }
  if (shown?.loadError && deps.retryFailedLoad) {
    deps.retryFailedLoad(file)
    return { kind: 'reloaded' }
  }
  // Content the decision read can't compare: reload it the way a watcher event would.
  if (!comparable) {
    reloadEditorFileThroughWatcherPath(file)
    return { kind: 'reloaded' }
  }
  let disk: { content: string; isBinary: boolean }
  try {
    disk = await readDisk(state, decider, !deps.background)
  } catch (error) {
    // A closed or re-owned tab (or a preview's source) turns any read error into old news.
    if (!stillSameTab(file) || !stillSameTab(decider)) {
      return { kind: 'skipped' }
    }
    // The loader owns deleted tombstones and grant renewal for files outside the workspace.
    if (isPathSpecificMissingFileError(error, file.filePath)) {
      reloadEditorFileThroughWatcherPath(file)
      return { kind: 'deleted' }
    }
    if (isAbsolutePathTab(file)) {
      reloadEditorFileThroughWatcherPath(file)
      return { kind: 'reloaded' }
    }
    return { kind: 'read-failed', error }
  }
  const live = stillSameTab(file)
  if (!live) {
    return { kind: 'skipped' }
  }
  const current = useAppStore.getState()
  const liveDecider = decisionTab(current, live)
  if (isEditorModelDirty(current, liveDecider)) {
    // The user typed while the read was in flight; that draft now decides.
    return reconcileDirtyModelWithDisk(liveDecider, live, disk, false)
  }
  if (
    !disk.isBinary &&
    getDiskBaselineSignature(disk.content) === modelBaseline(current, liveDecider)
  ) {
    return { kind: 'unchanged' }
  }
  reloadEditorFileThroughWatcherPath(live)
  return { kind: 'reloaded' }
}

// Every external-change notification bumps this; a conflict may only be cleared by a read that no
// notification overtook. Banner marks and refused saves set the conflict directly, so they count too.
let externalChangeEvents = 0
if (typeof window !== 'undefined') {
  window.addEventListener(ORCA_EDITOR_EXTERNAL_FILE_CHANGE_EVENT, () => {
    externalChangeEvents += 1
  })
}
function externalChangeGeneration(): number {
  return externalChangeEvents + editorConflictReportCount()
}

function hasModelConflict(state: AppState, file: OpenFile): boolean {
  return editorModelSiblingTabs(state, file).some((tab) => tab.externalMutation === 'changed')
}

async function reconcileDirtyModel(
  decider: OpenFile,
  shownTab: OpenFile,
  wakeWslDistro: boolean
): Promise<EditorReloadOutcome> {
  // A save landing during the read moves the baseline the read must be compared with; read again once.
  for (let attempt = 0; ; attempt++) {
    const state = useAppStore.getState()
    const baselineAtStart = modelBaseline(state, decider)
    if (baselineAtStart === undefined) {
      return { kind: 'cannot-check-dirty' }
    }
    const conflictAtStart = hasModelConflict(state, decider)
    const changeGenerationAtStart = externalChangeGeneration()
    let disk: { content: string; isBinary: boolean }
    try {
      disk = await readDisk(state, decider, wakeWslDistro)
    } catch (error) {
      return stillSameTab(shownTab) && stillSameTab(decider)
        ? { kind: 'read-failed', error }
        : { kind: 'skipped' }
    }
    const live = stillSameTab(shownTab)
    const liveDecider = live ? stillSameTab(decider) : null
    if (!live || !liveDecider) {
      return { kind: 'skipped' }
    }
    const current = useAppStore.getState()
    if (modelBaseline(current, liveDecider) !== baselineAtStart) {
      if (attempt === 0) {
        continue
      }
      // Saves keep landing; this read can't be trusted and the user can simply click again.
      return { kind: 'skipped' }
    }
    if (!isEditorModelDirty(current, liveDecider)) {
      // A save settled during the read: the model is clean now, so compare and reload as for any clean tab.
      if (
        !disk.isBinary &&
        getDiskBaselineSignature(disk.content) === modelBaseline(current, liveDecider)
      ) {
        return { kind: 'unchanged' }
      }
      reloadEditorFileThroughWatcherPath(live)
      return { kind: 'reloaded' }
    }
    return reconcileDirtyModelWithDisk(
      liveDecider,
      live,
      disk,
      conflictAtStart && externalChangeGeneration() === changeGenerationAtStart
    )
  }
}

function reconcileDirtyModelWithDisk(
  decider: OpenFile,
  shownTab: OpenFile,
  disk: { content: string; isBinary: boolean },
  /** Only a conflict raised before the read, with no change reported since, can be cleared by it. */
  conflictPredatesRead: boolean
): EditorReloadOutcome {
  const state = useAppStore.getState()
  const baseline = modelBaseline(state, decider)
  if (disk.isBinary || baseline === undefined) {
    return { kind: 'cannot-check-dirty' }
  }
  // Our own save is landing: the disk holds the user's text, not someone else's.
  if (
    getRecentSelfWrite(decider.filePath, decider.runtimeEnvironmentId)?.content === disk.content
  ) {
    return { kind: 'unchanged' }
  }
  if (getDiskBaselineSignature(disk.content) === baseline) {
    if (!hasModelConflict(state, decider)) {
      return { kind: 'unchanged' }
    }
    if (!conflictPredatesRead) {
      // A write was reported while this read was in flight; these bytes may predate it.
      return decider.id === shownTab.id
        ? { kind: 'conflict-shown' }
        : { kind: 'conflict-elsewhere', sourceTab: decider }
    }
    // The disk is back at the version the edits were typed over, so there is no conflict left.
    for (const tab of editorModelSiblingTabs(state, decider)) {
      setModelExternalMutation(state, tab.id, null)
    }
    return { kind: 'unchanged' }
  }
  markFileChangedOnDisk(state, decider, {
    connectionId: getConnectionIdForFile(decider.worktreeId, decider.filePath) ?? undefined,
    origin: 'live'
  })
  return decider.id === shownTab.id
    ? { kind: 'conflict-shown' }
    : { kind: 'conflict-elsewhere', sourceTab: decider }
}
