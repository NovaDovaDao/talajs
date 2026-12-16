import { describe, expect, it } from 'vitest'
import { business, call, connect, mcpClient, person } from './helpers.js'

/**
 * Ana worked 14:00 to 18:00 El Salvador time on 2026-11-10 and clocked in an hour ago. The
 * fixed shift is weeks before any run, so it never shares a pay period with today's open one
 * (hours_summary reports the whole pay period).
 */
async function withHours() {
  const b = await business()
  const ana = (await b.op('POST', '/staff', { displayName: 'Ana', storeIds: [b.store.id] })).json
  await b.op('PUT', `/staff/${ana.id}/pay-rate`, { rateMinor: 600, effectiveFrom: '2026-01-01' })
  const add = (kind: string, at: string) =>
    b.op('POST', '/timecards/corrections', {
      action: 'add',
      staffProfileId: ana.id,
      storeId: b.store.id,
      kind,
      at,
    })
  await add('CLOCK_IN', '2026-11-10T20:00:00Z')
  await add('CLOCK_OUT', '2026-11-11T00:00:00Z')
  await add('CLOCK_IN', new Date(Date.now() - 3_600_000).toISOString())
  return { ...b, ana }
}

describe('staff tools', () => {
  it('answers who is working, shifts and hours, with pay only for owners', async () => {
    const b = await withHours()
    const manager = await mcpClient(await connect(await person([b.tenantId], 'MANAGER')))
    const owner = await mcpClient(await connect(await person([b.tenantId], 'OWNER')))
    const staff = await mcpClient(await connect(await person([b.tenantId], 'STAFF')))

    expect((await staff.listTools()).tools.map((t) => t.name)).not.toContain('who_is_working')

    const working = await call(manager, 'who_is_working')
    expect(working.data.working).toMatchObject([{ staff: 'Ana', onBreak: false }])

    const shifts = await call(manager, 'list_shifts', { from: '2026-11-10', to: '2026-11-10' })
    expect(shifts.data.shifts).toMatchObject([
      {
        staff: 'Ana',
        businessDay: '2026-11-10',
        start: '2026-11-10 14:00 -06:00',
        end: '2026-11-10 18:00 -06:00',
        workedHours: 4,
      },
    ])

    const summary = { date: '2026-11-10', staffProfileId: b.ana.id }
    const asManager = await call(manager, 'hours_summary', summary)
    expect(asManager.data.people[0]).toMatchObject({ staff: 'Ana', workedHours: 4, shifts: 1 })
    expect(asManager.data.people[0]).not.toHaveProperty('grossPay')
    expect(asManager.data.people[0].punches.map((p: any) => p.kind)).toEqual([
      'CLOCK_IN',
      'CLOCK_OUT',
    ])
    const asOwner = await call(owner, 'hours_summary', summary)
    expect(asOwner.data.people[0].grossPay).toEqual({ minor: 2400, formatted: '$24.00' })

    // A staff member without a linked profile sees nobody's hours.
    expect((await call(staff, 'hours_summary', summary)).data.people).toEqual([])
  })

  it('proposes a timecard correction that applies after a yes', async () => {
    const b = await withHours()
    const manager = await mcpClient(await connect(await person([b.tenantId], 'MANAGER')))
    const { data } = await call(manager, 'hours_summary', {
      date: '2026-11-10',
      staffProfileId: b.ana.id,
    })
    const out = data.people[0].punches.find((p: any) => p.kind === 'CLOCK_OUT')

    const proposed = await call(manager, 'propose_timecard_correction', {
      action: 'adjust',
      eventId: out.eventId,
      at: '2026-11-10T18:30:00-06:00',
      reason: 'Closed late',
    })
    expect(proposed.isError, JSON.stringify(proposed.data)).toBe(false)
    expect(proposed.data).toMatchObject({
      summary: 'Move "Ana"\'s clock out',
      changes: [
        { field: 'CLOCK_OUT', before: '2026-11-10 18:00 -06:00', after: '2026-11-10 18:30 -06:00' },
      ],
    })
    const before = await call(manager, 'list_shifts', { from: '2026-11-10', to: '2026-11-10' })
    expect(before.data.shifts[0].workedHours).toBe(4)

    const applied = await call(manager, 'apply_proposal', { proposalId: proposed.data.proposalId })
    expect(applied.data.status).toBe('APPLIED')
    const after = await call(manager, 'list_shifts', { from: '2026-11-10', to: '2026-11-10' })
    expect(after.data.shifts[0].workedHours).toBe(4.5)
  })
})
