import type { StoredDocument } from '@talajs/api'
import { describe, expect, it } from 'vitest'
import { dteSv } from '../../src/adapter.js'
import { acceptedAnother, alreadyInvalidated, reception } from '../../src/client.js'

// Hacienda refuses to invalidate a document that is invalidated already, e.g. by a request whose
// answer was lost: code 15, "[campo] DOCUMENTO SE ENCUENTRA INVALIDADO". Taking any other answer for
// that hides a valid document, so every other form must be left to a person.

const CODE = 'CF89B21E-4268-4711-832D-8A54866B1763'
const DOCUMENT = '9A1D3C77-6B0E-4C52-8F7E-2D4E5A6B7C88'
const REPLACEMENT = '0B7C7F0E-93C5-4D0B-8C0A-6C7B0E0B1F11'
const OTHER = '5E2D0C52-1B36-4E0F-9D52-0A4D5B6F7C88'
const TEXT = 'DOCUMENTO SE ENCUENTRA INVALIDADO'
const OWN = `[documento.codigoGeneracion] ${TEXT}`
const LATE = 'FECHA FUERA DE PLAZO PERMITIDO'

const event = (replacement: string | null) => ({
  identificacion: { codigoGeneracion: CODE, ambiente: '00' },
  documento: { codigoGeneracion: DOCUMENT, codigoGeneracionR: replacement },
})
const about = (codigoGeneracion: string) => ({ documento: { codigoGeneracion } })
type Verdict = 'this' | 'unclear' | null
/** What differs from the manual's answer; without a replacement; with one. */
type Row = [name: string, fields: Record<string, unknown>, alone: Verdict, replaced: Verdict]

const proof: Row[] = [
  ["the manual's text", {}, 'this', 'unclear'],
  ['code 15 without the zero', { codigoMsg: '15' }, 'this', 'unclear'],
  ['no observations', { observaciones: null }, 'this', 'unclear'],
  ['names the document', { descripcionMsg: OWN }, 'this', 'this'],
  ['names it without brackets', { descripcionMsg: OWN.replace(/[[\]]/g, '') }, 'this', 'this'],
  ['names its stamp', { descripcionMsg: `[selloRecibido] ${TEXT}` }, 'this', 'this'],
  [
    'names the environment and the document in their own fields',
    { ambiente: '00', documento: { codigoGeneracion: DOCUMENT.toLowerCase() } },
    'this',
    'unclear',
  ],
  ['names it in an observation', { observaciones: [OWN] }, 'this', 'this'],
]

const attacks: Row[] = [
  ['about another event', { codigoGeneracion: OTHER, descripcionMsg: OWN }, 'unclear', 'unclear'],
  ['no event code', { codigoGeneracion: null, descripcionMsg: OWN }, 'unclear', 'unclear'],
  [
    'no event code, another document in the text',
    { codigoGeneracion: null, descripcionMsg: `[documento.codigoGeneracion] ${OTHER} ${TEXT}` },
    'unclear',
    'unclear',
  ],
  [
    'another document in the text',
    { descripcionMsg: `[documento.codigoGeneracion] ${OTHER} ${TEXT}` },
    'unclear',
    'unclear',
  ],
  ['another document after the text', { descripcionMsg: `${OWN}: ${OTHER}` }, 'unclear', 'unclear'],
  [
    'another document in an observation, code 96',
    { codigoMsg: '096', descripcionMsg: 'NO CUMPLE', observaciones: [`${OWN}: ${OTHER}`] },
    'unclear',
    'unclear',
  ],
  [
    'another document in an observation, code 15',
    { descripcionMsg: OWN, observaciones: [OTHER] },
    'unclear',
    'unclear',
  ],
  [
    'the code of the replacement',
    { descripcionMsg: `[codigoGeneracion] ${REPLACEMENT} ${TEXT}` },
    'unclear',
    'unclear',
  ],
  [
    'names codigoGeneracionR',
    { descripcionMsg: `[documento.codigoGeneracionR] ${TEXT}` },
    'unclear',
    'unclear',
  ],
  [
    'names codigoGeneracionR in lower case',
    { descripcionMsg: `[documento.codigogeneracionr] ${TEXT}` },
    'unclear',
    'unclear',
  ],
  [
    'names the document and codigoGeneracionR',
    { descripcionMsg: OWN, observaciones: [`[documento.codigoGeneracionR] ${TEXT}`] },
    'unclear',
    'unclear',
  ],
  [
    "names the event's own code",
    { descripcionMsg: `[identificacion.codigoGeneracion] ${TEXT}` },
    'unclear',
    'unclear',
  ],
  ['code 15, another reason', { descripcionMsg: LATE }, 'unclear', 'unclear'],
  ['code 15, another reason too', { descripcionMsg: `${OWN}. ${LATE}` }, 'unclear', 'unclear'],
  [
    'code 15, another reason in an observation',
    { descripcionMsg: OWN, observaciones: [LATE] },
    'unclear',
    'unclear',
  ],
  ['code 15, no text', { descripcionMsg: null }, 'unclear', 'unclear'],
  [
    'code 15, it is NOT',
    { descripcionMsg: `DOCUMENTO NO ${TEXT.slice(10)}` },
    'unclear',
    'unclear',
  ],
  [
    'only code 15',
    { estado: undefined, codigoGeneracion: undefined, descripcionMsg: undefined },
    'unclear',
    'unclear',
  ],
  ['the text with another code', { codigoMsg: '018', descripcionMsg: OWN }, 'unclear', 'unclear'],
  ['the text without a code', { codigoMsg: null, descripcionMsg: OWN }, 'unclear', 'unclear'],
  ['no estado', { estado: undefined, descripcionMsg: OWN }, 'unclear', 'unclear'],
  [
    'processed, without a stamp',
    { estado: 'PROCESADO', descripcionMsg: OWN },
    'unclear',
    'unclear',
  ],
  ['refused, with a stamp', { selloRecibido: 'S', descripcionMsg: OWN }, 'unclear', 'unclear'],
  [
    'observations that are not text',
    { descripcionMsg: OWN, observaciones: [{ documento: OTHER }] },
    'unclear',
    'unclear',
  ],
  [
    'observations that are not a list',
    { descripcionMsg: OWN, observaciones: OTHER },
    'unclear',
    'unclear',
  ],
  ['a text that is not text', { descripcionMsg: { documento: OTHER } }, 'unclear', 'unclear'],
  [
    'another document in a field of its own',
    { descripcionMsg: OWN, documento: { codigoGeneracion: OTHER } },
    'unclear',
    'unclear',
  ],
  ['the other environment', { descripcionMsg: OWN, ambiente: '01' }, 'unclear', 'unclear'],
  ['code 18, late', { codigoMsg: '018', descripcionMsg: LATE }, null, null],
  [
    "code 14, it doesn't exist",
    { codigoMsg: '014', descripcionMsg: 'NO EXISTE UN REGISTRO CON ESTE DATO' },
    null,
    null,
  ],
  [
    'another code, it is NOT',
    { codigoMsg: '099', descripcionMsg: `DOCUMENTO NO ${TEXT.slice(10)}` },
    null,
    null,
  ],
  ['no code, no text', { codigoMsg: null, descripcionMsg: null }, null, null],
  ['accepted', { estado: 'PROCESADO', selloRecibido: 'S' }, null, null],
]

/** What an accepted invalidation names, and whether it's clearly another one. */
const accepted: [name: string, fields: Record<string, unknown>, another: boolean][] = [
  ['the event', {}, false],
  ['the event, its environment and its document', { ambiente: '00', ...about(DOCUMENT) }, false],
  ['its document instead of the event', { codigoGeneracion: DOCUMENT }, false],
  ['nothing', { codigoGeneracion: null }, false],
  ['another event', { codigoGeneracion: OTHER }, true],
  ['another document', about(OTHER), true],
  ['the other environment', { ambiente: '01' }, true],
]

const answer = (fields: Record<string, unknown>) => ({
  version: 2,
  estado: 'RECHAZADO',
  codigoGeneracion: CODE,
  selloRecibido: null,
  codigoMsg: '015',
  descripcionMsg: TEXT,
  observaciones: [],
  ...fields,
})

/** The same answer, pasted by a person. */
const transmission = (fields: Record<string, unknown>, replacement: string | null) => {
  const stored = {
    kind: 'sv:invalidation',
    externalId: CODE,
    signed: 'sig',
    document: event(replacement),
  } as unknown as StoredDocument
  return dteSv().parseResponse?.(answer(fields), stored)
}
const pasted = (fields: Record<string, unknown>, replacement: string | null): Verdict => {
  const t = transmission(fields, replacement)
  return t?.status === 'REJECTED' ? (t.alreadyInvalidated ?? null) : null
}

describe('a refused invalidation', () => {
  it.each([...proof, ...attacks])('%s', (_name, fields, alone, replaced) => {
    for (const [replacement, expected] of [
      [null, alone],
      [REPLACEMENT, replaced],
    ] as const) {
      expect(alreadyInvalidated(reception(answer(fields)), event(replacement))).toBe(expected)
      // Refused when it's pasted: about another event, or no answer from Hacienda.
      const raw = answer(fields)
      if (raw.estado && raw.codigoGeneracion !== OTHER) {
        expect(pasted(fields, replacement)).toBe(expected)
      } else if (raw.codigoGeneracion === OTHER) {
        expect(() => pasted(fields, replacement)).toThrow('another document')
      }
    }
  })
})

describe('an accepted invalidation', () => {
  it.each(accepted)('names %s', (_name, fields, another) => {
    const raw = answer({ estado: 'PROCESADO', selloRecibido: 'S', codigoMsg: '001', ...fields })
    expect(acceptedAnother(reception(raw), event(null))).toBe(another)
  })

  it.each(['PROCESADO', 'RECIBIDO'])('pasted, about another document: %s', (estado) => {
    const ok = { estado, selloRecibido: 'S', codigoMsg: '001' }
    expect(transmission(ok, null)).toMatchObject({ status: 'ACCEPTED', stamp: 'S' })
    const another = transmission({ ...ok, ...about(OTHER) }, null)
    expect(another).toMatchObject({ status: 'REJECTED', alreadyInvalidated: 'unclear' })
  })
})
