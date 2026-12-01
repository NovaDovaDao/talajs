import { z } from 'zod'
import { Id } from '../ids.js'
import { Currency, NonNegativeMinorUnits } from '../money.js'
import { Name, Timestamp } from './common.js'
import { Pin } from './tenancy.js'

const LocalDate = z.iso.date()

/** A pay rate (per hour, minor units), applying from a business day on. */
export const PayRate = z
  .object({ rateMinor: z.number().int(), currency: z.string(), effectiveFrom: z.string() })
  .meta({ id: 'PayRate' })
export type PayRate = z.infer<typeof PayRate>

/**
 * Someone who works shifts. `payRate` is present only for callers allowed to see pay (owners,
 * and managers when the business allows it).
 */
export const StaffProfile = z
  .object({
    id: Id,
    displayName: z.string(),
    storeIds: z.array(Id),
    /** The member this person signs in as, if any (then they see their own hours). */
    membershipId: Id.nullable(),
    hasPin: z.boolean(),
    archivedAt: Timestamp.nullable(),
    createdAt: Timestamp,
    updatedAt: Timestamp,
    payRate: PayRate.nullable().optional(),
  })
  .meta({ id: 'StaffProfile' })
export type StaffProfile = z.infer<typeof StaffProfile>

export const CreateStaffProfile = z
  .object({
    id: Id.optional(),
    displayName: Name,
    storeIds: z.array(Id).min(1, 'Choose at least one store'),
    membershipId: Id.nullable().default(null),
  })
  .meta({ id: 'CreateStaffProfile' })
export type CreateStaffProfile = z.infer<typeof CreateStaffProfile>

export const UpdateStaffProfile = z
  .object({
    displayName: Name.optional(),
    storeIds: z.array(Id).min(1).optional(),
    membershipId: Id.nullable().optional(),
  })
  .meta({ id: 'UpdateStaffProfile' })
export type UpdateStaffProfile = z.infer<typeof UpdateStaffProfile>

export const SetPayRate = z
  .object({
    rateMinor: NonNegativeMinorUnits,
    currency: Currency.optional(),
    /** The business day it applies from; default today. */
    effectiveFrom: LocalDate.optional(),
  })
  .meta({ id: 'SetPayRate' })
export type SetPayRate = z.infer<typeof SetPayRate>

export const StaffPin = z.object({ pin: Pin }).meta({ id: 'StaffPin' })
export type StaffPin = z.infer<typeof StaffPin>

// ── clock ────────────────────────────────────────────────────────────────────

export const ClockEventKind = z.enum(['CLOCK_IN', 'BREAK_START', 'BREAK_END', 'CLOCK_OUT'])
export type ClockEventKind = z.infer<typeof ClockEventKind>

export const ClockEvent = z
  .object({
    id: Id,
    staffProfileId: Id,
    storeId: Id,
    terminalId: Id.nullable(),
    kind: ClockEventKind,
    at: Timestamp,
    recordedAt: Timestamp,
    source: z.enum(['REGISTER', 'WEB', 'CORRECTION']),
    /** For corrections: the event this one replaces or voids. */
    correctsId: Id.nullable(),
    voids: z.boolean(),
    actor: z.string(),
    reason: z.string().nullable(),
    /** Replaced or voided by a later correction: shown struck through. */
    superseded: z.boolean(),
  })
  .meta({ id: 'ClockEvent' })
export type ClockEvent = z.infer<typeof ClockEvent>

/** A punch from the admin's web register: the PIN picks the person. */
export const ClockPunch = z
  .object({
    /** Client-generated: retrying the same punch never doubles it. */
    id: Id,
    pin: Pin,
    storeId: Id,
    kind: ClockEventKind,
  })
  .meta({ id: 'ClockPunch' })
export type ClockPunch = z.infer<typeof ClockPunch>

export const ShiftFlag = z.enum([
  /** Still open after the business day ended. */
  'OPEN_PAST_DAY_END',
  /** Longer than the business's maximum shift. */
  'TOO_LONG',
  /** Overlaps another shift of the same person. */
  'OVERLAP',
  /** A clock-out without a clock-in. */
  'OUT_WITHOUT_IN',
  /** A break started and never ended. */
  'BREAK_OPEN',
])
export type ShiftFlag = z.infer<typeof ShiftFlag>

export const Shift = z
  .object({
    id: Id,
    staffProfileId: Id,
    storeId: Id,
    startAt: Timestamp,
    endAt: Timestamp.nullable(),
    breakMinutes: z.number().int(),
    workedMinutes: z.number().int(),
    /** The store's business day the shift started on. */
    businessDay: z.string(),
    flags: z.array(ShiftFlag),
    breaks: z.array(z.object({ start: Timestamp, end: Timestamp.nullable() })),
  })
  .meta({ id: 'Shift' })
export type Shift = z.infer<typeof Shift>

export const PunchResult = z
  .object({
    staff: z.object({ id: Id, displayName: z.string() }),
    event: ClockEvent,
    /** The shift this punch belongs to (open after a clock-in, closed with its total after a clock-out). */
    shift: Shift.nullable(),
  })
  .meta({ id: 'PunchResult' })
export type PunchResult = z.infer<typeof PunchResult>

// ── timecards ────────────────────────────────────────────────────────────────

export const PayPeriodKind = z.enum(['WEEKLY', 'BIWEEKLY', 'SEMI_MONTHLY'])
export type PayPeriodKind = z.infer<typeof PayPeriodKind>

export const PeriodQuery = z.object({
  /** Any business day in the period; default today in the first store's time zone. */
  date: LocalDate.optional(),
  storeId: Id.optional(),
  staffProfileId: Id.optional(),
})
export type PeriodQuery = z.infer<typeof PeriodQuery>

export const Timecard = z
  .object({
    staff: z.object({ id: Id, displayName: z.string() }),
    periodStart: z.string(),
    periodEnd: z.string(),
    status: z.enum(['OPEN', 'APPROVED', 'REOPENED']),
    approvedAt: Timestamp.nullable(),
    approvedBy: z.string().nullable(),
    shifts: z.array(Shift),
    events: z.array(ClockEvent),
    workedMinutes: z.number().int(),
    breakMinutes: z.number().int(),
    flags: z.number().int(),
    /** Present only for callers allowed to see pay. */
    pay: z.object({ grossMinor: z.number().int(), currency: z.string() }).nullable().optional(),
  })
  .meta({ id: 'Timecard' })
export type Timecard = z.infer<typeof Timecard>

export const Timecards = z
  .object({
    payPeriod: PayPeriodKind,
    periodStart: z.string(),
    periodEnd: z.string(),
    timecards: z.array(Timecard),
  })
  .meta({ id: 'Timecards' })
export type Timecards = z.infer<typeof Timecards>

/** A manager's correction, recorded as a new event; the original stays. */
export const CorrectTimecard = z
  .discriminatedUnion('action', [
    z.object({
      action: z.literal('adjust'),
      eventId: Id,
      at: Timestamp,
      reason: z.string().max(500).optional(),
    }),
    z.object({ action: z.literal('void'), eventId: Id, reason: z.string().max(500).optional() }),
    z.object({
      action: z.literal('add'),
      staffProfileId: Id,
      storeId: Id,
      kind: ClockEventKind,
      at: Timestamp,
      reason: z.string().max(500).optional(),
    }),
  ])
  .meta({ id: 'CorrectTimecard' })
export type CorrectTimecard = z.infer<typeof CorrectTimecard>

export const ApproveTimecards = z
  .object({
    /** Any business day in the period. */
    date: LocalDate,
    /** Omit to approve everyone's timecard for the period. */
    staffProfileIds: z.array(Id).optional(),
  })
  .meta({ id: 'ApproveTimecards' })
export type ApproveTimecards = z.infer<typeof ApproveTimecards>

export const ReopenTimecard = z
  .object({ date: LocalDate, staffProfileId: Id, reason: z.string().min(1).max(500) })
  .meta({ id: 'ReopenTimecard' })
export type ReopenTimecard = z.infer<typeof ReopenTimecard>

export const WhoIsWorking = z
  .object({
    at: Timestamp,
    working: z.array(
      z.object({
        staff: z.object({ id: Id, displayName: z.string() }),
        storeId: Id,
        since: Timestamp,
        onBreak: z.boolean(),
      }),
    ),
  })
  .meta({ id: 'WhoIsWorking' })
export type WhoIsWorking = z.infer<typeof WhoIsWorking>
