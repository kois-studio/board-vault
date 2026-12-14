// Crawlers often read index.html before Angular runs. Reuse the same plain-text
// messages as the landing component and fail the build if they drift.
import { computeMsgId } from '@angular/compiler'
import { Xliff2TranslationParser } from '@angular/localize/tools'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

export function landingMessages(locale) {
    if (locale === 'en') return text => text
    const path = resolve(import.meta.dirname, '../src/locale', `messages.${locale}.xlf`)
    const content = readFileSync(path, 'utf8')
    const parser = new Xliff2TranslationParser()
    const analysis = parser.analyze(path, content)
    if (!analysis.canParse) throw new Error(`Invalid translation file: ${path}`)
    const { translations } = parser.parse(path, content, analysis.hint)
    return text => {
        const translation = translations[computeMsgId(text)]?.text
        if (!translation) throw new Error(`Missing ${locale} landing message: ${text}`)
        return translation
    }
}
