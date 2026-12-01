import { pageLocale } from '../i18n/format'
import type { Locale } from '../i18n/locales'

type TitledGame = {
    title?: string | null
    /** The language of `title` when the API resolved it for this reader (ADR-0025). */
    titleLanguage?: string | null
    titleTranslations?: Partial<Record<string, string | null>> | null
}

/** The API resolved the title for this reader: their language's edition, else the primary one. */
const hasResolvedTitle = (game: TitledGame): boolean => Boolean(game.titleLanguage && game.title)

/**
 * The title the API resolved for this reader (`title` with its `titleLanguage`) when it sent one; otherwise
 * the game's title in the page's language, else its English title, else its stored title, else "Untitled
 * game" (ADR-0025). Show every game title through this, never `titleTranslations.en`, so a Spanish page says
 * "Código Secreto".
 */
export function gameTitle(game: TitledGame, locale: Locale = pageLocale()): string {
    if (hasResolvedTitle(game)) return game.title as string
    return (
        game.titleTranslations?.[locale] ||
        game.titleTranslations?.['en'] ||
        game.title ||
        $localize`:Shown for a game the catalogue has no title for:Untitled game`
    )
}

/**
 * The language of the title `gameTitle` shows, when it differs from the page's, for a `lang` attribute
 * so a screen reader pronounces it right; null when the title is in the page's language or unknown.
 */
export function gameTitleLanguage(game: TitledGame, locale: Locale = pageLocale()): string | null {
    if (hasResolvedTitle(game)) return game.titleLanguage === locale ? null : (game.titleLanguage as string)
    if (game.titleTranslations?.[locale]) return null
    if (game.titleTranslations?.['en']) return locale === 'en' ? null : 'en'
    return null
}

/** The game's other titles (the editions not shown by `gameTitle`), each with its language, for "also known as". */
export function otherGameTitles(game: TitledGame, locale: Locale = pageLocale()): Array<{ title: string; lang: string }> {
    const shown = gameTitle(game, locale)
    const seen = new Set([shown])
    return Object.entries(game.titleTranslations ?? {}).flatMap(([lang, title]) => {
        if (!title || seen.has(title)) return []
        seen.add(title)
        return [{ title, lang }]
    })
}

/**
 * The first letter or digit of the title's first two words, for a tile too small for the title: "Love Letter"
 * is "LL", "7 Wonders" is "7W", "(Un)Lock!" is "U". Empty when the title has no letters or digits.
 */
export function gameInitials(title: string): string {
    return title
        .split(/\s+/)
        .map((word) => word.match(/[\p{L}\p{N}]/u)?.[0] ?? '')
        .filter(Boolean)
        .slice(0, 2)
        .join('')
        .toLocaleUpperCase()
}

/** A cover's description for screen readers, from the title `gameTitle` shows: "Codenames cover". */
export function gameCoverAlt(title: string): string {
    return $localize`:Description of a game's cover picture; the placeholder is the game title:${title}:title: cover`
}
