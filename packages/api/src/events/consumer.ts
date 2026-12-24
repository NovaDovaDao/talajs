import { EventMessage, type ShopLocalePack, type TalaEvent } from '@talajs/contracts'
import type { TalaDb } from '@talajs/db'
import { checkoutContext } from '../domain/checkout.js'
import { allocate, storedDiscountSelect } from '../domain/discounts.js'
import {
  type FiscalServices,
  invalidateIfRefunded,
  orderDocument,
  receiptAttachments,
  transmitOrder,
} from '../domain/fiscal.js'
import { type OnlineEmailData, type OnlineEmailKind, renderOnlineEmail } from '../email/online.js'
import { type ReceiptData, type RenderedEmail, renderReceipt } from '../email/receipt.js'
import type { Mailer } from '../email/types.js'
import type { FiscalAdapter } from '../fiscal.js'
import { type Configurable, resolveConfig } from '../types.js'
import type { EventQueue } from './publish.js'

/** Structurally compatible with Cloudflare's `Message` and `MessageBatch`. */
export interface QueueMessage {
  readonly body: unknown
  readonly attempts: number
  ack(): void
  retry(options?: { delaySeconds?: number }): void
}
export interface QueueBatch {
  readonly messages: readonly QueueMessage[]
}

export interface TalaHooks<E> {
  /**
   * Called once per event after it has committed. At least once: after a failure (yours or a
   * receipt's) the event is retried, so key side effects on `event.id`.
   */
  onEvent?(event: TalaEvent, env: E): Promise<void> | void
}

export interface ReceiptOptions<E> {
  /** `null` turns receipts off, e.g. when the API key isn't set in this environment. */
  mailer: Configurable<Mailer | null, E>
  /** Replace the built-in receipt layout. */
  render?(data: ReceiptData): RenderedEmail
}

export interface OnlineOrderEmailOptions<E> {
  /** `null` turns these emails off. The receipts mailer can be reused. */
  mailer: Configurable<Mailer | null, E>
  /**
   * Language packs (`@talajs/contracts/i18n`), the same modules the widget loads: each email goes
   * in the order's `locale`, or the closest pack, else English.
   */
  locales?: readonly ShopLocalePack[]
  /** Replace the built-in layout. `data.locale` is the order's language. */
  render?(data: OnlineEmailData): RenderedEmail
}

export interface TalaConsumerOptions<E> {
  db: (env: E) => TalaDb
  hooks?: TalaHooks<E>
  /** Email a receipt when an order with a customer email completes. */
  receipts?: ReceiptOptions<E>
  /**
   * Email online orders' customers: pay to confirm, a reminder after a failed payment, paid,
   * ready, canceled (docs/design/online-ordering.md).
   */
  orders?: OnlineOrderEmailOptions<E>
  /**
   * The app's fiscal adapter and encryption key (as in createTalaApp): a completed sale's tax
   * document is sent before its receipt, and a fully refunded sale's is invalidated.
   */
  fiscal?: Configurable<FiscalAdapter, E>
  encryptionKey?: Configurable<string, E>
}

/** Seconds to wait before retry n (1-based): 10s, 20s, 40s, … capped at 15 minutes. */
const backoff = (attempts: number) => Math.min(10 * 2 ** Math.max(attempts - 1, 0), 900)

/**
 * The queue consumer for Tala's domain events. Export it as your Worker's `queue` handler:
 *
 *     export default { fetch: app.fetch, queue: createTalaConsumer({ db, hooks, receipts }) }
 *
 * Each event is processed until it succeeds once: receipts are sent, `hooks.onEvent` runs, and
 * the outbox row is marked processed. Events already processed, or whose transaction rolled
 * back, are acknowledged and skipped.
 */
export function createTalaConsumer<E>(options: TalaConsumerOptions<E>) {
  return async (batch: QueueBatch, env: E): Promise<void> => {
    const db = options.db(env)
    try {
      await db.run(async () => {
        for (const message of batch.messages) {
          const parsed = EventMessage.safeParse(message.body)
          if (!parsed.success) {
            console.error('tala: dropping malformed event message', message.body)
            message.ack()
            continue
          }
          const { eventId } = parsed.data
          const row = await db.client.domainEvent.findUnique({ where: { id: eventId } })
          if (!row || row.processedAt) {
            message.ack()
            continue
          }
          try {
            const event: TalaEvent = {
              id: row.id,
              tenantId: row.tenantId,
              type: row.type as TalaEvent['type'],
              orderId: row.orderId,
              payload: (row.payload ?? {}) as Record<string, unknown>,
              createdAt: row.createdAt.toISOString(),
            }
            const services = {
              fiscal: options.fiscal ? resolveConfig(options.fiscal, env) : null,
              encryptionKey: options.encryptionKey
                ? resolveConfig(options.encryptionKey, env)
                : null,
            }
            if (services.fiscal && event.orderId) {
              const tdb = db.forTenant(event.tenantId)
              if (event.type === 'order.completed') {
                // Hacienda-style authorities stamp it in seconds; the receipt then carries it.
                await transmitOrder(tdb, services, event.orderId)
              } else if (event.type === 'refund.succeeded') {
                const ctx = checkoutContext(
                  db,
                  event.tenantId,
                  { payments: [], events: [], ...services },
                  'system',
                )
                const refundId =
                  typeof event.payload.refundId === 'string' ? event.payload.refundId : null
                await invalidateIfRefunded(ctx, event.orderId, refundId).catch((error) =>
                  console.error(
                    `tala: invalidating order ${event.orderId}'s document failed`,
                    error,
                  ),
                )
              }
            }
            const kind = event.orderId ? ONLINE_EMAILS[event.type] : undefined
            if (options.orders && kind && event.orderId) {
              await sendOnlineEmail(
                db,
                env,
                options.orders,
                event.tenantId,
                event.orderId,
                kind,
                event,
              )
            }
            if (options.receipts && event.type === 'order.completed' && event.orderId) {
              await sendReceipt(db, env, options.receipts, event.tenantId, event.orderId, services)
            }
            await options.hooks?.onEvent?.(event, env)
            await db.client.domainEvent.update({
              where: { id: eventId },
              data: { processedAt: new Date(), attempts: { increment: 1 }, lastError: null },
            })
            message.ack()
          } catch (error) {
            console.error(`tala: event ${eventId} (${row.type}) failed`, error)
            await db.client.domainEvent.update({
              where: { id: eventId },
              data: { attempts: { increment: 1 }, lastError: String(error).slice(0, 1000) },
            })
            message.retry({ delaySeconds: backoff(message.attempts) })
          }
        }
      })
    } finally {
      await db.dispose()
    }
  }
}

/**
 * Send the order's receipt unless it has been sent. The idempotency key covers a crash between
 * sending and recording `receipt_sent_at`.
 */
async function sendReceipt<E>(
  db: TalaDb,
  env: E,
  receipts: ReceiptOptions<E>,
  tenantId: string,
  orderId: string,
  services: FiscalServices,
) {
  const fiscal = services.fiscal
  const order = await db.client.order.findUnique({
    where: { id: orderId },
    select: {
      tenantId: true,
      id: true,
      number: true,
      currency: true,
      pricesIncludeTax: true,
      subtotalMinor: true,
      taxMinor: true,
      totalMinor: true,
      tipMinor: true,
      completedAt: true,
      receiptSentAt: true,
      contactEmail: true,
      customer: { select: { email: true } },
      tenant: { select: { name: true } },
      store: { select: { name: true, timezone: true } },
      discounts: {
        where: { removedAt: null },
        select: { ...storedDiscountSelect, label: true },
      },
      lines: {
        where: { voidedAt: null },
        orderBy: { id: 'asc' },
        select: {
          id: true,
          itemName: true,
          variantName: true,
          quantity: true,
          lineTotalMinor: true,
          voidedAt: true,
          modifiers: { select: { name: true }, orderBy: { id: 'asc' } },
        },
      },
      payments: {
        where: { status: 'SUCCESS' },
        orderBy: { id: 'asc' },
        select: {
          method: true,
          provider: true,
          amountMinor: true,
          tipMinor: true,
          paymentType: { select: { name: true } },
        },
      },
    },
  })
  if (!order || order.tenantId !== tenantId || order.receiptSentAt) return
  const to = order.customer?.email ?? order.contactEmail
  const mailer = resolveConfig(receipts.mailer, env)
  if (!to || !mailer) return

  const {
    tenant,
    store,
    customer,
    receiptSentAt,
    contactEmail: _c,
    tenantId: _,
    discounts,
    ...rest
  } = order
  const allocated = allocate(rest.lines, discounts)
  const document = fiscal ? await orderDocument({ fiscal }, db.forTenant(tenantId), orderId) : null
  const email = (receipts.render ?? renderReceipt)({
    fiscal: document
      ? { label: document.label, lines: document.receipt, qrUrl: document.qrUrl }
      : null,
    tenantName: tenant.name,
    storeName: store.name,
    timezone: store.timezone,
    order: {
      ...rest,
      lines: rest.lines.map(({ id, voidedAt: _v, ...l }) => {
        const discountMinor = allocated.byLine.get(id) ?? 0
        const labels = discounts
          .filter((d) => d.lineId === id || d.lineId === null)
          .filter((d) => (allocated.amounts.get(d.id) ?? 0) > 0)
          .map((d) => d.label)
        return discountMinor > 0
          ? { ...l, discountMinor, discountLabel: [...new Set(labels)].join(', ') }
          : l
      }),
      payments: rest.payments.map(({ provider, paymentType, ...p }) => ({
        ...p,
        label: receiptLabel(p.method, provider, paymentType?.name ?? null),
      })),
    },
  })
  // The tax document's own files (e.g. its PDF and signed JSON), when the adapter gives them.
  const attachments = document
    ? await receiptAttachments(db.forTenant(tenantId), services, document.id).catch((error) => {
        console.error(`tala: attachments for order ${orderId}'s tax document failed`, error)
        return []
      })
    : []
  await mailer.send({
    to,
    ...email,
    ...(attachments.length ? { attachments } : {}),
    idempotencyKey: `tala-receipt/${order.id}`,
  })
  await db.client.order.updateMany({
    where: { id: orderId, receiptSentAt: null },
    data: { receiptSentAt: new Date() },
  })
}

const titled = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase()

/** "Cash", the payment type's name, or the provider's id ("Wompi"); the consumer has no adapters. */
function receiptLabel(method: string, provider: string | null, typeName: string | null) {
  if (method === 'CASH') return 'Cash'
  if (typeName) return typeName
  if (provider && provider !== 'external') return titled(provider.split('-')[0] ?? provider)
  return titled(method)
}

export interface RedeliverOptions {
  db: TalaDb
  queue: EventQueue
  /** Only events at least this old, so in-flight ones aren't doubled (default 300). */
  olderThanSeconds?: number
  /** Give up on events that have failed this many times (default 10). */
  maxAttempts?: number
  limit?: number
}

/**
 * Re-queue outbox events that were never processed: the queue send failed, or every retry
 * failed. Run it from a Cron Trigger. Returns how many were queued.
 */
export async function redeliverEvents(options: RedeliverOptions): Promise<number> {
  const cutoff = new Date(Date.now() - (options.olderThanSeconds ?? 300) * 1000)
  const rows = await options.db.client.domainEvent.findMany({
    where: {
      processedAt: null,
      createdAt: { lt: cutoff },
      attempts: { lt: options.maxAttempts ?? 10 },
    },
    orderBy: { createdAt: 'asc' },
    take: options.limit ?? 100,
    select: { id: true },
  })
  if (rows.length > 0) await options.queue.sendBatch(rows.map((r) => ({ body: { eventId: r.id } })))
  return rows.length
}

const ONLINE_EMAILS: Partial<Record<TalaEvent['type'], OnlineEmailKind>> = {
  'order.placed': 'placed',
  'payment.failed': 'reminder',
  'order.paid': 'paid',
  'order.ready': 'ready',
  'order.canceled': 'canceled',
}

/** One email per order and kind; the reminder only while it's still unpaid, and only once. */
async function sendOnlineEmail<E>(
  db: TalaDb,
  env: E,
  options: OnlineOrderEmailOptions<E>,
  tenantId: string,
  orderId: string,
  kind: OnlineEmailKind,
  event: TalaEvent,
) {
  const order = await db.client.order.findUnique({
    where: { id: orderId },
    select: {
      tenantId: true,
      number: true,
      currency: true,
      totalMinor: true,
      fulfillment: true,
      contactEmail: true,
      contactName: true,
      locale: true,
      pickupAt: true,
      paymentDueAt: true,
      statusUrl: true,
      remindedAt: true,
      tenant: { select: { name: true } },
      store: { select: { name: true, timezone: true } },
      lines: {
        where: { voidedAt: null },
        orderBy: { id: 'asc' },
        select: { itemName: true, variantName: true, quantity: true },
      },
      payments: { where: { status: 'PENDING' }, select: { id: true } },
    },
  })
  if (!order || order.tenantId !== tenantId || !order.fulfillment) return
  if (!order.contactEmail || !order.statusUrl || !order.paymentDueAt) return
  if (kind === 'reminder') {
    // Not when it's paid or canceled, past due, already reminded, or a new checkout is under way.
    if (order.fulfillment !== 'AWAITING_PAYMENT' || order.remindedAt) return
    if (order.paymentDueAt <= new Date() || order.payments.length > 0) return
  }
  const mailer = resolveConfig(options.mailer, env)
  if (!mailer) return
  const data: OnlineEmailData = {
    kind,
    locale: order.locale,
    tenantName: order.tenant.name,
    storeName: order.store.name,
    timezone: order.store.timezone,
    order: {
      number: order.number,
      currency: order.currency,
      totalMinor: order.totalMinor,
      contactName: order.contactName,
      pickupAt: order.pickupAt,
      paymentDueAt: order.paymentDueAt,
      statusUrl: order.statusUrl,
      lines: order.lines.map((l) => ({
        name:
          l.variantName && l.variantName !== l.itemName
            ? `${l.itemName} (${l.variantName})`
            : l.itemName,
        quantity: l.quantity,
      })),
    },
    reason: typeof event.payload.reason === 'string' ? event.payload.reason : null,
    refunded: event.payload.refunded === true,
  }
  const email = options.render
    ? options.render(data)
    : renderOnlineEmail(data, { locales: options.locales })
  await mailer.send({
    to: order.contactEmail,
    ...email,
    idempotencyKey: `tala-online/${orderId}/${kind}`,
  })
  if (kind === 'reminder') {
    await db.client.order.updateMany({
      where: { id: orderId, remindedAt: null },
      data: { remindedAt: new Date() },
    })
  }
}
