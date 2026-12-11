/**
 * Documents made when an e-mail is sent (owner 2026-12-11: camp letters attached as PDFs). A delivery names its source
 * (EmailDelivery.attachmentSource); the source, registered by its module at start-up, makes the documents of a batch of
 * deliveries. Nothing is stored: a letter is drawn from its frozen data at send time.
 *
 * A source returns, per delivery id, the documents, or null when they cannot be made now (the worker then waits and
 * tries again, never sending the e-mail without them).
 */
export type EmailAttachment = { filename: string; content: Buffer; contentType?: string };
export type AttachmentSource = (deliveryIds: string[]) => Promise<Map<string, EmailAttachment[] | null>>;

const sources = new Map<string, AttachmentSource>();

export function registerAttachmentSource(name: string, source: AttachmentSource): void {
  sources.set(name, source);
}

export function attachmentSource(name: string): AttachmentSource | undefined {
  return sources.get(name);
}
