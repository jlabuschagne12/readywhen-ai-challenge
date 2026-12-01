import { MailboxId } from '@/mail/contract'
import { handle } from '@/mail/http'
import { deleteMailbox, getMailbox } from '@/mail/store'

export const GET = handle((_req, p: { mailboxId: string }) => getMailbox(MailboxId.parse(p.mailboxId)))

export const DELETE = handle((_req, p: { mailboxId: string }) => deleteMailbox(MailboxId.parse(p.mailboxId)))
