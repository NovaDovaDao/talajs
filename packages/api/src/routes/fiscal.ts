import { createRoute } from '@hono/zod-openapi'
import {
  AdjustFiscalDocument,
  CreateTaxProfile,
  FiscalAccount,
  FiscalBundleQuery,
  FiscalCheck,
  FiscalDocument,
  FiscalDocumentDetail,
  FiscalDocumentQuery,
  FiscalDownloadQuery,
  FiscalExportQuery,
  InvalidateFiscalDocument,
  ListQuery,
  Page,
  RecordFiscalResult,
  ReissueFiscalDocument,
  ResendFiscalDocument,
  SetupFiscalAccount,
  SimulateOutage,
  TaxProfile,
  TaxProfileQuery,
  TenantParams,
  UpdateTaxProfile,
} from '@talajs/contracts'
import { z } from 'zod'
import * as fiscal from '../domain/fiscal.js'
import * as taxProfiles from '../domain/tax-profiles.js'
import {
  errorResponses,
  json,
  jsonBody,
  registerCrud,
  send,
  type TalaApp,
  tenantOf,
  tenantPath,
} from '../lib/openapi.js'
import { requireRole } from '../middleware/index.js'

const DocumentParams = z.object({ tenantId: z.uuid(), id: z.uuid() })

export function registerFiscalRoutes<E>(app: TalaApp<E>) {
  const tags = ['Tax documents']

  registerCrud(app, {
    tag: 'Tax documents',
    path: '/tax-profiles',
    noun: 'tax profile',
    item: TaxProfile,
    create: CreateTaxProfile,
    update: UpdateTaxProfile,
    writeRole: 'STAFF',
    archiveRole: 'MANAGER',
    listQuery: TaxProfileQuery,
    handlers: {
      list: taxProfiles.listTaxProfiles,
      get: taxProfiles.getTaxProfile,
      create: taxProfiles.createTaxProfile,
      update: taxProfiles.updateTaxProfile,
      archive: taxProfiles.setTaxProfileArchived,
    },
  })

  app.openapi(
    createRoute({
      method: 'get',
      path: tenantPath('/fiscal'),
      tags,
      summary: "The business's tax-document account",
      description:
        "Whether this deployment issues tax documents (404 if not), whether the business has connected its account, test or production, the public settings, and the adapter's forms.",
      request: { params: TenantParams },
      responses: { 200: json(FiscalAccount, 'The account'), ...errorResponses },
    }),
    async (c) => {
      // Staff too: the register shows the business-invoice form.
      requireRole(c, 'STAFF')
      return send(c, FiscalAccount, await fiscal.getFiscalAccount(tenantOf(c)))
    },
  )

  app.openapi(
    createRoute({
      method: 'put',
      path: tenantPath('/fiscal'),
      tags,
      summary: 'Connect or update the tax-document account',
      description:
        "Owners. The adapter's settings, secrets included (passwords, certificate): they are stored encrypted and never returned. From then on, every completed sale gets a document. Changing to production (`production: true`) closes the test documents that still wait, and `closedTestDocuments` says how many; changing back to test (`production: false`) is refused while production documents wait. Without `production`, the account keeps its environment.",
      request: { params: TenantParams, ...jsonBody(SetupFiscalAccount) },
      responses: { 200: json(FiscalAccount, 'The account'), ...errorResponses },
    }),
    async (c) => {
      requireRole(c, 'OWNER')
      return send(
        c,
        FiscalAccount,
        await fiscal.setupFiscalAccount(tenantOf(c), c.req.valid('json')),
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'delete',
      path: tenantPath('/fiscal'),
      tags,
      summary: 'Stop issuing tax documents',
      description: 'Owners. New sales get none; documents already issued are still sent.',
      request: { params: TenantParams },
      responses: { 200: json(FiscalAccount, 'The account'), ...errorResponses },
    }),
    async (c) => {
      requireRole(c, 'OWNER')
      return send(c, FiscalAccount, await fiscal.disableFiscalAccount(tenantOf(c)))
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: tenantPath('/fiscal/check'),
      tags,
      summary: 'Check the connection to the tax authority',
      request: { params: TenantParams },
      responses: { 200: json(FiscalCheck, 'The outcome'), ...errorResponses },
    }),
    async (c) => {
      requireRole(c, 'MANAGER')
      return send(c, FiscalCheck, await fiscal.checkFiscalAccount(tenantOf(c)))
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: tenantPath('/fiscal/exports/{exportId}'),
      tags,
      summary: 'Download a tax export, e.g. a month of sales books',
      request: {
        params: TenantParams.extend({ exportId: z.string().min(1).max(64) }),
        query: FiscalExportQuery,
      },
      responses: {
        200: { description: 'The file', content: { 'text/csv': { schema: z.string() } } },
        ...errorResponses,
      },
    }),
    async (c) => {
      requireRole(c, 'MANAGER')
      const { exportId } = c.req.valid('param')
      const file = await fiscal.runExport(tenantOf(c), exportId, c.req.valid('query'))
      return c.body(file.body, 200, {
        'content-type': file.contentType,
        'content-disposition': `attachment; filename="${file.filename}"`,
      })
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: tenantPath('/fiscal/outage'),
      tags,
      summary: 'Simulate an outage at the tax authority (test environment only)',
      description:
        "Managers. For the authority's test stage, which asks for documents issued in contingency: for `minutes`, sending is treated as if the authority were down, so new documents go into contingency; afterwards they're reported and sent as in a real outage. `0` ends it. Refused in production.",
      request: { params: TenantParams, ...jsonBody(SimulateOutage) },
      responses: { 200: json(FiscalAccount, 'The account'), ...errorResponses },
    }),
    async (c) => {
      requireRole(c, 'MANAGER')
      return send(
        c,
        FiscalAccount,
        await fiscal.simulateOutage(tenantOf(c), c.req.valid('json').minutes),
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: tenantPath('/fiscal/sweep'),
      tags,
      summary: 'Send what is due now',
      description:
        'Managers. Sends pending documents and works through contingency (reports, batches, results) for this business now, rather than at the next scheduled sweep.',
      request: { params: TenantParams },
      responses: { 200: json(FiscalAccount, 'The account'), ...errorResponses },
    }),
    async (c) => {
      requireRole(c, 'MANAGER')
      return send(c, FiscalAccount, await fiscal.sweepNow(tenantOf(c)))
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: tenantPath('/fiscal-documents/download'),
      tags,
      summary: 'Download documents to send by hand, as a zip',
      description:
        'Managers. A folder per document with the files to send to the authority (e.g. the signed request and the plain document). By default, everything waiting to be sent by hand (`MANUAL`); filter by issue date and kind. At most 1000.',
      request: { params: TenantParams, query: FiscalBundleQuery },
      responses: {
        200: { description: 'A zip', content: { 'application/zip': { schema: z.string() } } },
        ...errorResponses,
      },
    }),
    async (c) => {
      requireRole(c, 'MANAGER')
      const file = await fiscal.downloadDocuments(tenantOf(c), c.req.valid('query'))
      return c.body(file.body, 200, {
        'content-type': file.contentType,
        'content-disposition': `attachment; filename="${file.filename}"`,
      })
    },
  )

  const Documents = Page(FiscalDocument)
  app.openapi(
    createRoute({
      method: 'get',
      path: tenantPath('/fiscal-documents'),
      tags,
      summary: 'List tax documents and events',
      description: 'Newest first. Filter by order, status or kind.',
      request: { params: TenantParams, query: ListQuery.extend(FiscalDocumentQuery.shape) },
      responses: { 200: json(Documents, 'A page of documents'), ...errorResponses },
    }),
    async (c) => {
      requireRole(c, 'MANAGER')
      return send(c, Documents, await fiscal.listFiscalDocuments(tenantOf(c), c.req.valid('query')))
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: tenantPath('/fiscal-documents/{id}'),
      tags,
      summary: 'Get a tax document, as sent',
      request: { params: DocumentParams },
      responses: { 200: json(FiscalDocumentDetail, 'The document'), ...errorResponses },
    }),
    async (c) => {
      requireRole(c, 'MANAGER')
      return send(
        c,
        FiscalDocumentDetail,
        await fiscal.getFiscalDocument(tenantOf(c), c.req.valid('param').id),
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: tenantPath('/fiscal-documents/{id}/download'),
      tags,
      summary: "A document's files, to send by hand",
      description:
        'Managers. All of them as a zip, or one by `file` name (e.g. the signed request for the API, or the plain document for the portal).',
      request: { params: DocumentParams, query: FiscalDownloadQuery },
      responses: {
        200: {
          description: 'The file',
          content: { 'application/octet-stream': { schema: z.string() } },
        },
        ...errorResponses,
      },
    }),
    async (c) => {
      requireRole(c, 'MANAGER')
      const file = await fiscal.downloadDocument(
        tenantOf(c),
        c.req.valid('param').id,
        c.req.valid('query').file,
      )
      return c.body(file.body, 200, {
        'content-type': file.contentType,
        'content-disposition': `attachment; filename="${file.filename}"`,
      })
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: tenantPath('/fiscal-documents/{id}/result'),
      tags,
      summary: "Record the authority's answer to a document sent by hand",
      description:
        "Managers. Accepted, with its stamp (or the authority's answer as `response`, when the adapter reads it): an invalidation event then marks its document invalidated, and an accepted replacement invalidates the original. Rejected, with the reasons: it goes to the review queue, to fix and send again.",
      request: { params: DocumentParams, ...jsonBody(RecordFiscalResult) },
      responses: { 200: json(FiscalDocumentDetail, 'The document'), ...errorResponses },
    }),
    async (c) => {
      requireRole(c, 'MANAGER')
      return send(
        c,
        FiscalDocumentDetail,
        await fiscal.recordResult(tenantOf(c), c.req.valid('param').id, c.req.valid('json')),
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: tenantPath('/fiscal-documents/{id}/resend'),
      tags,
      summary: 'Send a rejected document again',
      description:
        "Managers. Rebuilt from the order as it is now, keeping its number: fix the cause first (e.g. the customer's tax details), or pass `taxProfileId` to change the buyer.",
      request: { params: DocumentParams, ...jsonBody(ResendFiscalDocument) },
      responses: { 200: json(FiscalDocumentDetail, 'The document'), ...errorResponses },
    }),
    async (c) => {
      requireRole(c, 'MANAGER')
      return send(
        c,
        FiscalDocumentDetail,
        await fiscal.resendDocument(tenantOf(c), c.req.valid('param').id, c.req.valid('json')),
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: tenantPath('/fiscal-documents/{id}/reissue'),
      tags,
      summary: 'Replace an accepted document',
      description:
        'Managers. Issues a new document from the order as it is now (pass `taxProfileId` to change the buyer, null for a consumer invoice), sends it, then invalidates the original. Returns the new document.',
      request: { params: DocumentParams, ...jsonBody(ReissueFiscalDocument) },
      responses: { 200: json(FiscalDocumentDetail, 'The new document'), ...errorResponses },
    }),
    async (c) => {
      requireRole(c, 'MANAGER')
      return send(
        c,
        FiscalDocumentDetail,
        await fiscal.reissueDocument(tenantOf(c), c.req.valid('param').id, c.req.valid('json')),
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: tenantPath('/fiscal-documents/{id}/adjust'),
      tags,
      summary: 'Issue a credit or debit note on an accepted document',
      description:
        "Managers. A credit note for part of a sale refunded or a price lowered; a debit note for a price raised. Only where the authority uses notes for the document's kind (in El Salvador, tax-credit invoices). Partial refunds get a credit note on their own. Returns the note.",
      request: { params: DocumentParams, ...jsonBody(AdjustFiscalDocument) },
      responses: { 200: json(FiscalDocumentDetail, 'The note'), ...errorResponses },
    }),
    async (c) => {
      requireRole(c, 'MANAGER')
      return send(
        c,
        FiscalDocumentDetail,
        await fiscal.adjustDocument(tenantOf(c), c.req.valid('param').id, c.req.valid('json')),
      )
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: tenantPath('/fiscal-documents/{id}/invalidate'),
      tags,
      summary: 'Invalidate an accepted document (the sale was undone, or it was replaced)',
      description:
        "Managers. For a sale refunded in full (Tala does this on its own after a full refund), or for a document whose accepted replacement is named to the authority. Within the authority's deadline.",
      request: { params: DocumentParams, ...jsonBody(InvalidateFiscalDocument) },
      responses: { 200: json(FiscalDocumentDetail, 'The document'), ...errorResponses },
    }),
    async (c) => {
      requireRole(c, 'MANAGER')
      return send(
        c,
        FiscalDocumentDetail,
        await fiscal.invalidateDocument(tenantOf(c), c.req.valid('param').id, c.req.valid('json')),
      )
    },
  )
}
