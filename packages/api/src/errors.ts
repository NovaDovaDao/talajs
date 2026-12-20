import {
  createTranslator,
  type ErrorBody,
  type ErrorCode,
  type ShopMessageKey,
} from '@talajs/contracts'
import { TenantScopeError } from '@talajs/db'
import type { Context } from 'hono'
import { HTTPException } from 'hono/http-exception'
import type { ContentfulStatusCode } from 'hono/utils/http-status'

type MessageValues = Record<string, string | number | null>

export class HttpError extends Error {
  override name = 'HttpError'
  /** A key in the shop's message catalog, for texts customers read (see `textError`). */
  messageCode?: ShopMessageKey
  messageValues?: MessageValues
  constructor(
    readonly status: ContentfulStatusCode,
    readonly code: ErrorCode,
    message: string,
    readonly details?: unknown,
  ) {
    super(message)
  }
}

const english = createTranslator('en')

/**
 * An error a customer may read (the shop API and what it calls): its message is the catalog's
 * English for `messageCode`, and the response carries the code and values so the widget and
 * pages can show it in the customer's language (docs/design/shop-i18n.md).
 */
export function textError(
  status: ContentfulStatusCode,
  code: ErrorCode,
  messageCode: ShopMessageKey,
  values?: MessageValues,
  details?: unknown,
) {
  const error = new HttpError(
    status,
    code,
    english.code(messageCode, values) ?? messageCode,
    details,
  )
  error.messageCode = messageCode
  if (values) error.messageValues = values
  return error
}

/** The catalog's English for a key, e.g. for a `message` field next to a `messageCode`. */
export const englishText = (key: ShopMessageKey, values?: MessageValues) =>
  english.code(key, values) ?? key

export const notFound = (what: string) => new HttpError(404, 'not_found', `${what} not found`)
export const forbidden = (message = 'Not allowed') => new HttpError(403, 'forbidden', message)
export const conflict = (message: string, details?: unknown) =>
  new HttpError(409, 'conflict', message, details)

interface PrismaLikeError {
  name: string
  code?: string
  message: string
  meta?: Record<string, unknown>
}

function isPrismaError(e: unknown): e is PrismaLikeError {
  return e instanceof Error && e.name.startsWith('PrismaClient')
}

/** Translate known failures into API errors; everything else is a 500. */
export function toHttpError(error: unknown): HttpError {
  if (error instanceof HttpError) return error
  if (error instanceof HTTPException) {
    return new HttpError(error.status as ContentfulStatusCode, 'validation_error', error.message)
  }
  if (error instanceof TenantScopeError) {
    // Always a programming error, never the caller's fault; don't leak details.
    return new HttpError(500, 'internal_error', 'Internal error')
  }
  if (isPrismaError(error)) {
    switch (error.code) {
      case 'P2002':
        return conflict('A record with the same unique value already exists', {
          target: error.meta?.target ?? error.meta?.modelName,
        })
      case 'P2025':
        return notFound('Record')
      case 'P2003':
        return new HttpError(
          422,
          'invalid_reference',
          'A referenced record does not exist in this tenant',
        )
    }
    if (/check constraint/i.test(error.message)) {
      const constraint = /"?([a-z0-9_]+)"?\s*$/i.exec(error.message.split('constraint')[1] ?? '')
      return new HttpError(422, 'validation_error', 'Value violates a database constraint', {
        constraint: constraint?.[1],
      })
    }
  }
  return new HttpError(500, 'internal_error', 'Internal error')
}

export function errorResponse(c: Context, error: HttpError) {
  const body: ErrorBody = {
    error: {
      code: error.code,
      message: error.message,
      ...(error.details === undefined ? {} : { details: error.details }),
      ...(error.messageCode ? { messageCode: error.messageCode } : {}),
      ...(error.messageValues ? { messageValues: error.messageValues } : {}),
    },
  }
  return c.json(body, error.status)
}
