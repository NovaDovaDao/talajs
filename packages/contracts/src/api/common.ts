import { z } from 'zod'
import { Id } from '../ids.js'

/** ISO 8601 timestamp, as serialised in API responses. */
export const Timestamp = z.iso.datetime({ offset: true })

export const Slug = z
  .string()
  .min(1)
  .max(64)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Lower-case letters, digits and single dashes')

export const Name = z.string().trim().min(1).max(200)

/** A BCP 47 language tag (`es`, `es-SV`), stored in its canonical form. */
export const Locale = z
  .string()
  .trim()
  .min(2)
  .max(35)
  .transform((tag, ctx) => {
    try {
      const canonical = Intl.getCanonicalLocales(tag)[0]
      if (canonical) return canonical
    } catch {
      // reported below
    }
    ctx.addIssue({ code: 'custom', message: 'Use a language tag, like "es" or "es-SV"' })
    return z.NEVER
  })
  .meta({ id: 'Locale', type: 'string', example: 'es-SV' })

/** Stored and compared lower-cased. */
export const Email = z
  .email()
  .max(320)
  .transform((e) => e.toLowerCase())

export const ListQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  /** Opaque: the last id of the previous page. */
  cursor: Id.optional(),
  includeArchived: z.stringbool().default(false),
})
export type ListQuery = z.infer<typeof ListQuery>

/** Case-insensitive name search, e.g. `?q=espresso` finds "Espresso beans (Bourbon)". */
export const NameSearchQuery = z.object({ q: z.string().trim().min(1).max(100).optional() })

export function Page<T extends z.ZodType>(item: T) {
  return z.object({ data: z.array(item), nextCursor: Id.nullable() })
}

/** A page whose cursor is opaque text (lists sorted by something other than id). */
export function CursorPage<T extends z.ZodType>(item: T) {
  return z.object({ data: z.array(item), nextCursor: z.string().nullable() })
}

/** Opaque: from the previous page's `nextCursor`. */
export const Cursor = z.string().min(1).max(500)

export const ErrorCode = z.enum([
  'validation_error',
  'unauthenticated',
  'forbidden',
  'not_found',
  'conflict',
  'invalid_reference',
  'insufficient_stock',
  /** The order changed since `expectedVersion`. */
  'version_conflict',
  /** The resource isn't in a state that allows this, e.g. adding lines to a completed order. */
  'invalid_state',
  /** The order can't be completed until it's paid. */
  'balance_due',
  /** The item is archived or not sold in this store. */
  'item_unavailable',
  /** Accepting an invitation needs a signed-in identity with the invited email, verified. */
  'email_mismatch',
  'email_unverified',
  /** The invitation was accepted, revoked or has expired. */
  'invitation_invalid',
  /** Wrong PIN, or the register's PIN entry is locked after too many wrong PINs. */
  'invalid_pin',
  'pin_locked',
  'too_many_requests',
  /** A proposal can't be applied yet: the business requires approval in the admin. */
  'approval_required',
  /** The thing a proposal changes was changed by someone else since; propose again. */
  'target_changed',
  /** The payment module isn't set up, is disabled, or needs funds. */
  'payment_unavailable',
  /** A wallet doesn't hold enough to pay or refund; the message says how much is missing. */
  'insufficient_funds',
  /** The tax authority's rules refuse the document (the message says why), e.g. missing tax details. */
  'fiscal_error',
  /** The tax authority didn't answer; try again shortly. */
  'fiscal_unavailable',
  /** The store isn't taking online orders now (paused, closed, or no way to pay online). */
  'not_accepting',
  /** A refund through the payment module failed; the message says what to do. */
  'refund_failed',
  /** The upload isn't a picture Tala accepts (JPEG, PNG, WebP or AVIF). */
  'unsupported_image',
  /** The upload is over the size limit; the message says what it is. */
  'too_large',
  /** The deployment doesn't have this feature set up (e.g. no image storage). */
  'not_configured',
  'internal_error',
])
export type ErrorCode = z.infer<typeof ErrorCode>

export const ErrorBody = z
  .object({
    error: z.object({
      code: ErrorCode,
      message: z.string(),
      details: z.unknown().optional(),
      /**
       * For texts a customer reads (the shop API): a key in the shop's message catalog
       * (`@talajs/contracts/i18n`), to show `message` in the customer's language.
       */
      messageCode: z.string().optional(),
      /** The values `messageCode`'s message needs. */
      messageValues: z.record(z.string(), z.union([z.string(), z.number(), z.null()])).optional(),
    }),
  })
  .meta({ id: 'Error' })
export type ErrorBody = z.infer<typeof ErrorBody>

export const TenantParams = z.object({ tenantId: Id })
export const TenantResourceParams = z.object({ tenantId: Id, id: Id })
