import {
  type MemberRole,
  type ProposalChange,
  type ProposalListQuery,
  type ProposalStatus,
  uuidv7,
} from '@talajs/contracts'
import type { Prisma } from '@talajs/db'
import { forbidden, HttpError, notFound } from '../errors.js'
import { toJson } from '../lib/json.js'
import { toPage, withCursor } from '../lib/pagination.js'
import { sha256Hex } from '../lib/secrets.js'
import { hasRole } from '../middleware/index.js'
import type { Identity, TenantContext } from '../types.js'
import { audit } from './audit.js'
import * as categories from './categories.js'
import * as items from './items.js'
import * as modifiers from './modifiers.js'
import * as promotions from './promotions.js'
import * as stock from './stock.js'
import { correctTimecard } from './timecards.js'

/** How long a proposal can be applied for. */
export const PROPOSAL_TTL_MS = 15 * 60_000

type Op = ProposalChange['operation']
type ChangeOf<O extends Op> = Extract<ProposalChange, { operation: O }>
type Json = Record<string, unknown>
interface DiffEntry {
  field: string
  before: unknown
  after: unknown
}

interface Target {
  type: string
  id: string | null
  /** The current state, for the diff. */
  before: Json | null
  /** Refuse to apply if this state has changed since the proposal (null: no check). */
  guard: unknown
}

interface Definition<O extends Op> {
  /** The role the matching REST route requires. */
  role: MemberRole
  target(ctx: TenantContext, change: ChangeOf<O>): Promise<Target>
  summary(change: ChangeOf<O>, target: Target): string
  diff(change: ChangeOf<O>, target: Target): DiffEntry[]
  apply(ctx: TenantContext, change: ChangeOf<O>): Promise<unknown>
}

const FIELD_LABELS: Record<string, string> = {
  name: 'name',
  description: 'description',
  priceMinor: 'price',
  priceDeltaMinor: 'price change',
  minSelect: 'minimum choices',
  maxSelect: 'maximum choices',
  modifierGroupIds: 'modifier groups',
  categoryIds: 'categories',
  taxRateId: 'tax rate',
  stockLevelId: 'stock level',
  sortOrder: 'order',
  parentId: 'parent category',
  onHand: 'on hand',
  status: 'status',
  conditions: 'conditions',
  reward: 'reward',
  code: 'code',
  maxRedemptions: 'use limit',
  startsAt: 'start',
  endsAt: 'end',
  storeIds: 'stores',
  priority: 'priority',
  archived: 'archived',
  sku: 'SKU',
  unit: 'unit',
  note: 'note',
}
/** A field as a person would say it, e.g. `priceDeltaMinor` → "price change". */
export const fieldLabel = (field: string) => FIELD_LABELS[field] ?? field
const fieldList = (fields: object) => Object.keys(fields).map(fieldLabel).join(', ')

const json = (v: unknown) => toJson(v) as Json
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

/** Fields that change, comparing the update with the current state. */
function fieldDiff(before: Json | null | undefined, fields: Json): DiffEntry[] {
  return Object.entries(fields)
    .filter(([k, v]) => v !== undefined && !same(before?.[k], v))
    .map(([field, after]) => ({ field, before: before?.[field] ?? null, after }))
}
const created = (fields: Json): DiffEntry[] =>
  Object.entries(fields)
    .filter(([, v]) => v !== undefined)
    .map(([field, after]) => ({ field, before: null, after }))
const archived: DiffEntry[] = [{ field: 'archived', before: false, after: true }]
const name = (o: Json | null | undefined) => (o?.name ? `"${o.name}"` : 'it')

async function itemTarget(ctx: TenantContext, itemId: string): Promise<Target> {
  const item = json(await items.getItem(ctx, itemId))
  return { type: 'item', id: itemId, before: item, guard: item }
}
async function groupTarget(ctx: TenantContext, groupId: string): Promise<Target> {
  const group = json(await modifiers.getModifierGroup(ctx, groupId))
  return { type: 'modifier_group', id: groupId, before: group, guard: group }
}
async function categoryTarget(ctx: TenantContext, categoryId: string): Promise<Target> {
  const category = json(await categories.getCategory(ctx, categoryId))
  return { type: 'category', id: categoryId, before: category, guard: category }
}
async function promotionTarget(ctx: TenantContext, promotionId: string): Promise<Target> {
  // Uses go up with every sale; they aren't part of what a change is checked against.
  const {
    redemptions: _r,
    discountMinor: _d,
    ...promotion
  } = json(await promotions.getPromotion(ctx, promotionId))
  return { type: 'promotion', id: promotionId, before: promotion, guard: promotion }
}
const none = (type: string): Target => ({ type, id: null, before: null, guard: null })
const child = (parent: Json | null, key: string, id: string) =>
  ((parent?.[key] as Json[] | undefined) ?? []).find((c) => c.id === id) ?? null
function requireChild(parent: Json | null, key: string, id: string, what: string) {
  const found = child(parent, key, id)
  if (!found) throw notFound(what)
  return found
}

const DEFINITIONS: { [O in Op]: Definition<O> } = {
  'stock.adjust': {
    role: 'STAFF',
    async target(ctx, c) {
      const level = json(await stock.getStockLevel(ctx, c.stockLevelId))
      // A delta (received, used) applies whatever the count is now; a recount replaces the
      // count, so it must be based on the current one.
      const guard = c.adjustment.reason === 'RECOUNT' ? { onHand: level.onHand } : null
      return { type: 'stock_level', id: c.stockLevelId, before: level, guard }
    },
    summary: (c, t) =>
      c.adjustment.reason === 'RECOUNT'
        ? `Recount ${name(t.before)} to ${c.adjustment.count}`
        : `${c.adjustment.reason === 'RECEIVE' ? 'Receive' : 'Adjust'} ${name(t.before)} by ${c.adjustment.delta > 0 ? '+' : ''}${c.adjustment.delta}`,
    diff(c, t) {
      const onHand = Number(t.before?.onHand ?? 0)
      const after =
        c.adjustment.reason === 'RECOUNT' ? c.adjustment.count : onHand + c.adjustment.delta
      return [
        { field: 'onHand', before: onHand, after },
        ...(c.adjustment.note ? [{ field: 'note', before: null, after: c.adjustment.note }] : []),
      ]
    },
    apply: (ctx, c) => stock.adjustStock(ctx, c.stockLevelId, c.adjustment),
  },
  'item.create': {
    role: 'MANAGER',
    target: async () => none('item'),
    summary: (c) => `Add menu item "${c.item.name}"`,
    diff: (c) => created(json(c.item)),
    apply: (ctx, c) => items.createItem(ctx, c.item),
  },
  'item.update': {
    role: 'MANAGER',
    target: (ctx, c) => itemTarget(ctx, c.itemId),
    summary: (c, t) => `Change menu item ${name(t.before)}: ${fieldList(c.fields)}`,
    diff: (c, t) => fieldDiff(t.before, json(c.fields)),
    apply: (ctx, c) => items.updateItem(ctx, c.itemId, c.fields),
  },
  'item.archive': {
    role: 'MANAGER',
    target: (ctx, c) => itemTarget(ctx, c.itemId),
    summary: (_c, t) => `Archive menu item ${name(t.before)}`,
    diff: () => archived,
    apply: (ctx, c) => items.setItemArchived(ctx, c.itemId, true),
  },
  'variant.create': {
    role: 'MANAGER',
    async target(ctx, c) {
      const t = await itemTarget(ctx, c.itemId)
      return { ...t, guard: null }
    },
    summary: (c, t) => `Add variant "${c.variant.name}" to ${name(t.before)}`,
    diff: (c) => created(json(c.variant)),
    apply: (ctx, c) => items.createVariant(ctx, c.itemId, c.variant),
  },
  'variant.update': {
    role: 'MANAGER',
    async target(ctx, c) {
      const t = await itemTarget(ctx, c.itemId)
      requireChild(t.before, 'variants', c.variantId, 'Variant')
      return t
    },
    summary: (c, t) =>
      `Change variant ${name(child(t.before, 'variants', c.variantId))} of ${name(t.before)}: ${fieldList(c.fields)}`,
    diff: (c, t) => fieldDiff(child(t.before, 'variants', c.variantId), json(c.fields)),
    apply: (ctx, c) => items.updateVariant(ctx, c.itemId, c.variantId, c.fields),
  },
  'variant.archive': {
    role: 'MANAGER',
    async target(ctx, c) {
      const t = await itemTarget(ctx, c.itemId)
      requireChild(t.before, 'variants', c.variantId, 'Variant')
      return t
    },
    summary: (c, t) =>
      `Archive variant ${name(child(t.before, 'variants', c.variantId))} of ${name(t.before)}`,
    diff: () => archived,
    apply: (ctx, c) => items.setVariantArchived(ctx, c.itemId, c.variantId, true),
  },
  'modifier_group.create': {
    role: 'MANAGER',
    target: async () => none('modifier_group'),
    summary: (c) => `Add modifier group "${c.group.name}"`,
    diff: (c) => created(json(c.group)),
    apply: (ctx, c) => modifiers.createModifierGroup(ctx, c.group),
  },
  'modifier_group.update': {
    role: 'MANAGER',
    target: (ctx, c) => groupTarget(ctx, c.groupId),
    summary: (c, t) => `Change modifier group ${name(t.before)}: ${fieldList(c.fields)}`,
    diff: (c, t) => fieldDiff(t.before, json(c.fields)),
    apply: (ctx, c) => modifiers.updateModifierGroup(ctx, c.groupId, c.fields),
  },
  'modifier_group.archive': {
    role: 'MANAGER',
    target: (ctx, c) => groupTarget(ctx, c.groupId),
    summary: (_c, t) => `Archive modifier group ${name(t.before)}`,
    diff: () => archived,
    apply: (ctx, c) => modifiers.setModifierGroupArchived(ctx, c.groupId, true),
  },
  'modifier.create': {
    role: 'MANAGER',
    async target(ctx, c) {
      const t = await groupTarget(ctx, c.groupId)
      return { ...t, guard: null }
    },
    summary: (c, t) => `Add option "${c.modifier.name}" to ${name(t.before)}`,
    diff: (c) => created(json(c.modifier)),
    apply: (ctx, c) => modifiers.createModifier(ctx, c.groupId, c.modifier),
  },
  'modifier.update': {
    role: 'MANAGER',
    async target(ctx, c) {
      const t = await groupTarget(ctx, c.groupId)
      requireChild(t.before, 'modifiers', c.modifierId, 'Modifier')
      return t
    },
    summary: (c, t) =>
      `Change option ${name(child(t.before, 'modifiers', c.modifierId))} in ${name(t.before)}: ${fieldList(c.fields)}`,
    diff: (c, t) => fieldDiff(child(t.before, 'modifiers', c.modifierId), json(c.fields)),
    apply: (ctx, c) => modifiers.updateModifier(ctx, c.groupId, c.modifierId, c.fields),
  },
  'modifier.archive': {
    role: 'MANAGER',
    async target(ctx, c) {
      const t = await groupTarget(ctx, c.groupId)
      requireChild(t.before, 'modifiers', c.modifierId, 'Modifier')
      return t
    },
    summary: (c, t) =>
      `Remove option ${name(child(t.before, 'modifiers', c.modifierId))} from ${name(t.before)}`,
    diff: () => archived,
    apply: (ctx, c) => modifiers.setModifierArchived(ctx, c.groupId, c.modifierId, true),
  },
  'category.create': {
    role: 'MANAGER',
    target: async () => none('category'),
    summary: (c) => `Add category "${c.category.name}"`,
    diff: (c) => created(json(c.category)),
    apply: (ctx, c) => categories.createCategory(ctx, c.category),
  },
  'category.update': {
    role: 'MANAGER',
    target: (ctx, c) => categoryTarget(ctx, c.categoryId),
    summary: (c, t) => `Change category ${name(t.before)}: ${fieldList(c.fields)}`,
    diff: (c, t) => fieldDiff(t.before, json(c.fields)),
    apply: (ctx, c) => categories.updateCategory(ctx, c.categoryId, c.fields),
  },
  'timecard.correct': {
    role: 'MANAGER',
    async target(ctx, c) {
      const fix = c.correction
      if (fix.action === 'add') {
        const staff = await ctx.db.staffProfile.findUnique({
          where: { id: fix.staffProfileId },
          select: { displayName: true },
        })
        if (!staff) throw notFound('Staff profile')
        return {
          type: 'staff',
          id: fix.staffProfileId,
          before: { name: staff.displayName },
          guard: null,
        }
      }
      const event = await ctx.db.clockEvent.findUnique({
        where: { id: fix.eventId },
        include: { staffProfile: { select: { displayName: true } } },
      })
      if (!event) throw notFound('Clock event')
      const replaced = await ctx.db.clockEvent.count({ where: { correctsId: event.id } })
      const before = {
        name: event.staffProfile.displayName,
        kind: event.kind,
        at: event.at.toISOString(),
      }
      // Refuse to apply if the punch was corrected by someone else meanwhile.
      return { type: 'clock_event', id: event.id, before, guard: { ...before, replaced } }
    },
    summary: (c, t) => {
      const fix = c.correction
      const who = name(t.before)
      if (fix.action === 'add')
        return `Add a ${fix.kind.toLowerCase().replace('_', ' ')} for ${who}`
      const kind = String(t.before?.kind ?? 'punch')
        .toLowerCase()
        .replace('_', ' ')
      return fix.action === 'void' ? `Remove ${who}'s ${kind}` : `Move ${who}'s ${kind}`
    },
    diff: (c, t) => {
      const fix = c.correction
      if (fix.action === 'add') return [{ field: fix.kind, before: null, after: fix.at }]
      return [
        {
          field: String(t.before?.kind ?? 'at'),
          before: t.before?.at ?? null,
          after: fix.action === 'void' ? null : fix.at,
        },
      ]
    },
    apply: (ctx, c) => correctTimecard(ctx, c.correction),
  },
  'promotion.create': {
    role: 'MANAGER',
    target: async () => none('promotion'),
    summary: (c) =>
      c.promotion.trigger === 'CODE'
        ? `Add promo code ${c.promotion.code} ("${c.promotion.name}")`
        : `Add promotion "${c.promotion.name}"`,
    diff: (c) => created(json(c.promotion)),
    apply: (ctx, c) => promotions.createPromotion(ctx, c.promotion),
  },
  'promotion.update': {
    role: 'MANAGER',
    target: (ctx, c) => promotionTarget(ctx, c.promotionId),
    summary: (c, t) => {
      const fields = Object.keys(c.fields)
      if (fields.length === 1 && c.fields.status === 'PAUSED')
        return `Pause promotion ${name(t.before)}`
      if (fields.length === 1 && c.fields.status === 'ACTIVE') {
        return `Start promotion ${name(t.before)} again`
      }
      return `Change promotion ${name(t.before)}: ${fieldList(c.fields)}`
    },
    diff: (c, t) => fieldDiff(t.before, json(c.fields)),
    apply: (ctx, c) => promotions.updatePromotion(ctx, c.promotionId, c.fields),
  },
  'promotion.archive': {
    role: 'MANAGER',
    target: (ctx, c) => promotionTarget(ctx, c.promotionId),
    summary: (_c, t) => `Archive promotion ${name(t.before)}`,
    diff: () => archived,
    apply: (ctx, c) => promotions.setPromotionArchived(ctx, c.promotionId, true),
  },
  'category.archive': {
    role: 'MANAGER',
    target: (ctx, c) => categoryTarget(ctx, c.categoryId),
    summary: (_c, t) => `Archive category ${name(t.before)}`,
    diff: () => archived,
    apply: (ctx, c) => categories.setCategoryArchived(ctx, c.categoryId, true),
  },
}

const definition = <O extends Op>(op: O) => DEFINITIONS[op] as unknown as Definition<O>

/** A stable fingerprint of a target's state (object keys sorted). */
async function fingerprint(value: unknown): Promise<string | null> {
  if (value === null) return null
  const stable = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(stable)
      : v && typeof v === 'object'
        ? Object.fromEntries(
            Object.keys(v as Json)
              .sort()
              .map((k) => [k, stable((v as Json)[k])]),
          )
        : v
  return sha256Hex(JSON.stringify(stable(toJson(value))))
}

type Row = Prisma.ProposalGetPayload<object>

function statusOf(row: Pick<Row, 'status' | 'expiresAt'>, now = new Date()): ProposalStatus {
  if ((row.status === 'PENDING' || row.status === 'APPROVED') && row.expiresAt <= now) {
    return 'EXPIRED'
  }
  return row.status
}

async function approvalRequired(ctx: TenantContext) {
  const tenant = await ctx.db.tenant.findFirst({ select: { writeApproval: true } })
  return tenant?.writeApproval === 'ADMIN'
}

export interface ProposalView {
  id: string
  membershipId: string
  clientId: string | null
  operation: string
  targetType: string
  targetId: string | null
  summary: string
  diff: unknown
  change: unknown
  role: MemberRole
  status: ProposalStatus
  approvalRequired: boolean
  result: unknown
  error: string | null
  expiresAt: Date
  approvedAt: Date | null
  appliedAt: Date | null
  createdAt: Date
}

function toProposal(row: Row, requireApproval: boolean): ProposalView {
  return {
    id: row.id,
    membershipId: row.membershipId,
    clientId: row.clientId,
    operation: row.operation,
    targetType: row.targetType,
    targetId: row.targetId,
    summary: row.summary,
    diff: row.diff,
    change: row.change,
    role: row.role,
    status: statusOf(row),
    approvalRequired: requireApproval,
    result: row.result,
    error: row.error,
    expiresAt: row.expiresAt,
    approvedAt: row.approvedAt,
    appliedAt: row.appliedAt,
    createdAt: row.createdAt,
  }
}

function proposer(ctx: TenantContext) {
  if (!ctx.membershipId) throw forbidden('Proposals are made by members of the business')
  return ctx.membershipId
}

const clientOf = (identity: Identity) => {
  const id = identity.claims?.oauthClientId
  return typeof id === 'string' ? id : null
}

/** Validate a change as its REST route would, and store it, unapplied, with a diff. */
export async function createProposal(
  ctx: TenantContext,
  identity: Identity,
  change: ProposalChange,
): Promise<ProposalView> {
  const membershipId = proposer(ctx)
  const def = definition(change.operation)
  if (!hasRole(ctx.role, def.role)) throw forbidden(`This change needs the ${def.role} role`)
  const target = await def.target(ctx, change as never)
  const now = new Date()
  const row = await ctx.db.$transaction(async (tx) => {
    const created = await tx.proposal.create({
      data: {
        id: uuidv7(),
        tenantId: ctx.tenantId,
        membershipId,
        clientId: clientOf(identity),
        operation: change.operation,
        targetType: target.type,
        targetId: target.id,
        baseHash: await fingerprint(target.guard),
        change: change as Prisma.InputJsonValue,
        diff: def.diff(change as never, target) as unknown as Prisma.InputJsonValue,
        summary: def.summary(change as never, target),
        role: def.role,
        expiresAt: new Date(now.getTime() + PROPOSAL_TTL_MS),
      },
    })
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'proposal.created',
      subjectType: 'proposal',
      subjectId: created.id,
      details: {
        operation: change.operation,
        summary: created.summary,
        clientId: created.clientId,
        change,
      },
    })
    return created
  })
  return toProposal(row, await approvalRequired(ctx))
}

/** Your own proposal; anyone else's is "not found". */
async function load(ctx: TenantContext, id: string) {
  const row = await ctx.db.proposal.findUnique({ where: { id } })
  if (!row || row.membershipId !== ctx.membershipId) throw notFound('Proposal')
  return row
}

export async function getProposal(ctx: TenantContext, id: string): Promise<ProposalView> {
  return toProposal(await load(ctx, id), await approvalRequired(ctx))
}

export async function listProposals(
  ctx: TenantContext,
  query: ProposalListQuery,
): Promise<{ data: ProposalView[]; nextCursor: string | null }> {
  const membershipId = proposer(ctx)
  const now = new Date()
  const status =
    query.status === 'EXPIRED'
      ? { status: { in: ['PENDING', 'APPROVED'] as Row['status'][] }, expiresAt: { lte: now } }
      : query.status === 'PENDING' || query.status === 'APPROVED'
        ? { status: query.status, expiresAt: { gt: now } }
        : query.status
          ? { status: query.status }
          : {}
  const rows = await ctx.db.proposal.findMany({
    where: withCursor({ membershipId, ...status }, query, 'desc'),
    orderBy: { id: 'desc' },
    take: query.limit + 1,
  })
  const required = await approvalRequired(ctx)
  const page = toPage(rows, query.limit)
  return { ...page, data: page.data.map((r) => toProposal(r, required)) }
}

const invalid = (message: string) => new HttpError(409, 'invalid_state', message)

/**
 * Approve in the admin (needed when the business requires it). Only the person who made the
 * proposal, signed in as themselves: never through delegated access such as an MCP client, or the
 * assistant could approve its own change.
 */
export async function approveProposal(
  ctx: TenantContext,
  identity: Identity,
  id: string,
): Promise<ProposalView> {
  if (identity.scopes !== undefined || identity.tenantId !== undefined) {
    throw forbidden('Approve changes in the admin, signed in as yourself')
  }
  const row = await load(ctx, id)
  const status = statusOf(row)
  if (status === 'APPROVED' || status === 'APPLIED') return getProposal(ctx, id)
  if (status !== 'PENDING') throw invalid(`This proposal is ${status.toLowerCase()}`)
  await ctx.db.$transaction(async (tx) => {
    const claimed = await tx.proposal.updateMany({
      where: { id, status: 'PENDING', expiresAt: { gt: new Date() } },
      data: { status: 'APPROVED', approvedAt: new Date() },
    })
    if (claimed.count !== 1) throw invalid('This proposal can no longer be approved')
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'proposal.approved',
      subjectType: 'proposal',
      subjectId: id,
      details: { summary: row.summary },
    })
  })
  return getProposal(ctx, id)
}

export async function discardProposal(
  ctx: TenantContext,
  identity: Identity,
  id: string,
): Promise<ProposalView> {
  const row = await load(ctx, id)
  if (row.status === 'DISCARDED') return getProposal(ctx, id)
  if (row.status !== 'PENDING' && row.status !== 'APPROVED') {
    throw invalid(`This proposal is ${row.status.toLowerCase()}`)
  }
  await ctx.db.$transaction(async (tx) => {
    await tx.proposal.update({ where: { id }, data: { status: 'DISCARDED' } })
    await audit(tx, ctx.tenantId, {
      actor: ctx.actor,
      action: 'proposal.discarded',
      subjectType: 'proposal',
      subjectId: id,
      details: { summary: row.summary, clientId: clientOf(identity) },
    })
  })
  return getProposal(ctx, id)
}

/**
 * Apply a proposal. Only the person who made it, before it expires, with their current role, and
 * only if what it changes is unchanged. Applying twice returns the first result.
 */
export async function applyProposal(
  ctx: TenantContext,
  identity: Identity,
  id: string,
): Promise<ProposalView> {
  const row = await load(ctx, id)
  const required = await approvalRequired(ctx)
  const status = statusOf(row)
  if (status === 'APPLIED') return toProposal(row, required)
  if (status === 'EXPIRED') throw invalid('This proposal has expired; propose the change again')
  if (status !== 'PENDING' && status !== 'APPROVED') {
    throw invalid(`This proposal is ${status.toLowerCase()}`)
  }
  if (required && status !== 'APPROVED') {
    throw new HttpError(
      409,
      'approval_required',
      'This business requires changes to be approved in the admin first',
      { proposalId: id },
    )
  }
  if (!hasRole(ctx.role, row.role)) throw forbidden(`This change needs the ${row.role} role`)

  const change = row.change as unknown as ProposalChange
  const def = definition(change.operation)
  const target = await def.target(ctx, change as never)
  if ((await fingerprint(target.guard)) !== row.baseHash) {
    throw new HttpError(
      409,
      'target_changed',
      'What this proposal changes has been changed since. Look again and propose a new change.',
    )
  }

  // Claim it, so a second apply can't run the change again.
  const claimed = await ctx.db.proposal.updateMany({
    where: { id, status: { in: ['PENDING', 'APPROVED'] }, expiresAt: { gt: new Date() } },
    data: { status: 'APPLIED', appliedAt: new Date() },
  })
  if (claimed.count !== 1) return getProposal(ctx, id)

  try {
    const result = toJson(await def.apply(ctx, change as never)) as Prisma.InputJsonValue
    await ctx.db.$transaction(async (tx) => {
      await tx.proposal.update({ where: { id }, data: { result } })
      await audit(tx, ctx.tenantId, {
        actor: ctx.actor,
        action: 'proposal.applied',
        subjectType: 'proposal',
        subjectId: id,
        details: {
          summary: row.summary,
          operation: change.operation,
          clientId: clientOf(identity),
        },
      })
    })
  } catch (error) {
    const message = error instanceof HttpError ? error.message : 'The change could not be applied'
    await ctx.db.$transaction(async (tx) => {
      await tx.proposal.update({ where: { id }, data: { status: 'FAILED', error: message } })
      await audit(tx, ctx.tenantId, {
        actor: ctx.actor,
        action: 'proposal.failed',
        subjectType: 'proposal',
        subjectId: id,
        details: { summary: row.summary, error: message, clientId: clientOf(identity) },
      })
    })
    throw error
  }
  return getProposal(ctx, id)
}
