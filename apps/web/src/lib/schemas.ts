import { z } from 'zod';

/** Schemas take translated messages so validation errors follow the active language. */
type Msg = (key: string) => string;

export const quoteContactSchema = (m: Msg) =>
  z.object({
    companyName: z.string().trim().min(2, m('companyName')),
    contactName: z.string().trim().min(2, m('contactName')),
    email: z.string().trim().email(m('email')),
    phone: z.string().trim().max(40).optional(),
    country: z.string().trim().length(2).optional().or(z.literal('')),
    industry: z.string().trim().max(80).optional(),
    message: z.string().trim().max(2000).optional(),
    consent: z.boolean().refine((v) => v === true, m('consent')),
  });
export type QuoteContactValues = z.infer<ReturnType<typeof quoteContactSchema>>;

export const checkoutSchema = (m: Msg) =>
  z.object({
    companyName: z.string().trim().min(2, m('companyName')),
    contactName: z.string().trim().min(2, m('contactName')),
    email: z.string().trim().email(m('email')),
    phone: z.string().trim().max(40).optional(),
    country: z.string().trim().length(2, 'country'),
    taxId: z.string().trim().max(40).optional(),
    domain: z.string().trim().max(120).optional(),
    paymentMethod: z.enum(['card', 'paypal', 'bank', 'qr', 'wallet']),
    terms: z.boolean().refine((v) => v === true, m('terms')),
  });
export type CheckoutValues = z.infer<ReturnType<typeof checkoutSchema>>;

export const loginSchema = (m: Msg) =>
  z.object({
    email: z.string().trim().email(m('email')),
    password: z.string().min(1, m('passwordRequired')),
  });
export type LoginValues = z.infer<ReturnType<typeof loginSchema>>;

/** Same rule as the API (`passwordSchema`): 10 to 128 characters with a letter and a digit. Mirrored so the user sees the reason next to the field. */
const newPassword = (m: Msg) =>
  z
    .string()
    .min(10, m('passwordMin'))
    .max(128, m('passwordMax'))
    .refine((p) => /[A-Za-z]/.test(p) && /\d/.test(p), m('passwordComplexity'));

export const registerSchema = (m: Msg) =>
  z
    .object({
      name: z.string().trim().min(2, m('nameRequired')),
      company: z.string().trim().max(120).optional(),
      email: z.string().trim().email(m('email')),
      password: newPassword(m),
      confirm: z.string(),
    })
    .refine((v) => v.password === v.confirm, { path: ['confirm'], message: m('mismatch') });
export type RegisterValues = z.infer<ReturnType<typeof registerSchema>>;

export const forgotSchema = (m: Msg) => z.object({ email: z.string().trim().email(m('email')) });
export type ForgotValues = z.infer<ReturnType<typeof forgotSchema>>;

export const resetSchema = (m: Msg) =>
  z.object({ password: newPassword(m), confirm: z.string() }).refine((v) => v.password === v.confirm, { path: ['confirm'], message: m('mismatch') });
export type ResetValues = z.infer<ReturnType<typeof resetSchema>>;

export const inviteSchema = (m: Msg) =>
  z.object({ name: z.string().trim().min(2, m('nameRequired')), password: newPassword(m), confirm: z.string() }).refine((v) => v.password === v.confirm, { path: ['confirm'], message: m('mismatch') });
export type InviteValues = z.infer<ReturnType<typeof inviteSchema>>;

/** Host only (no scheme, path or port), at least one dot, e.g. erp.company.com */
export const DOMAIN_RE = /^(?=.{4,253}$)(?!-)([a-z0-9-]{1,63}(?<!-)\.)+[a-z]{2,63}$/i;
export const normalizeDomain = (v: string) =>
  v.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/:\d+$/, '');

export const ticketSchema = (m: Msg) =>
  z.object({
    subject: z.string().trim().min(3, m('subject')),
    /** '' (nothing specific), 'license:<id>' or 'hosting:<id>' */
    related: z.string(),
    priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT']),
    message: z.string().trim().min(10, m('message')),
  });
export type TicketValues = z.infer<ReturnType<typeof ticketSchema>>;
