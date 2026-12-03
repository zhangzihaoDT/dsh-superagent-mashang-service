/** Reliable outbound message delivery backed by persistent receipts and retried reply effects. */
import type { FeishuReplyPayload, OutboundMessage, Outbox as OutboxPort, ReplyStatus } from '../core/index.ts'
import type { Commands } from '../infra/commands.ts'
import { canDowngradeFeishuReply, prepareFeishuReply } from '../sources/feishu-reply.ts'
import type { SourceRegistry } from '../sources/registry.ts'
import { FAILURES_BEFORE_ERROR, Later, type Effects } from './effects.ts'
import type { Store } from './store.ts'

export interface OutboxHost {
  readonly store: Pick<Store, 'atomic' | 'receipts'>
  readonly effects: Pick<Effects, 'enqueue' | 'cancel' | 'handle' | 'idle'>
  readonly sources: Pick<SourceRegistry, 'instance' | 'channelAllowed' | 'send'>
  readonly commands: Commands
  paused(): boolean
  resultFooter?(ticketId: string): string
  delivered?(message: OutboundMessage): void
}

/**
 * Persists outbound channel messages as receipts and delivers them sequentially through `Effects` and `SourceRegistry`.
 * Implements the core `Outbox` port for `Engine` and source contexts, ensuring per-conversation ordering for each ticket until an earlier message fails repeatedly.
 * Messages wait while processing is paused or their source is unavailable, and settle as dropped when the target conversation is ignored or gone.
 */
export class Outbox implements OutboxPort {
  constructor(private readonly host: OutboxHost) {
    host.effects.handle('reply', (_payload, id) => this.deliver(id), { limit: () => host.paused() ? 0 : 1, retry: [5000, 300_000] })
  }
  /** Record a message receipt and enqueue its delivery effect atomically; duplicate message IDs are ignored. */
  send(message: OutboundMessage): void {
    const { store, effects } = this.host
    store.atomic(() => {
      if (store.receipts.get(message.id)) return
      if (message.channel.source === 'feishu') {
        const footer = message.result && message.ticketId ? this.host.resultFooter?.(message.ticketId) : undefined
        if (footer) message = { ...message, text: `${message.text}\n\n${footer}` }
        const feishuReply = prepareFeishuReply(message)
        if (feishuReply) message = { ...message, feishuReply }
      }
      if (store.receipts.add(message)) effects.enqueue('reply', message.id, {})
    })
  }
  status(id: string): ReplyStatus | undefined { return this.host.store.receipts.get(id)?.status }
  withdraw(id: string): void {
    const { store, effects } = this.host
    store.atomic(() => { if (store.receipts.withdraw(id)) effects.cancel('reply', id) })
  }
  sent(): Promise<void> { return this.host.effects.idle('reply') }
  private async deliver(id: string): Promise<void> {
    const { store, sources, commands } = this.host
    let receipt = store.receipts.get(id)
    if (receipt?.status !== 'pending') return
    if (!sources.instance(receipt.channel.source)?.enabled) throw new Later('The Source is off or not installed')
    // Hold later messages for the same ticket and conversation behind an earlier pending message until it exceeds the failure threshold.
    if (store.receipts.behind(id, FAILURES_BEFORE_ERROR)) throw new Later('An earlier message of this ticket to this conversation waits')
    if (!sources.channelAllowed(receipt.channel)) { store.receipts.settle(receipt, 'channelIgnored'); return }
    // A permanently unreachable target (such as a recalled message or deleted Issue) settles as `channelGone` so its receipt prevents retries.
    for (;;) {
      let result: Awaited<ReturnType<SourceRegistry['send']>>
      try { result = await sources.send(receipt, commands) }
      catch (error) {
        const previous = receipt.feishuReply
        if (!previous || !canDowngradeFeishuReply(previous, error)) throw error
        const next: FeishuReplyPayload | undefined = prepareFeishuReply(receipt, previous.msg_type)
        if (!next) throw error
        if (!store.receipts.setFeishuReply(id, next)) return
        receipt = { ...receipt, feishuReply: next }
        continue
      }
      if (result === 'waiting') throw new Later('The Source is not installed')
      const delivered = receipt
      store.atomic(() => {
        store.receipts.settle(delivered, result === 'gone' ? 'channelGone' : 'sent')
        if (result === 'sent') this.host.delivered?.(delivered)
      })
      return
    }
  }
}
