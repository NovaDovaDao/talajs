import { describe, expect, it } from 'vitest'
import { alreadyInvalidated, reception } from '../../src/client.js'

// Hacienda refuses to invalidate a document that is invalidated already, e.g. by a request whose
// answer was lost: code 15, "[campo] DOCUMENTO SE ENCUENTRA INVALIDADO".

const CODE = 'CF89B21E-4268-4711-832D-8A54866B1763'
const event = (replacement: string | null = null) => ({
  identificacion: { codigoGeneracion: CODE },
  documento: { codigoGeneracionR: replacement },
})
const refusal = (fields: Record<string, unknown> = {}) =>
  reception({
    estado: 'RECHAZADO',
    codigoGeneracion: CODE,
    selloRecibido: null,
    codigoMsg: '015',
    descripcionMsg: 'DOCUMENTO SE ENCUENTRA INVALIDADO',
    observaciones: [],
    ...fields,
  })

describe('a refused invalidation', () => {
  it('without a replacement, it can only be about the document', () => {
    expect(alreadyInvalidated(refusal(), event())).toBe('this')
    expect(alreadyInvalidated(refusal({ codigoMsg: '15' }), event())).toBe('this')
    expect(alreadyInvalidated(refusal({ codigoGeneracion: null }), event())).toBe('this')
    const inObservations = refusal({
      codigoMsg: '096',
      descripcionMsg: 'DOCUMENTO NO CUMPLE CON NORMATIVA DE CUMPLIMIENTO',
      observaciones: ['[documento.codigoGeneracion] DOCUMENTO SE ENCUENTRA INVALIDADO'],
    })
    expect(alreadyInvalidated(inObservations, event())).toBe('this')
  })

  it('with a replacement, only when it names a field of the document', () => {
    const replaced = event(crypto.randomUUID())
    const naming = (field: string) =>
      refusal({ descripcionMsg: `[${field}] DOCUMENTO SE ENCUENTRA INVALIDADO` })
    expect(alreadyInvalidated(refusal(), replaced)).toBe('unclear')
    expect(alreadyInvalidated(naming('documento.codigoGeneracion'), replaced)).toBe('this')
    expect(alreadyInvalidated(naming('documento.codigoGeneracionR'), replaced)).toBe('unclear')
  })

  it('an answer about another event proves nothing', () => {
    const other = refusal({ codigoGeneracion: crypto.randomUUID().toUpperCase() })
    expect(alreadyInvalidated(other, event())).toBe('unclear')
  })

  it('other reasons, and accepted ones, are not this', () => {
    const late = refusal({ codigoMsg: '018', descripcionMsg: 'FECHA FUERA DE PLAZO PERMITIDO' })
    expect(alreadyInvalidated(late, event())).toBeNull()
    const unknown = refusal({
      codigoMsg: '014',
      descripcionMsg: 'NO EXISTE UN REGISTRO CON ESTE DATO',
    })
    expect(alreadyInvalidated(unknown, event())).toBeNull()
    const accepted = refusal({ estado: 'PROCESADO', selloRecibido: 'S' })
    expect(alreadyInvalidated(accepted, event())).toBeNull()
  })
})
