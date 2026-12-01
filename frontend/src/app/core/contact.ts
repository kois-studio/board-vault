/**
 * How people reach whoever runs Board Vault. Every contact link, the Help page and the privacy page read these, so a
 * new inbox or a registered company is a change here only.
 */

/** The studio inbox (Proton), read by a person. */
export const CONTACT_EMAIL = 'contact@kois.app'

/** Who is responsible for personal data in Board Vault (the GDPR controller), named on the privacy page. */
export const DATA_CONTROLLER = 'David M. Fajardo Oubiña'

/**
 * What an email is about (#377). The subjects stay in English in every language, so the inbox, shared by every Kois
 * app, can sort Board Vault's problems, questions, privacy requests and game image requests (#386) with one filter each.
 */
export const CONTACT_SUBJECTS = {
    problem: 'Board Vault · problem',
    question: 'Board Vault · question',
    privacy: 'Board Vault · privacy',
    /** A rights holder asking to change or remove a game's image (ADR-0015, #386). */
    gameImage: 'Board Vault · game image',
} as const

/** A `mailto:` link to the inbox, with the subject and, optionally, the body already filled in. */
export function contactMailto(subject: string, body?: string): string {
    const query = `subject=${encodeURIComponent(subject)}${body ? `&body=${encodeURIComponent(body)}` : ''}`
    return `mailto:${CONTACT_EMAIL}?${query}`
}
