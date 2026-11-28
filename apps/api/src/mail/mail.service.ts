import { Inject, Injectable, Logger } from '@nestjs/common';
import nodemailer, { type Transporter } from 'nodemailer';
import { ENV, type Env } from '../config/env.js';
import { PrismaService } from '../prisma/prisma.service.js';
import { QueueService } from '../queues/queue.service.js';

export interface MailJob {
  emailLogId: string;
  to: string;
  subject: string;
  text: string;
  html?: string;
  attachments?: { filename: string; contentBase64: string; contentType: string }[];
}

export interface EnqueueMail {
  organizationId?: string;
  to: string;
  /** Template key (MessageTemplate.key) rendered with `vars`; or pass subject/text directly. */
  templateKey?: string;
  locale?: string;
  vars?: Record<string, unknown>;
  subject?: string;
  text?: string;
  entityType?: string;
  entityId?: string;
  attachments?: MailJob['attachments'];
}

/** `{{a.b.c}}` placeholder substitution. Unknown variables render empty (never throws). */
export function renderTemplate(template: string, vars: Record<string, unknown>): string {
  return template.replace(/\{\{\s*([\w.]+)\s*\}\}/g, (_, path: string) => {
    const v = path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), vars);
    return v === undefined || v === null ? '' : String(v);
  });
}

@Injectable()
export class MailService {
  private readonly logger = new Logger('Mail');
  private transporter?: Transporter;

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly prisma: PrismaService,
    private readonly queues: QueueService,
  ) {}

  /** Records an EmailLog row and queues delivery with retries. Returns the log id. */
  async enqueue(input: EnqueueMail): Promise<string> {
    let subject = input.subject ?? '';
    let text = input.text ?? '';
    if (input.templateKey && input.organizationId) {
      const locale = input.locale ?? 'en';
      const tpl =
        (await this.prisma.messageTemplate.findFirst({ where: { organizationId: input.organizationId, key: input.templateKey, locale, isActive: true } })) ??
        (await this.prisma.messageTemplate.findFirst({ where: { organizationId: input.organizationId, key: input.templateKey, locale: 'en', isActive: true } }));
      if (tpl) {
        subject = renderTemplate(tpl.subject ?? '', input.vars ?? {});
        text = renderTemplate(tpl.body, input.vars ?? {});
      }
    }
    if (!subject) subject = input.templateKey ?? '(no subject)';
    const log = await this.prisma.emailLog.create({
      data: {
        organizationId: input.organizationId,
        toEmail: input.to,
        fromEmail: this.env.MAIL_FROM_ADDRESS,
        subject,
        templateKey: input.templateKey,
        entityType: input.entityType,
        entityId: input.entityId,
      },
    });
    const job: MailJob = { emailLogId: log.id, to: input.to, subject, text, attachments: input.attachments };
    await this.queues.add('mail', 'send', job);
    return log.id;
  }

  /** Called by the mail worker. Throws on failure so BullMQ retries; marks the log either way. */
  async deliver(job: MailJob, attempt: number): Promise<void> {
    this.transporter ??= this.env.SMTP_HOST
      ? nodemailer.createTransport({
          host: this.env.SMTP_HOST,
          port: this.env.SMTP_PORT,
          secure: this.env.SMTP_SECURE,
          auth: this.env.SMTP_USER ? { user: this.env.SMTP_USER, pass: this.env.SMTP_PASSWORD } : undefined,
        })
      : nodemailer.createTransport({ jsonTransport: true }); // no SMTP configured: log-only
    try {
      const info = await this.transporter.sendMail({
        from: `"${this.env.MAIL_FROM_NAME}" <${this.env.MAIL_FROM_ADDRESS}>`,
        to: job.to,
        subject: job.subject,
        text: job.text,
        html: job.html,
        attachments: job.attachments?.map((a) => ({ filename: a.filename, content: Buffer.from(a.contentBase64, 'base64'), contentType: a.contentType })),
      });
      await this.prisma.emailLog.update({
        where: { id: job.emailLogId },
        data: { status: 'SENT', sentAt: new Date(), attempts: attempt, providerMessageId: this.env.SMTP_HOST ? info.messageId : 'log-only', error: null },
      });
    } catch (e) {
      this.logger.warn(`mail ${job.emailLogId} attempt ${attempt} failed: ${(e as Error).message}`);
      await this.prisma.emailLog.update({ where: { id: job.emailLogId }, data: { status: 'FAILED', attempts: attempt, error: (e as Error).message.slice(0, 500) } });
      throw e;
    }
  }
}
