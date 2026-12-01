import { createRoute } from '@hono/zod-openapi'
import {
  ApproveTimecards,
  ClockPunch,
  CorrectTimecard,
  CreateStaffProfile,
  PeriodQuery,
  PunchResult,
  ReopenTimecard,
  SetPayRate,
  Shift,
  StaffPin,
  StaffProfile,
  TenantParams,
  TenantResourceParams,
  Timecards,
  UpdateStaffProfile,
  WhoIsWorking,
} from '@talajs/contracts'
import { z } from 'zod'
import { canAccessStore } from '../domain/access.js'
import {
  clearStaffPin,
  createStaff,
  getStaff,
  listStaff,
  setPayRate,
  setStaffArchived,
  setStaffPin,
  updateStaff,
  verifyWebPin,
} from '../domain/staff.js'
import {
  approveTimecards,
  correctTimecard,
  exportTimecards,
  listShifts,
  listTimecards,
  reopenTimecard,
  whoIsWorking,
} from '../domain/timecards.js'
import { recordPunch, withLiveFlags } from '../domain/timeclock.js'
import { forbidden, notFound } from '../errors.js'
import {
  errorResponses,
  json,
  jsonBody,
  send,
  type TalaApp,
  tenantOf,
  tenantPath,
} from '../lib/openapi.js'

const tags = ['Staff']
const StaffList = z.object({ data: z.array(StaffProfile) })

export function registerStaffRoutes<E>(app: TalaApp<E>) {
  app.openapi(
    createRoute({
      method: 'get',
      path: tenantPath('/staff'),
      tags,
      summary: 'Staff profiles (people who work shifts)',
      description: 'Managers, for their stores. Pay rates only for those allowed to see pay.',
      request: {
        params: TenantParams,
        query: z.object({
          includeArchived: z.stringbool().default(false),
          storeId: z.uuid().optional(),
        }),
      },
      responses: { 200: json(StaffList, 'Staff'), ...errorResponses },
    }),
    async (c) => send(c, StaffList, await listStaff(tenantOf(c), c.req.valid('query'))),
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: tenantPath('/staff'),
      tags,
      summary: 'Add a staff profile',
      description: 'Managers. Optionally linked to a member, who then sees their own hours.',
      request: { params: TenantParams, ...jsonBody(CreateStaffProfile) },
      responses: { 201: json(StaffProfile, 'The profile'), ...errorResponses },
    }),
    async (c) => send(c, StaffProfile, await createStaff(tenantOf(c), c.req.valid('json')), 201),
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: tenantPath('/staff/{id}'),
      tags,
      summary: 'Get a staff profile',
      request: { params: TenantResourceParams },
      responses: { 200: json(StaffProfile, 'The profile'), ...errorResponses },
    }),
    async (c) => send(c, StaffProfile, await getStaff(tenantOf(c), c.req.valid('param').id)),
  )

  app.openapi(
    createRoute({
      method: 'patch',
      path: tenantPath('/staff/{id}'),
      tags,
      summary: 'Change a staff profile (name, stores, member link)',
      request: { params: TenantResourceParams, ...jsonBody(UpdateStaffProfile) },
      responses: { 200: json(StaffProfile, 'The profile'), ...errorResponses },
    }),
    async (c) =>
      send(
        c,
        StaffProfile,
        await updateStaff(tenantOf(c), c.req.valid('param').id, c.req.valid('json')),
      ),
  )

  for (const [method, path, archived, summary] of [
    ['delete', '/staff/{id}', true, 'Archive a staff profile'],
    ['post', '/staff/{id}/restore', false, 'Restore a staff profile'],
  ] as const) {
    app.openapi(
      createRoute({
        method,
        path: tenantPath(path),
        tags,
        summary,
        request: { params: TenantResourceParams },
        responses: { 200: json(StaffProfile, 'The profile'), ...errorResponses },
      }),
      async (c) =>
        send(
          c,
          StaffProfile,
          await setStaffArchived(tenantOf(c), c.req.valid('param').id, archived),
        ),
    )
  }

  app.openapi(
    createRoute({
      method: 'put',
      path: tenantPath('/staff/{id}/pay-rate'),
      tags,
      summary: 'Set a pay rate from a business day on',
      description:
        'Owners (and managers when the business allows). Earlier shifts keep their rate.',
      request: { params: TenantResourceParams, ...jsonBody(SetPayRate) },
      responses: { 200: json(StaffProfile, 'The profile'), ...errorResponses },
    }),
    async (c) =>
      send(
        c,
        StaffProfile,
        await setPayRate(tenantOf(c), c.req.valid('param').id, c.req.valid('json')),
      ),
  )

  app.openapi(
    createRoute({
      method: 'put',
      path: tenantPath('/staff/{id}/pin'),
      tags,
      summary: 'Set a register PIN',
      description:
        "Your own (when your member is linked), or anyone's in your stores as a manager. Unique within the business, with the tenant's `pinLength` digits.",
      request: { params: TenantResourceParams, ...jsonBody(StaffPin) },
      responses: { 204: { description: 'PIN set' }, ...errorResponses },
    }),
    async (c) => {
      await setStaffPin(tenantOf(c), c.req.valid('param').id, c.req.valid('json').pin)
      return c.body(null, 204)
    },
  )

  app.openapi(
    createRoute({
      method: 'delete',
      path: tenantPath('/staff/{id}/pin'),
      tags,
      summary: 'Clear a register PIN',
      request: { params: TenantResourceParams },
      responses: { 204: { description: 'PIN cleared' }, ...errorResponses },
    }),
    async (c) => {
      await clearStaffPin(tenantOf(c), c.req.valid('param').id)
      return c.body(null, 204)
    },
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: tenantPath('/clock'),
      tags: ['Time clock'],
      summary: "Clock in or out, or start or end a break, at the admin's web register",
      description:
        "The PIN picks the person. Paired registers punch through sync (`clock.event`). Retrying a punch with the same id doesn't double it. After 5 wrong PINs, PIN entry locks for 15 minutes for this signed-in session.",
      request: { params: TenantParams, ...jsonBody(ClockPunch) },
      responses: { 200: json(PunchResult, 'The punch and its shift'), ...errorResponses },
    }),
    async (c) => {
      const ctx = tenantOf(c)
      const input = c.req.valid('json')
      if (!canAccessStore(ctx, input.storeId)) throw forbidden('No access to this store')
      const staff = await verifyWebPin(ctx, input.storeId, input.pin, c.get('db'))
      const { event } = await ctx.db.$transaction((tx) =>
        recordPunch(ctx, tx, {
          id: input.id,
          staffProfileId: staff.id,
          storeId: input.storeId,
          terminalId: null,
          kind: input.kind,
          at: new Date(),
          source: 'WEB',
          actor: ctx.actor,
        }),
      )
      if (event.staffProfileId !== staff.id) throw notFound('Clock event')
      const [shift, tenant, store] = await Promise.all([
        ctx.db.shift.findFirst({
          where: { staffProfileId: staff.id, startAt: { lte: event.at } },
          orderBy: { startAt: 'desc' },
        }),
        ctx.db.tenant.findFirst({ select: { maxShiftHours: true } }),
        ctx.db.store.findUniqueOrThrow({
          where: { id: input.storeId },
          select: { timezone: true, dayCutoffMinutes: true },
        }),
      ])
      const live = shift ? withLiveFlags(shift, store, tenant?.maxShiftHours ?? 16) : null
      return send(c, PunchResult, {
        staff: { id: staff.id, displayName: staff.displayName },
        event: { ...event, superseded: false },
        shift: live,
      })
    },
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: tenantPath('/clock/working'),
      tags: ['Time clock'],
      summary: 'Who is working now (or at a time)',
      request: {
        params: TenantParams,
        query: z.object({
          at: z.iso.datetime({ offset: true }).optional(),
          storeId: z.uuid().optional(),
        }),
      },
      responses: { 200: json(WhoIsWorking, 'Who is clocked in'), ...errorResponses },
    }),
    async (c) => send(c, WhoIsWorking, await whoIsWorking(tenantOf(c), c.req.valid('query'))),
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: tenantPath('/timecards'),
      tags: ['Timecards'],
      summary: 'Timecards for a pay period',
      description:
        'Managers see everyone in their stores; anyone else sees only their own (through their linked staff profile). Pay only for those allowed to see it.',
      request: { params: TenantParams, query: PeriodQuery },
      responses: { 200: json(Timecards, 'The timecards'), ...errorResponses },
    }),
    async (c) => send(c, Timecards, await listTimecards(tenantOf(c), c.req.valid('query'))),
  )

  const ShiftList = z.object({ data: z.array(Shift.extend({ staffName: z.string() })) })
  app.openapi(
    createRoute({
      method: 'get',
      path: tenantPath('/shifts'),
      tags: ['Timecards'],
      summary: 'Shifts over a range of business days',
      description: 'At most 62 days. Same visibility as timecards: staff see only their own.',
      request: {
        params: TenantParams,
        query: z.object({
          from: z.iso.date(),
          to: z.iso.date(),
          staffProfileId: z.uuid().optional(),
          storeId: z.uuid().optional(),
        }),
      },
      responses: { 200: json(ShiftList, 'Shifts'), ...errorResponses },
    }),
    async (c) => send(c, ShiftList, await listShifts(tenantOf(c), c.req.valid('query'))),
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: tenantPath('/timecards/corrections'),
      tags: ['Timecards'],
      summary: 'Correct a timecard',
      description:
        'Managers. Adjust or void a punch, or add a missing one. Recorded as a new event; the original stays, and the change is audited.',
      request: { params: TenantParams, ...jsonBody(CorrectTimecard) },
      responses: { 201: json(z.object({ id: z.uuid() }), 'The correction'), ...errorResponses },
    }),
    async (c) =>
      send(
        c,
        z.object({ id: z.uuid() }),
        await correctTimecard(tenantOf(c), c.req.valid('json')),
        201,
      ),
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: tenantPath('/timecards/approve'),
      tags: ['Timecards'],
      summary: "Approve a pay period's timecards",
      description:
        'Managers. Everyone, or the people named. Open shifts must be closed first. Approved timecards are locked.',
      request: { params: TenantParams, ...jsonBody(ApproveTimecards) },
      responses: { 200: json(Timecards, 'The timecards'), ...errorResponses },
    }),
    async (c) => send(c, Timecards, await approveTimecards(tenantOf(c), c.req.valid('json'))),
  )

  app.openapi(
    createRoute({
      method: 'post',
      path: tenantPath('/timecards/reopen'),
      tags: ['Timecards'],
      summary: 'Reopen an approved timecard',
      description: 'Managers. Needs a reason; audited.',
      request: { params: TenantParams, ...jsonBody(ReopenTimecard) },
      responses: { 200: json(Timecards, 'The timecards'), ...errorResponses },
    }),
    async (c) => send(c, Timecards, await reopenTimecard(tenantOf(c), c.req.valid('json'))),
  )

  app.openapi(
    createRoute({
      method: 'get',
      path: tenantPath('/timecards/export'),
      tags: ['Timecards'],
      summary: 'Approved hours as CSV (the hand-off to payroll)',
      description:
        'Managers. One row per shift and a total per person; rate and gross pay columns only for those allowed to see pay.',
      request: { params: TenantParams, query: PeriodQuery },
      responses: {
        200: { description: 'CSV', content: { 'text/csv': { schema: z.string() } } },
        ...errorResponses,
      },
    }),
    async (c) => {
      const { filename, csv } = await exportTimecards(tenantOf(c), c.req.valid('query'))
      return c.body(csv, 200, {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="${filename}"`,
      })
    },
  )
}
