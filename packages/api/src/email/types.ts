export interface EmailMessage {
  to: string
  subject: string
  html: string
  text: string
  /**
   * Stable key for this message, e.g. `receipt/<orderId>`. Mailers that support it (Resend)
   * drop repeats of the same key, which makes retried deliveries safe.
   */
  idempotencyKey?: string
  /** Files to attach, e.g. a tax document's PDF and JSON. */
  attachments?: EmailAttachment[]
}

export interface EmailAttachment {
  filename: string
  contentType: string
  content: string | Uint8Array
}

/** Sends one email. Throw on failure so the queue retries. */
export interface Mailer {
  send(message: EmailMessage): Promise<{ id: string }>
}
