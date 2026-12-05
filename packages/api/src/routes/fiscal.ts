import { createRoute } from '@hono/zod-openapi'
import {
  CreateTaxProfile,
  FiscalAccount,
  FiscalCheck,
  FiscalDocument,
  FiscalDocumentDetail,
  FiscalDocumentQuery,
  FiscalExportQuery,
  InvalidateFiscalDocument,
  ListQuery,
  Page,
  ReissueFiscalDocument,
  ResendFiscalDocument,
  SetupFiscalAccount,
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
        "Owners. The adapter's settings, secrets included (passwords, certificate): they are stored encrypted and never returned. From then on, every completed sale gets a document.",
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
      path: tenantPath('/fiscal-documents/{id}/invalidate'),
      tags,
      summary: 'Invalidate an accepted document (the sale was undone)',
      description:
        "Managers. For a sale refunded in full (Tala does this on its own after a full refund). Within the authority's deadline.",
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
