// A terminal working another Orca's Task reads only that Task's mail, so mail addressed to its
// handle on this server is refused before any row is written, never stored where nothing reads it.
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RpcContext } from '../../../core'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import { createOrchestrationRpcHarness } from '../rpc-test-harness'
import { createRootDispatch } from '../../../../orchestration/db/root-dispatch-test-fixture'
import { storePeerMailForAgent } from '../federation/peer-mail-agent-store'

const LEGACY = 'term_legacy'
const PLAIN = 'term_plain'
const LEGACY_PANE = 'tab_legacy:33333333-3333-4333-8333-333333333333'
const PLAIN_PANE = 'tab_plain:44444444-4444-4444-8444-444444444444'
const DISPATCH = 'ctx_legacy_home'
const WORKTREE = 'repo::shared'
const REFUSED = { effectsApplied: false }

describe('mail to a terminal working another Orca Task', () => {
  const harness = createOrchestrationRpcHarness()
  let db: OrchestrationDb
  let runtime: OrcaRuntimeService
  let ctx: RpcContext
  let livePanes: Record<string, string>

  afterEach(() => harness.cleanup())

  function setup(): void {
    ;({ db, runtime, ctx } = harness.setup())
    livePanes = {
      term_coord: harness.coordinatorPaneKey,
      [LEGACY]: LEGACY_PANE,
      [PLAIN]: PLAIN_PANE
    }
    vi.mocked(runtime.getTerminalPaneKey).mockImplementation((handle) => livePanes[handle] ?? null)
    vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation(() => {})
  }

  function attachLegacy(ready = true): void {
    db.createRemoteDispatchAttachment({
      runId: 'run-home',
      dispatchId: DISPATCH,
      taskId: 'task_home',
      homePeerFingerprint: 'home_peer',
      protocolVersion: 1,
      runtimeEpoch: runtime.getRuntimeId(),
      mutationReceipt: {
        callerFingerprint: 'home_peer',
        requestId: 'attach_request',
        method: 'orchestration.federationAttachStart',
        payloadHash: 'attach_payload'
      }
    })
    db.prepareRemoteAttachmentAuthority({
      dispatchId: DISPATCH,
      paneKey: LEGACY_PANE,
      processIncarnation: `runtime_test:${LEGACY}:1`,
      worktreeId: WORKTREE,
      terminalHandle: LEGACY,
      setupState: 'not_applicable',
      effects: [],
      hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
      terminalOwnership: 'created'
    })
    if (ready) {
      db.markRemoteAttachmentReady(DISPATCH)
    }
  }

  const mailTo = (handle: string): number =>
    Number(
      (
        db.db.prepare('SELECT COUNT(*) AS n FROM messages WHERE to_handle = ?').get(handle) as {
          n: number
        }
      ).n
    )
  const send = (to: string) =>
    harness.call('orchestration.send', { from: 'term_coord', to, subject: 'hi', body: 'b' }, ctx)

  it('refuses a point send before write, by live pane and by retained handle', async () => {
    setup()
    attachLegacy()
    await expect(send(LEGACY)).rejects.toMatchObject({
      code: 'capability_unsupported',
      message: `${LEGACY} is working a Task for another Orca; mail can't reach it there. Message that Task's coordinator. Nothing was sent.`,
      data: REFUSED
    })
    delete livePanes[LEGACY]
    await expect(send(LEGACY)).rejects.toMatchObject({ code: 'capability_unsupported' })
    expect(mailTo(LEGACY)).toBe(0)
  })

  it('refuses a point send while the attachment is still starting', async () => {
    setup()
    attachLegacy(false)
    await expect(send(LEGACY)).rejects.toMatchObject({ code: 'dispatch_inactive', data: REFUSED })
    expect(mailTo(LEGACY)).toBe(0)
  })

  it('keeps other group deliveries, reports the refused member, and refuses an all-refused group', async () => {
    setup()
    attachLegacy()
    const listed = (handles: string[]) =>
      vi
        .spyOn(runtime, 'listTerminals')
        .mockResolvedValue({
          terminals: handles.map((handle) => ({ handle, worktreeId: WORKTREE }))
        } as never)

    listed([LEGACY, PLAIN])
    const receipt = (await send(`@worktree:${WORKTREE}`)) as {
      recipients: number
      warnings: { recipient: string; message: string }[]
    }
    expect(receipt.recipients).toBe(1)
    expect(receipt.warnings).toContainEqual(
      expect.objectContaining({
        recipient: LEGACY,
        message: expect.stringContaining('working a Task for another Orca')
      })
    )
    expect([mailTo(LEGACY), mailTo(PLAIN)]).toEqual([0, 1])

    listed([LEGACY])
    await expect(send(`@worktree:${WORKTREE}`)).rejects.toMatchObject({
      code: 'capability_unsupported',
      message: expect.stringContaining("Message that Task's coordinator. Nothing was sent."),
      data: REFUSED
    })
    expect(mailTo(LEGACY)).toBe(0)
  })

  it('refuses a reply to such a terminal, including one attached while the reply awaited', async () => {
    setup()
    const reply = (id: string) =>
      harness.call('orchestration.reply', { id, from: 'term_coord', body: 'answer' }, ctx)
    const question = db.insertMessage({ from: LEGACY, to: 'term_coord', subject: 'q', body: '?' })
    // Attach only once routing has resolved the recipient, before the reply is stored.
    let resolved = false
    const owners = db.getActiveDispatchMailboxOwners.bind(db)
    vi.spyOn(db, 'getActiveDispatchMailboxOwners').mockImplementation((handle, paneKey) => {
      resolved ||= handle === LEGACY
      return owners(handle, paneKey)
    })
    const identity = db.getActiveDispatchForIdentity.bind(db)
    vi.spyOn(db, 'getActiveDispatchForIdentity').mockImplementation((handle, paneKey) => {
      if (resolved && !db.getRemoteDispatchAttachment(DISPATCH)) {
        attachLegacy()
      }
      return identity(handle, paneKey)
    })
    await expect(reply(question.id)).rejects.toMatchObject({
      code: 'capability_unsupported',
      message: expect.stringContaining('No reply was sent.'),
      data: REFUSED
    })
    expect(db.getRemoteDispatchAttachment(DISPATCH)?.state).toBe('ready')
    await expect(reply(question.id)).rejects.toMatchObject({ code: 'capability_unsupported' })
    expect(mailTo(LEGACY)).toBe(0)
    expect(db.getMessageById(question.id)?.read).toBeFalsy()
  })

  it('refuses a paired caller that names --on for a worker start', async () => {
    setup()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the refusal reads only `kind`.
    const peer = { kind: 'peer' } as unknown as RpcContext['orchestrationCaller']
    await expect(
      harness.call(
        'orchestration.workerStart',
        { spec: 'work', on: 'other-server', from: 'term_coord' },
        { ...ctx, orchestrationCaller: peer }
      )
    ).rejects.toMatchObject({ code: 'forbidden', data: REFUSED })
  })

  describe('controls', () => {
    it('keeps the --on receiver refusal with nothing stored', async () => {
      setup()
      attachLegacy()
      await expect(
        storePeerMailForAgent(
          runtime,
          {
            conversationId: 'conv_1',
            messageId: 'msg_peer_1',
            senderLabel: 'Other Orca',
            subject: 'hi',
            to: LEGACY,
            body: 'b',
            peerFingerprint: 'peer_fp',
            senderSnapshot: undefined
          },
          () => null
        )
      ).rejects.toMatchObject({ data: REFUSED })
      expect(mailTo(LEGACY)).toBe(0)
    })

    it('keeps a local Dispatch on the same pane ahead of the attachment', async () => {
      setup()
      attachLegacy()
      const task = db.createTask({ spec: 'local work' })
      const dispatch = createRootDispatch(db, task.id, LEGACY, LEGACY_PANE)
      await expect(send(LEGACY)).resolves.toMatchObject({
        message: { to_handle: `dispatch:${dispatch.id}` }
      })
    })

    it('delivers to the retained terminal once its attachment settled', async () => {
      setup()
      attachLegacy()
      db.settleRemoteAttachmentInRelayTransaction(DISPATCH, 'succeeded')
      await expect(send(LEGACY)).resolves.toMatchObject({ message: { to_handle: LEGACY } })
      expect(mailTo(LEGACY)).toBe(1)
    })
  })
})
