import { z } from 'zod'
import { Id } from '../ids.js'
import {
  CreateCategory,
  CreateItem,
  CreateModifier,
  CreateModifierGroup,
  CreateVariant,
  UpdateCategory,
  UpdateItem,
  UpdateModifier,
  UpdateModifierGroup,
  UpdateVariant,
} from './catalog.js'
import { Timestamp } from './common.js'
import { StockAdjustment } from './inventory.js'
import { CreatePromotion, UpdatePromotion } from './promotions.js'
import { CorrectTimecard } from './staff.js'
import { MemberRole } from './tenancy.js'

/**
 * One change, prepared (typically by an AI assistant) and applied only once a person confirms
 * it. Each operation maps onto exactly one REST write and uses that route's input schema.
 */
export const ProposalChange = z.discriminatedUnion('operation', [
  z.object({ operation: z.literal('stock.adjust'), stockLevelId: Id, adjustment: StockAdjustment }),
  z.object({ operation: z.literal('item.create'), item: CreateItem }),
  z.object({ operation: z.literal('item.update'), itemId: Id, fields: UpdateItem }),
  z.object({ operation: z.literal('item.archive'), itemId: Id }),
  z.object({ operation: z.literal('variant.create'), itemId: Id, variant: CreateVariant }),
  z.object({
    operation: z.literal('variant.update'),
    itemId: Id,
    variantId: Id,
    fields: UpdateVariant,
  }),
  z.object({ operation: z.literal('variant.archive'), itemId: Id, variantId: Id }),
  z.object({ operation: z.literal('modifier_group.create'), group: CreateModifierGroup }),
  z.object({
    operation: z.literal('modifier_group.update'),
    groupId: Id,
    fields: UpdateModifierGroup,
  }),
  z.object({ operation: z.literal('modifier_group.archive'), groupId: Id }),
  z.object({ operation: z.literal('modifier.create'), groupId: Id, modifier: CreateModifier }),
  z.object({
    operation: z.literal('modifier.update'),
    groupId: Id,
    modifierId: Id,
    fields: UpdateModifier,
  }),
  z.object({ operation: z.literal('modifier.archive'), groupId: Id, modifierId: Id }),
  z.object({ operation: z.literal('category.create'), category: CreateCategory }),
  z.object({ operation: z.literal('category.update'), categoryId: Id, fields: UpdateCategory }),
  z.object({ operation: z.literal('category.archive'), categoryId: Id }),
  z.object({ operation: z.literal('timecard.correct'), correction: CorrectTimecard }),
  z.object({ operation: z.literal('promotion.create'), promotion: CreatePromotion }),
  z.object({
    operation: z.literal('promotion.update'),
    promotionId: Id,
    /** `status: 'PAUSED'` pauses it; `'ACTIVE'` starts it again. */
    fields: UpdatePromotion,
  }),
  z.object({ operation: z.literal('promotion.archive'), promotionId: Id }),
])
export type ProposalChange = z.infer<typeof ProposalChange>
export type ProposalOperation = ProposalChange['operation']

export const CreateProposal = z.object({ change: ProposalChange }).meta({ id: 'CreateProposal' })
export type CreateProposal = z.infer<typeof CreateProposal>

export const ProposalStatus = z.enum([
  'PENDING',
  'APPROVED',
  'APPLIED',
  'DISCARDED',
  'FAILED',
  'EXPIRED',
])
export type ProposalStatus = z.infer<typeof ProposalStatus>

export const ProposalDiffEntry = z.object({
  field: z.string(),
  before: z.unknown(),
  after: z.unknown(),
})

export const Proposal = z
  .object({
    id: Id,
    membershipId: Id,
    clientId: z.string().nullable(),
    operation: z.string(),
    targetType: z.string(),
    targetId: Id.nullable(),
    /** One line, e.g. `Update modifier option "Oat" in "Milk"`. */
    summary: z.string(),
    diff: z.array(ProposalDiffEntry),
    change: ProposalChange,
    /** The role the change needs. */
    role: MemberRole,
    status: ProposalStatus,
    /** The business requires approval in the admin before this can be applied. */
    approvalRequired: z.boolean(),
    result: z.unknown().nullable(),
    error: z.string().nullable(),
    expiresAt: Timestamp,
    approvedAt: Timestamp.nullable(),
    appliedAt: Timestamp.nullable(),
    createdAt: Timestamp,
  })
  .meta({ id: 'Proposal' })
export type Proposal = z.infer<typeof Proposal>

export const ProposalListQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  cursor: Id.optional(),
  status: ProposalStatus.optional(),
})
export type ProposalListQuery = z.infer<typeof ProposalListQuery>
