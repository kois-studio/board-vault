import { z } from 'zod'

import { SUPPORTED_LOCALES } from '../i18n/locale.js'

export const userSchema = z.object({
    id: z.number().int().nonnegative(),
    // Clerk owns and verifies the email (ADR-0017); a stricter rule here would hide accounts it accepts.
    email: z.string().min(1),
    username: z.string().min(4),
    // Ana, Pau or Leo are names too; the profile form asks for at least 1 character (#125).
    displayName: z.string().min(1),
    avatar: z.object({
        backgroundColor: z.string(),
        // Older rows may lack the part the avatar does not use.
        iconName: z.string().nullable().default(null),
        emoji: z.string().nullable().default(null),
        type: z.enum(['icon', 'emoji', 'initials']),
        initials: z.string(),
    }),
    createdAt: z.string().refine(date => !isNaN(Date.parse(date)), { message: 'Invalid date format' }),
    isDeleted: z.boolean(),
    isAdmin: z.boolean(),
    locale: z.enum(SUPPORTED_LOCALES).nullable(),
})
