#!/usr/bin/env node

// Reports which games of database/catalogue/coverage-list.json a database has (#389).
//
//   node database/scripts/catalogue-coverage.mjs <path to a SQLite copy> [--missing] [--list path]
//
// Run it on a local copy (a restored backup or `turso db shell … .dump`), never against production directly. A
// listed game is found when any of its names matches any edition title, the way people search: ignoring case,
// accents and punctuation, a leading article ("The", "El", "Les"…), and a subtitle after a colon. "Go" finds only
// a game called Go, not every title that contains "go".

import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'

import { normalizeTitle } from './import-wikidata-catalogue.mjs'

const ARTICLE = /^(the|a|el|la|los|las|le|les|l|der|die|das|il|lo|i|gli)-/

/** The forms a title is matched by: whole, and without its subtitle; each also without a leading article. */
export function matchKeys(title) {
    const keys = new Set()
    for (const part of [title, title.split(':')[0]]) {
        const normalized = normalizeTitle(part)
        if (!normalized) continue
        keys.add(normalized)
        keys.add(normalized.replace(ARTICLE, ''))
    }
    return keys
}

/** Splits the list into found and missing games against the catalogue's edition titles. Pure. */
export function coverage(listedGames, editionTitles) {
    const known = new Set(editionTitles.flatMap(title => [...matchKeys(title)]))
    const found = []
    const missing = []
    for (const names of listedGames) {
        const hit = names.some(name => [...matchKeys(name)].some(key => known.has(key)))
        ;(hit ? found : missing).push(names)
    }
    return { found, missing }
}

async function main() {
    const { values, positionals } = parseArgs({
        allowPositionals: true,
        options: {
            missing: { type: 'boolean', default: false },
            list: { type: 'string', default: resolve(dirname(fileURLToPath(import.meta.url)), '../catalogue/coverage-list.json') },
        },
    })
    if (positionals.length !== 1) throw new Error('Pass the path of a local SQLite copy of the database.')
    if (/^(libsql|https?|wss?):/.test(positionals[0])) throw new Error('Use a local copy, not a remote database.')

    const list = JSON.parse(await readFile(values.list, 'utf8'))
    const requireFromBackend = createRequire(resolve(dirname(fileURLToPath(import.meta.url)), '../../backend/package.json'))
    const { createClient } = requireFromBackend('@libsql/client')
    const client = createClient({ url: pathToFileURL(resolve(positionals[0])).href })
    try {
        const rows = (await client.execute('SELECT title FROM GameEdition')).rows
        const { found, missing } = coverage(
            list.games,
            rows.map(row => String(row.title)),
        )
        if (values.missing) for (const names of missing) console.log(names.join(' | '))
        const percent = Math.round((100 * found.length) / list.games.length)
        console.log(`\n${found.length} of ${list.games.length} listed games found (${percent}%); ${missing.length} missing.`)
    } finally {
        client.close()
    }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    await main()
}
