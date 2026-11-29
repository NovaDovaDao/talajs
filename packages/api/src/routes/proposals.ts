import { createRoute } from '@hono/zod-openapi'
import {
  CreateProposal,
  Page,
  Proposal,
  ProposalListQuery,
  TenantParams,
  TenantResourceParams,
} from '@talajs/contracts'
import {
  applyProposal,
  approveProposal,
  createProposal,
  discardProposal,
  getProposal,
  listProposals,
} from '../domain/proposals.js'
import {
  errorResponses,
  json,
  jsonBody,
  send,
  type TalaApp,
  tenantOf,
  tenantPath,
} from '../lib/openapi.js'

const tags = ['Proposals']

export function registerProposalRoutes<E>(app: TalaApp<E>) {
  app.openapi(
    createRoute({
      method: 'get',
      path: tenantPath('/proposals'),
      tags,
      summary: 'Your proposals, newest first',
      request: { params: TenantParams, query: ProposalListQuery },
      responses: { 200: json(Page(Proposal), 'A page of proposals'), ...errorResponses },
    }),
    async (c) => send(c, Page(Proposal), await listProposals(tenantOf(c), c.req.valid('query'))),
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: tenantPath('/proposals'),
      tags,
      summary: 'Propose a change',
      description:
        'Validates one change as its REST route would and stores it with a before/after diff, without applying it. It expires after 15 minutes. Needs the role the change itself needs.',
      request: { params: TenantParams, ...jsonBody(CreateProposal) },
      responses: { 201: json(Proposal, 'The proposal'), ...errorResponses },
    }),
    async (c) => {
      const result = await createProposal(
        tenantOf(c),
        c.get('identity'),
        c.req.valid('json').change,
      )
      return send(c, Proposal, result, 201)
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: tenantPath('/proposals/{id}'),
      tags,
      summary: 'Get one of your proposals',
      request: { params: TenantResourceParams },
      responses: { 200: json(Proposal, 'The proposal'), ...errorResponses },
    }),
    async (c) => send(c, Proposal, await getProposal(tenantOf(c), c.req.valid('param').id)),
  )

  for (const [action, summary, run] of [
    [
      'apply',
      'Apply a proposal: only yours, before it expires, with your current role, and only if its target is unchanged. Idempotent.',
      applyProposal,
    ],
    [
      'approve',
      'Approve a proposal in the admin (when the business requires it). Not possible through delegated access such as an MCP client.',
      approveProposal,
    ],
    ['discard', 'Discard a proposal', discardProposal],
  ] as const) {
    app.openapi(
      createRoute({
        method: 'post',
        path: tenantPath(`/proposals/{id}/${action}`),
        tags,
        summary: `${action[0]?.toUpperCase()}${action.slice(1)} a proposal`,
        description: summary,
        request: { params: TenantResourceParams },
        responses: { 200: json(Proposal, 'The proposal'), ...errorResponses },
      }),
      async (c) =>
        send(c, Proposal, await run(tenantOf(c), c.get('identity'), c.req.valid('param').id)),
    )
  }
}
