/**
 * Hacienda's transmission API (Manual técnico v2.0, §4): sign-in, sending documents one by one
 * or in batches, status, contingency and invalidation events.
 *
 * `submit` follows Hacienda's retry policy (§3.3): wait at most 8 seconds; on no answer, ask
 * whether the document arrived, and if it didn't, send it again, at most twice more. When that
 * fails it throws `HaciendaUnreachable`, and the business works in contingency.
 */

import type { Ambiente } from './documents.js'

export const HACIENDA_URLS = {
  '00': 'https://apitest.dtes.mh.gob.sv',
  '01': 'https://api.dtes.mh.gob.sv',
} as const

/** Hacienda's own wait before a request counts as unanswered. */
export const HACIENDA_TIMEOUT_MS = 8000

export interface HaciendaCredentials {
  /** The NIT, no dashes: Hacienda's API user. */
  nit: string
  /** The API password (not the certificate's). */
  password: string
}

export interface TokenCache {
  get(): Promise<{ token: string; expiresAt: number } | null>
  set(value: { token: string; expiresAt: number }): Promise<void>
}

export interface HaciendaClientOptions {
  ambiente: Ambiente
  credentials: HaciendaCredentials
  /** Replace `fetch` (tests, the mock). */
  fetch?: typeof fetch
  baseUrl?: string
  timeoutMs?: number
  userAgent?: string
  /** Keep the day's token somewhere shared (the database); otherwise per isolate. */
  tokenCache?: TokenCache
}

/** Hacienda answered and refused (a rejected document, bad credentials). */
export class HaciendaError extends Error {
  override name = 'HaciendaError'
  constructor(
    message: string,
    readonly code: string | null = null,
    readonly observations: string[] = [],
    readonly status = 0,
  ) {
    super(message)
  }
}

/** Hacienda didn't answer: time out, network failure or a server error. */
export class HaciendaUnreachable extends Error {
  override name = 'HaciendaUnreachable'
}

/** What an answer also names, when it does: its environment, and the document of its event. */
interface Named {
  ambiente?: string
  documento?: string
}

export type Reception =
  | ({
      status: 'accepted'
      codigoGeneracion: string
      stamp: string
      /** As Hacienda reports it: dd/MM/yyyy HH:mm:ss, San Salvador time. */
      processedAt: string | null
      observations: string[]
    } & Named)
  | ({
      status: 'rejected'
      codigoGeneracion: string | null
      code: string | null
      message: string
      observations: string[]
      /** Not a plain refusal: another `estado`, a stamp, or observations that aren't text. */
      irregular?: true
    } & Named)

interface RawReception {
  estado?: string
  codigoGeneracion?: string | null
  selloRecibido?: string | null
  fhProcesamiento?: string | null
  codigoMsg?: string | null
  descripcionMsg?: string | null
  observaciones?: string[] | null
  ambiente?: unknown
  documento?: unknown
}

const upper = (value: unknown) => String(value).trim().toUpperCase()

const named = ({ ambiente, documento }: RawReception): Named => {
  const code = (documento as { codigoGeneracion?: unknown } | null | undefined)?.codigoGeneracion
  return {
    ...(ambiente ? { ambiente: upper(ambiente) } : {}),
    ...(code ? { documento: upper(code) } : {}),
  }
}

const clean = (list: unknown) =>
  Array.isArray(list) ? list.filter((o): o is string => typeof o === 'string' && !!o.trim()) : []

const plainRefusal = (raw: RawReception) => {
  const list: unknown = raw.observaciones ?? []
  return (
    raw.estado === 'RECHAZADO' &&
    !raw.selloRecibido &&
    Array.isArray(list) &&
    list.every((o) => typeof o === 'string')
  )
}

export function reception(raw: RawReception): Reception {
  if (raw.estado === 'PROCESADO' && raw.selloRecibido) {
    return {
      status: 'accepted',
      codigoGeneracion: String(raw.codigoGeneracion ?? '').trim(),
      stamp: raw.selloRecibido,
      processedAt: raw.fhProcesamiento ?? null,
      observations: clean(raw.observaciones),
      ...named(raw),
    }
  }
  return {
    status: 'rejected',
    codigoGeneracion: raw.codigoGeneracion ?? null,
    code: raw.codigoMsg ?? null,
    message: raw.descripcionMsg || 'Rejected by Hacienda',
    observations: clean(raw.observaciones),
    ...(plainRefusal(raw) ? {} : { irregular: true }),
    ...named(raw),
  }
}

/**
 * Hacienda's code 15, "[campo] DOCUMENTO SE ENCUENTRA INVALIDADO" (Manual técnico v2.0, §4.2), and
 * the fields with which an event names the document to invalidate.
 */
const INVALIDATED = 'DOCUMENTO SE ENCUENTRA INVALIDADO'
const INVALIDATED_ONLY = new RegExp(
  `^(?:\\[?(?:documento\\.)?(codigoGeneracion|numeroControl|selloRecibido)\\]? )?${INVALIDATED}\\.?$`,
  'i',
)

interface InvalidationEvent {
  identificacion: { codigoGeneracion: string; ambiente: string }
  documento: { codigoGeneracion: string; codigoGeneracionR: unknown }
}

/** Does the answer name another environment or document than the event's? */
const namesAnother = (answer: Named, event: InvalidationEvent) =>
  (answer.ambiente !== undefined && answer.ambiente !== upper(event.identificacion.ambiente)) ||
  (answer.documento !== undefined && answer.documento !== upper(event.documento.codigoGeneracion))

/**
 * Is an accepted invalidation clearly another one? The event's code and its document's both name
 * this one; without a code, nothing says that it's another.
 */
export const acceptedAnother = (answer: Reception, event: InvalidationEvent) =>
  answer.status === 'accepted' &&
  (namesAnother(answer, event) ||
    ![
      '',
      upper(event.identificacion.codigoGeneracion),
      upper(event.documento.codigoGeneracion),
    ].includes(upper(answer.codigoGeneracion)))

/**
 * Does a refused invalidation say that a document is invalidated already? `this`: it proves it for
 * the event's document, so Tala can record it. A wrong `this` hides a valid document, so the
 * answer must be for this event, with code 15 and the manual's text, and with nothing else: any
 * other text, field or code makes it `unclear`, for a person to look up. An event can also name a
 * replacement (`codigoGeneracionR`); then the text must name a field of the document too. Null when
 * it was refused for another reason. The status query can't tell: the manual gives it no state for
 * an invalidated document.
 */
export function alreadyInvalidated(
  answer: Reception,
  event: InvalidationEvent,
): 'this' | 'unclear' | null {
  if (answer.status !== 'rejected') return null
  const texts = [answer.message, ...answer.observations].map((t) =>
    String(t).replace(/\s+/g, ' ').trim(),
  )
  const code15 = /^0*15$/.test(String(answer.code).trim())
  if (!code15 && !texts.some((t) => t.toUpperCase().includes(INVALIDATED))) return null
  const said = texts.map((t) => INVALIDATED_ONLY.exec(t))
  const proof =
    code15 &&
    !answer.irregular &&
    upper(answer.codigoGeneracion) === upper(event.identificacion.codigoGeneracion) &&
    !namesAnother(answer, event) &&
    said.every((match) => match !== null) &&
    (!event.documento.codigoGeneracionR || said.some((match) => match?.[1]))
  return proof ? 'this' : 'unclear'
}

/** A correlative for `idEnvio` where Hacienda wants an integer. */
const sendId = () => Math.floor(Date.now() / 1000) % 2_000_000_000

export function haciendaClient(options: HaciendaClientOptions) {
  const doFetch = options.fetch ?? fetch
  const base = options.baseUrl ?? HACIENDA_URLS[options.ambiente]
  const timeoutMs = options.timeoutMs ?? HACIENDA_TIMEOUT_MS
  const userAgent = options.userAgent ?? 'Tala'
  let memo: { token: string; expiresAt: number } | null = null

  async function call(path: string, init: RequestInit): Promise<Response> {
    try {
      return await doFetch(`${base}${path}`, { ...init, signal: AbortSignal.timeout(timeoutMs) })
    } catch (error) {
      throw new HaciendaUnreachable(`Hacienda didn't answer (${(error as Error).message})`)
    }
  }

  async function signIn(): Promise<string> {
    const res = await call('/seguridad/auth', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': userAgent },
      body: new URLSearchParams({
        user: options.credentials.nit,
        pwd: options.credentials.password,
      }).toString(),
    })
    if (res.status >= 500) throw new HaciendaUnreachable(`Hacienda sign-in failed (${res.status})`)
    const body = (await res.json().catch(() => null)) as {
      status?: string
      body?: { token?: string }
      message?: string
      error?: string
    } | null
    const token = body?.status === 'OK' ? body.body?.token : undefined
    if (!token) {
      throw new HaciendaError(
        body?.message || body?.error || "Hacienda didn't accept the NIT and API password",
        'auth',
        [],
        res.status,
      )
    }
    // Hacienda says to sign in once a day; renew a little early.
    const value = { token, expiresAt: Date.now() + 23 * 3600_000 }
    memo = value
    await options.tokenCache?.set(value)
    return token
  }

  async function token(fresh = false): Promise<string> {
    if (!fresh) {
      if (memo && memo.expiresAt > Date.now()) return memo.token
      const cached = await options.tokenCache?.get()
      if (cached && cached.expiresAt > Date.now()) {
        memo = cached
        return cached.token
      }
    }
    return signIn()
  }

  /** An authenticated JSON request; signs in again once if the token was refused. */
  async function api(path: string, init: { method: string; body?: unknown }): Promise<Response> {
    const send = async (fresh: boolean) =>
      call(path, {
        method: init.method,
        headers: {
          authorization: await token(fresh),
          'content-type': 'application/json',
          'user-agent': userAgent,
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      })
    let res = await send(false)
    if (res.status === 401 || res.status === 403) res = await send(true)
    if (res.status >= 500) throw new HaciendaUnreachable(`Hacienda failed (${res.status})`)
    return res
  }

  async function json<T>(res: Response): Promise<T> {
    const body = await res.json().catch(() => null)
    if (body === null) throw new HaciendaUnreachable(`Hacienda sent no answer (${res.status})`)
    return body as T
  }

  const client = {
    ambiente: options.ambiente,
    /** Check the credentials: signs in. */
    async checkCredentials() {
      await token(true)
    },

    /** One attempt to send a signed document. */
    async send(doc: {
      tipoDte: string
      version: number
      codigoGeneracion: string
      signed: string
    }): Promise<Reception> {
      const res = await api('/fesv/recepciondte', {
        method: 'POST',
        body: {
          ambiente: options.ambiente,
          idEnvio: sendId(),
          version: doc.version,
          tipoDte: doc.tipoDte,
          documento: doc.signed,
          codigoGeneracion: doc.codigoGeneracion,
        },
      })
      return reception(await json<RawReception>(res))
    },

    /** What Hacienda has for a document; null if it never arrived. */
    async status(doc: { tipoDte: string; codigoGeneracion: string }): Promise<Reception | null> {
      const res = await api('/fesv/recepcion/consultadte', {
        method: 'POST',
        body: {
          nitEmisor: options.credentials.nit,
          tdte: doc.tipoDte,
          codigoGeneracion: doc.codigoGeneracion,
        },
      })
      const raw = await res.json().catch(() => null)
      if (!raw || typeof raw !== 'object') return null
      const r = reception(raw as RawReception)
      return r.status === 'accepted' ? r : null
    },

    /**
     * Send with Hacienda's retry policy. Throws `HaciendaUnreachable` when the business should
     * switch to contingency.
     */
    async submit(doc: {
      tipoDte: string
      version: number
      codigoGeneracion: string
      signed: string
    }): Promise<Reception> {
      let lastError: unknown
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt > 0) {
          const known = await client.status(doc).catch(() => null)
          if (known) return known
        }
        try {
          return await client.send(doc)
        } catch (error) {
          if (!(error instanceof HaciendaUnreachable)) throw error
          lastError = error
        }
      }
      throw lastError
    },

    /** Send up to 100 signed documents as a batch (contingency). Returns the batch code. */
    async sendBatch(signed: string[]): Promise<string> {
      if (signed.length === 0 || signed.length > 100) throw new RangeError('1 to 100 per batch')
      const res = await api('/fesv/recepcionlote', {
        method: 'POST',
        body: {
          ambiente: options.ambiente,
          idEnvio: crypto.randomUUID().toUpperCase(),
          version: 1,
          nitEmisor: options.credentials.nit,
          documentos: signed,
        },
      })
      const body = await json<{ codigoLote?: string; descripcionMsg?: string; codigoMsg?: string }>(
        res,
      )
      if (!body.codigoLote) {
        throw new HaciendaError(body.descripcionMsg || 'Batch refused', body.codigoMsg ?? null)
      }
      return body.codigoLote
    },

    /** A batch's results, or null while it's still being processed. */
    async batchResult(code: string): Promise<Reception[] | null> {
      const res = await api(`/fesv/recepcion/consultadtelote/${encodeURIComponent(code)}`, {
        method: 'GET',
      })
      const body = (await res.json().catch(() => null)) as {
        procesados?: RawReception[]
        rechazados?: RawReception[]
      } | null
      const all = [...(body?.procesados ?? []), ...(body?.rechazados ?? [])]
      return all.length ? all.map(reception) : null
    },

    /** File a signed contingency event. */
    async contingency(signed: string): Promise<Reception> {
      const res = await api('/fesv/contingencia', {
        method: 'POST',
        body: { nit: options.credentials.nit, documento: signed },
      })
      const body = await json<{
        estado?: string
        mensaje?: string
        selloRecibido?: string | null
        observaciones?: string[] | null
      }>(res)
      return body.estado === 'RECIBIDO' && body.selloRecibido
        ? {
            status: 'accepted',
            codigoGeneracion: '',
            stamp: body.selloRecibido,
            processedAt: null,
            observations: clean(body.observaciones),
          }
        : {
            status: 'rejected',
            codigoGeneracion: null,
            code: null,
            message: body.mensaje || 'Contingency event rejected',
            observations: clean(body.observaciones),
          }
    },

    /** File a signed invalidation event. */
    async invalidate(signed: string): Promise<Reception> {
      const res = await api('/fesv/anulardte', {
        method: 'POST',
        body: { ambiente: options.ambiente, idEnvio: sendId(), version: 3, documento: signed },
      })
      return reception(await json<RawReception>(res))
    },
  }
  return client
}

export type HaciendaClient = ReturnType<typeof haciendaClient>
