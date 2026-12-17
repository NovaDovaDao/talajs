import {
  type ShopCustomer,
  type ShopPastOrders,
  type ShopSession,
  type UpdateShopCustomer,
  uuidv7,
} from '@talajs/contracts'
import type { TalaDb } from '@talajs/db'
import { renderSignInEmail, type SignInEmailData } from '../email/online.js'
import type { RenderedEmail } from '../email/receipt.js'
import type { Mailer } from '../email/types.js'
import { HttpError, notFound } from '../errors.js'
import type { TenantContext } from '../types.js'
import { balanceOf, loadProgram } from './loyalty.js'

/**
 * Shop customers signing in (docs/design/online-ordering-2.md §6): a 6-digit code by email, then
 * a session token the storefront keeps. Accounts are per business. Codes and tokens are stored
 * only as SHA-256 hashes. This is separate from staff sign-in on purpose: a deployment without
 * `@talajs/auth` has it too, and a customer session can never reach the staff API.
 */

const CODE_MINUTES = 10
const MAX_ATTEMPTS = 5
const SESSION_DAYS = 90

export interface ShopAccountOptionsResolved {
  mailer: Mailer
  render?: ((data: SignInEmailData) => RenderedEmail) | undefined
}

async function sha256(value: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

function randomCode() {
  // 6 digits, uniform: reject the top of the range that would bias the modulo.
  const buf = new Uint32Array(1)
  for (;;) {
    crypto.getRandomValues(buf)
    const n = buf[0] ?? 0
    if (n < 4_294_000_000) return String(n % 1_000_000).padStart(6, '0')
  }
}

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '')
}

/** Equal-time comparison of two hex digests. */
function same(a: string, b: string) {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

/** Email a sign-in code. Earlier codes for the email stop working. */
export async function requestSignIn(
  ctx: TenantContext,
  channel: { id: string; siteUrl: string | null },
  rawEmail: string,
  options: ShopAccountOptionsResolved,
) {
  const email = rawEmail.toLowerCase()
  const now = new Date()
  const code = randomCode()
  await ctx.db.$transaction(async (tx) => {
    await tx.customerSignIn.updateMany({
      where: { email, usedAt: null, expiresAt: { gt: now } },
      data: { expiresAt: now },
    })
    await tx.customerSignIn.create({
      data: {
        id: uuidv7(),
        tenantId: ctx.tenantId,
        channelId: channel.id,
        email,
        codeHash: await sha256(code),
        expiresAt: new Date(now.getTime() + CODE_MINUTES * 60_000),
      },
    })
  })
  const [tenant, branding] = await Promise.all([
    ctx.db.tenant.findFirst({ select: { name: true } }),
    ctx.db.channel.findUnique({ where: { id: channel.id }, select: { displayName: true } }),
  ])
  const link = channel.siteUrl
    ? `${channel.siteUrl.replace(/#.*$/, '')}#tala-sign-in=${code}&email=${encodeURIComponent(email)}`
    : null
  const data = { shopName: branding?.displayName ?? tenant?.name ?? 'the shop', code, link }
  const message = (options.render ?? renderSignInEmail)(data)
  await options.mailer.send({ to: email, ...message })
}

const wrongCode = () =>
  new HttpError(422, 'validation_error', "That code isn't right. Check the email and try again.", {
    path: ['code'],
  })

async function shopCustomer(ctx: TenantContext, customerId: string): Promise<ShopCustomer> {
  const [customer, program] = await Promise.all([
    ctx.db.customer.findUnique({
      where: { id: customerId },
      select: { email: true, name: true, phone: true, marketingOptIn: true, archivedAt: true },
    }),
    loadProgram(ctx.db),
  ])
  if (!customer || customer.archivedAt || !customer.email) throw notFound('Customer')
  return {
    email: customer.email,
    name: customer.name,
    phone: customer.phone,
    marketingOptIn: customer.marketingOptIn,
    points: program.active ? await balanceOf(ctx.db, customerId) : null,
  }
}

/** Check a code and start a session. The customer is added if the email is new. */
export async function verifySignIn(
  ctx: TenantContext,
  channelId: string,
  rawEmail: string,
  code: string,
): Promise<ShopSession> {
  const email = rawEmail.toLowerCase()
  const now = new Date()
  const signIn = await ctx.db.customerSignIn.findFirst({
    where: { email, usedAt: null, expiresAt: { gt: now } },
    orderBy: { createdAt: 'desc' },
    select: { id: true, codeHash: true, attempts: true },
  })
  if (!signIn || signIn.attempts >= MAX_ATTEMPTS) {
    throw new HttpError(422, 'validation_error', 'That code has expired. Ask for a new one.', {
      path: ['code'],
    })
  }
  if (!same(signIn.codeHash, await sha256(code))) {
    await ctx.db.customerSignIn.update({
      where: { id: signIn.id },
      data: { attempts: { increment: 1 } },
    })
    throw wrongCode()
  }
  // Used once: a second request with the same code finds nothing.
  const { count } = await ctx.db.customerSignIn.updateMany({
    where: { id: signIn.id, usedAt: null },
    data: { usedAt: now },
  })
  if (count === 0) throw wrongCode()

  let customer = await ctx.db.customer.findFirst({
    where: { email },
    select: { id: true, archivedAt: true },
  })
  if (!customer) {
    const id = uuidv7()
    try {
      await ctx.db.customer.create({ data: { id, tenantId: ctx.tenantId, email } })
      customer = { id, archivedAt: null }
    } catch {
      customer = await ctx.db.customer.findFirst({
        where: { email },
        select: { id: true, archivedAt: true },
      })
    }
  }
  if (!customer || customer.archivedAt) {
    throw new HttpError(
      403,
      'forbidden',
      "This email can't sign in here. Ask the business for help.",
    )
  }

  const token = randomToken()
  const expiresAt = new Date(now.getTime() + SESSION_DAYS * 86_400_000)
  await ctx.db.customerSession.create({
    data: {
      id: uuidv7(),
      tenantId: ctx.tenantId,
      customerId: customer.id,
      channelId,
      tokenHash: await sha256(token),
      expiresAt,
    },
  })
  return {
    token,
    expiresAt: expiresAt.toISOString(),
    customer: await shopCustomer(ctx, customer.id),
  }
}

const signedOut = () =>
  new HttpError(401, 'unauthenticated', 'Your sign-in has ended. Sign in again.')

/** The session a token belongs to, across tenants. */
export async function sessionByToken(db: TalaDb, token: string) {
  const session = await db.client.customerSession.findUnique({
    where: { tokenHash: await sha256(token) },
    select: {
      id: true,
      tenantId: true,
      customerId: true,
      expiresAt: true,
      revokedAt: true,
      lastUsedAt: true,
      customer: { select: { archivedAt: true } },
    },
  })
  const now = new Date()
  if (!session || session.revokedAt || session.expiresAt <= now || session.customer.archivedAt) {
    throw signedOut()
  }
  if (now.getTime() - session.lastUsedAt.getTime() > 3_600_000) {
    await db.client.customerSession.update({
      where: { id: session.id },
      data: { lastUsedAt: now },
    })
  }
  return { id: session.id, tenantId: session.tenantId, customerId: session.customerId }
}

export async function getMe(ctx: TenantContext, customerId: string) {
  return shopCustomer(ctx, customerId)
}

export async function updateMe(ctx: TenantContext, customerId: string, input: UpdateShopCustomer) {
  try {
    await ctx.db.customer.update({ where: { id: customerId }, data: input })
  } catch (error) {
    if ((error as { code?: string }).code === 'P2002') {
      throw new HttpError(
        409,
        'conflict',
        'Another customer already has that phone number. Use a different one.',
        { path: ['phone'] },
      )
    }
    throw error
  }
  return shopCustomer(ctx, customerId)
}

export async function signOut(ctx: TenantContext, sessionId: string) {
  await ctx.db.customerSession.updateMany({
    where: { id: sessionId, revokedAt: null },
    data: { revokedAt: new Date() },
  })
}

/** Their online orders with the business, newest first. */
export async function myOrders(
  ctx: TenantContext,
  customerId: string,
  query: { cursor?: string | undefined; limit: number },
): Promise<ShopPastOrders> {
  const rows = await ctx.db.order.findMany({
    where: {
      customerId,
      fulfillment: { not: null },
      ...(query.cursor ? { id: { lt: query.cursor } } : {}),
    },
    orderBy: { id: 'desc' },
    take: query.limit + 1,
    select: {
      id: true,
      number: true,
      statusToken: true,
      statusUrl: true,
      fulfillment: true,
      currency: true,
      totalMinor: true,
      openedAt: true,
      pickupAt: true,
      store: { select: { id: true, name: true } },
      lines: {
        // Not free items a code added: ordering again brings the code's rules back, not the item.
        where: {
          voidedAt: null,
          variantId: { not: null },
          discounts: { none: { addedLine: true, removedAt: null } },
        },
        orderBy: { id: 'asc' },
        select: {
          itemName: true,
          variantName: true,
          variantId: true,
          quantity: true,
          note: true,
          modifiers: { orderBy: { id: 'asc' }, select: { modifierId: true, name: true } },
        },
      },
    },
  })
  const page = rows.slice(0, query.limit)
  return {
    orders: page.flatMap((o) =>
      o.fulfillment && o.statusToken
        ? [
            {
              number: o.number,
              statusToken: o.statusToken,
              statusUrl: o.statusUrl ?? '',
              fulfillment: o.fulfillment,
              store: o.store,
              currency: o.currency,
              totalMinor: o.totalMinor,
              placedAt: o.openedAt.toISOString(),
              pickupAt: o.pickupAt?.toISOString() ?? null,
              lines: o.lines.flatMap((l) =>
                l.variantId
                  ? [
                      {
                        name:
                          l.variantName && l.variantName !== l.itemName
                            ? `${l.itemName} (${l.variantName})`
                            : l.itemName,
                        variantId: l.variantId,
                        quantity: l.quantity,
                        modifierIds: l.modifiers.flatMap((m) =>
                          m.modifierId ? [m.modifierId] : [],
                        ),
                        modifiers: l.modifiers.map((m) => m.name),
                        note: l.note,
                      },
                    ]
                  : [],
              ),
            },
          ]
        : [],
    ),
    nextCursor: rows.length > query.limit ? (page.at(-1)?.id ?? null) : null,
  }
}
