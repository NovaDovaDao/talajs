import {
  type CreateStaffProfile,
  type SetPayRate,
  type StaffMember,
  type UpdateStaffProfile,
  uuidv7,
} from '@talajs/contracts'
import { conflict, forbidden, HttpError, notFound } from '../errors.js'
import { today } from '../lib/business-day.js'
import { recordChange } from '../lib/change-log.js'
import { sha256Hex } from '../lib/secrets.js'
import { hasRole } from '../middleware/index.js'
import type { TenantContext, TenantTx, TerminalIdentity } from '../types.js'
import { canAccessStore } from './access.js'
import { audit } from './audit.js'

/** Salted with the staff profile id. A PIN only identifies; see docs/sync-protocol.md. */
export const pinDigest = (staffProfileId: string, pin: string) =>
  sha256Hex(`${staffProfileId}:${pin}`)

export const PIN_MAX_FAILURES = 5
export const PIN_LOCK_MS = 15 * 60_000

const select = {
  id: true,
  displayName: true,
  storeIds: true,
  membershipId: true,
  pinDigest: true,
  archivedAt: true,
  createdAt: true,
  updatedAt: true,
} as const

type Row = {
  id: string
  displayName: string
  storeIds: string[]
  membershipId: string | null
  pinDigest: string | null
  archivedAt: Date | null
  createdAt: Date
  updatedAt: Date
}

/** Owners always; managers when the business allows it. */
export async function canSeePay(ctx: TenantContext) {
  if (ctx.role === 'OWNER') return true
  if (ctx.role !== 'MANAGER') return false
  const tenant = await ctx.db.tenant.findFirst({ select: { managersSeePay: true } })
  return tenant?.managersSeePay ?? false
}

const sharesStore = (a: string[], b: string[]) =>
  a.length === 0 || b.length === 0 || a.some((s) => b.includes(s))

/** A manager limited to some stores sees and manages staff of those stores only. */
function inScope(ctx: TenantContext, row: { storeIds: string[] }) {
  return sharesStore(ctx.storeIds, row.storeIds)
}

export function assertManager(ctx: TenantContext) {
  if (!hasRole(ctx.role, 'MANAGER')) throw forbidden('Requires role MANAGER or higher')
}

async function currentRates(ctx: TenantContext, ids: string[]) {
  const rates = await ctx.db.staffPayRate.findMany({
    where: { staffProfileId: { in: ids } },
    orderBy: { effectiveFrom: 'desc' },
  })
  const now = new Date().toISOString().slice(0, 10)
  const out = new Map<string, { rateMinor: number; currency: string; effectiveFrom: string }>()
  for (const r of rates) {
    const from = r.effectiveFrom.toISOString().slice(0, 10)
    if (from > now || out.has(r.staffProfileId)) continue
    out.set(r.staffProfileId, { rateMinor: r.rateMinor, currency: r.currency, effectiveFrom: from })
  }
  return out
}

async function present(ctx: TenantContext, rows: Row[]) {
  const pay = await canSeePay(ctx)
  const rates = pay
    ? await currentRates(
        ctx,
        rows.map((r) => r.id),
      )
    : null
  return rows.map(({ pinDigest: digest, ...r }) => ({
    ...r,
    hasPin: digest !== null,
    ...(rates ? { payRate: rates.get(r.id) ?? null } : {}),
  }))
}

export async function listStaff(
  ctx: TenantContext,
  query: { includeArchived?: boolean; storeId?: string | undefined },
) {
  assertManager(ctx)
  const rows = await ctx.db.staffProfile.findMany({
    where: {
      ...(query.includeArchived ? {} : { archivedAt: null }),
      ...(query.storeId ? { storeIds: { has: query.storeId } } : {}),
    },
    orderBy: { displayName: 'asc' },
    select,
  })
  return {
    data: await present(
      ctx,
      rows.filter((r) => inScope(ctx, r)),
    ),
  }
}

async function load(ctx: TenantContext, id: string) {
  const row = await ctx.db.staffProfile.findUnique({ where: { id }, select })
  if (!row || !inScope(ctx, row)) throw notFound('Staff profile')
  return row
}

export async function getStaff(ctx: TenantContext, id: string) {
  const row = await load(ctx, id)
  const own = row.membershipId !== null && row.membershipId === ctx.membershipId
  if (!own) assertManager(ctx)
  return (await present(ctx, [row]))[0]
}

/** The caller's own staff profile, when they're linked to one. */
export async function myStaffProfile(ctx: TenantContext) {
  if (!ctx.membershipId) return null
  return ctx.db.staffProfile.findFirst({
    where: { membershipId: ctx.membershipId, archivedAt: null },
    select,
  })
}

async function checkStores(ctx: TenantContext, storeIds: string[]) {
  for (const storeId of storeIds) {
    if (!canAccessStore(ctx, storeId)) throw forbidden('You can only assign your own stores')
  }
  const found = await ctx.db.store.count({ where: { id: { in: storeIds } } })
  if (found !== new Set(storeIds).size) {
    throw new HttpError(422, 'invalid_reference', 'A store does not exist in this business')
  }
}

async function checkMembership(ctx: TenantContext, membershipId: string | null, self?: string) {
  if (!membershipId) return
  const member = await ctx.db.membership.findUnique({
    where: { id: membershipId },
    select: { revokedAt: true, staffProfile: { select: { id: true } } },
  })
  if (!member || member.revokedAt) throw notFound('Membership')
  if (member.staffProfile && member.staffProfile.id !== self) {
    throw conflict('That member is already linked to another staff profile')
  }
}

const announce = (
  tx: TenantTx,
  ctx: TenantContext,
  id: string,
  op: 'upsert' | 'archive' | 'restore' = 'upsert',
) => recordChange(tx, ctx.tenantId, 'staff', id, op)

export async function createStaff(ctx: TenantContext, input: CreateStaffProfile) {
  assertManager(ctx)
  await checkStores(ctx, input.storeIds)
  await checkMembership(ctx, input.membershipId)
  const id = input.id ?? uuidv7()
  await ctx.db.$transaction(async (tx) => {
    await tx.staffProfile.create({
      data: {
        id,
        tenantId: ctx.tenantId,
        displayName: input.displayName,
        storeIds: [...new Set(input.storeIds)],
        membershipId: input.membershipId,
      },
    })
    await announce(tx, ctx, id)
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'staff.created',
      subjectType: 'staff',
      subjectId: id,
      details: {
        displayName: input.displayName,
        storeIds: input.storeIds,
        membershipId: input.membershipId,
      },
    })
  })
  return getStaff(ctx, id)
}

export async function updateStaff(ctx: TenantContext, id: string, input: UpdateStaffProfile) {
  assertManager(ctx)
  await load(ctx, id)
  if (input.storeIds) await checkStores(ctx, input.storeIds)
  if (input.membershipId !== undefined) await checkMembership(ctx, input.membershipId, id)
  await ctx.db.$transaction(async (tx) => {
    await tx.staffProfile.update({
      where: { id },
      data: {
        ...(input.displayName ? { displayName: input.displayName } : {}),
        ...(input.storeIds ? { storeIds: [...new Set(input.storeIds)] } : {}),
        ...(input.membershipId !== undefined ? { membershipId: input.membershipId } : {}),
      },
    })
    await announce(tx, ctx, id)
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'staff.updated',
      subjectType: 'staff',
      subjectId: id,
      details: { ...input },
    })
  })
  return getStaff(ctx, id)
}

export async function setStaffArchived(ctx: TenantContext, id: string, archived: boolean) {
  assertManager(ctx)
  await load(ctx, id)
  await ctx.db.$transaction(async (tx) => {
    await tx.staffProfile.update({
      where: { id },
      data: { archivedAt: archived ? new Date() : null },
    })
    await announce(tx, ctx, id, archived ? 'archive' : 'restore')
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: archived ? 'staff.archived' : 'staff.updated',
      subjectType: 'staff',
      subjectId: id,
      details: { archived },
    })
  })
  return getStaff(ctx, id)
}

/** A new pay rate, applying from a business day on; earlier shifts keep their rate. */
export async function setPayRate(ctx: TenantContext, id: string, input: SetPayRate) {
  if (!(await canSeePay(ctx))) throw forbidden('Only owners can set pay rates here')
  const row = await load(ctx, id)
  const tenant = await ctx.db.tenant.findFirst({ select: { defaultCurrency: true } })
  const store = await ctx.db.store.findFirst({
    where: { id: { in: row.storeIds } },
    select: { timezone: true, dayCutoffMinutes: true },
  })
  const from =
    input.effectiveFrom ?? today(store?.timezone ?? 'UTC', store?.dayCutoffMinutes ?? 240)
  await ctx.db.$transaction(async (tx) => {
    await tx.staffPayRate.upsert({
      where: {
        tenantId_staffProfileId_effectiveFrom: {
          tenantId: ctx.tenantId,
          staffProfileId: id,
          effectiveFrom: new Date(`${from}T00:00:00Z`),
        },
      },
      create: {
        id: uuidv7(),
        tenantId: ctx.tenantId,
        staffProfileId: id,
        rateMinor: input.rateMinor,
        currency: input.currency ?? tenant?.defaultCurrency ?? 'USD',
        effectiveFrom: new Date(`${from}T00:00:00Z`),
        createdBy: ctx.actor,
      },
      update: { rateMinor: input.rateMinor, createdBy: ctx.actor },
    })
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'staff.pay_rate_set',
      subjectType: 'staff',
      subjectId: id,
      details: { rateMinor: input.rateMinor, effectiveFrom: from },
    })
  })
  return getStaff(ctx, id)
}

/** Rates per person, newest first, for working out gross pay by business day. */
export async function payRateHistory(ctx: TenantContext, ids: string[]) {
  const rows = await ctx.db.staffPayRate.findMany({
    where: { staffProfileId: { in: ids } },
    orderBy: { effectiveFrom: 'desc' },
  })
  const out = new Map<string, { from: string; rateMinor: number; currency: string }[]>()
  for (const r of rows) {
    const list = out.get(r.staffProfileId) ?? []
    list.push({
      from: r.effectiveFrom.toISOString().slice(0, 10),
      rateMinor: r.rateMinor,
      currency: r.currency,
    })
    out.set(r.staffProfileId, list)
  }
  return out
}

// ── PINs ─────────────────────────────────────────────────────────────────────

/** Your own (when linked), or anyone in your stores as a manager. */
async function pinTarget(ctx: TenantContext, id: string) {
  const row = await ctx.db.staffProfile.findUnique({ where: { id }, select })
  if (!row || row.archivedAt) throw notFound('Staff profile')
  const own = row.membershipId !== null && row.membershipId === ctx.membershipId
  if (!own) {
    assertManager(ctx)
    if (!inScope(ctx, row)) throw notFound('Staff profile')
  }
  return { row, own }
}

export async function setStaffPin(ctx: TenantContext, id: string, pin: string) {
  const { row, own } = await pinTarget(ctx, id)
  const tenant = await ctx.db.tenant.findFirst({ select: { pinLength: true } })
  if (pin.length !== (tenant?.pinLength ?? 4)) {
    throw new HttpError(400, 'validation_error', `A PIN has ${tenant?.pinLength ?? 4} digits here`)
  }
  await ctx.db.$transaction(async (tx) => {
    // Unique within the business, so the PIN alone identifies the person at any register.
    const others = await tx.staffProfile.findMany({
      where: { archivedAt: null, pinDigest: { not: null }, id: { not: row.id } },
      select: { id: true, pinDigest: true },
    })
    for (const other of others) {
      if ((await pinDigest(other.id, pin)) === other.pinDigest)
        throw conflict('Choose a different PIN')
    }
    await tx.staffProfile.update({
      where: { id: row.id },
      data: { pinDigest: await pinDigest(row.id, pin), pinSetAt: new Date() },
    })
    await announce(tx, ctx, row.id)
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'pin.set',
      subjectType: 'staff',
      subjectId: row.id,
      details: { self: own },
    })
  })
}

export async function clearStaffPin(ctx: TenantContext, id: string) {
  const { row, own } = await pinTarget(ctx, id)
  await ctx.db.$transaction(async (tx) => {
    await tx.staffProfile.update({
      where: { id: row.id },
      data: { pinDigest: null, pinSetAt: null },
    })
    await announce(tx, ctx, row.id)
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'pin.cleared',
      subjectType: 'staff',
      subjectId: row.id,
      details: { self: own },
    })
  })
}

/** Who a PIN belongs to among the people who can work `storeId`, or null. */
export async function staffForPin(ctx: TenantContext, storeId: string, pin: string) {
  const candidates = await ctx.db.staffProfile.findMany({
    where: { archivedAt: null, pinDigest: { not: null }, storeIds: { has: storeId } },
    select: {
      id: true,
      displayName: true,
      pinDigest: true,
      membership: { select: { role: true, revokedAt: true } },
    },
  })
  for (const s of candidates) {
    if ((await pinDigest(s.id, pin)) === s.pinDigest) {
      return {
        id: s.id,
        displayName: s.displayName,
        role: s.membership && !s.membership.revokedAt ? s.membership.role : null,
      }
    }
  }
  return null
}

const locked = (until: Date) =>
  new HttpError(423, 'pin_locked', 'Too many wrong PINs; try again later', {
    lockedUntil: until.toISOString(),
  })

/**
 * Online PIN check at a paired register. After PIN_MAX_FAILURES wrong PINs in a row the
 * register's PIN entry locks for PIN_LOCK_MS; a right PIN resets the count.
 */
export async function verifyTerminalPin(
  ctx: TenantContext,
  terminal: TerminalIdentity,
  pin: string,
): Promise<StaffMember> {
  const now = new Date()
  const state = await ctx.db.terminal.findUnique({
    where: { id: terminal.id },
    select: { pinLockedUntil: true },
  })
  if (state?.pinLockedUntil && state.pinLockedUntil > now) throw locked(state.pinLockedUntil)
  const found = await staffForPin(ctx, terminal.storeId, pin)
  if (found) {
    await ctx.db.terminal.update({
      where: { id: terminal.id },
      data: { pinFailures: 0, pinLockedUntil: null },
    })
    return { ...found, active: true }
  }
  const after = await ctx.db.terminal.update({
    where: { id: terminal.id },
    data: { pinFailures: { increment: 1 } },
    select: { pinFailures: true },
  })
  if (after.pinFailures >= PIN_MAX_FAILURES) {
    const until = new Date(now.getTime() + PIN_LOCK_MS)
    await ctx.db.$transaction(async (tx) => {
      await tx.terminal.update({
        where: { id: terminal.id },
        data: { pinFailures: 0, pinLockedUntil: until },
      })
      await audit(tx, ctx.tenantId, {
        actor: ctx.actor,
        action: 'pin.locked',
        subjectType: 'terminal',
        subjectId: terminal.id,
        details: { failures: after.pinFailures, lockedUntil: until.toISOString() },
      })
    })
    throw locked(until)
  }
  throw new HttpError(403, 'invalid_pin', 'Wrong PIN', {
    attemptsLeft: PIN_MAX_FAILURES - after.pinFailures,
  })
}

/**
 * PIN check on the admin's web register, which has no terminal: the lockout is per signed-in
 * session (the caller), counted in the rate-limit table.
 */
export async function verifyWebPin(
  ctx: TenantContext,
  storeId: string,
  pin: string,
  db: import('@talajs/db').TalaDb,
) {
  const key = `pin-web:${ctx.tenantId}:${ctx.actor}`
  const now = Date.now()
  const rows = await db.client.$queryRaw<{ count: number; window_start: bigint }[]>`
    SELECT count, window_start FROM tala_auth.rate_limit WHERE key = ${key}`
  const row = rows[0]
  const lockedUntil = row ? Number(row.window_start) + PIN_LOCK_MS : 0
  if (row && row.count >= PIN_MAX_FAILURES && lockedUntil > now) throw locked(new Date(lockedUntil))
  const found = await staffForPin(ctx, storeId, pin)
  if (found) {
    await db.client.$executeRaw`DELETE FROM tala_auth.rate_limit WHERE key = ${key}`
    return found
  }
  const updated = await db.client.$queryRaw<{ count: number }[]>`
    INSERT INTO tala_auth.rate_limit (key, count, window_start) VALUES (${key}, 1, ${now})
    ON CONFLICT (key) DO UPDATE SET
      count = CASE WHEN tala_auth.rate_limit.window_start <= ${now - PIN_LOCK_MS} THEN 1 ELSE tala_auth.rate_limit.count + 1 END,
      window_start = CASE WHEN tala_auth.rate_limit.window_start <= ${now - PIN_LOCK_MS} THEN ${now} ELSE tala_auth.rate_limit.window_start END
    RETURNING count`
  const failures = updated[0]?.count ?? 1
  if (failures >= PIN_MAX_FAILURES) {
    await ctx.db.$transaction(async (tx) => {
      await audit(tx, ctx.tenantId, {
        actor: ctx.actor,
        action: 'pin.locked',
        subjectType: 'staff',
        subjectId: ctx.membershipId ?? ctx.tenantId,
        details: { failures, web: true },
      })
    })
    throw locked(new Date(now + PIN_LOCK_MS))
  }
  throw new HttpError(403, 'invalid_pin', 'Wrong PIN', {
    attemptsLeft: PIN_MAX_FAILURES - failures,
  })
}

/** The sync feed's `staff` entity, as one register's store sees it. */
export async function loadStaffEntity(ctx: TenantContext, id: string): Promise<StaffMember | null> {
  const s = await ctx.db.staffProfile.findUnique({
    where: { id },
    select: {
      id: true,
      displayName: true,
      storeIds: true,
      pinDigest: true,
      archivedAt: true,
      membership: { select: { role: true, revokedAt: true } },
    },
  })
  if (!s) return null
  const storeId = ctx.terminal?.storeId
  const active = !s.archivedAt && (storeId === undefined || s.storeIds.includes(storeId))
  return {
    id: s.id,
    displayName: s.displayName,
    role: s.membership && !s.membership.revokedAt ? s.membership.role : null,
    active,
    pinDigest: active ? s.pinDigest : null,
  }
}

/**
 * The staff profile behind a synced mutation (`actorStaffId`, or a member's linked profile for
 * the deprecated `actorMembershipId`), if it may work this register's store.
 */
export async function staffActor(
  ctx: TenantContext,
  terminal: TerminalIdentity,
  ids: { actorStaffId?: string | undefined; actorMembershipId?: string | undefined },
) {
  const where = ids.actorStaffId
    ? { id: ids.actorStaffId }
    : ids.actorMembershipId
      ? { membershipId: ids.actorMembershipId }
      : null
  if (!where) return null
  const s = await ctx.db.staffProfile.findFirst({
    where: { ...where, archivedAt: null },
    select: { id: true, storeIds: true },
  })
  if (!s?.storeIds.includes(terminal.storeId)) return null
  return { staffProfileId: s.id, actor: `staff:${s.id}@terminal:${terminal.id}` }
}
