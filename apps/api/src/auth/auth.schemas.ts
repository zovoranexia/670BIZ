import { z } from 'zod';

/** 10+ chars, at least one letter and one digit; common-password list is checked in the service. */
export const passwordSchema = z
  .string()
  .min(10, 'Use at least 10 characters')
  .max(128)
  .refine((p) => /[A-Za-z]/.test(p) && /\d/.test(p), 'Use letters and at least one number');

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1).max(128),
  /** Optional: log straight into a specific organization (slug). */
  organization: z.string().trim().max(80).optional(),
});

export const refreshSchema = z.object({ refreshToken: z.string().min(20).max(200).optional() });

export const registerSchema = z.object({
  name: z.string().trim().min(2).max(120),
  company: z.string().trim().max(160).optional(),
  email: z.string().trim().toLowerCase().email(),
  password: passwordSchema,
  locale: z.enum(['en', 'pt', 'tet', 'id']).default('en'),
});

export const forgotSchema = z.object({ email: z.string().trim().toLowerCase().email() });
export const resetSchema = z.object({ token: z.string().min(20).max(200), password: passwordSchema });
export const changePasswordSchema = z.object({ currentPassword: z.string().min(1).max(128), newPassword: passwordSchema });
export const switchOrgSchema = z.object({ organizationId: z.string().min(1) });
export const linkContactsSchema = z.object({ token: z.string().min(20).max(200) });
export const acceptInviteSchema = z.object({ token: z.string().min(20).max(200), name: z.string().trim().min(2).max(120), password: passwordSchema });
