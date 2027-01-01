/**
 * What a customer reads about the tax document of a sale: on the page where they download it, and
 * next to the two QR codes of the receipt. Apart from the shop's catalog: the language is the
 * document's own (the tax authority's), and a business doesn't have to add a pack for it.
 */
export interface DocumentText {
  /** The name of this language, for the link to it. */
  languageName: string
  /** The browser title and the heading of the error pages: it says nothing about the sale. */
  title: string

  // ── the state of the document ──────────────────────────────────────────────
  ready: string
  waiting: string
  contingency: string
  rejected: string
  voided: string
  closed: string
  unknown: string

  // ── more about it, when it applies ─────────────────────────────────────────
  test: string
  replaces: string
  correcting: string
  keepPrivate: string

  // ── links ──────────────────────────────────────────────────────────────────
  downloadPdf: string
  downloadJson: string
  downloadVoidedPdf: string
  downloadVoidedJson: string
  lookup: string
  checkAgain: string

  // ── errors ─────────────────────────────────────────────────────────────────
  tooMany: string
  failed: string

  // ── the receipt ────────────────────────────────────────────────────────────
  /** Above the code that opens the page. */
  pageCaption: string
  pageHint: string
  /** Above the authority's own code. */
  lookupCaption: string
}

const es: DocumentText = {
  languageName: 'Español',
  title: 'Documento tributario',

  ready: 'Tu documento está listo.',
  waiting:
    'Tu documento todavía no tiene el sello de la autoridad tributaria. Abre este enlace más tarde.',
  contingency:
    'La autoridad tributaria no responde en este momento. El negocio enviará tu documento cuando responda. Abre este enlace más tarde.',
  rejected:
    'La autoridad tributaria no aceptó este documento. El negocio debe corregirlo. Abre este enlace más tarde o pregunta al negocio.',
  voided: 'Este documento fue invalidado. No lo uses para tus impuestos.',
  closed: 'Este documento era una prueba y está cerrado.',
  unknown: 'No encontramos este documento. Revisa el enlace o pide uno nuevo al negocio.',

  test: 'Documento de prueba, sin validez legal.',
  replaces: 'Este documento reemplaza a uno anterior.',
  correcting: 'El negocio está corrigiendo este documento.',
  keepPrivate: 'Quien tenga este enlace puede ver tu documento. No lo compartas.',

  downloadPdf: 'Descargar PDF',
  downloadJson: 'Descargar JSON',
  downloadVoidedPdf: 'Descargar PDF (invalidado)',
  downloadVoidedJson: 'Descargar JSON (invalidado)',
  lookup: 'Verifica en la autoridad tributaria',
  checkAgain: 'Revisar de nuevo',

  tooMany: 'Demasiadas solicitudes. Espera un minuto.',
  failed: 'Algo salió mal. Inténtalo más tarde.',

  pageCaption: 'Descarga tu documento (PDF y JSON)',
  pageHint: 'Escanea el código con tu teléfono.',
  lookupCaption: 'Verifica en la autoridad tributaria',
}

const en: DocumentText = {
  languageName: 'English',
  title: 'Tax document',

  ready: 'Your document is ready.',
  waiting: "Your document doesn't have the tax authority's stamp yet. Open this link again later.",
  contingency:
    "The tax authority isn't answering right now. The business will send your document when it does. Open this link again later.",
  rejected:
    "The tax authority didn't accept this document. The business has to correct it. Open this link again later, or ask the business.",
  voided: "This document was invalidated. Don't use it for your taxes.",
  closed: 'This document was a test and is closed.',
  unknown: "We can't find this document. Check the link, or ask the business for a new one.",

  test: 'Test document, with no legal value.',
  replaces: 'This document replaces an earlier one.',
  correcting: 'The business is correcting this document.',
  keepPrivate: "Anyone with this link can see your document. Don't share it.",

  downloadPdf: 'Download PDF',
  downloadJson: 'Download JSON',
  downloadVoidedPdf: 'Download PDF (invalidated)',
  downloadVoidedJson: 'Download JSON (invalidated)',
  lookup: 'Check it with the tax authority',
  checkAgain: 'Check again',

  tooMany: 'Too many requests. Wait a minute.',
  failed: 'Something went wrong. Try again later.',

  pageCaption: 'Download your document (PDF and JSON)',
  pageHint: 'Scan the code with your phone.',
  lookupCaption: 'Check it with the tax authority',
}

/** Every language has every text, or this doesn't compile. */
export const DOCUMENT_TEXT = { es, en } as const satisfies Record<string, DocumentText>
export type DocumentLanguage = keyof typeof DOCUMENT_TEXT

/** The language with texts for a BCP 47 tag (`es-SV` → `es`), or null. */
export function documentLanguage(tag: string | null | undefined): DocumentLanguage | null {
  const language = tag?.trim().split('-')[0]?.toLowerCase()
  return language === 'es' || language === 'en' ? language : null
}
