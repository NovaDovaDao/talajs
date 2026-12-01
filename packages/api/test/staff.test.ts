import { env } from 'cloudflare:workers'
import { uuidv7 } from '@talajs/contracts'
import { describe, expect, it } from 'vitest'
import { cafe } from './fixtures.js'
import { call, testDb } from './helpers.js'

const db = testDb(env)

/** A café with a manager, a staff member, a paired register, and a staff profile for the barista. */
async function setup(opts: { timezone?: string } = {}) {
  const ctx = await cafe()
  const owner = ctx.api
  let store = ctx.store
  if (opts.timezone) {
    store = (
      await owner.post('/stores', {
        name: 'Bar',
        slug: 'bar',
        currency: 'USD',
        timezone: opts.timezone,
      })
    ).body
  }
  const manager = await ctx.t.member('MANAGER')
  const barista = await ctx.t.member('STAFF')
  const created = await owner.post('/terminals', { storeId: store.id, name: 'Front', code: 'T1' })
  const paired = await call(null, 'POST', '/v1/terminal/pair', {
    pairingCode: created.body.pairingCode,
  })
  const reg = ctx.t.as({ bearer: paired.body.token })
  const profile = (
    await owner.post('/staff', {
      displayName: 'Ana',
      storeIds: [store.id],
      membershipId: barista.membershipId,
    })
  ).body
  return {
    ...ctx,
    store,
    owner,
    manager,
    barista,
    reg,
    profile,
    terminalId: created.body.terminal.id as string,
  }
}

const push = (reg: any, mutations: unknown[]) => reg.post('/sync/push', { mutations })
const punch = (staffProfileId: string, kind: string, at: string, id = uuidv7()) => ({
  id,
  clientTs: at,
  type: 'clock.event',
  payload: { staffProfileId, kind, at },
})

describe('staff profiles and PINs', () => {
  it('manages profiles; pay is for owners unless managers are allowed', async () => {
    const { owner, t, manager, profile, store } = await setup()
    expect(profile).toMatchObject({ displayName: 'Ana', hasPin: false, payRate: null })
    expect(
      (
        await owner.put(`/staff/${profile.id}/pay-rate`, {
          rateMinor: 450,
          effectiveFrom: '2026-01-01',
        })
      ).body.payRate,
    ).toMatchObject({ rateMinor: 450, currency: 'USD' })
    const asManager = t.as(manager.caller)
    const seen = (await asManager.get('/staff')).body.data.find((s: any) => s.id === profile.id)
    expect(seen).not.toHaveProperty('payRate')
    expect((await asManager.put(`/staff/${profile.id}/pay-rate`, { rateMinor: 1 })).status).toBe(
      403,
    )
    await owner.patch('', { managersSeePay: true })
    expect((await asManager.get(`/staff/${profile.id}`)).body.payRate.rateMinor).toBe(450)
    // A barista without a sign-in: no member link.
    const noLogin = await asManager.post('/staff', { displayName: 'Beto', storeIds: [store.id] })
    expect(noLogin.body).toMatchObject({ membershipId: null })
    // A member can only be linked once.
    const dup = await owner.post('/staff', {
      displayName: 'X',
      storeIds: [store.id],
      membershipId: profile.membershipId,
    })
    expect(dup.status).toBe(409)
  })

  it('PINs are unique per business; people set their own when linked', async () => {
    const { owner, t, barista, manager, profile, store } = await setup()
    const other = (await owner.post('/stores', { name: 'Two', slug: 'two', currency: 'USD' })).body
    const beto = (await owner.post('/staff', { displayName: 'Beto', storeIds: [other.id] })).body
    expect(
      (await t.as(barista.caller).put(`/staff/${profile.id}/pin`, { pin: '1357' })).status,
    ).toBe(204)
    expect((await t.as(barista.caller).put(`/staff/${beto.id}/pin`, { pin: '2468' })).status).toBe(
      403,
    )
    // Another store, same business: still taken.
    expect((await t.as(manager.caller).put(`/staff/${beto.id}/pin`, { pin: '1357' })).status).toBe(
      409,
    )
    expect((await t.as(manager.caller).put(`/staff/${beto.id}/pin`, { pin: '2468' })).status).toBe(
      204,
    )
    expect((await owner.get(`/staff/${profile.id}`)).body.hasPin).toBe(true)
    const me = await call(barista.caller, 'GET', '/v1/me')
    expect(me.body.memberships[0]).toMatchObject({ hasPin: true, staffProfileId: profile.id })
    expect(store.id).toBeTruthy()
  })

  it('locks PIN entry after 5 wrong PINs, at a register and on the web', async () => {
    const { owner, reg, profile, store } = await setup()
    await owner.put(`/staff/${profile.id}/pin`, { pin: '1357' })
    const ok = await reg.post('/sync/pin', { pin: '1357' })
    expect(ok.body).toMatchObject({
      id: profile.id,
      displayName: 'Ana',
      role: 'STAFF',
      active: true,
    })
    for (let i = 0; i < 4; i++)
      expect((await reg.post('/sync/pin', { pin: '0000' })).status).toBe(403)
    expect((await reg.post('/sync/pin', { pin: '0000' })).status).toBe(423)
    expect((await reg.post('/sync/pin', { pin: '1357' })).status).toBe(423)

    const web = (pin: string) =>
      owner.post('/clock', { id: uuidv7(), pin, storeId: store.id, kind: 'CLOCK_IN' })
    for (let i = 0; i < 4; i++) expect((await web('9999')).body.error.code).toBe('invalid_pin')
    expect((await web('9999')).status).toBe(423)
    expect((await web('1357')).status).toBe(423)
  })

  it('sends registers the staff feed with PIN digests', async () => {
    const { owner, reg, profile } = await setup()
    await owner.put(`/staff/${profile.id}/pin`, { pin: '1357' })
    let entry: any
    for (let i = 0; i < 50 && !entry?.data?.pinDigest; i++) {
      let cursor: string | undefined
      let more = true
      while (more) {
        const page = await reg.get(`/sync/pull?limit=500${cursor ? `&cursor=${cursor}` : ''}`)
        entry =
          page.body.changes.find((c: any) => c.entity === 'staff' && c.id === profile.id) ?? entry
        cursor = page.body.cursor
        more = page.body.hasMore
      }
      if (!entry?.data?.pinDigest) await new Promise((r) => setTimeout(r, 100))
    }
    const digest = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(`${profile.id}:1357`),
    )
    const hex = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('')
    expect(entry.data).toEqual({
      id: profile.id,
      displayName: 'Ana',
      role: 'STAFF',
      active: true,
      pinDigest: hex,
    })
  })
})

describe('time clock', () => {
  it('clocks in, takes a break and clocks out at the web register; retries never double', async () => {
    const { owner, profile, store } = await setup()
    await owner.put(`/staff/${profile.id}/pin`, { pin: '1357' })
    const send = (kind: string, id = uuidv7()) =>
      owner.post('/clock', { id, pin: '1357', storeId: store.id, kind })
    const inId = uuidv7()
    const clockIn = await send('CLOCK_IN', inId)
    expect(clockIn.body).toMatchObject({
      staff: { id: profile.id, displayName: 'Ana' },
      event: { kind: 'CLOCK_IN', source: 'WEB' },
      shift: { endAt: null },
    })
    expect((await send('CLOCK_IN', inId)).body.event.id).toBe(inId) // a retry
    await send('BREAK_START')
    await send('BREAK_END')
    const out = await send('CLOCK_OUT')
    expect(out.body.shift).toMatchObject({ id: inId, flags: [] })
    expect(out.body.shift.endAt).not.toBeNull()
    expect(await db.client.clockEvent.count({ where: { staffProfileId: profile.id } })).toBe(4)
  })

  it('applies offline punches once and attributes offline sales to the person', async () => {
    const { reg, profile, owner, t } = await setup()
    const day = '2026-12-02'
    const batch = [
      punch(profile.id, 'CLOCK_IN', `${day}T14:00:00Z`),
      punch(profile.id, 'BREAK_START', `${day}T17:00:00Z`),
      punch(profile.id, 'BREAK_END', `${day}T17:30:00Z`),
      punch(profile.id, 'CLOCK_OUT', `${day}T22:00:00Z`),
    ]
    expect((await push(reg, batch)).body.results.map((r: any) => r.status)).toEqual([
      'APPLIED',
      'APPLIED',
      'APPLIED',
      'APPLIED',
    ])
    expect((await push(reg, batch)).body.results.map((r: any) => r.status)).toEqual([
      'DUPLICATE',
      'DUPLICATE',
      'DUPLICATE',
      'DUPLICATE',
    ])
    const cards = await owner.get(`/timecards?date=${day}`)
    const ana = cards.body.timecards.find((c: any) => c.staff.id === profile.id)
    expect(ana.shifts).toMatchObject([
      { businessDay: day, breakMinutes: 30, workedMinutes: 450, flags: [] },
    ])
    expect(ana.workedMinutes).toBe(450)

    const orderId = uuidv7()
    await push(reg, [
      {
        id: uuidv7(),
        clientTs: `${day}T15:00:00Z`,
        type: 'order.open',
        payload: { orderId },
        actorStaffId: profile.id,
      },
    ])
    const order = await owner.get(`/orders/${orderId}`)
    expect(order.body.staffProfileId).toBe(profile.id)
    expect(order.body.openedBy).toMatch(new RegExp(`^staff:${profile.id}@terminal:`))
    expect(t).toBeTruthy()
  })

  it("puts a shift across midnight on the business day it started, in the store's time zone", async () => {
    const { reg, profile, owner } = await setup({ timezone: 'America/El_Salvador' })
    // 22:00 on Dec 2 to 02:30 on Dec 3 local (UTC-6).
    await push(reg, [
      punch(profile.id, 'CLOCK_IN', '2026-12-03T04:00:00Z'),
      punch(profile.id, 'CLOCK_OUT', '2026-12-03T08:30:00Z'),
    ])
    const cards = await owner.get('/timecards?date=2026-12-02')
    const ana = cards.body.timecards.find((c: any) => c.staff.id === profile.id)
    expect(ana.shifts).toMatchObject([{ businessDay: '2026-12-02', workedMinutes: 270 }])
  })

  it('flags problems', async () => {
    const { reg, profile, owner } = await setup()
    await push(reg, [
      punch(profile.id, 'CLOCK_OUT', '2026-11-01T10:00:00Z'), // no clock-in
      punch(profile.id, 'CLOCK_IN', '2026-11-02T08:00:00Z'), // never clocked out
      punch(profile.id, 'CLOCK_IN', '2026-11-03T08:00:00Z'),
      punch(profile.id, 'CLOCK_OUT', '2026-11-03T12:00:00Z'),
    ])
    const cards = await owner.get('/timecards?date=2026-11-02')
    const shifts = cards.body.timecards.find((c: any) => c.staff.id === profile.id).shifts
    expect(shifts[0].flags).toEqual(expect.arrayContaining(['OPEN_PAST_DAY_END', 'TOO_LONG']))
    // The forgotten clock-out is the problem; the next shift is fine.
    expect(shifts[1].flags).toEqual([])
    const before = await owner.get('/timecards?date=2026-11-01')
    const card = before.body.timecards.find((c: any) => c.staff.id === profile.id)
    expect(card.shifts[0].flags).toEqual(['OUT_WITHOUT_IN'])
    // Only the period's own punches.
    expect(card.events.map((e: any) => e.at)).toEqual(['2026-11-01T10:00:00.000Z'])
  })
})

describe('timecards', () => {
  it('corrects without overwriting, approves, locks, reopens, all audited', async () => {
    const { reg, profile, owner, t, manager } = await setup()
    const inId = uuidv7()
    await push(reg, [punch(profile.id, 'CLOCK_IN', '2026-12-07T14:00:00Z', inId)])
    const m = t.as(manager.caller)
    // Approving with an open shift is refused.
    expect((await m.post('/timecards/approve', { date: '2026-12-07' })).status).toBe(409)
    // Add the missing clock-out, then move the clock-in.
    await m.post('/timecards/corrections', {
      action: 'add',
      staffProfileId: profile.id,
      storeId: profile.storeIds[0],
      kind: 'CLOCK_OUT',
      at: '2026-12-07T22:00:00Z',
      reason: 'Forgot',
    })
    const adjusted = await m.post('/timecards/corrections', {
      action: 'adjust',
      eventId: inId,
      at: '2026-12-07T15:00:00Z',
      reason: 'Started late',
    })
    expect(adjusted.status).toBe(201)
    let card = (await m.get('/timecards?date=2026-12-07')).body.timecards.find(
      (c: any) => c.staff.id === profile.id,
    )
    expect(card.workedMinutes).toBe(420)
    const original = card.events.find((e: any) => e.id === inId)
    expect(original).toMatchObject({ superseded: true, at: '2026-12-07T14:00:00.000Z' })
    expect(card.events.filter((e: any) => e.source === 'CORRECTION')).toHaveLength(2)
    const audit = await owner.get(`/audit-log?subjectId=${adjusted.body.id}`)
    expect(audit.body.data[0]).toMatchObject({
      action: 'clock.corrected',
      details: {
        before: '2026-12-07T14:00:00.000Z',
        after: '2026-12-07T15:00:00.000Z',
        reason: 'Started late',
      },
    })

    const approved = await m.post('/timecards/approve', {
      date: '2026-12-07',
      staffProfileIds: [profile.id],
    })
    card = approved.body.timecards.find((c: any) => c.staff.id === profile.id)
    expect(card.status).toBe('APPROVED')
    const locked = await m.post('/timecards/corrections', {
      action: 'void',
      eventId: adjusted.body.id,
    })
    expect(locked.status).toBe(409)
    expect(
      (await push(reg, [punch(profile.id, 'CLOCK_IN', '2026-12-08T14:00:00Z')])).body.results[0]
        .status,
    ).toBe('REJECTED')
    expect(
      (await m.post('/timecards/reopen', { date: '2026-12-07', staffProfileId: profile.id }))
        .status,
    ).toBe(400)
    const reopened = await m.post('/timecards/reopen', {
      date: '2026-12-07',
      staffProfileId: profile.id,
      reason: 'Wrong break',
    })
    expect(reopened.body.timecards.find((c: any) => c.staff.id === profile.id).status).toBe(
      'REOPENED',
    )
    expect(
      (await m.post('/timecards/corrections', { action: 'void', eventId: adjusted.body.id }))
        .status,
    ).toBe(201)
    const actions = (await owner.get('/audit-log')).body.data.map((e: any) => e.action)
    expect(actions).toEqual(
      expect.arrayContaining(['timecard.approved', 'timecard.reopened', 'clock.corrected']),
    )
  })

  it('shows staff only their own hours, and pay only to owners', async () => {
    const { reg, profile, owner, t, barista, manager, store } = await setup()
    const beto = (await owner.post('/staff', { displayName: 'Beto', storeIds: [store.id] })).body
    await owner.put(`/staff/${profile.id}/pay-rate`, {
      rateMinor: 600,
      effectiveFrom: '2026-01-01',
    })
    await push(reg, [
      punch(profile.id, 'CLOCK_IN', '2026-12-14T14:00:00Z'),
      punch(profile.id, 'CLOCK_OUT', '2026-12-14T16:00:00Z'),
      punch(beto.id, 'CLOCK_IN', '2026-12-14T14:00:00Z'),
      punch(beto.id, 'CLOCK_OUT', '2026-12-14T15:00:00Z'),
    ])
    const mine = await t.as(barista.caller).get('/timecards?date=2026-12-14')
    expect(mine.body.timecards.map((c: any) => c.staff.displayName)).toEqual(['Ana'])
    expect(mine.body.timecards[0]).not.toHaveProperty('pay')
    expect(
      (await t.as(barista.caller).get(`/timecards?date=2026-12-14&staffProfileId=${beto.id}`)).body
        .timecards,
    ).toEqual([])
    expect((await t.as(barista.caller).get('/staff')).status).toBe(403)
    const asManager = await t.as(manager.caller).get('/timecards?date=2026-12-14')
    expect(asManager.body.timecards).toHaveLength(2)
    expect(asManager.body.timecards[0]).not.toHaveProperty('pay')
    const asOwner = await owner.get('/timecards?date=2026-12-14')
    expect(asOwner.body.timecards.find((c: any) => c.staff.id === profile.id).pay).toEqual({
      grossMinor: 1200,
      currency: 'USD',
    })
  })

  it('exports approved hours as CSV whose totals match the timecards', async () => {
    const { reg, profile, owner, store } = await setup()
    await owner.put(`/staff/${profile.id}/pay-rate`, {
      rateMinor: 600,
      effectiveFrom: '2026-01-01',
    })
    await owner.put(`/staff/${profile.id}/pay-rate`, {
      rateMinor: 900,
      effectiveFrom: '2026-12-23',
    })
    await push(reg, [
      punch(profile.id, 'CLOCK_IN', '2026-12-22T14:00:00Z'),
      punch(profile.id, 'CLOCK_OUT', '2026-12-22T18:30:00Z'),
      punch(profile.id, 'CLOCK_IN', '2026-12-23T14:00:00Z'),
      punch(profile.id, 'CLOCK_OUT', '2026-12-23T16:00:00Z'),
    ])
    const idle = (await owner.post('/staff', { displayName: 'Idle', storeIds: [store.id] })).body
    await owner.post('/timecards/approve', { date: '2026-12-22' })
    const cards = (await owner.get('/timecards?date=2026-12-22')).body.timecards
    // "Approve all" leaves people who didn't work alone.
    expect(cards.find((c: any) => c.staff.id === idle.id).status).toBe('OPEN')
    const ana = cards.find((c: any) => c.staff.id === profile.id)
    expect(ana.workedMinutes).toBe(390)
    expect(ana.pay).toEqual({ grossMinor: 4500, currency: 'USD' }) // 4.5h at 6.00, 2h at 9.00
    const csv = await fetchCsv(owner, '/timecards/export?date=2026-12-22')
    const rows = csv
      .trim()
      .split('\n')
      .map((r) => r.split(','))
    expect(rows[0]).toEqual([
      'type',
      'staff_id',
      'staff_name',
      'store',
      'business_day',
      'start_local',
      'end_local',
      'break_minutes',
      'worked_hours',
      'rate_per_hour',
      'currency',
      'gross',
    ])
    const shifts = rows.filter((r) => r[0] === 'shift' && r[1] === profile.id)
    expect(shifts.map((r) => [r[4], r[8], r[9], r[11]])).toEqual([
      ['2026-12-22', '4.50', '6.00', '27.00'],
      ['2026-12-23', '2.00', '9.00', '18.00'],
    ])
    const total = rows.find((r) => r[0] === 'total' && r[1] === profile.id)
    expect(total?.[8]).toBe((ana.workedMinutes / 60).toFixed(2))
    expect(total?.[11]).toBe((ana.pay.grossMinor / 100).toFixed(2))
  })

  it('lists shifts over a range, and assistants propose corrections a manager applies', async () => {
    const { reg, profile, owner, t, barista, manager } = await setup()
    await push(reg, [
      punch(profile.id, 'CLOCK_IN', '2026-12-14T14:00:00Z'),
      punch(profile.id, 'CLOCK_OUT', '2026-12-14T16:00:00Z'),
      punch(profile.id, 'CLOCK_IN', '2026-12-15T14:00:00Z'),
    ])
    const range = await owner.get('/shifts?from=2026-12-14&to=2026-12-15')
    expect(range.body.data.map((s: any) => [s.businessDay, s.staffName, s.endAt === null])).toEqual(
      [
        ['2026-12-14', 'Ana', false],
        ['2026-12-15', 'Ana', true],
      ],
    )
    expect((await owner.get('/shifts?from=2026-01-01&to=2026-12-31')).status).toBe(400)
    expect(
      (await t.as(barista.caller).get('/shifts?from=2026-12-14&to=2026-12-15')).body.data,
    ).toHaveLength(2)

    const open = range.body.data[1]
    const m = t.as(manager.caller)
    const fix = {
      change: {
        operation: 'timecard.correct',
        correction: {
          action: 'add',
          staffProfileId: profile.id,
          storeId: open.storeId,
          kind: 'CLOCK_OUT',
          at: '2026-12-15T18:00:00Z',
          reason: 'Forgot to clock out',
        },
      },
    }
    const denied = await t.as(barista.caller).post('/proposals', fix)
    expect(denied.status, JSON.stringify(denied.body)).toBe(403)
    const p = await m.post('/proposals', fix)
    expect(p.status).toBe(201)
    expect(p.body.summary).toBe('Add a clock out for "Ana"')
    expect((await m.post(`/proposals/${p.body.id}/apply`)).body.status).toBe('APPLIED')
    const after = await owner.get('/shifts?from=2026-12-15&to=2026-12-15')
    expect(after.body.data[0].workedMinutes).toBe(240)
  })
})

const fetchCsv = (api: { raw(p: string): Promise<string> }, path: string) => api.raw(path)
