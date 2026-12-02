import { CLERK_BUNDLES, type ClerkLocalization, clerkLocalization } from './clerk-localization'

type Tree = { [key: string]: unknown }
const at = (tree: unknown, path: string): unknown => path.split('.').reduce<unknown>((node, key) => (node as Tree | undefined)?.[key], tree)

describe('clerkLocalization', () => {
    it('gives English only our own text: the panel names and a password found in a data breach', async () => {
        expect(await clerkLocalization('en')).toEqual({
            signIn: { passwordPwned: { title: 'Password compromised' }, passwordCompromised: { title: 'Password compromised' } },
            unstable__errors: {
                form_password_pwned__sign_in:
                    "This password has appeared in a data breach on another site and can't be used. Reset your password or sign in another way.",
                form_password_pwned: "This password has appeared in a data breach and can't be used. Please choose another one.",
            },
            userProfile: {
                navbar: { title: 'Sign-in', description: 'Manage how you sign in to Board Vault.', account: 'Sign-in' },
                start: { headerTitle__account: 'Sign-in details' },
            },
        })
    })

    it('fetches no Clerk bundle for English', async () => {
        const fetch = vi.fn(() => Promise.reject(new Error('not for English')) as Promise<ClerkLocalization>)
        const bundles = { es: fetch, fr: fetch, de: fetch, it: fetch }

        await clerkLocalization('en', bundles)
        expect(fetch).not.toHaveBeenCalled()
    })

    it('loads each language’s own Clerk bundle', async () => {
        const regions = { es: 'es-ES', fr: 'fr-FR', de: 'de-DE', it: 'it-IT' } as const
        for (const [locale, region] of Object.entries(regions)) {
            expect((await CLERK_BUNDLES[locale as keyof typeof regions]()).locale).toBe(region)
        }
    })

    it('keeps Clerk’s translations, fills only what it left in English, and puts our names last', async () => {
        const bundle = await CLERK_BUNDLES.es()
        const spanish = await clerkLocalization('es')

        expect(spanish.locale).toBe('es-ES')
        expect(at(spanish, 'signIn.start.title')).toBe(at(bundle, 'signIn.start.title'))
        // Clerk has no Spanish for it; unit tests run untranslated, so ours reads as the English source.
        expect(at(bundle, 'unstable__errors.zxcvbn.notEnough')).toBeUndefined()
        expect(at(spanish, 'unstable__errors.zxcvbn.notEnough')).toBe('Your password is not strong enough.')
        // Clerk's variables survive as placeholders.
        expect(at(spanish, 'signIn.start.titleCombined')).toBe('Continue to {{applicationName}}')
        expect(at(await clerkLocalization('it'), 'unstable__errors.passwordComplexity.minimumLength')).toBe('{{length}} or more characters')
        expect(at(spanish, 'userProfile.navbar.title')).toBe('Sign-in')
        // Clerk's module is shared by every load: merging must not write into it.
        expect(at(bundle, 'userProfile.navbar.title')).not.toBe('Sign-in')
    })

    it('only writes keys Clerk’s own English has, so a renamed key after an upgrade fails here', async () => {
        const { enUS } = await import('@clerk/localizations/en-US')
        const leaves = (tree: unknown, prefix = ''): string[] =>
            Object.entries(tree as Tree).flatMap(([key, value]) =>
                value !== null && typeof value === 'object'
                    ? leaves(value, `${prefix}${key}.`)
                    : value === undefined
                      ? []
                      : [`${prefix}${key}`],
            )
        // Italian leaves most of what we fill to us, so what it has beyond Clerk's bundle is our fills; English is our names.
        const bundle = new Set(leaves(await CLERK_BUNDLES.it()))
        const fills = leaves(await clerkLocalization('it')).filter((path) => !bundle.has(path))
        const ours = [...fills, ...leaves(await clerkLocalization('en'))]

        expect(fills.length).toBeGreaterThan(50)
        expect(ours.filter((path) => typeof at(enUS, path) !== 'string')).toEqual([])
    })

    it('never replaces a translation Clerk has with our fill', async () => {
        const bundle = await CLERK_BUNDLES.fr()
        const french = await clerkLocalization('fr')

        expect(at(bundle, 'unstable__errors.zxcvbn.notEnough')).toEqual(expect.any(String))
        expect(at(french, 'unstable__errors.zxcvbn.notEnough')).toBe(at(bundle, 'unstable__errors.zxcvbn.notEnough'))
    })

    it('says what a password found in a data breach means, over what Clerk’s bundles say (#406)', async () => {
        const signInError = 'unstable__errors.form_password_pwned__sign_in'
        // Unit tests run untranslated, so ours reads as the English source in every language.
        const ours = {
            [signInError]:
                "This password has appeared in a data breach on another site and can't be used. Reset your password or sign in another way.",
            'unstable__errors.form_password_pwned':
                "This password has appeared in a data breach and can't be used. Please choose another one.",
            'signIn.passwordPwned.title': 'Password compromised',
            'signIn.passwordCompromised.title': 'Password compromised',
        }
        // Clerk's Spanish: "already in use on another service".
        expect(at(await CLERK_BUNDLES.es(), signInError)).toBe('La contraseña ya está en uso en otro servicio.')

        for (const locale of ['es', 'fr', 'de', 'it'] as const) {
            const bundle = await CLERK_BUNDLES[locale]()
            const localization = await clerkLocalization(locale)
            // Each bundle translates the error, and ours wins.
            expect(at(bundle, signInError)).toEqual(expect.any(String))
            for (const [key, text] of Object.entries(ours)) expect(at(localization, key)).toBe(text)
        }
    })

    it('fills the screens that confirm it’s you before a new password is saved, which no bundle translates', async () => {
        const fills = {
            'reverification.passwordPwned.title': 'Password compromised',
            'reverification.passwordPwned.subtitle__saveNewPassword':
                "Your current password was found in a data breach. Confirm it's you to save your new password.",
            'reverification.passwordCompromised.title': 'Password compromised',
            'reverification.passwordCompromised.subtitle__saveNewPassword':
                "Your current password can't be used anymore. Confirm it's you to save your new password.",
        }
        for (const locale of ['es', 'fr', 'de', 'it'] as const) {
            const bundle = await CLERK_BUNDLES[locale]()
            const localization = await clerkLocalization(locale)
            for (const [key, text] of Object.entries(fills)) {
                expect(at(bundle, key)).toBeUndefined()
                expect(at(localization, key)).toBe(text)
            }
        }
    })

    it('falls back to Clerk’s English with our names when the bundle cannot load', async () => {
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined)
        const failing = { ...CLERK_BUNDLES, de: () => Promise.reject(new Error('offline')) as Promise<ClerkLocalization> }

        expect(await clerkLocalization('de', failing)).toEqual(await clerkLocalization('en'))
        expect(error).toHaveBeenCalled()
        error.mockRestore()
    })
})
