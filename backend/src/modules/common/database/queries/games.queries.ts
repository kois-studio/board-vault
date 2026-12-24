import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common'

import { containsPattern, LIKE_ESCAPE } from '../like-pattern.js'
import { resolvedTitleSql } from '../resolved-title.js'

import { gameArtworkStatements, type StoredArtwork } from './artwork.queries.js'

import type { Locale } from '../../../../common/i18n/locale.js'
import type { CatalogueQualityIssue } from '../../../../common/types/admin.type.js'
import type { BrowseSort, GameLength } from '../../../../common/types/game.type.js'
import type { CreateNotificationBody } from '../../../../common/types/notification.type.js'
import type { NameTranslations } from '../../../../common/types/tag.type.js'
import type { DatabaseService } from '../database.service.js'
import type { InStatement, InValue } from '@libsql/client'

export type CatalogueFilters = {
    /** Normalized title fragment; empty matches every game. */
    search: string
    players?: number
    length?: GameLength
    /** A game must have every one of these tags. */
    tagIds: number[]
    /** Leave out the games this account owns. */
    hideOwnedBy?: number
}

/** A tag's and its category's names in `:locale`, joined as `tagName` and `categoryName` (null when not translated). */
const LOCALIZED_TAG_NAMES = `
    LEFT JOIN TagTranslation tagName ON tagName.tagId = tag.id AND tagName.locale = :locale
    LEFT JOIN TagCategoryTranslation categoryName ON categoryName.categoryId = category.id AND categoryName.locale = :locale
`

/** Average length in minutes. The ranges meet without overlapping; an unknown length (0 or NULL) is in none. */
const CATALOGUE_LENGTH: Record<GameLength, string> = {
    short: 'g.gameAvgDuration > 0 AND g.gameAvgDuration < 30',
    medium: 'g.gameAvgDuration BETWEEN 30 AND 60',
    long: 'g.gameAvgDuration > 60 AND g.gameAvgDuration <= 120',
    epic: 'g.gameAvgDuration > 120',
}

/** How many shelves hold `Game g`, not counting deleted accounts. */
const OWNERS = '(SELECT COUNT(*) FROM OwnedGame o JOIN Account a ON a.id = o.accountId AND a.isDeleted = 0 WHERE o.gameId = g.id)'

/** Catalogue data problems, as SQL over `Game g`. */
export const CATALOGUE_QUALITY: Record<CatalogueQualityIssue, string> = {
    'no-title': 'NOT EXISTS (SELECT 1 FROM GameEdition e WHERE e.gameId = g.id)',
    'no-artwork': "g.imageUrl = ''",
    'no-primary': `EXISTS (SELECT 1 FROM GameEdition e WHERE e.gameId = g.id)
        AND NOT EXISTS (SELECT 1 FROM GameEdition p WHERE p.gameId = g.id AND p.isPrimary = 1)`,
    // Imported games (ADR-0030) often have no playing time; 0 and NULL both mean unknown.
    'no-length': 'COALESCE(g.gameAvgDuration, 0) <= 0',
    'no-tags': 'NOT EXISTS (SELECT 1 FROM GameTag gt WHERE gt.gameId = g.id)',
    'no-price': 'g.retailPriceCents IS NULL',
}

/** Browse's title: the reader's-language edition (`reader`), else the primary one (`t`). */
const CATALOGUE_TITLE_JOINS = `
    JOIN GameEdition t ON t.gameId = g.id AND t.isPrimary = 1
    LEFT JOIN GameEdition reader ON reader.gameId = g.id AND reader.languageCode = ?`

/**
 * Upserts a game's edition in one language. Without `isPrimary`, a game's first edition becomes its primary
 * one and an existing edition keeps its flag; with it, the flag is set as given (clear the game's other
 * primary first). An existing edition keeps its id either way.
 */
export function gameEditionUpsert(
    gameId: number,
    languageCode: string,
    title: string,
    normalizedTitle: string,
    isPrimary?: boolean,
): InStatement {
    if (isPrimary !== undefined) {
        return {
            sql: `
                INSERT INTO GameEdition (gameId, languageCode, title, normalizedTitle, isPrimary) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT (gameId, languageCode) DO UPDATE
                SET title = excluded.title, normalizedTitle = excluded.normalizedTitle, isPrimary = excluded.isPrimary`,
            args: [gameId, languageCode, title, normalizedTitle, isPrimary ? 1 : 0],
        }
    }

    return {
        sql: `
            INSERT INTO GameEdition (gameId, languageCode, title, normalizedTitle, isPrimary)
            SELECT ?, ?, ?, ?, NOT EXISTS (SELECT 1 FROM GameEdition WHERE gameId = ? AND isPrimary = 1)
            WHERE true
            ON CONFLICT (gameId, languageCode) DO UPDATE SET title = excluded.title, normalizedTitle = excluded.normalizedTitle`,
        args: [gameId, languageCode, title, normalizedTitle, gameId],
    }
}

const CATALOGUE_ORDER: Record<BrowseSort, string> = {
    title: 'COALESCE(reader.title, t.title) COLLATE NOCASE ASC, g.id ASC',
    // An unknown length (0 or NULL, ADR-0030) goes last, not first.
    shortest:
        'COALESCE(g.gameAvgDuration, 0) <= 0, NULLIF(g.gameAvgDuration, 0) ASC, COALESCE(reader.title, t.title) COLLATE NOCASE ASC, g.id ASC',
    newest: 'g.id DESC',
}

/** The game catalogue: games, translations, tags, and proposals. */
export class GameQueries {
    constructor(private readonly database: DatabaseService) {}

    async getExistingGameIds(ids: number[]): Promise<number[]> {
        if (!ids.length) return []
        const result = await this.database.execute({ sql: `SELECT id FROM Game WHERE id IN (${ids.map(() => '?').join(',')})`, args: ids })

        return result.rows.map(row => Number(row.id))
    }

    async approveGameProposalAtomically(input: {
        proposalId: number
        reviewerId: number
        title: string
        /** The reviewed artwork, already copied; null for none. */
        artwork: StoredArtwork | null
        retailPriceCents: number | null
        gameAvgDuration: number
        minPlayers: number
        maxPlayers: number
        /** The game's editions, exactly one primary. */
        editions: Array<{ languageCode: string; title: string; normalizedTitle: string; isPrimary: boolean }>
        tagIds: number[]
        reviewNotes?: string
        notification: CreateNotificationBody
    }): Promise<{ createdGameId: number; addedToShelfOf: number | null }> {
        const transaction = await this.database.transaction('write')

        try {
            const gameResult = await transaction.execute({
                sql: "INSERT INTO Game (imageUrl, gameAvgDuration, minPlayers, maxPlayers, retailPriceCents) VALUES ('', ?, ?, ?, ?)",
                args: [input.gameAvgDuration, input.minPlayers, input.maxPlayers, input.retailPriceCents],
            })
            const createdGameId = Number(gameResult.lastInsertRowid)

            if (input.artwork) {
                for (const statement of gameArtworkStatements(createdGameId, input.artwork)) await transaction.execute(statement)
            }

            for (const edition of input.editions) {
                await transaction.execute(
                    gameEditionUpsert(createdGameId, edition.languageCode, edition.title, edition.normalizedTitle, edition.isPrimary),
                )
            }

            for (const tagId of input.tagIds) {
                await transaction.execute({
                    sql: 'INSERT OR IGNORE INTO GameTag (gameId, tagId) VALUES (?, ?)',
                    args: [createdGameId, tagId],
                })
            }

            const proposalResult = await transaction.execute({
                sql: `
                    UPDATE GameProposal
                    SET status = 'approved',
                        reviewedBy = ?,
                        reviewedAt = CURRENT_TIMESTAMP,
                        reviewNotes = ?,
                        createdGameId = ?
                    WHERE id = ? AND status = 'pending'
                `,
                args: [input.reviewerId, input.reviewNotes ?? null, createdGameId, input.proposalId],
            })

            if (proposalResult.rowsAffected !== 1) {
                throw new NotFoundException('Pending game proposal not found')
            }

            // The proposer asked for the game on their shelf or wishlist: add it in the same transaction.
            const proposal = await transaction.execute({
                sql: 'SELECT submittedBy, addTo FROM GameProposal WHERE id = ?',
                args: [input.proposalId],
            })
            const submittedBy = Number(proposal.rows[0]?.[0])
            const addTo = proposal.rows[0]?.[1]

            if (addTo === 'shelf' || addTo === 'wishlist') {
                await transaction.execute({
                    sql:
                        addTo === 'shelf'
                            ? 'INSERT INTO OwnedGame (accountId, gameId) VALUES (?, ?)'
                            : 'INSERT INTO WishlistedGame (accountId, gameId) VALUES (?, ?)',
                    args: [submittedBy, createdGameId],
                })
                await transaction.execute({
                    sql: 'INSERT INTO CollectionActivity (accountId, gameId, actionType, actionDetails) VALUES (?, ?, ?, ?)',
                    args: [submittedBy, createdGameId, addTo === 'shelf' ? 'added' : 'wishlisted', null],
                })
                await transaction.execute({
                    sql: `
                        DELETE FROM CollectionActivity
                        WHERE accountId = ?
                          AND id NOT IN (SELECT id FROM CollectionActivity WHERE accountId = ? ORDER BY id DESC LIMIT 32)
                    `,
                    args: [submittedBy, submittedBy],
                })
            }

            await transaction.execute({
                sql: 'INSERT INTO Notification (accountId, type, message, data) VALUES (?, ?, ?, ?)',
                args: [
                    input.notification.accountId,
                    input.notification.type,
                    input.notification.message,
                    JSON.stringify({ ...(input.notification.data || {}), createdGameId }),
                ],
            })

            await transaction.commit()
            return { createdGameId, addedToShelfOf: addTo === 'shelf' ? submittedBy : null }
        } catch (error) {
            await transaction.rollback()
            throw error
        } finally {
            transaction.close()
        }
    }

    /**
     * Rejects a pending proposal or marks it as a duplicate, and tells the proposer, in one transaction.
     *
     * A pending proposal with `addTo` is on its proposer's shelf or wishlist, waiting for review (#385). A rejection
     * takes it off by closing it. A duplicate moves it to the existing game (`duplicateOfGameId`): onto the shelf, or
     * onto the wishlist unless the game is already on the shelf. `notification` is built once that is known.
     */
    async closeGameProposalAtomically(input: {
        proposalId: number
        status: 'rejected' | 'duplicate'
        reviewerId: number
        reviewNotes: string | null
        /** For a duplicate: the catalogue game the proposal's shelf or wishlist entry moves to. */
        duplicateOfGameId?: number
        notification: (placedOn: 'shelf' | 'wishlist' | null) => CreateNotificationBody
    }): Promise<{ placedOn: 'shelf' | 'wishlist' | null; addedToShelfOf: number | null }> {
        const transaction = await this.database.transaction('write')

        try {
            const proposal = await transaction.execute({
                sql: "SELECT submittedBy, addTo FROM GameProposal WHERE id = ? AND status = 'pending'",
                args: [input.proposalId],
            })
            const proposalResult = await transaction.execute({
                sql: `
                    UPDATE GameProposal
                    SET status = ?,
                        reviewedBy = ?,
                        reviewedAt = CURRENT_TIMESTAMP,
                        reviewNotes = ?
                    WHERE id = ? AND status = 'pending'
                `,
                args: [input.status, input.reviewerId, input.reviewNotes, input.proposalId],
            })

            if (proposalResult.rowsAffected !== 1 || !proposal.rows[0]) {
                throw new NotFoundException('Pending game proposal not found')
            }

            const submittedBy = Number(proposal.rows[0]['submittedBy'])
            const addTo = proposal.rows[0]['addTo']
            let placedOn: 'shelf' | 'wishlist' | null = null
            let addedToShelfOf: number | null = null
            const activity: Array<'added' | 'unwishlisted' | 'wishlisted'> = []
            const gameId = input.duplicateOfGameId

            if (input.status === 'duplicate' && gameId !== undefined && addTo === 'shelf') {
                const owned = await transaction.execute({
                    sql: 'INSERT OR IGNORE INTO OwnedGame (accountId, gameId) VALUES (?, ?)',
                    args: [submittedBy, gameId],
                })

                placedOn = 'shelf'
                if (owned.rowsAffected === 1) {
                    addedToShelfOf = submittedBy
                    activity.push('added')
                }
                // As when adding a game by hand: a game on the shelf leaves the wishlist, even one already owned.
                const unwished = await transaction.execute({
                    sql: 'DELETE FROM WishlistedGame WHERE accountId = ? AND gameId = ?',
                    args: [submittedBy, gameId],
                })

                if (unwished.rowsAffected === 1) activity.push('unwishlisted')
            } else if (input.status === 'duplicate' && gameId !== undefined && addTo === 'wishlist') {
                const owned = await transaction.execute({
                    sql: 'SELECT 1 FROM OwnedGame WHERE accountId = ? AND gameId = ?',
                    args: [submittedBy, gameId],
                })

                // A game already on the shelf is not wished for as well.
                if (owned.rows.length === 0) {
                    const wished = await transaction.execute({
                        sql: 'INSERT OR IGNORE INTO WishlistedGame (accountId, gameId) VALUES (?, ?)',
                        args: [submittedBy, gameId],
                    })

                    placedOn = 'wishlist'
                    if (wished.rowsAffected === 1) activity.push('wishlisted')
                }
            }

            if (gameId !== undefined && activity.length > 0) {
                for (const actionType of activity) {
                    await transaction.execute({
                        sql: 'INSERT INTO CollectionActivity (accountId, gameId, actionType, actionDetails) VALUES (?, ?, ?, ?)',
                        args: [submittedBy, gameId, actionType, null],
                    })
                }
                await transaction.execute({
                    sql: `
                        DELETE FROM CollectionActivity
                        WHERE accountId = ?
                          AND id NOT IN (SELECT id FROM CollectionActivity WHERE accountId = ? ORDER BY id DESC LIMIT 32)
                    `,
                    args: [submittedBy, submittedBy],
                })
            }

            const notification = input.notification(placedOn)

            await transaction.execute({
                sql: 'INSERT INTO Notification (accountId, type, message, data) VALUES (?, ?, ?, ?)',
                args: [notification.accountId, notification.type, notification.message, JSON.stringify(notification.data || {})],
            })

            await transaction.commit()
            return { placedOn, addedToShelfOf }
        } catch (error) {
            await transaction.rollback()
            throw error
        } finally {
            transaction.close()
        }
    }

    getGameById(id: number) {
        return this.database.execute({
            sql: 'SELECT * FROM Game WHERE id = ?',
            args: [id],
        })
    }

    getGames() {
        return this.database.execute('SELECT * FROM Game ORDER BY id')
    }

    async createGame(gameData: { title: string; imageUrl: string; gameAvgDuration: number; minPlayers: number; maxPlayers: number }) {
        await this.database.execute({
            sql: 'INSERT INTO Game (imageUrl, gameAvgDuration, minPlayers, maxPlayers) VALUES (?, ?, ?, ?)',
            args: [gameData.imageUrl, gameData.gameAvgDuration, gameData.minPlayers, gameData.maxPlayers],
        })
    }

    getGamesByIds(ids: Array<number>) {
        return this.database.execute({
            sql: `SELECT * FROM Game WHERE id IN (${ids.map(() => '?').join(', ')})`,
            args: ids,
        })
    }

    /** Each game's title for a reader (their language, else the primary edition) and the title's language. */
    getResolvedTitlesByGameIds(gameIds: Array<number>, locale: string) {
        const resolved = resolvedTitleSql('g.id', locale)

        return this.database.execute({
            sql: `SELECT g.id, ${resolved.title} AS title, ${resolved.language} AS titleLanguage FROM Game g WHERE g.id IN (${gameIds.map(() => '?').join(', ')})`,
            args: gameIds,
        })
    }

    getEditionTitlesByGameIds(gameIds: Array<number>) {
        return this.database.execute({
            sql: `SELECT gameId, languageCode, title, normalizedTitle FROM GameEdition WHERE gameId IN (${gameIds.map(() => '?').join(', ')})`,
            args: gameIds,
        })
    }

    /** One page of catalogue game ids, filtered and sorted for Browse. */
    browseCatalogue(filters: CatalogueFilters & { sort: BrowseSort; skip: number; take: number; locale: Locale }) {
        const { where, args } = this.catalogueWhere(filters)

        return this.database.execute({
            sql: `
                SELECT g.id FROM Game g
                ${CATALOGUE_TITLE_JOINS}
                ${where}
                ORDER BY ${CATALOGUE_ORDER[filters.sort]}
                LIMIT ? OFFSET ?
            `,
            args: [filters.locale, ...args, filters.take, filters.skip],
        })
    }

    countCatalogue(filters: CatalogueFilters) {
        const { where, args } = this.catalogueWhere(filters)

        return this.database.execute({
            sql: `
                SELECT COUNT(*) AS total FROM Game g
                JOIN GameEdition t ON t.gameId = g.id AND t.isPrimary = 1
                ${where}
            `,
            args,
        })
    }

    /** Tags used by at least one game, with their category and how many games have them; names in `locale`, else English. */
    getCatalogueTags(locale: Locale) {
        return this.database.execute({
            sql: `
                SELECT tag.id, COALESCE(tagName.name, tag.name) AS name, COALESCE(categoryName.name, category.name) AS categoryName,
                    COUNT(gameTag.gameId) AS gameCount
                FROM Tag tag
                JOIN TagCategory category ON category.id = tag.categoryId
                JOIN GameTag gameTag ON gameTag.tagId = tag.id
                ${LOCALIZED_TAG_NAMES}
                GROUP BY tag.id
            `,
            args: { locale },
        })
    }

    /** One game's tags with their category; names in `locale`, else English. */
    getGameTagNames(gameId: number, locale: Locale) {
        return this.database.execute({
            sql: `
                SELECT COALESCE(tagName.name, tag.name) AS name, COALESCE(categoryName.name, category.name) AS categoryName
                FROM GameTag gameTag
                JOIN Tag tag ON tag.id = gameTag.tagId
                JOIN TagCategory category ON category.id = tag.categoryId
                ${LOCALIZED_TAG_NAMES}
                WHERE gameTag.gameId = :gameId
            `,
            args: { gameId, locale },
        })
    }

    /** Every tag's names in the other languages, for Administration. */
    getTagTranslations() {
        return this.database.execute('SELECT tagId AS id, locale, name FROM TagTranslation')
    }

    /** Every tag category's names in the other languages, for Administration. */
    getTagCategoryTranslations() {
        return this.database.execute('SELECT categoryId AS id, locale, name FROM TagCategoryTranslation')
    }

    /** Sets a tag's (or category's) name in the given languages; an empty name removes that language. */
    setNameTranslations(table: 'TagTranslation' | 'TagCategoryTranslation', id: number, names: NameTranslations) {
        const key = table === 'TagTranslation' ? 'tagId' : 'categoryId'
        const statements = Object.entries(names).map(([locale, name]) =>
            name
                ? {
                      sql: `INSERT INTO ${table} (${key}, locale, name) VALUES (?, ?, ?) ON CONFLICT (${key}, locale) DO UPDATE SET name = excluded.name`,
                      args: [id, locale, name],
                  }
                : { sql: `DELETE FROM ${table} WHERE ${key} = ? AND locale = ?`, args: [id, locale] },
        )

        return statements.length > 0 ? this.database.batch(statements) : Promise.resolve([])
    }

    private catalogueWhere(filters: CatalogueFilters): { where: string; args: Array<InValue> } {
        const conditions: Array<string> = []
        const args: Array<InValue> = []

        if (filters.search) {
            // Any edition matches, so a Spanish title finds the game too.
            conditions.push(`EXISTS (SELECT 1 FROM GameEdition s WHERE s.gameId = g.id AND s.normalizedTitle LIKE ? ${LIKE_ESCAPE})`)
            args.push(containsPattern(filters.search))
        }
        if (filters.players !== undefined) {
            // An end the game does not say does not limit it, as in the recommendations.
            conditions.push('(g.minPlayers IS NULL OR g.minPlayers <= ?) AND (g.maxPlayers IS NULL OR g.maxPlayers >= ?)')
            args.push(filters.players, filters.players)
        }
        if (filters.length) {
            conditions.push(CATALOGUE_LENGTH[filters.length])
        }
        if (filters.tagIds.length > 0) {
            conditions.push(
                `g.id IN (SELECT gameId FROM GameTag WHERE tagId IN (${filters.tagIds.map(() => '?').join(', ')}) GROUP BY gameId HAVING COUNT(DISTINCT tagId) = ?)`,
            )
            args.push(...filters.tagIds, new Set(filters.tagIds).size)
        }
        if (filters.hideOwnedBy !== undefined) {
            conditions.push('NOT EXISTS (SELECT 1 FROM OwnedGame o WHERE o.gameId = g.id AND o.accountId = ?)')
            args.push(filters.hideOwnedBy)
        }

        return { where: conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '', args }
    }

    getTags() {
        return this.database.execute('SELECT * FROM Tag')
    }

    getTagById(tagId: number) {
        return this.database.execute({
            sql: 'SELECT * FROM Tag WHERE id = ?',
            args: [tagId],
        })
    }

    createTag(name: string, categoryId: number) {
        return this.database.execute({
            sql: 'INSERT INTO Tag (name, categoryId) VALUES (?, ?)',
            args: [name, categoryId],
        })
    }

    updateTag(id: number, name: string, categoryId: number) {
        return this.database.execute({
            sql: 'UPDATE Tag SET name = ?, categoryId = ? WHERE id = ?',
            args: [name, categoryId, id],
        })
    }

    deleteTag(id: number) {
        return this.database.execute({
            sql: 'DELETE FROM Tag WHERE id = ?',
            args: [id],
        })
    }

    getTagCategories() {
        return this.database.execute('SELECT * FROM TagCategory')
    }

    getTagCategoryById(id: number) {
        return this.database.execute({
            sql: 'SELECT * FROM TagCategory WHERE id = ?',
            args: [id],
        })
    }

    createTagCategory(name: string) {
        return this.database.execute({
            sql: 'INSERT INTO TagCategory (name) VALUES (?)',
            args: [name],
        })
    }

    updateTagCategory(id: number, name: string) {
        return this.database.execute({
            sql: 'UPDATE TagCategory SET name = ? WHERE id = ?',
            args: [name, id],
        })
    }

    deleteTagCategory(id: number) {
        return this.database.execute({
            sql: 'DELETE FROM TagCategory WHERE id = ?',
            args: [id],
        })
    }

    /** Up to `limit` other games, most tags in common with this one first; games sharing no tag are left out. */
    getSimilarGameIds(gameId: number, limit: number) {
        return this.database.execute({
            sql: `
                SELECT other.gameId
                FROM GameTag mine
                JOIN GameTag other ON other.tagId = mine.tagId AND other.gameId <> mine.gameId
                WHERE mine.gameId = ?
                GROUP BY other.gameId
                ORDER BY COUNT(*) DESC, other.gameId
                LIMIT ?
            `,
            args: [gameId, limit],
        })
    }

    /** Categories with their tag ids (as a JSON array) and how many distinct games use any of their tags. */
    getTagCategoriesWithTags(categoryId: number | null = null) {
        return this.database.execute({
            sql: `
            SELECT
                category.id,
                category.name,
                (SELECT json_group_array(tagId) FROM (SELECT tag.id AS tagId FROM Tag tag WHERE tag.categoryId = category.id ORDER BY tag.id)) AS tagIds,
                (
                    SELECT COUNT(DISTINCT gameTag.gameId)
                    FROM GameTag gameTag
                    JOIN Tag tag ON tag.id = gameTag.tagId
                    WHERE tag.categoryId = category.id
                ) AS gameCount
            FROM
                TagCategory category
            WHERE
                ?1 IS NULL OR category.id = ?1
            ORDER BY
                category.id;
            `,
            args: [categoryId],
        })
    }

    getGameCountByTagId(tagId: number) {
        return this.database.execute({
            sql: `SELECT COUNT(*) FROM GameTag WHERE tagId = ?`,
            args: [tagId],
        })
    }

    getGameProposals() {
        return this.database.execute('SELECT * FROM GameProposal ORDER BY submittedAt DESC, id DESC')
    }

    /** A catalogue game one of whose editions has this normalized title, with its primary title (#345). */
    findGameByNormalizedTitle(normalizedTitle: string) {
        return this.database.execute({
            sql: `
                SELECT e.gameId, p.title
                FROM GameEdition e
                INNER JOIN GameEdition p ON p.gameId = e.gameId AND p.isPrimary = 1
                WHERE e.normalizedTitle = ?
                ORDER BY e.gameId ASC
                LIMIT 1
            `,
            args: [normalizedTitle],
        })
    }

    getGameProposalById(id: number) {
        return this.database.execute({
            sql: 'SELECT * FROM GameProposal WHERE id = ?',
            args: [id],
        })
    }

    getGameProposalsByStatus(status: 'pending' | 'approved' | 'rejected' | 'duplicate') {
        return this.database.execute({
            sql: 'SELECT * FROM GameProposal WHERE status = ? ORDER BY submittedAt DESC, id DESC',
            args: [status],
        })
    }

    getGameProposalsBySubmitter(submittedBy: number) {
        return this.database.execute({
            sql: 'SELECT * FROM GameProposal WHERE submittedBy = ? ORDER BY submittedAt DESC, id DESC',
            args: [submittedBy],
        })
    }

    /** Saves a proposal and tells every other active admin about it, atomically. */
    async createGameProposal(proposalData: {
        submittedBy: number
        title: string
        titleLanguage: string
        otherTitles: Array<{ languageCode: string; title: string }>
        imageUrl?: string
        gameAvgDuration?: number
        minPlayers?: number
        maxPlayers?: number
        proposedTags?: string
        notes?: string
        addTo: 'shelf' | 'wishlist' | null
        /** How many proposals one account may have waiting for review at once (#385). */
        pendingLimit: number
        adminNotification: { type: string; message: string; data: Record<string, unknown> }
    }): Promise<{ proposalId: number }> {
        const {
            submittedBy,
            title,
            titleLanguage,
            otherTitles,
            imageUrl,
            gameAvgDuration,
            minPlayers,
            maxPlayers,
            proposedTags,
            notes,
            addTo,
            pendingLimit,
            adminNotification,
        } = proposalData
        const transaction = await this.database.transaction('write')

        try {
            // Counted in the write transaction, so two proposals sent together can't both pass at the limit.
            const pending = await transaction.execute({
                sql: "SELECT COUNT(*) AS pending FROM GameProposal WHERE submittedBy = ? AND status = 'pending'",
                args: [submittedBy],
            })

            if (Number(pending.rows[0]?.['pending'] ?? 0) >= pendingLimit) {
                throw new ConflictException({
                    statusCode: 409,
                    code: 'TOO_MANY_PENDING_PROPOSALS',
                    message: `You have ${pendingLimit} games waiting for review. Propose more once some are reviewed.`,
                    context: { pendingLimit },
                })
            }

            const inserted = await transaction.execute({
                sql: `
                    INSERT INTO GameProposal (
                        submittedBy, title, imageUrl, gameAvgDuration,
                        minPlayers, maxPlayers, proposedTags, notes, addTo, titleLanguage, otherTitles
                    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                `,
                args: [
                    submittedBy,
                    title,
                    imageUrl || null,
                    gameAvgDuration || null,
                    minPlayers || null,
                    maxPlayers || null,
                    proposedTags || null,
                    notes || null,
                    addTo,
                    titleLanguage,
                    otherTitles.length > 0 ? JSON.stringify(otherTitles) : null,
                ],
            })
            const proposalId = Number(inserted.lastInsertRowid)

            await transaction.execute({
                sql: `
                    INSERT INTO Notification (accountId, type, message, data)
                    SELECT id, ?, ?, ?
                    FROM Account
                    WHERE isAdmin = 1 AND isDeleted = 0 AND id != ?
                `,
                args: [
                    adminNotification.type,
                    adminNotification.message,
                    JSON.stringify({ ...adminNotification.data, proposalId }),
                    submittedBy,
                ],
            })

            await transaction.commit()
            return { proposalId }
        } catch (error) {
            await transaction.rollback()
            throw error
        } finally {
            transaction.close()
        }
    }

    async updateGameProposal(
        id: number,
        updateData: {
            status?: 'pending' | 'approved' | 'rejected' | 'duplicate'
            reviewedBy?: number
            reviewNotes?: string
            createdGameId?: number
        },
    ) {
        const { status, reviewedBy, reviewNotes, createdGameId } = updateData

        const fields = []
        const args = []

        if (status !== undefined) {
            fields.push('status = ?')
            args.push(status)
        }

        if (reviewedBy !== undefined) {
            fields.push('reviewedBy = ?')
            args.push(reviewedBy)
        }

        if (reviewNotes !== undefined) {
            fields.push('reviewNotes = ?')
            args.push(reviewNotes)
        }

        if (createdGameId !== undefined) {
            fields.push('createdGameId = ?')
            args.push(createdGameId)
        }

        // If any review fields are being set, also set reviewedAt
        if (reviewedBy !== undefined || reviewNotes !== undefined || status !== undefined) {
            fields.push('reviewedAt = CURRENT_TIMESTAMP')
        }

        if (fields.length === 0) {
            throw new BadRequestException('No fields to update')
        }

        args.push(id)

        const sql = `
            UPDATE GameProposal
            SET ${fields.join(', ')}
            WHERE id = ?
        `

        await this.database.execute({ sql, args })

        return this.getGameProposalById(id)
    }

    deleteGameProposalById(id: number) {
        return this.database.execute({
            sql: 'DELETE FROM GameProposal WHERE id = ?',
            args: [id],
        })
    }

    // #region Admin catalogue

    /**
     * One page of the catalogue for admins: Browse's filters plus one data-quality issue. By primary edition title;
     * with an issue, the games on the most shelves come first, since fixing those helps the most people.
     */
    browseAdminCatalogue(filters: CatalogueFilters & { issue?: CatalogueQualityIssue; gameId?: number; skip: number; take: number }) {
        const { where, args } = this.adminCatalogueWhere(filters)

        return this.database.execute({
            sql: `
                SELECT g.id, g.imageUrl, g.gameAvgDuration, g.minPlayers, g.maxPlayers,
                       COALESCE(pr.title, '') AS title, art.sourceUrl AS artworkSource, g.retailPriceCents,
                       ${Object.entries(CATALOGUE_QUALITY)
                           .map(([issue, condition]) => `CASE WHEN ${condition} THEN 1 ELSE 0 END AS "${issue}"`)
                           .join(',\n                       ')}
                FROM Game g
                LEFT JOIN GameEdition pr ON pr.gameId = g.id AND pr.isPrimary = 1
                LEFT JOIN GameArtwork art ON art.gameId = g.id
                ${where}
                ORDER BY ${filters.issue ? `${OWNERS} DESC,` : ''} COALESCE(pr.title, '') COLLATE NOCASE ASC, g.id ASC
                LIMIT ? OFFSET ?
            `,
            args: [...args, filters.take, filters.skip],
        })
    }

    countAdminCatalogue(filters: CatalogueFilters & { issue?: CatalogueQualityIssue }) {
        const { where, args } = this.adminCatalogueWhere(filters)

        return this.database.execute({ sql: `SELECT COUNT(*) AS total FROM Game g ${where}`, args })
    }

    /** The tags of several games at once, by category and name. */
    getTagsOfGames(gameIds: Array<number>) {
        if (gameIds.length === 0) return Promise.resolve({ rows: [] as Array<Record<string, unknown>> })

        return this.database.execute({
            sql: `
                SELECT gameTag.gameId, tag.id, tag.name, category.name AS categoryName
                FROM GameTag gameTag
                JOIN Tag tag ON tag.id = gameTag.tagId
                JOIN TagCategory category ON category.id = tag.categoryId
                WHERE gameTag.gameId IN (${gameIds.map(() => '?').join(', ')})
                ORDER BY category.name, tag.name
            `,
            args: gameIds,
        })
    }

    /** The editions of several games at once: the primary one first, then by language code. */
    getEditionsOfGames(gameIds: Array<number>) {
        if (gameIds.length === 0) return Promise.resolve({ rows: [] as Array<Record<string, unknown>> })

        return this.database.execute({
            sql: `
                SELECT id, gameId, languageCode, title, isPrimary
                FROM GameEdition
                WHERE gameId IN (${gameIds.map(() => '?').join(', ')})
                ORDER BY gameId, isPrimary DESC, languageCode
            `,
            args: gameIds,
        })
    }

    /** Saves an admin's changes to one game in one transaction. */
    async updateGameAtomically(input: {
        gameId: number
        game: Partial<Record<'gameAvgDuration' | 'minPlayers' | 'maxPlayers' | 'retailPriceCents', number | null>>
        /** New artwork, already copied; null removes it; undefined leaves it. */
        artwork?: StoredArtwork | null
        /** The whole new set of editions, exactly one primary; undefined leaves them. */
        editions?: Array<{ languageCode: string; title: string; normalizedTitle: string; isPrimary: boolean }>
        tagIds?: Array<number>
    }): Promise<void> {
        const transaction = await this.database.transaction('write')

        try {
            const columns = Object.entries(input.game)

            if (columns.length > 0) {
                await transaction.execute({
                    sql: `UPDATE Game SET ${columns.map(([column]) => `${column} = ?`).join(', ')} WHERE id = ?`,
                    args: [...columns.map(([, value]) => value), input.gameId],
                })
            }

            if (input.artwork !== undefined) {
                for (const statement of gameArtworkStatements(input.gameId, input.artwork)) await transaction.execute(statement)
            }

            if (input.editions) {
                const languages = input.editions.map(edition => edition.languageCode)
                const gone = `languageCode NOT IN (${languages.map(() => '?').join(', ')})`

                // Editions keep their id when their language stays, so records that point at them are not lost.
                for (const statement of [
                    // A copy of a removed edition goes back to "not said"; explicit, so it never depends on foreign keys being enforced.
                    {
                        sql: `UPDATE OwnedGame SET editionId = NULL WHERE editionId IN (SELECT id FROM GameEdition WHERE gameId = ? AND ${gone})`,
                        args: [input.gameId, ...languages],
                    },
                    { sql: `DELETE FROM GameEdition WHERE gameId = ? AND ${gone}`, args: [input.gameId, ...languages] },
                    { sql: 'UPDATE GameEdition SET isPrimary = 0 WHERE gameId = ?', args: [input.gameId] },
                ]) {
                    await transaction.execute(statement)
                }

                for (const edition of input.editions) {
                    await transaction.execute(
                        gameEditionUpsert(input.gameId, edition.languageCode, edition.title, edition.normalizedTitle, edition.isPrimary),
                    )
                }
            }

            if (input.tagIds) {
                await transaction.execute({ sql: 'DELETE FROM GameTag WHERE gameId = ?', args: [input.gameId] })
                for (const tagId of input.tagIds) {
                    await transaction.execute({ sql: 'INSERT INTO GameTag (gameId, tagId) VALUES (?, ?)', args: [input.gameId, tagId] })
                }
            }

            await transaction.commit()
        } catch (error) {
            await transaction.rollback()
            throw error
        }
    }

    /**
     * Merges one tag into another: games with the merged tag get the kept one, then the merged tag is deleted.
     * Returns how many games gained the kept tag.
     */
    async mergeTagAtomically(input: { tagId: number; intoTagId: number }): Promise<{ gamesMoved: number }> {
        const transaction = await this.database.transaction('write')

        try {
            const moved = await transaction.execute({
                sql: 'INSERT OR IGNORE INTO GameTag (gameId, tagId) SELECT gameId, ? FROM GameTag WHERE tagId = ?',
                args: [input.intoTagId, input.tagId],
            })

            // Explicit, so the merge never depends on foreign-key cascades being enabled.
            await transaction.execute({ sql: 'DELETE FROM GameTag WHERE tagId = ?', args: [input.tagId] })
            const deleted = await transaction.execute({ sql: 'DELETE FROM Tag WHERE id = ?', args: [input.tagId] })

            if (deleted.rowsAffected !== 1) {
                throw new NotFoundException('Tag not found')
            }

            await transaction.commit()
            return { gamesMoved: moved.rowsAffected }
        } catch (error) {
            await transaction.rollback()
            throw error
        }
    }

    private adminCatalogueWhere(filters: CatalogueFilters & { issue?: CatalogueQualityIssue; gameId?: number }): {
        where: string
        args: Array<InValue>
    } {
        const { where, args } = this.catalogueWhere(filters)
        const conditions = where ? [where.replace(/^WHERE /, '')] : []

        if (filters.issue) conditions.push(CATALOGUE_QUALITY[filters.issue])
        if (filters.gameId !== undefined) {
            conditions.push('g.id = ?')
            args.push(filters.gameId)
        }

        return { where: conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '', args }
    }

    /**
     * The admin overview in four reads: every count in one statement, the most-owned games, the most-wanted
     * games nobody owns, and the last ten proposal decisions. Deleted accounts do not count.
     */
    getAdminOverview() {
        const issueCounts = Object.entries(CATALOGUE_QUALITY)
            .map(([issue, condition]) => `(SELECT COUNT(*) FROM Game g WHERE ${condition}) AS "${issue}"`)
            .join(',\n                    ')
        const primaryTitle = '(SELECT title FROM GameEdition t WHERE t.gameId = g.id AND t.isPrimary = 1) AS title'

        return Promise.all([
            this.database.execute(`
                SELECT
                    (SELECT COUNT(*) FROM GameProposal WHERE status = 'pending') AS pendingProposals,
                    (SELECT MIN(submittedAt) FROM GameProposal WHERE status = 'pending') AS oldestPendingAt,
                    ${issueCounts},
                    (SELECT COUNT(*) FROM Tag tag WHERE NOT EXISTS (SELECT 1 FROM GameTag gt WHERE gt.tagId = tag.id)) AS unusedTags,
                    (SELECT COUNT(*) FROM TagCategory c WHERE NOT EXISTS (SELECT 1 FROM Tag tag WHERE tag.categoryId = c.id)) AS emptyCategories,
                    (SELECT COUNT(*) FROM Game) AS games,
                    (SELECT COUNT(*) FROM GameProposal WHERE status = 'approved' AND reviewedAt >= datetime('now', '-30 days')) AS approvedLast30Days
            `),
            this.database.execute(`
                SELECT g.id AS gameId, ${primaryTitle}, COUNT(*) AS count
                FROM OwnedGame o
                JOIN Account a ON a.id = o.accountId AND a.isDeleted = 0
                JOIN Game g ON g.id = o.gameId
                GROUP BY g.id
                ORDER BY count DESC, title COLLATE NOCASE
                LIMIT 5
            `),
            this.database.execute(`
                SELECT g.id AS gameId, ${primaryTitle}, COUNT(*) AS count
                FROM WishlistedGame w
                JOIN Account a ON a.id = w.accountId AND a.isDeleted = 0
                JOIN Game g ON g.id = w.gameId
                WHERE NOT EXISTS (
                    SELECT 1 FROM OwnedGame o JOIN Account owner ON owner.id = o.accountId AND owner.isDeleted = 0 WHERE o.gameId = g.id
                )
                GROUP BY g.id
                ORDER BY count DESC, title COLLATE NOCASE
                LIMIT 5
            `),
            this.database.execute(`
                SELECT p.id, p.title, p.status, p.reviewedAt, p.createdGameId, reviewer.displayName AS reviewerName
                FROM GameProposal p
                LEFT JOIN Account reviewer ON reviewer.id = p.reviewedBy
                WHERE p.status <> 'pending' AND p.reviewedAt IS NOT NULL
                ORDER BY p.reviewedAt DESC, p.id DESC
                LIMIT 10
            `),
        ])
    }

    // #endregion
}
