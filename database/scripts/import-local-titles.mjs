#!/usr/bin/env node

// Adds the reviewed local titles (#413) as editions of games already in a Board Vault database.
//
//   TURSO_DATABASE_URL=… TURSO_AUTH_TOKEN=… node database/scripts/import-local-titles.mjs [--apply] [--file path]
//
// Without --apply it only prints what it would change. Each entry finds its game by `wikidataId`, else by `game`, a
// title the game already has (games added before the Wikidata import have no wikidataId, and ids differ between
// databases). It only adds an edition in a language the game lacks; it never changes or removes a title. A title
// another game already uses is skipped, so search keeps one game per title. One batch: all of it, or nothing.
// Running it again after an import reports no changes. How to run it: docs/how-to/import-wikidata-catalogue.md.

import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

import { normalizeTitle } from './import-wikidata-catalogue.mjs'

const SCHEMA_VERSION = '0038'
const WIKIDATA_ID = /^Q[1-9]\d*$/
const LANGUAGE = /^[a-z]{2,3}(-[A-Z]{2})?$/

/** Refuses a file the import could not write safely. */
export function validateLocalTitles(file) {
    const problems = []
    const seen = new Set()
    for (const entry of file.titles ?? []) {
        const name = `${entry.game} (${entry.languageCode})`
        if (entry.wikidataId !== undefined && !WIKIDATA_ID.test(entry.wikidataId)) problems.push(`${name}: not a Wikidata ID`)
        if (!entry.game?.trim()) problems.push(`${name}: no game`)
        if (!LANGUAGE.test(entry.languageCode ?? '')) problems.push(`${name}: not a language code`)
        if (!entry.title?.trim() || !normalizeTitle(entry.title)) problems.push(`${name}: no title`)
        if (!/^https:\/\//.test(entry.source ?? '') || /boardgamegeek/i.test(entry.source)) problems.push(`${name}: no usable source`)
        const key = `${entry.wikidataId ?? entry.game}|${entry.languageCode}`
        if (seen.has(key)) problems.push(`${name}: listed twice`)
        seen.add(key)
    }
    if (!file.titles?.length) problems.push('the file has no titles')
    return problems
}

/**
 * What the import does, as a plan. `games` is the catalogue as read ({ id, wikidataId, editions: [{ languageCode,
 * title, normalizedTitle }] }). Pure, so it is tested without a database.
 */
export function planLocalTitles(entries, games) {
    const byWikidataId = new Map(games.filter(game => game.wikidataId).map(game => [game.wikidataId, game]))
    const owners = new Map()
    const claim = (normalized, gameId) => owners.set(normalized, new Set([...(owners.get(normalized) ?? []), gameId]))
    for (const game of games) for (const edition of game.editions) claim(edition.normalizedTitle, game.id)
    const gamesTitled = normalized => games.filter(game => owners.get(normalized)?.has(game.id))

    const plan = { inserts: [], unchanged: [], skipped: [] }
    // Languages this run adds, so two entries for one game and language cannot both insert.
    const added = new Set()
    for (const entry of entries) {
        let game = entry.wikidataId ? byWikidataId.get(entry.wikidataId) : undefined
        if (!game) {
            const matches = gamesTitled(normalizeTitle(entry.game))
            if (matches.length !== 1) {
                plan.skipped.push({ entry, reason: matches.length ? `"${entry.game}" names ${matches.length} games` : 'no such game' })
                continue
            }
            game = matches[0]
        }
        const normalizedTitle = normalizeTitle(entry.title)
        const languageCode = entry.languageCode.toLowerCase()
        const existing = game.editions.find(edition => edition.languageCode.toLowerCase() === languageCode)
        if (existing) {
            if (existing.normalizedTitle === normalizedTitle) plan.unchanged.push({ entry, gameId: game.id })
            else plan.skipped.push({ entry, reason: `game ${game.id} already has ${languageCode} "${existing.title}"` })
            continue
        }
        if (added.has(`${game.id}|${languageCode}`)) {
            plan.skipped.push({ entry, reason: `game ${game.id} gets another ${languageCode} title in this file` })
            continue
        }
        const others = [...(owners.get(normalizedTitle) ?? [])].filter(owner => owner !== game.id)
        if (others.length) {
            plan.skipped.push({ entry, reason: `"${entry.title}" is already a title of game ${others.join(', ')}` })
            continue
        }
        added.add(`${game.id}|${languageCode}`)
        claim(normalizedTitle, game.id)
        plan.inserts.push({ entry, gameId: game.id, edition: { languageCode: entry.languageCode, title: entry.title.trim(), normalizedTitle } })
    }
    return plan
}

/** The plan as SQL statements, for one batch. Never a primary edition: the game keeps the title it is known by. */
export function localTitleStatements(plan) {
    return plan.inserts.map(({ gameId, edition }) => ({
        sql: 'INSERT INTO GameEdition (gameId, languageCode, title, normalizedTitle, isPrimary) VALUES (?, ?, ?, ?, 0)',
        args: [gameId, edition.languageCode, edition.title, edition.normalizedTitle],
    }))
}

async function readCatalogue(client) {
    const [games, editions] = await Promise.all([
        client.execute('SELECT id, wikidataId FROM Game ORDER BY id'),
        client.execute('SELECT gameId, languageCode, title, normalizedTitle FROM GameEdition ORDER BY gameId, id'),
    ])
    const byGame = new Map(
        games.rows.map(row => [Number(row.id), { id: Number(row.id), wikidataId: row.wikidataId === null ? null : String(row.wikidataId), editions: [] }]),
    )
    for (const row of editions.rows) {
        byGame.get(Number(row.gameId))?.editions.push({
            languageCode: String(row.languageCode),
            title: String(row.title),
            normalizedTitle: String(row.normalizedTitle),
        })
    }
    return [...byGame.values()]
}

async function main() {
    const { values } = parseArgs({
        options: {
            apply: { type: 'boolean', default: false },
            file: { type: 'string', default: resolve(dirname(fileURLToPath(import.meta.url)), '../catalogue/local-titles.json') },
        },
    })
    const databaseUrl = process.env.TURSO_DATABASE_URL ?? process.env.DATABASE_URL
    const authToken = process.env.TURSO_AUTH_TOKEN ?? process.env.DATABASE_AUTH_TOKEN
    if (!databaseUrl) throw new Error('TURSO_DATABASE_URL (or DATABASE_URL) is required.')

    const file = JSON.parse(await readFile(values.file, 'utf8'))
    const problems = validateLocalTitles(file)
    if (problems.length) throw new Error(`The local titles file cannot be imported:\n- ${problems.join('\n- ')}`)

    const requireFromBackend = createRequire(resolve(dirname(fileURLToPath(import.meta.url)), '../../backend/package.json'))
    const { createClient } = requireFromBackend('@libsql/client')
    const client = createClient({ url: databaseUrl, ...(authToken ? { authToken } : {}) })

    try {
        const version = (await client.execute('SELECT MAX(version) AS version FROM SchemaMigrations')).rows[0]?.version
        if (String(version) !== SCHEMA_VERSION) throw new Error(`The database is at schema ${version}; this import needs ${SCHEMA_VERSION}.`)

        const plan = planLocalTitles(file.titles, await readCatalogue(client))
        for (const { entry, gameId, edition } of plan.inserts) console.log(`add     game ${gameId} "${entry.game}": +${edition.languageCode} "${edition.title}"`)
        for (const { entry, reason } of plan.skipped) console.log(`skip    "${entry.game}" ${entry.languageCode} "${entry.title}": ${reason}`)

        const statements = localTitleStatements(plan)
        console.log(`\n${plan.inserts.length} to add, ${plan.unchanged.length} unchanged, ${plan.skipped.length} skipped.`)
        if (!values.apply) {
            console.log('Dry run: nothing was written. Run again with --apply to write it.')
            return
        }
        if (!statements.length) {
            console.log('No changes.')
            return
        }
        await client.batch(statements, 'write')
        console.log('Written.')
    } finally {
        client.close()
    }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
    await main()
}
