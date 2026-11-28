import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { getConnectionIdForFile } from '@/lib/workspace/ownership/connection-context'
import { getDiskBaselineSignature } from '../../../../../../shared/file-write/disk-baseline-signature'
import { ORCA_EDITOR_EXTERNAL_FILE_CHANGE_EVENT } from '../../autosave/editor-autosave'
import {
  editorModelSiblingTabs,
  isEditorModelDirty
} from '../../save/queue/editor-save-disk-precondition'
import { setModelExternalMutation } from '../../save/queue/editor-save-rebaseline'
import { markFileChangedOnDisk } from '../editor-changed-on-disk-mark'
import { editorConflictReportCount } from '../editor-conflict-report-count'
import { getRecentSelfWrite } from '../editor-self-write-registry'
import {
  modelBaseline,
  readDisk,
  reloadEditorFileThroughWatcherPath,
  stillSameTab,
  type EditorReloadDeps,
  type EditorReloadOutcome
} from './editor-reload-tab-state'

// A dirty model is never reloaded: a differing disk raises the conflict banner instead.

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

export async function reconcileDirtyModel(
  decider: OpenFile,
  shownTab: OpenFile,
  deps: EditorReloadDeps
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
      disk = await readDisk(state, decider, !deps.background)
      if (deps.isSuperseded?.()) {
        return { kind: 'skipped' }
      }
    } catch (error) {
      if (deps.isSuperseded?.()) {
        return { kind: 'skipped' }
      }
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

export function reconcileDirtyModelWithDisk(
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
