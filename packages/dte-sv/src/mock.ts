import { HACIENDA_URLS } from './client.js'
import type { Ambiente } from './documents.js'

/**
 * A stand-in for Hacienda's API, as a `fetch`: for tests, local work and the example. It checks
 * that documents are signed JWS with a document inside, made for the environment they're sent to
 * (by the address: test or production), stamps them, and answers like Hacienda (statuses, batches,
 * events). Never in production.
 */

export interface MockHaciendaOptions {
  /** Reject a document with this message (or accept it with null). */
  reject?: (document: Record<string, unknown>) => string | null
  /** While true, every request fails as if Hacienda were down. */
  down?: () => boolean
  /** Credentials it accepts; any when omitted. */
  password?: string
}

function payload(jws: unknown): Record<string, unknown> | null {
  if (typeof jws !== 'string') return null
  const [header, body, signature] = jws.split('.')
  if (!header || !body || !signature) return null
  try {
    const decode = (s: string) =>
      JSON.parse(
        new TextDecoder().decode(
          Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)),
        ),
      )
    if (decode(header).alg !== 'RS512') return null
    return decode(body)
  } catch {
    return null
  }
}

/** Which of Hacienda's environments an address belongs to; null for any other address. */
const environmentAt = (url: URL): Ambiente | null =>
  url.origin === HACIENDA_URLS['00'] ? '00' : url.origin === HACIENDA_URLS['01'] ? '01' : null

/** Why a document or event can't be taken at this address, or null when it can. */
function wrongEnvironment(doc: Record<string, unknown> | null, at: Ambiente | null) {
  if (!doc || at === null) return null
  const ambiente = (doc.identificacion as Record<string, unknown> | undefined)?.ambiente
  return ambiente === at ? null : `El ambiente ${String(ambiente)} no corresponde a ${at}`
}

const stamp = () =>
  `${new Date().getUTCFullYear()}${crypto.randomUUID().replace(/-/g, '')}${crypto.randomUUID().replace(/-/g, '')}`
    .toUpperCase()
    .slice(0, 40)
const now = () => {
  const d = new Date(Date.now() - 6 * 3600_000).toISOString()
  return `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(0, 4)} ${d.slice(11, 19)}`
}

export function mockHacienda(options: MockHaciendaOptions = {}) {
  const documents = new Map<string, { stamp: string; tipoDte: string; invalidated: boolean }>()
  const batches = new Map<string, unknown[]>()
  const requests: { path: string; body: unknown; ambiente: Ambiente | null }[] = []

  const json = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

  function receive(jws: unknown, ambiente: unknown, at: Ambiente | null) {
    const doc = payload(jws)
    const id = doc?.identificacion as Record<string, unknown> | undefined
    const code = typeof id?.codigoGeneracion === 'string' ? id.codigoGeneracion : null
    const rejected =
      !doc || !code
        ? 'Documento no es un JWS válido'
        : (wrongEnvironment(doc, at) ?? options.reject?.(doc))
    if (rejected || !code) {
      return {
        status: 400,
        body: {
          version: 2,
          ambiente,
          versionApp: 2,
          estado: 'RECHAZADO',
          codigoGeneracion: code,
          selloRecibido: null,
          fhProcesamiento: now(),
          clasificaMsg: '20',
          codigoMsg: '096',
          descripcionMsg: rejected,
          observaciones: [rejected],
        },
      }
    }
    const existing = documents.get(code)
    const sello = existing?.stamp ?? stamp()
    documents.set(code, { stamp: sello, tipoDte: String(id?.tipoDte), invalidated: false })
    return {
      status: 200,
      body: {
        version: 2,
        ambiente,
        versionApp: 2,
        estado: 'PROCESADO',
        codigoGeneracion: code,
        selloRecibido: sello,
        fhProcesamiento: now(),
        clasificaMsg: '10',
        codigoMsg: '001',
        descripcionMsg: 'RECIBIDO',
        observaciones: [],
      },
    }
  }

  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
    const raw = typeof init?.body === 'string' ? init.body : ''
    const path = url.pathname
    let body: Record<string, unknown> = {}
    if (path === '/seguridad/auth') body = Object.fromEntries(new URLSearchParams(raw))
    else if (raw) body = JSON.parse(raw)
    const at = environmentAt(url)
    requests.push({ path, body, ambiente: at })
    if (options.down?.()) throw new TypeError('fetch failed: Hacienda is down (mock)')

    if (path === '/seguridad/auth') {
      if (options.password !== undefined && body.pwd !== options.password) {
        return json({ status: 'ERROR', error: 'Unauthorized', message: 'Usuario no valido' }, 401)
      }
      return json({
        status: 'OK',
        body: { user: body.user, token: `Bearer mock.${crypto.randomUUID()}`, tokenType: 'Bearer' },
      })
    }
    const auth = new Headers(init?.headers).get('authorization')
    if (!auth?.startsWith('Bearer ')) return json({ status: 'ERROR', message: 'Token' }, 401)

    if (path === '/fesv/recepciondte') {
      const r = receive(body.documento, body.ambiente, at)
      return json(r.body, r.status)
    }
    if (path === '/fesv/recepcion/consultadte') {
      const d = documents.get(String(body.codigoGeneracion))
      if (!d) return json({ estado: 'RECHAZADO', descripcionMsg: 'NO EXISTE' }, 400)
      return json({
        version: 2,
        estado: 'PROCESADO',
        codigoGeneracion: body.codigoGeneracion,
        selloRecibido: d.stamp,
        fhProcesamiento: now(),
        codigoMsg: '001',
        descripcionMsg: 'RECIBIDO',
        observaciones: [],
      })
    }
    if (path === '/fesv/recepcionlote') {
      const code = crypto.randomUUID().toUpperCase()
      const results = (body.documentos as unknown[]).map((d, index) => ({
        ...receive(d, body.ambiente, at).body,
        index,
      }))
      batches.set(code, results)
      return json({
        version: 1,
        estado: 'RECIBIDO',
        idEnvio: body.idEnvio,
        codigoLote: code,
        codigoMsg: '001',
        descripcionMsg: 'LOTE RECIBIDO',
      })
    }
    if (path.startsWith('/fesv/recepcion/consultadtelote/')) {
      const results = (batches.get(decodeURIComponent(path.split('/').pop() ?? '')) ?? []) as {
        estado: string
      }[]
      return json({
        procesados: results.filter((r) => r.estado === 'PROCESADO'),
        rechazados: results.filter((r) => r.estado !== 'PROCESADO'),
      })
    }
    if (path === '/fesv/contingencia') {
      const doc = payload(body.documento)
      const wrong = wrongEnvironment(doc, at)
      if (!doc || wrong)
        return json({
          estado: 'RECHAZADO',
          mensaje: 'Validaciones no superadas',
          selloRecibido: null,
          observaciones: [wrong ?? 'JWS'],
        })
      return json({
        estado: 'RECIBIDO',
        fechaHora: now(),
        mensaje: 'Documento recibido',
        selloRecibido: stamp(),
        observaciones: [],
      })
    }
    if (path === '/fesv/anulardte') {
      const doc = payload(body.documento)
      const target = (doc?.documento as Record<string, unknown> | undefined)?.codigoGeneracion
      const original = documents.get(String(target))
      const id = (doc?.identificacion as Record<string, unknown> | undefined)?.codigoGeneracion
      const replacement = (doc?.documento as Record<string, unknown> | undefined)?.codigoGeneracionR
      const INVALIDATED = 'DOCUMENTO SE ENCUENTRA INVALIDADO'
      const wrong = wrongEnvironment(doc, at)
      // Hacienda's codes: 014 doesn't exist, 015 is invalidated already.
      const [code, refused] = wrong
        ? ['096', wrong]
        : !doc || !original
          ? ['014', '[documento.codigoGeneracion] NO EXISTE UN REGISTRO CON ESTE DATO']
          : original.invalidated
            ? ['015', `[documento.codigoGeneracion] ${INVALIDATED}`]
            : documents.get(String(replacement))?.invalidated
              ? ['015', `[documento.codigoGeneracionR] ${INVALIDATED}`]
              : [null, null]
      if (!original || refused) {
        return json(
          {
            version: 2,
            estado: 'RECHAZADO',
            codigoGeneracion: id ?? null,
            selloRecibido: null,
            codigoMsg: code,
            descripcionMsg: refused,
            observaciones: [],
          },
          400,
        )
      }
      original.invalidated = true
      return json({
        version: 2,
        estado: 'PROCESADO',
        codigoGeneracion: id,
        selloRecibido: stamp(),
        fhProcesamiento: now(),
        codigoMsg: '001',
        descripcionMsg: 'Invalidación Recibida y Procesada',
        observaciones: null,
      })
    }
    return json({ message: 'Not found' }, 404)
  }

  return {
    fetch: fetchImpl as typeof fetch,
    /** Every request made, with the environment of its address, for assertions. */
    requests,
    /** What Hacienda has stamped, by generation code. */
    documents,
  }
}
