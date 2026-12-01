import { canonicalLanguageCode, languageEndonym, languageName } from './language-names'

describe('language names', () => {
    it('names a language in the page language, and falls back to the code', () => {
        expect(languageName('de')).toBe('German')
        expect(languageName('pt-BR')).toBe('Brazilian Portuguese')
        expect(languageName('not a code')).toBe('not a code')
    })

    it('names a language in itself, capitalised as a label, and falls back to the code', () => {
        expect(languageEndonym('es')).toBe('Español')
        expect(languageEndonym('de')).toBe('Deutsch')
        expect(languageEndonym('fr')).toBe('Français')
        expect(languageEndonym('pt-BR')).toBe('Português (Brasil)')
        expect(languageEndonym('ja')).toBe('日本語')
        expect(languageEndonym('eu')).toBe('Euskara')
        // No data for Klingon: named in the page's language (English in unit tests), not the system's.
        expect(languageEndonym('tlh')).toBe('Klingon')
        expect(languageEndonym('zz')).toBe('zz')
        expect(languageEndonym('not a code')).toBe('not a code')
    })

    it('canonicalizes the codes the API takes and refuses the rest', () => {
        expect(canonicalLanguageCode('pt-br')).toBe('pt-BR')
        expect(canonicalLanguageCode(' EN ')).toBe('en')
        expect(canonicalLanguageCode('fil')).toBe('fil')
        for (const bad of ['', 'e', 'english', 'zh-Hans-CN', 'de_DE']) expect(canonicalLanguageCode(bad)).toBeNull()
    })
})
