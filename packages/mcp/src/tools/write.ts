import { type Proposal, ProposalChange } from '@talajs/contracts'
import { z } from 'zod'
import { localTime, money } from './format.js'
import { defineTool, type ToolContext, ToolError, WRITE } from './types.js'

const Id = z.uuid()

export const CONFIRM =
  'This does not change anything yet. Show the person the summary and every line of the diff in plain words, then ask for an explicit yes. Only after they say yes, call apply_proposal with the proposal id. If they want something different, call discard_proposal and propose again.'

/** The ProposalChange variants whose operation starts with one of `prefixes`. */
function changesFor(...prefixes: string[]) {
  const options = ProposalChange.options.filter((o) =>
    prefixes.some((p) => o.shape.operation.value.startsWith(p)),
  )
  return z.discriminatedUnion(
    'operation',
    options as unknown as [(typeof options)[0], ...typeof options],
  )
}

const MONEY_FIELDS = new Set(['priceMinor', 'priceDeltaMinor'])

function present(ctx: ToolContext, p: Proposal) {
  const store = ctx.stores[0]
  return {
    proposalId: p.id,
    status: p.status,
    summary: p.summary,
    changes: p.diff.map((d) =>
      MONEY_FIELDS.has(d.field) && typeof d.after === 'number'
        ? {
            field: d.field,
            before: typeof d.before === 'number' ? money(d.before, ctx.currency) : d.before,
            after: money(d.after, ctx.currency),
          }
        : d,
    ),
    expiresAt: localTime(p.expiresAt, store?.timezone ?? 'UTC'),
    ...(p.approvalRequired
      ? {
          approval: 'admin',
          approveUrl: ctx.proposalUrl(p.id),
          nextStep: `This business requires approval in Tala before changes apply. Ask the person to open ${ctx.proposalUrl(p.id)} and press Approve, then call apply_proposal.`,
        }
      : { approval: 'chat', nextStep: CONFIRM }),
    ...(p.status === 'APPLIED' ? { result: p.result } : {}),
    ...(p.error ? { error: p.error } : {}),
  }
}

export async function propose(ctx: ToolContext, change: unknown) {
  return present(ctx, await ctx.post<Proposal>('/proposals', { change }))
}

export const writeTools = [
  defineTool({
    name: 'propose_stock_adjustment',
    title: 'Propose a stock change',
    description: `Prepare a stock change for one stock level: "receive" (a delivery, adds), "adjust" (adds or removes, e.g. waste or a correction; use a negative quantity to remove) or "recount" (sets the counted amount). A recount only applies if the count hasn't changed in the meantime. ${CONFIRM}`,
    scope: WRITE,
    role: 'STAFF',
    readOnly: false,
    input: z.object({
      stockLevelId: Id,
      kind: z.enum(['receive', 'adjust', 'recount']),
      quantity: z
        .number()
        .int()
        .describe('Units to add (receive), add or remove (adjust), or the new count (recount)'),
      note: z.string().max(500).optional().describe('Why, e.g. "Weekly delivery" or "Spilled"'),
    }),
    run: (ctx, { stockLevelId, kind, quantity, note }) => {
      const adjustment =
        kind === 'recount'
          ? { reason: 'RECOUNT', count: quantity, note }
          : { reason: kind === 'receive' ? 'RECEIVE' : 'ADJUST', delta: quantity, note }
      return propose(ctx, { operation: 'stock.adjust', stockLevelId, adjustment })
    },
  }),

  defineTool({
    name: 'propose_item_change',
    title: 'Propose a menu item change',
    description: `Prepare one change to the menu: create, update or archive an item, or add, update or archive one of its variants (sizes). Prices are in minor units (cents). To attach or detach modifier groups, update the item's modifierGroupIds (the full list). One change per proposal; make several proposals for several changes. ${CONFIRM}`,
    scope: WRITE,
    role: 'MANAGER',
    readOnly: false,
    input: z.object({ change: changesFor('item.', 'variant.') }),
    run: (ctx, { change }) => propose(ctx, change),
  }),

  defineTool({
    name: 'propose_modifier_group_change',
    title: 'Propose a modifier group change',
    description: `Prepare one change to modifier groups: create, update (name, minSelect, maxSelect) or archive a group, or add, update (name, priceDeltaMinor in cents) or remove one option. Use modifier_usage first to base suggestions on what customers actually choose. One change per proposal. ${CONFIRM}`,
    scope: WRITE,
    role: 'MANAGER',
    readOnly: false,
    input: z.object({ change: changesFor('modifier_group.', 'modifier.') }),
    run: (ctx, { change }) => propose(ctx, change),
  }),

  defineTool({
    name: 'propose_category_change',
    title: 'Propose a category change',
    description: `Prepare one change to menu categories: create, update or archive. ${CONFIRM}`,
    scope: WRITE,
    role: 'MANAGER',
    readOnly: false,
    input: z.object({ change: changesFor('category.') }),
    run: (ctx, { change }) => propose(ctx, change),
  }),

  defineTool({
    name: 'propose_promotion_change',
    title: 'Propose a promotion change',
    description: `Prepare one change to promotions or promo codes: create, update (including pausing with status PAUSED and starting again with ACTIVE) or archive. Call list_promotions first to see the current ones. Amounts are minor units and percentages basis points (1000 = 10%). An AUTOMATIC promotion applies by itself: without a payment condition it's worked out as the order is built; with one, when the whole order is paid that way. A CODE promotion applies when its code is entered at the register. A schedule condition limits it to times of day and days of the week (0 = Sunday) in the store's time zone, e.g. happy hour. ${CONFIRM}`,
    scope: WRITE,
    role: 'MANAGER',
    readOnly: false,
    input: z.object({ change: changesFor('promotion.') }),
    run: (ctx, { change }) => propose(ctx, change),
  }),

  defineTool({
    name: 'get_proposal',
    title: 'Get a proposal',
    description:
      'A proposal you made: its summary, diff and status (PENDING, APPROVED, APPLIED, DISCARDED, FAILED or EXPIRED).',
    scope: WRITE,
    role: 'STAFF',
    readOnly: true,
    input: z.object({ proposalId: Id }),
    run: async (ctx, { proposalId }) =>
      present(ctx, await ctx.get<Proposal>(`/proposals/${proposalId}`)),
  }),

  defineTool({
    name: 'apply_proposal',
    title: 'Apply a confirmed proposal',
    description:
      'Apply a proposal the person has explicitly confirmed. Never call it without their yes to this exact change. It fails if the proposal expired (15 minutes), if what it changes was changed since, if their role no longer allows it, or if the business requires approval in Tala first. Applying twice is harmless.',
    scope: WRITE,
    role: 'STAFF',
    readOnly: false,
    destructive: true,
    input: z.object({ proposalId: Id }),
    async run(ctx, { proposalId }) {
      try {
        return present(ctx, await ctx.post<Proposal>(`/proposals/${proposalId}/apply`))
      } catch (error) {
        if (error instanceof ToolError && error.code === 'approval_required') {
          throw new ToolError(
            'approval_required',
            `Not applied: this business requires approval in Tala first. Ask the person to open ${ctx.proposalUrl(proposalId)}, press Approve, and then try again.`,
          )
        }
        throw error
      }
    },
  }),

  defineTool({
    name: 'discard_proposal',
    title: 'Discard a proposal',
    description:
      'Throw a proposal away, e.g. when the person says no or wants something different.',
    scope: WRITE,
    role: 'STAFF',
    readOnly: false,
    input: z.object({ proposalId: Id }),
    run: async (ctx, { proposalId }) =>
      present(ctx, await ctx.post<Proposal>(`/proposals/${proposalId}/discard`)),
  }),
]
