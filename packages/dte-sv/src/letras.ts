/**
 * An amount in Spanish words, for `resumen.totalLetras`: "SEIS DÓLARES CON 60/100".
 * Whole dollars in words, cents as a fraction (the usual form on Salvadoran invoices).
 */

const UNITS = [
  '',
  'UNO',
  'DOS',
  'TRES',
  'CUATRO',
  'CINCO',
  'SEIS',
  'SIETE',
  'OCHO',
  'NUEVE',
  'DIEZ',
  'ONCE',
  'DOCE',
  'TRECE',
  'CATORCE',
  'QUINCE',
  'DIECISÉIS',
  'DIECISIETE',
  'DIECIOCHO',
  'DIECINUEVE',
  'VEINTE',
  'VEINTIUNO',
  'VEINTIDÓS',
  'VEINTITRÉS',
  'VEINTICUATRO',
  'VEINTICINCO',
  'VEINTISÉIS',
  'VEINTISIETE',
  'VEINTIOCHO',
  'VEINTINUEVE',
]
const TENS = [
  '',
  '',
  '',
  'TREINTA',
  'CUARENTA',
  'CINCUENTA',
  'SESENTA',
  'SETENTA',
  'OCHENTA',
  'NOVENTA',
]
const HUNDREDS = [
  '',
  'CIENTO',
  'DOSCIENTOS',
  'TRESCIENTOS',
  'CUATROCIENTOS',
  'QUINIENTOS',
  'SEISCIENTOS',
  'SETECIENTOS',
  'OCHOCIENTOS',
  'NOVECIENTOS',
]

/** 0 < n < 1000. `apocope`: "UN" instead of "UNO" before a noun ("UN MIL", "VEINTIÚN"). */
function hundreds(n: number, apocope: boolean): string {
  if (n === 100) return 'CIEN'
  const h = Math.floor(n / 100)
  const rest = n % 100
  const parts: string[] = []
  if (h) parts.push(HUNDREDS[h] as string)
  if (rest) {
    if (rest < 30) {
      let word = UNITS[rest] as string
      if (apocope && rest === 1) word = 'UN'
      if (apocope && rest === 21) word = 'VEINTIÚN'
      parts.push(word)
    } else {
      const t = Math.floor(rest / 10)
      const u = rest % 10
      let word = TENS[t] as string
      if (u) word += ` Y ${apocope && u === 1 ? 'UN' : UNITS[u]}`
      parts.push(word)
    }
  }
  return parts.join(' ')
}

/** A whole number in words, up to 999,999,999,999. */
export function numberInWords(n: number): string {
  if (!Number.isInteger(n) || n < 0 || n >= 1e12) throw new RangeError(`Out of range: ${n}`)
  if (n === 0) return 'CERO'
  const millions = Math.floor(n / 1_000_000)
  const thousands = Math.floor((n % 1_000_000) / 1000)
  const rest = n % 1000
  const parts: string[] = []
  if (millions) {
    parts.push(
      millions === 1 ? 'UN MILLÓN' : `${numberInWords(millions).replace(/UNO$/, 'UN')} MILLONES`,
    )
  }
  if (thousands) parts.push(thousands === 1 ? 'MIL' : `${hundreds(thousands, true)} MIL`)
  if (rest) parts.push(hundreds(rest, false))
  return parts.join(' ')
}

/** `cents` in minor units of US dollars. */
export function amountInWords(cents: number): string {
  const dollars = Math.floor(cents / 100)
  const fraction = String(cents % 100).padStart(2, '0')
  const words = numberInWords(dollars)
  const unit = dollars === 1 ? 'DÓLAR' : 'DÓLARES'
  // "UN DÓLAR", "VEINTIÚN DÓLARES", "UN MILLÓN DE DÓLARES".
  const noun = /(MILLÓN|MILLONES)$/.test(words) ? `DE ${unit}` : unit
  return `${words.replace(/VEINTIUNO$/, 'VEINTIÚN').replace(/UNO$/, 'UN')} ${noun} CON ${fraction}/100`
}
