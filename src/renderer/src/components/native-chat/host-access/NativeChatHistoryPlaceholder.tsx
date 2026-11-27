import type { ComponentProps, ReactNode } from 'react'
import type { structuredAgentSessionReadFailureNotice } from '@/components/native-chat/messages/notices/structured-agent-session-read-failure-notice'
import { NativeChatWorkerChipColumn } from '../tools/tasks/dock/NativeChatWorkerChipColumn'
import { NativeChatEmptyPane } from './NativeChatEmptyPane'
import { NativeChatEmptyState } from './NativeChatEmptyState'
import { NativeChatLoadingCue } from './NativeChatLoadingCue'

/** What the transcript shows before there is a conversation to list (history loading, unreadable,
 *  or empty), with the worker chip at its end as the message list would carry it. */
export function NativeChatHistoryPlaceholder({
  kind,
  readFailure,
  cue,
  pane,
  chip
}: {
  kind: 'loading' | 'error' | 'empty'
  readFailure: ReturnType<typeof structuredAgentSessionReadFailureNotice> | null
  /** Whether the loading cue shows (not while history is still unread). */
  cue: boolean
  pane: ComponentProps<typeof NativeChatEmptyPane>
  chip: ReactNode
}) {
  return (
    <NativeChatWorkerChipColumn chip={chip}>
      {kind === 'loading' || (kind === 'error' && !readFailure) ? (
        cue && <NativeChatLoadingCue />
      ) : kind === 'error' ? (
        <NativeChatEmptyState
          kind="error"
          retrying={!readFailure?.final}
          {...(readFailure?.named ? { headline: readFailure.text } : {})}
        />
      ) : (
        <NativeChatEmptyPane {...pane} />
      )}
    </NativeChatWorkerChipColumn>
  )
}
