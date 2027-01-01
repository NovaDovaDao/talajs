import { DOCUMENT_TEXT, type DocumentLanguage } from '@talajs/contracts'
import { escapeHtml } from '../lib/html.js'
import type { DocumentPageView } from './document-page.js'

/**
 * The customer's page as HTML: no script, and nothing from another host. Links are relative, so it
 * works wherever the API is mounted.
 */

const STYLE = `
:root{color-scheme:light dark;--bg:#fff;--text:#1a1a1a;--soft:#595959;--line:#d0d0d0;--link:#0b4fb3;--on:#fff}
@media (prefers-color-scheme:dark){:root{--bg:#141414;--text:#f0f0f0;--soft:#b5b5b5;--line:#444;--link:#9cc4ff;--on:#141414}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:1rem/1.5 system-ui,sans-serif;overflow-wrap:anywhere}
main{max-width:30rem;margin:0 auto;padding:1.5rem 1rem 3rem}
h1{font-size:1.4rem;line-height:1.25;margin:0}
p{margin:.75rem 0}
.soft,dt{color:var(--soft)}
.state{font-size:1.15rem;font-weight:600}
.note{border-left:4px solid var(--text);padding-left:.75rem;font-weight:600}
a{color:var(--link)}
a:focus-visible{outline:3px solid var(--link);outline-offset:3px}
ul{list-style:none;margin:1.25rem 0;padding:0;display:grid;gap:.75rem}
ul a{display:block;padding:.75rem 1rem;border-radius:.5rem;background:var(--link);color:var(--on);font-weight:600;text-align:center;text-decoration:none}
dl{margin:1.5rem 0;border-top:1px solid var(--line);padding-top:1rem}
dt{font-size:.875rem}
dd{margin:0 0 .75rem}
nav{margin-top:2rem;border-top:1px solid var(--line);padding-top:1rem}
`.replaceAll('\n', '')

/** `title` says nothing about the sale: link previews and the browser's history show it. */
function shell(lang: DocumentLanguage, body: string) {
  const other: DocumentLanguage = lang === 'es' ? 'en' : 'es'
  return `<!doctype html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow, noarchive">
<title>${escapeHtml(DOCUMENT_TEXT[lang].title)}</title>
<link rel="icon" href="data:,">
<style>${STYLE}</style>
</head>
<body>
<main>
${body}
<nav><a href="?lang=${other}" lang="${other}" hreflang="${other}">${escapeHtml(DOCUMENT_TEXT[other].languageName)}</a></nav>
</main>
</body>
</html>
`
}

/** A page with one message: an unknown link, too many requests, or a failure. */
export function documentMessageHtml(
  lang: DocumentLanguage,
  message: 'unknown' | 'tooMany' | 'failed',
) {
  const text = DOCUMENT_TEXT[lang]
  return shell(
    lang,
    `<h1>${escapeHtml(text.title)}</h1>
<p class="state">${escapeHtml(text[message])}</p>`,
  )
}

export function documentPageHtml(view: DocumentPageView, token: string, lang: DocumentLanguage) {
  const text = DOCUMENT_TEXT[lang]
  // The document's type and lines are the authority's words, in its language.
  const official = view.language ? ` lang="${escapeHtml(view.language)}"` : ''
  const voided = view.state === 'voided'
  const file = (type: 'pdf' | 'json', label: string) =>
    `<li><a href="${escapeHtml(token)}/${type}?lang=${lang}">${escapeHtml(label)}</a></li>`
  const note = (shown: boolean, line: string) =>
    shown ? [`<p class="note">${escapeHtml(line)}</p>`] : []
  return shell(
    lang,
    [
      `<h1${official}>${escapeHtml(view.label)}</h1>`,
      `<p class="soft">${escapeHtml(view.businessName)}</p>`,
      `<p class="state">${escapeHtml(text[view.state])}</p>`,
      ...note(view.test, text.test),
      ...note(view.correcting, text.correcting),
      ...note(view.replaces, text.replaces),
      ...(view.files
        ? [
            '<ul>',
            file('pdf', voided ? text.downloadVoidedPdf : text.downloadPdf),
            file('json', voided ? text.downloadVoidedJson : text.downloadJson),
            '</ul>',
            `<p class="soft">${escapeHtml(text.keepPrivate)}</p>`,
          ]
        : []),
      ...(view.state === 'waiting' || view.state === 'contingency'
        ? [`<p><a href="?lang=${lang}">${escapeHtml(text.checkAgain)}</a></p>`]
        : []),
      `<dl${official}>`,
      ...view.lines.map((l) => `<dt>${escapeHtml(l.label)}</dt><dd>${escapeHtml(l.value)}</dd>`),
      '</dl>',
      ...(view.lookupUrl
        ? [
            `<p><a href="${escapeHtml(view.lookupUrl)}" rel="noopener noreferrer">${escapeHtml(text.lookup)}</a></p>`,
          ]
        : []),
    ].join('\n'),
  )
}
