import { activityStatements, recordInTransaction } from './group-activity.queries.js'
import { idempotencyStatement } from './idempotency.queries.js'
import { appendToPlayOrder, BY_PLAY_ORDER, freezePlayOrder } from './play-order.js'
import { forgetWhoIsNotComing } from './session-cleanup.js'
import { writePlays } from './session-recording.queries.js'

import type { GroupActivityEntry } from '../../../../common/types/group-activity.type.js'
import type { PlaySessionGameBody } from '../../../../common/types/session.type.js'
import type { DatabaseService } from '../database.service.js'
import type { IdempotencyRecord } from './idempotency.queries.js'
import type { InStatement } from '@libsql/client'

/** Narrows the caller's history to one group, or to the nights one game was played. */
export type HistoryFilters = { groupId?: number; gameId?: number }

/**
 * The caller's completed nights (#252), as a `SELECT m.id, m.meetDate FROM Meet m WHERE …` to build on.
 *
 * Only groups the account is in now: history has always shown only those, since the records are read
 * through `getMeetsByIdsForAccount`. Starting from the account's groups also means the query never
 * reads other groups' nights. Unfiltered, or for one game, a night counts when the account attended it,
 * played in it without being on its list (older recordings), or did either as a linked group person.
 * For one group it is that group's history: every completed night, so a member who recorded or missed a
 * night can still find and correct it (#373).
 */
export function historyNights(accountId: number, filters: HistoryFilters = {}): { sql: string; args: Array<number> } {
    const conditions = ["m.status = 'completed'", 'm.groupId IN (SELECT gm.groupId FROM GroupMembership gm WHERE gm.accountId = ?)']
    const args = [accountId]

    if (filters.groupId !== undefined) {
        conditions.push('m.groupId = ?')
        args.push(filters.groupId)
    }
    if (filters.gameId !== undefined) {
        conditions.push("EXISTS (SELECT 1 FROM MeetGame fg WHERE fg.meetId = m.id AND fg.gameId = ? AND fg.gameStatus = 'played')")
        args.push(filters.gameId)
    }
    // One group's history is all of its nights; your own is the nights you were at.
    if (filters.groupId === undefined) {
        conditions.push(`(
            EXISTS (
                SELECT 1 FROM MeetAttendee ma
                WHERE ma.meetId = m.id AND ma.accountId = ? AND ma.attendanceStatus = 'attended'
            )
            OR (
                EXISTS (SELECT 1 FROM MeetAccountGame mag WHERE mag.meetId = m.id AND mag.accountId = ?)
                AND NOT EXISTS (SELECT 1 FROM MeetAttendee ma WHERE ma.meetId = m.id AND ma.accountId = ?)
            )
            OR EXISTS (
                SELECT 1 FROM MeetPersonAttendee mpa
                INNER JOIN GroupPerson gp ON gp.id = mpa.groupPersonId
                WHERE mpa.meetId = m.id AND gp.accountId = ? AND mpa.attendanceStatus = 'attended'
            )
            OR EXISTS (
                SELECT 1 FROM MeetPersonGame mpg
                INNER JOIN GroupPerson gp ON gp.id = mpg.groupPersonId
                WHERE mpg.meetId = m.id AND gp.accountId = ?
            )
        )`)
        args.push(accountId, accountId, accountId, accountId, accountId)
    }

    return { sql: `SELECT m.id, m.meetDate FROM Meet m WHERE ${conditions.join(' AND ')}`, args }
}

/** A played game of a night in `mine` that is still in the catalogue, as history lists it, with how many times it was played. */
const PLAYED_IN_MINE = `
    SELECT mg.meetId, mg.gameId,
        MAX(1, (SELECT COUNT(*) FROM MeetPlay mp WHERE mp.meetId = mg.meetId AND mp.gameId = mg.gameId)) AS plays
    FROM MeetGame mg
    INNER JOIN mine ON mine.id = mg.meetId
    INNER JOIN Game g ON g.id = mg.gameId
    WHERE mg.gameStatus = 'played'
`

/**
 * Finished or cancelled nights stay in the game-night list this many days (#252). The session wizard asks the server
 * for older days (DAYS_IN_SESSION_LIST in the frontend): change both together.
 */
export const RECENT_MEETS_DAYS = 30
/** At most this many nights answer `GET /play/users/:userId/meets/around`, three days of one group. */
export const MEETS_AROUND_MAX = 50

/** Ties for the most played game are broken by title; this many are titled at most. */
export const MOST_PLAYED_CANDIDATES = 50

type CompletedSessionInput = {
    /** Recorded in the same transaction, so a repeat of the key creates nothing (#246). */
    idempotency?: IdempotencyRecord
    plays?: PlaySessionGameBody[]
    groupId: number
    createdBy: number
    sessionDate: string
    timezone: string
    notes?: string
    attendeeIds: Array<number>
    groupPersonIds?: Array<number>
    games: Array<{ gameId: number; participantIds: Array<number> }>
    personGames?: Array<{ gameId: number; participantIds: Array<number> }>
    /** The history entry, written with the session; its `meetId` is filled in. */
    activity?: GroupActivityEntry
}

type ScheduledSessionInput = {
    /** Recorded in the same transaction, so a repeat of the key creates nothing (#246). */
    idempotency?: IdempotencyRecord
    status?: 'scheduled' | 'active'
    groupId: number
    createdBy: number
    sessionDate: string
    timezone: string
    notes?: string
    attendeeIds: Array<number>
    groupPersonIds?: Array<number>
    plannedGameIds: Array<number>
    /** The history entry, written with the session; its `meetId` is filled in. */
    activity?: GroupActivityEntry
}

/** A result only stays while its person is still recorded as playing that game. */
function deleteOrphanedResults(meetId: number): InStatement {
    return {
        sql: `
            DELETE FROM MeetGameResult
            WHERE meetId = ?
              AND (
                (accountId IS NOT NULL AND NOT EXISTS (
                    SELECT 1 FROM MeetAccountGame mag
                    WHERE mag.meetId = MeetGameResult.meetId AND mag.gameId = MeetGameResult.gameId AND mag.accountId = MeetGameResult.accountId
                ))
                OR (groupPersonId IS NOT NULL AND NOT EXISTS (
                    SELECT 1 FROM MeetPersonGame mpg
                    WHERE mpg.meetId = MeetGameResult.meetId AND mpg.gameId = MeetGameResult.gameId AND mpg.groupPersonId = MeetGameResult.groupPersonId
                ))
              )
        `,
        args: [meetId],
    }
}

export type GameResultRow = { accountId: number | null; groupPersonId: number | null; isWinner: boolean; score: number | null }

/** One change to one played game of a night (#459): the rest of the night is left alone. */
export type PlayedGameChange =
    | { type: 'mark'; accountIds: Array<number>; personIds: Array<number> }
    | { type: 'unmark' }
    | { type: 'player'; accountId: number | null; groupPersonId: number | null; played: boolean }

/** One person of a night: a member account, or a group person. */
export type Invitee = { accountId: number } | { groupPersonId: number }

/** The results of a game whatever their order, to tell whether two readings say the same. */
function resultsKey(results: Array<GameResultRow>): string {
    return results
        .map(row => `${row.accountId === null ? `p${row.groupPersonId}` : `a${row.accountId}`}:${row.isWinner}:${row.score}`)
        .sort()
        .join()
}

/** Game sessions (`Meet` tables): attendees, played games, and per-account games. */
export class SessionQueries {
    constructor(private readonly database: DatabaseService) {}

    /**
     * Sessions in the account's groups, with the account's own RSVP (null when not invited), bounded so the
     * list stops growing with every night ever played (#252): every night still open (planned, running, or
     * waiting for results), every night of the last `RECENT_MEETS_DAYS` days, and each group's last
     * completed night, which Home shows as "Last: …". Older nights are in the history.
     */
    getMeetsForAccount(accountId: number) {
        return this.database.execute({
            sql: `
                SELECT DISTINCT m.id, m.groupId, m.createdBy, m.meetDate, m.isConfirmed,
                    m.status, m.timezone, m.notes,
                    COALESCE(
                        (SELECT ma.rsvpStatus FROM MeetAttendee ma WHERE ma.meetId = m.id AND ma.accountId = ?),
                        (SELECT mpa.rsvpStatus FROM MeetPersonAttendee mpa
                            INNER JOIN GroupPerson gp ON gp.id = mpa.groupPersonId
                            WHERE mpa.meetId = m.id AND gp.accountId = ?)
                    ) AS myRsvpStatus
                FROM Meet m
                INNER JOIN GroupMembership gm ON gm.groupId = m.groupId
                WHERE gm.accountId = ?
                  AND (
                      m.status IN ('scheduled', 'active')
                      OR datetime(m.meetDate) >= datetime('now', ?)
                      OR m.id IN (
                          SELECT id FROM (
                              SELECT last.id, ROW_NUMBER() OVER (
                                  PARTITION BY last.groupId ORDER BY datetime(last.meetDate) DESC, last.id DESC
                              ) AS position
                              FROM Meet last
                              INNER JOIN GroupMembership mine ON mine.groupId = last.groupId AND mine.accountId = ?
                              WHERE last.status = 'completed'
                          )
                          WHERE position = 1
                      )
                  )
            `,
            args: [accountId, accountId, accountId, `-${RECENT_MEETS_DAYS} days`, accountId],
        })
    }

    /** Sessions in groups the account belongs to; others are left out. */
    getMeetsByIdsForAccount(meetIds: Array<number>, accountId: number) {
        return this.database.execute({
            sql: `
                SELECT m.id, m.groupId, m.createdBy, m.meetDate, m.isConfirmed,
                    m.status, m.timezone, m.notes
                FROM Meet m
                INNER JOIN GroupMembership gm ON gm.groupId = m.groupId
                WHERE m.id IN (${meetIds.map(() => '?').join(', ')}) AND gm.accountId = ?
            `,
            args: [...meetIds, accountId],
        })
    }

    /**
     * Everything a history record needs about many sessions, in six queries
     * whatever the number of sessions.
     */
    async getHistoryDetailsByMeetIds(meetIds: Array<number>) {
        const ids = meetIds.map(() => '?').join(', ')
        const [attendedAccounts, attendedPeople, playedGames, personPlays, accountPlays, winners] = await Promise.all([
            this.database.execute({
                sql: `SELECT meetId, accountId FROM MeetAttendee WHERE meetId IN (${ids}) AND attendanceStatus = 'attended'`,
                args: meetIds,
            }),
            this.database.execute({
                sql: `SELECT meetId, groupPersonId FROM MeetPersonAttendee WHERE meetId IN (${ids}) AND attendanceStatus = 'attended'`,
                args: meetIds,
            }),
            this.database.execute({
                sql: `SELECT meetId, gameId, (SELECT COUNT(*) FROM MeetPlay mp WHERE mp.meetId = MeetGame.meetId AND mp.gameId = MeetGame.gameId) AS plays FROM MeetGame WHERE meetId IN (${ids}) AND gameStatus = 'played' ORDER BY meetId, ${BY_PLAY_ORDER}`,
                args: meetIds,
            }),
            this.database.execute({
                sql: `SELECT meetId, gameId, groupPersonId FROM MeetPersonGame WHERE meetId IN (${ids}) ORDER BY groupPersonId`,
                args: meetIds,
            }),
            this.database.execute({
                sql: `SELECT DISTINCT meetId, gameId, accountId FROM MeetAccountGame WHERE meetId IN (${ids}) ORDER BY accountId`,
                args: meetIds,
            }),
            this.database.execute({
                sql: `SELECT meetId, gameId, accountId, groupPersonId FROM MeetGameResult WHERE meetId IN (${ids}) AND isWinner = 1`,
                args: meetIds,
            }),
        ])
        const group = <T>(rows: Array<Record<string, unknown>>, value: (row: Record<string, unknown>) => T) => {
            const byMeet = new Map<number, Array<T>>()

            for (const row of rows) byMeet.set(Number(row.meetId), [...(byMeet.get(Number(row.meetId)) ?? []), value(row)])
            return byMeet
        }

        return {
            attendedAccountIds: group(attendedAccounts.rows, row => Number(row.accountId)),
            attendedPersonIds: group(attendedPeople.rows, row => Number(row.groupPersonId)),
            playedGameIds: group(playedGames.rows, row => Number(row.gameId)),
            playCounts: group(playedGames.rows, row => ({ gameId: Number(row.gameId), count: Number(row.plays) || 1 })),
            personPlays: group(personPlays.rows, row => ({ gameId: Number(row.gameId), personId: Number(row.groupPersonId) })),
            accountPlays: group(accountPlays.rows, row => ({ gameId: Number(row.gameId), accountId: Number(row.accountId) })),
            winners: group(winners.rows, row => ({
                gameId: Number(row.gameId),
                accountId: row.accountId === null ? null : Number(row.accountId),
                personId: row.groupPersonId === null ? null : Number(row.groupPersonId),
            })),
        }
    }

    getMeetByIdForAccount(meetId: number, accountId: number) {
        return this.database.execute({
            sql: `
                SELECT m.id, m.groupId, m.createdBy, m.meetDate, m.isConfirmed,
                    m.status, m.timezone, m.notes
                FROM Meet m
                INNER JOIN GroupMembership gm ON gm.groupId = m.groupId
                WHERE m.id = ? AND gm.accountId = ?
            `,
            args: [meetId, accountId],
        })
    }

    /**
     * A session the account can see (it is in the group), with what decides what they may do (ADR-0019):
     * columns 0-7 the session (id, groupId, createdBy, meetDate, isConfirmed, status, timezone, notes),
     * then 8 `isGroupOwner` (1/0) and 9 the account's own answer
     * (null when not invited, directly or through a linked group person).
     */
    getMeetAccessForAccount(meetId: number, accountId: number) {
        return this.database.execute({
            sql: `
                SELECT m.id, m.groupId, m.createdBy, m.meetDate, m.isConfirmed,
                    m.status, m.timezone, m.notes,
                    CASE WHEN g.createdBy = ? THEN 1 ELSE 0 END AS isGroupOwner,
                    COALESCE(
                        (SELECT ma.rsvpStatus FROM MeetAttendee ma WHERE ma.meetId = m.id AND ma.accountId = ?),
                        (SELECT mpa.rsvpStatus FROM MeetPersonAttendee mpa
                            INNER JOIN GroupPerson gp ON gp.id = mpa.groupPersonId
                            WHERE mpa.meetId = m.id AND gp.accountId = ?)
                    ) AS myRsvpStatus
                FROM Meet m
                INNER JOIN UserGroup g ON g.id = m.groupId
                INNER JOIN GroupMembership gm ON gm.groupId = m.groupId AND gm.accountId = ?
                WHERE m.id = ?
            `,
            args: [accountId, accountId, accountId, accountId, meetId],
        })
    }

    /** Whoever played a game in the session was there: mark them attended, never the other way round. */
    async markPlayersAttended(meetId: number): Promise<void> {
        // Each update only ever sets 'attended', so the two need no transaction and can be repeated.
        await this.database.execute({
            sql: `
                UPDATE MeetAttendee SET attendanceStatus = 'attended'
                WHERE meetId = ? AND accountId IN (SELECT accountId FROM MeetAccountGame WHERE meetId = ?)
            `,
            args: [meetId, meetId],
        })
        await this.database.execute({
            sql: `
                UPDATE MeetPersonAttendee SET attendanceStatus = 'attended'
                WHERE meetId = ? AND groupPersonId IN (SELECT groupPersonId FROM MeetPersonGame WHERE meetId = ?)
            `,
            args: [meetId, meetId],
        })
    }

    /** Number of games marked as played in a session. */
    countPlayedMeetGames(meetId: number) {
        return this.database.execute({
            sql: "SELECT COUNT(*) AS played FROM MeetGame WHERE meetId = ? AND gameStatus = 'played'",
            args: [meetId],
        })
    }

    /** Changes the status if it is still `expectedStatus`; `meetDate`, when given, replaces the session date. */
    async updateMeetStatus(
        meetId: number,
        expectedStatus: 'scheduled' | 'active' | 'completed' | 'cancelled',
        status: 'scheduled' | 'active' | 'completed' | 'cancelled',
        meetDate?: string,
        activity?: GroupActivityEntry,
    ) {
        const transaction = await this.database.transaction('write')

        try {
            const result = await transaction.execute({
                sql: `
                    UPDATE Meet
                    SET status = ?, isConfirmed = ?, meetDate = COALESCE(?, meetDate), updatedAt = CURRENT_TIMESTAMP
                    WHERE id = ? AND status = ?
                `,
                args: [status, status === 'completed' || status === 'cancelled', meetDate ?? null, meetId, expectedStatus],
            })

            if (result.rowsAffected === 1 && (status === 'completed' || status === 'cancelled')) {
                await transaction.execute({
                    sql: `
                        UPDATE MeetGame
                        SET gameStatus = 'skipped'
                        WHERE meetId = ? AND gameStatus = 'planned'
                    `,
                    args: [meetId],
                })
            }
            if (result.rowsAffected === 1) await recordInTransaction(transaction, activity)

            await transaction.commit()
            return result
        } catch (error) {
            await transaction.rollback()
            throw error
        } finally {
            transaction.close()
        }
    }

    async replaceMeetPlannedGames(
        meetId: number,
        gameIds: Array<number>,
        expectedStatus: 'scheduled' | 'active',
        activity?: GroupActivityEntry,
    ): Promise<boolean> {
        const transaction = await this.database.transaction('write')

        try {
            const statusGuard = await transaction.execute({
                sql: 'UPDATE Meet SET updatedAt = CURRENT_TIMESTAMP WHERE id = ? AND status = ?',
                args: [meetId, expectedStatus],
            })

            if (statusGuard.rowsAffected !== 1) {
                await transaction.commit()
                return false
            }

            // Only games leaving the list go, so the rest keep their bringer and their place (#115).
            await transaction.execute({
                sql: `DELETE FROM MeetGame WHERE meetId = ? AND gameStatus = 'planned'${
                    gameIds.length > 0 ? ` AND gameId NOT IN (${gameIds.map(() => '?').join(', ')})` : ''
                }`,
                args: [meetId, ...gameIds],
            })
            if (gameIds.length > 0) {
                await transaction.batch(
                    gameIds.map(gameId => ({
                        sql: "INSERT OR IGNORE INTO MeetGame (meetId, gameId, gameStatus) VALUES (?, ?, 'planned')",
                        args: [meetId, gameId],
                    })),
                )
            }
            await recordInTransaction(transaction, activity)
            await transaction.commit()
            return true
        } catch (error) {
            await transaction.rollback()
            throw error
        } finally {
            transaction.close()
        }
    }

    /**
     * Adds and takes off shortlisted games, against what is stored at that moment: games others proposed meanwhile stay,
     * with their votes (#459). A game taken off loses its votes. The history entry names only what really changed.
     */
    async changeMeetPlannedGames(
        meetId: number,
        expectedStatus: 'scheduled' | 'active',
        change: { addGameIds: Array<number>; removeGameIds: Array<number> },
        activity: (added: Array<number>, removed: Array<number>) => GroupActivityEntry,
    ): Promise<'changed' | 'unchanged' | 'conflict'> {
        const transaction = await this.database.transaction('write')

        try {
            const statusGuard = await transaction.execute({
                sql: 'UPDATE Meet SET updatedAt = CURRENT_TIMESTAMP WHERE id = ? AND status = ?',
                args: [meetId, expectedStatus],
            })

            if (statusGuard.rowsAffected !== 1) {
                await transaction.rollback()
                return 'conflict'
            }
            const { rows } = await transaction.execute({ sql: 'SELECT gameId, gameStatus FROM MeetGame WHERE meetId = ?', args: [meetId] })
            const statusOf = new Map(rows.map(row => [Number(row[0]), String(row[1])]))
            // A game unmarked as played (skipped) can go back on the shortlist.
            const added = change.addGameIds.filter(gameId => !['planned', 'played'].includes(statusOf.get(gameId) ?? ''))
            const removed = change.removeGameIds.filter(gameId => statusOf.get(gameId) === 'planned')

            if (added.length === 0 && removed.length === 0) {
                await transaction.rollback()
                return 'unchanged'
            }
            await transaction.batch([
                ...added.map(gameId => ({
                    sql: "INSERT INTO MeetGame (meetId, gameId, gameStatus) VALUES (?, ?, 'planned') ON CONFLICT (meetId, gameId) DO UPDATE SET gameStatus = 'planned'",
                    args: [meetId, gameId],
                })),
                ...removed.flatMap(gameId => [
                    { sql: 'DELETE FROM MeetGame WHERE meetId = ? AND gameId = ?', args: [meetId, gameId] },
                    { sql: 'DELETE FROM MeetGameVote WHERE meetId = ? AND gameId = ?', args: [meetId, gameId] },
                ]),
            ])
            await recordInTransaction(transaction, activity(added, removed))
            await transaction.commit()
            return 'changed'
        } catch (error) {
            await transaction.rollback()
            throw error
        } finally {
            transaction.close()
        }
    }

    /** Invited group people who have not declined. */
    async getMeetComingPersonIds(meetId: number): Promise<Array<number>> {
        const result = await this.database.execute({
            sql: "SELECT groupPersonId FROM MeetPersonAttendee WHERE meetId = ? AND rsvpStatus != 'declined'",
            args: [meetId],
        })

        return result.rows.map(row => Number(row[0]))
    }

    /**
     * Who brings each shortlisted game (#115); games nobody has claimed are left out. `copyTitle` and `copyTitleLanguage` are
     * the title of the edition the bringer's copy is (ADR-0025 rule 1), null when they have not said, the bringer has no account, or they
     * have left the group, which no longer sees their shelf (#461).
     */
    async getMeetGameBringers(meetId: number): Promise<
        Array<{
            gameId: number
            accountId: number | null
            groupPersonId: number | null
            copyTitle: string | null
            copyTitleLanguage: string | null
        }>
    > {
        const copyEdition = (column: string) => `(
            SELECT oe.${column}
            FROM OwnedGame og
            JOIN GameEdition oe ON oe.id = og.editionId AND oe.gameId = mg.gameId
            WHERE og.gameId = mg.gameId
              AND og.accountId = COALESCE(mg.broughtByAccountId, (SELECT gp.accountId FROM GroupPerson gp WHERE gp.id = mg.broughtByPersonId))
              AND EXISTS (
                  SELECT 1
                  FROM Meet m
                  JOIN UserGroup ug ON ug.id = m.groupId
                  WHERE m.id = mg.meetId
                    AND (ug.createdBy = og.accountId
                        OR EXISTS (SELECT 1 FROM GroupMembership gm WHERE gm.groupId = ug.id AND gm.accountId = og.accountId))
              )
        )`
        const result = await this.database.execute({
            sql: `
                SELECT mg.gameId, mg.broughtByAccountId, mg.broughtByPersonId, ${copyEdition('title')}, ${copyEdition('languageCode')}
                FROM MeetGame mg
                WHERE mg.meetId = ? AND mg.gameStatus = 'planned' AND (mg.broughtByAccountId IS NOT NULL OR mg.broughtByPersonId IS NOT NULL)
            `,
            args: [meetId],
        })

        return result.rows.map(row => ({
            gameId: Number(row[0]),
            accountId: row[1] === null ? null : Number(row[1]),
            groupPersonId: row[2] === null ? null : Number(row[2]),
            copyTitle: row[3] === null ? null : String(row[3]),
            copyTitleLanguage: row[4] === null ? null : String(row[4]),
        }))
    }

    /** Sets or clears who brings one shortlisted game; false when the game is not on the shortlist. */
    async setMeetGameBringer(
        meetId: number,
        gameId: number,
        bringer: { accountId: number | null; groupPersonId: number | null },
        activity?: GroupActivityEntry,
    ) {
        const [result] = await this.database.batch([
            {
                sql: "UPDATE MeetGame SET broughtByAccountId = ?, broughtByPersonId = ? WHERE meetId = ? AND gameId = ? AND gameStatus = 'planned'",
                args: [bringer.accountId, bringer.groupPersonId, meetId, gameId],
            },
            ...activityStatements(activity, { onlyIfChanged: true }),
        ])

        return result?.rowsAffected === 1
    }

    /** Drops the votes and games to bring of anyone no longer coming to the night (declined or uninvited). */
    async forgetWhoIsNotComing(meetId: number): Promise<void> {
        const transaction = await this.database.transaction('write')

        try {
            await transaction.batch(forgetWhoIsNotComing('?', [meetId]))
            await transaction.commit()
        } catch (error) {
            await transaction.rollback()
            throw error
        } finally {
            transaction.close()
        }
    }

    /** Whether the account owns the game: on their shelf, or asserted for their group person in this group. */
    async accountOwnsGame(accountId: number, gameId: number, groupId: number): Promise<boolean> {
        const result = await this.database.execute({
            sql: `
                SELECT 1 FROM OwnedGame WHERE accountId = ? AND gameId = ?
                UNION ALL
                SELECT 1 FROM GroupPersonGameOwnership o
                INNER JOIN GroupPerson gp ON gp.id = o.groupPersonId
                WHERE gp.accountId = ? AND gp.groupId = ? AND o.gameId = ? AND o.status = 'asserted'
                LIMIT 1
            `,
            args: [accountId, gameId, accountId, groupId, gameId],
        })

        return result.rows.length > 0
    }

    async groupPersonOwnsGame(groupPersonId: number, gameId: number): Promise<boolean> {
        const result = await this.database.execute({
            sql: "SELECT 1 FROM GroupPersonGameOwnership WHERE groupPersonId = ? AND gameId = ? AND status = 'asserted'",
            args: [groupPersonId, gameId],
        })

        return result.rows.length > 0
    }

    /** The games an account has said it will bring, per session, for the sessions in its list. */
    async getGamesToBringForAccount(accountId: number): Promise<Map<number, Array<number>>> {
        const result = await this.database.execute({
            sql: "SELECT meetId, gameId FROM MeetGame WHERE broughtByAccountId = ? AND gameStatus = 'planned' ORDER BY createdAt",
            args: [accountId],
        })
        const byMeet = new Map<number, Array<number>>()

        for (const row of result.rows) {
            const meetId = Number(row[0])

            byMeet.set(meetId, [...(byMeet.get(meetId) ?? []), Number(row[1])])
        }
        return byMeet
    }

    /** Per-night votes (#114): one row per account and shortlisted game. */
    async getMeetGameVotes(meetId: number): Promise<Array<{ gameId: number; accountIds: Array<number> }>> {
        const result = await this.database.execute({
            sql: 'SELECT gameId, accountId FROM MeetGameVote WHERE meetId = ? ORDER BY rowid',
            args: [meetId],
        })
        const byGame = new Map<number, Array<number>>()

        for (const row of result.rows) {
            const gameId = Number(row[0])

            byGame.set(gameId, [...(byGame.get(gameId) ?? []), Number(row[1])])
        }
        return [...byGame].map(([gameId, accountIds]) => ({ gameId, accountIds }))
    }

    async getMeetPlannedGameIds(meetId: number): Promise<Array<number>> {
        const result = await this.database.execute({
            sql: "SELECT gameId FROM MeetGame WHERE meetId = ? AND gameStatus = 'planned' ORDER BY createdAt, gameId",
            args: [meetId],
        })

        return result.rows.map(row => Number(row[0]))
    }

    /** Every game on the night: shortlisted, played or skipped. */
    async getMeetGameIds(meetId: number): Promise<Array<number>> {
        const result = await this.database.execute({ sql: 'SELECT gameId FROM MeetGame WHERE meetId = ?', args: [meetId] })

        return result.rows.map(row => Number(row[0]))
    }

    /** Adds one game to the shortlist; a game already planned or played stays as it is, with no history entry. */
    addMeetPlannedGame(meetId: number, gameId: number, activity?: GroupActivityEntry) {
        return this.database.batch([
            {
                sql: `INSERT INTO MeetGame (meetId, gameId, gameStatus) VALUES (?, ?, 'planned')
                    ON CONFLICT (meetId, gameId) DO UPDATE SET gameStatus = 'planned' WHERE gameStatus = 'skipped'`,
                args: [meetId, gameId],
            },
            ...activityStatements(activity, { onlyIfChanged: true }),
        ])
    }

    addMeetGameVote(meetId: number, gameId: number, accountId: number) {
        return this.database.execute({
            sql: 'INSERT OR IGNORE INTO MeetGameVote (meetId, gameId, accountId) VALUES (?, ?, ?)',
            args: [meetId, gameId, accountId],
        })
    }

    removeMeetGameVote(meetId: number, gameId: number, accountId: number) {
        return this.database.execute({
            sql: 'DELETE FROM MeetGameVote WHERE meetId = ? AND gameId = ? AND accountId = ?',
            args: [meetId, gameId, accountId],
        })
    }

    /**
     * The played games someone who was there said nobody in the group owns (#382). Only games still marked played:
     * an answer for a game taken off the night stays stored and counts again if the game comes back.
     */
    async getMeetNotOwnedGameIds(meetId: number): Promise<Array<number>> {
        const result = await this.database.execute({
            sql: `
                SELECT n.gameId FROM MeetGameNotOwned n
                INNER JOIN MeetGame mg ON mg.meetId = n.meetId AND mg.gameId = n.gameId AND mg.gameStatus = 'played'
                WHERE n.meetId = ?
                ORDER BY n.gameId
            `,
            args: [meetId],
        })

        return result.rows.map(row => Number(row[0]))
    }

    /** One answer per night and game: a second "not ours" keeps the first, with who gave it. */
    addMeetNotOwnedGame(meetId: number, gameId: number, accountId: number) {
        return this.database.execute({
            sql: 'INSERT OR IGNORE INTO MeetGameNotOwned (meetId, gameId, accountId) VALUES (?, ?, ?)',
            args: [meetId, gameId, accountId],
        })
    }

    removeMeetNotOwnedGame(meetId: number, gameId: number) {
        return this.database.execute({
            sql: 'DELETE FROM MeetGameNotOwned WHERE meetId = ? AND gameId = ?',
            args: [meetId, gameId],
        })
    }

    /** Votes follow the shortlist: a game taken off it loses its votes. */
    deleteMeetGameVotesOffShortlist(meetId: number) {
        return this.database.execute({
            sql: 'DELETE FROM MeetGameVote WHERE meetId = ? AND gameId NOT IN (SELECT gameId FROM MeetGame WHERE meetId = ?)',
            args: [meetId, meetId],
        })
    }

    /**
     * Marks or unmarks one game, or adds or takes out one of its players, against what is stored at that moment:
     * games, players and results others saved meanwhile stay (#459). The history entry is written only if something changed.
     */
    async changePlayedGame(
        meetId: number,
        gameId: number,
        expectedStatus: 'scheduled' | 'active',
        change: PlayedGameChange,
        activity: GroupActivityEntry,
    ): Promise<'changed' | 'unchanged' | 'conflict' | 'not-played' | 'last-player'> {
        const transaction = await this.database.transaction('write')

        try {
            const statusGuard = await transaction.execute({
                sql: "UPDATE Meet SET updatedAt = CURRENT_TIMESTAMP WHERE id = ? AND status = ? AND NOT EXISTS (SELECT 1 FROM MeetPlay WHERE meetId = Meet.id GROUP BY gameId HAVING COUNT(*) > 1 OR COUNT(json_extract(details, '$.outcome')) > 0)",
                args: [meetId, expectedStatus],
            })

            if (statusGuard.rowsAffected !== 1) {
                await transaction.rollback()
                return 'conflict'
            }

            const game = await transaction.execute({
                sql: `SELECT gameStatus = 'played',
                        (SELECT COUNT(*) FROM MeetAccountGame WHERE meetId = mg.meetId AND gameId = mg.gameId)
                            + (SELECT COUNT(*) FROM MeetPersonGame WHERE meetId = mg.meetId AND gameId = mg.gameId),
                        EXISTS (SELECT 1 FROM MeetAccountGame WHERE meetId = mg.meetId AND gameId = mg.gameId AND accountId = ?)
                            OR EXISTS (SELECT 1 FROM MeetPersonGame WHERE meetId = mg.meetId AND gameId = mg.gameId AND groupPersonId = ?)
                    FROM MeetGame mg WHERE meetId = ? AND gameId = ?`,
                args: [
                    change.type === 'player' ? change.accountId : null,
                    change.type === 'player' ? change.groupPersonId : null,
                    meetId,
                    gameId,
                ],
            })
            const isPlayed = Number(game.rows[0]?.[0] ?? 0) === 1
            const players = Number(game.rows[0]?.[1] ?? 0)
            const isPlayer = Number(game.rows[0]?.[2] ?? 0) === 1

            if (change.type === 'player' && !isPlayed) {
                await transaction.rollback()
                return 'not-played'
            }
            if (change.type === 'player' ? isPlayer === change.played : isPlayed === (change.type === 'mark')) {
                await transaction.rollback()
                return 'unchanged'
            }
            if (change.type === 'player' && !change.played && players === 1) {
                await transaction.rollback()
                return 'last-player'
            }

            // Games already played keep their place before their plays go (#379).
            const statements: Array<InStatement> = [
                freezePlayOrder(meetId),
                { sql: 'DELETE FROM MeetPlay WHERE meetId = ?', args: [meetId] },
            ]
            const addAccount = (accountId: number): InStatement => ({
                sql: 'INSERT OR IGNORE INTO MeetAccountGame (meetId, accountId, gameId) VALUES (?, ?, ?)',
                args: [meetId, accountId, gameId],
            })
            const addPerson = (groupPersonId: number): InStatement => ({
                sql: 'INSERT OR IGNORE INTO MeetPersonGame (meetId, groupPersonId, gameId) VALUES (?, ?, ?)',
                args: [meetId, groupPersonId, gameId],
            })
            const removeAllPlayers: Array<InStatement> = ['MeetAccountGame', 'MeetPersonGame'].map(table => ({
                sql: `DELETE FROM ${table} WHERE meetId = ? AND gameId = ?`,
                args: [meetId, gameId],
            }))

            if (change.type === 'mark') {
                statements.push(
                    ...removeAllPlayers,
                    { sql: "UPDATE MeetGame SET gameStatus = 'played' WHERE meetId = ? AND gameId = ?", args: [meetId, gameId] },
                    { sql: "INSERT OR IGNORE INTO MeetGame (meetId, gameId, gameStatus) VALUES (?, ?, 'played')", args: [meetId, gameId] },
                    appendToPlayOrder(meetId, gameId),
                    ...change.accountIds.map(addAccount),
                    ...change.personIds.map(addPerson),
                )
            } else if (change.type === 'unmark') {
                statements.push(
                    {
                        sql: "UPDATE MeetGame SET gameStatus = 'skipped', playOrder = NULL WHERE meetId = ? AND gameId = ?",
                        args: [meetId, gameId],
                    },
                    ...removeAllPlayers,
                )
            } else if (change.accountId !== null) {
                statements.push(
                    change.played
                        ? addAccount(change.accountId)
                        : {
                              sql: 'DELETE FROM MeetAccountGame WHERE meetId = ? AND gameId = ? AND accountId = ?',
                              args: [meetId, gameId, change.accountId],
                          },
                )
            } else if (change.groupPersonId !== null) {
                statements.push(
                    change.played
                        ? addPerson(change.groupPersonId)
                        : {
                              sql: 'DELETE FROM MeetPersonGame WHERE meetId = ? AND gameId = ? AND groupPersonId = ?',
                              args: [meetId, gameId, change.groupPersonId],
                          },
                )
            }
            await transaction.batch([...statements, deleteOrphanedResults(meetId)])
            await recordInTransaction(transaction, activity)
            await transaction.commit()
            return 'changed'
        } catch (error) {
            await transaction.rollback()
            throw error
        } finally {
            transaction.close()
        }
    }

    async replaceMeetPlayedGames(
        meetId: number,
        games: Array<{ gameId: number; participantIds: Array<number> }>,
        expectedStatus: 'scheduled' | 'active',
        personGames: Array<{ gameId: number; participantIds: Array<number> }> = [],
        activity?: GroupActivityEntry,
    ): Promise<{
        applied: boolean
        playedGameIds: Array<number>
        skippedGameIds: Array<number>
        playedGameParticipants: Array<{ gameId: number; participantIds: Array<number> }>
    }> {
        const transaction = await this.database.transaction('write')

        try {
            const statusGuard = await transaction.execute({
                sql: "UPDATE Meet SET updatedAt = CURRENT_TIMESTAMP WHERE id = ? AND status = ? AND NOT EXISTS (SELECT 1 FROM MeetPlay WHERE meetId = Meet.id GROUP BY gameId HAVING COUNT(*) > 1 OR COUNT(json_extract(details, '$.outcome')) > 0)",
                args: [meetId, expectedStatus],
            })

            if (statusGuard.rowsAffected !== 1) {
                await transaction.commit()
                return { applied: false, playedGameIds: [], skippedGameIds: [], playedGameParticipants: [] }
            }

            // Games already played keep their place before their plays go (#379).
            await transaction.batch([freezePlayOrder(meetId), { sql: 'DELETE FROM MeetPlay WHERE meetId = ?', args: [meetId] }])

            const gameIds = games.map(game => game.gameId)
            const placeholders = gameIds.map(() => '?').join(', ')
            const keepPlayedCondition = gameIds.length > 0 ? `AND gameId NOT IN (${placeholders})` : ''

            // Only an unmarked game is skipped; the rest of the shortlist waits for the night to finish.
            await transaction.execute({
                sql: `
                    UPDATE MeetGame
                    SET gameStatus = 'skipped', playOrder = NULL
                    WHERE meetId = ? AND gameStatus = 'played' ${keepPlayedCondition}
                `,
                args: [meetId, ...gameIds],
            })

            if (gameIds.length > 0) {
                await transaction.execute({
                    sql: `UPDATE MeetGame SET gameStatus = 'played' WHERE meetId = ? AND gameId IN (${placeholders})`,
                    args: [meetId, ...gameIds],
                })
                await transaction.batch(
                    gameIds.flatMap(gameId => [
                        {
                            sql: "INSERT OR IGNORE INTO MeetGame (meetId, gameId, gameStatus) VALUES (?, ?, 'played')",
                            args: [meetId, gameId],
                        },
                        // A game marked now goes after the ones already played, in the order sent.
                        appendToPlayOrder(meetId, gameId),
                    ]),
                )
            }

            await transaction.execute({
                sql: 'DELETE FROM MeetAccountGame WHERE meetId = ?',
                args: [meetId],
            })

            const participantStatements: Array<InStatement> = []

            for (const game of games) {
                for (const accountId of game.participantIds) {
                    participantStatements.push({
                        sql: 'INSERT OR IGNORE INTO MeetAccountGame (meetId, accountId, gameId) VALUES (?, ?, ?)',
                        args: [meetId, accountId, game.gameId],
                    })
                }
            }
            if (participantStatements.length > 0) {
                await transaction.batch(participantStatements)
            }

            await transaction.execute({ sql: 'DELETE FROM MeetPersonGame WHERE meetId = ?', args: [meetId] })
            const personParticipantStatements: Array<InStatement> = []

            for (const game of personGames) {
                for (const groupPersonId of game.participantIds) {
                    personParticipantStatements.push({
                        sql: 'INSERT OR IGNORE INTO MeetPersonGame (meetId, groupPersonId, gameId) VALUES (?, ?, ?)',
                        args: [meetId, groupPersonId, game.gameId],
                    })
                }
            }
            if (personParticipantStatements.length > 0) await transaction.batch(personParticipantStatements)

            await transaction.execute(deleteOrphanedResults(meetId))

            const result = await transaction.execute({
                sql: `SELECT gameId, gameStatus FROM MeetGame WHERE meetId = ? AND gameStatus IN ('played', 'skipped') ORDER BY ${BY_PLAY_ORDER}`,
                args: [meetId],
            })
            const participantResult = await transaction.execute({
                sql: 'SELECT gameId, accountId FROM MeetAccountGame WHERE meetId = ? ORDER BY gameId ASC, accountId ASC',
                args: [meetId],
            })

            await recordInTransaction(transaction, activity)
            await transaction.commit()

            const participantMap = new Map<number, Array<number>>()

            for (const row of participantResult.rows) {
                const gameId = Number(row[0])
                const participantIds = participantMap.get(gameId) ?? []

                participantIds.push(Number(row[1]))
                participantMap.set(gameId, participantIds)
            }

            return {
                applied: true,
                playedGameIds: result.rows.filter(row => String(row[1]) === 'played').map(row => Number(row[0])),
                skippedGameIds: result.rows.filter(row => String(row[1]) === 'skipped').map(row => Number(row[0])),
                playedGameParticipants: [...participantMap.entries()].map(([gameId, participantIds]) => ({ gameId, participantIds })),
            }
        } catch (error) {
            await transaction.rollback()
            throw error
        } finally {
            transaction.close()
        }
    }

    /**
     * For a night with only group people. `playedGameParticipants` lists accounts, as everywhere, so it is empty: a group
     * person's id there reads as someone else's account, and each player counts twice.
     */
    async replaceMeetPlayedPersonGames(
        meetId: number,
        games: Array<{ gameId: number; participantIds: Array<number> }>,
        expectedStatus: 'scheduled' | 'active',
        activity?: GroupActivityEntry,
    ): Promise<{
        applied: boolean
        playedGameIds: Array<number>
        skippedGameIds: Array<number>
        playedGameParticipants: Array<{ gameId: number; participantIds: Array<number> }>
    }> {
        const transaction = await this.database.transaction('write')

        try {
            const statusGuard = await transaction.execute({
                sql: "UPDATE Meet SET updatedAt = CURRENT_TIMESTAMP WHERE id = ? AND status = ? AND NOT EXISTS (SELECT 1 FROM MeetPlay WHERE meetId = Meet.id GROUP BY gameId HAVING COUNT(*) > 1 OR COUNT(json_extract(details, '$.outcome')) > 0)",
                args: [meetId, expectedStatus],
            })

            if (statusGuard.rowsAffected !== 1) {
                await transaction.commit()
                return { applied: false, playedGameIds: [], skippedGameIds: [], playedGameParticipants: [] }
            }

            // Games already played keep their place before their plays go (#379).
            await transaction.batch([freezePlayOrder(meetId), { sql: 'DELETE FROM MeetPlay WHERE meetId = ?', args: [meetId] }])

            const gameIds = games.map(game => game.gameId)
            const placeholders = gameIds.map(() => '?').join(', ')
            const keepPlayedCondition = gameIds.length > 0 ? `AND gameId NOT IN (${placeholders})` : ''

            // Only an unmarked game is skipped; the rest of the shortlist waits for the night to finish.
            await transaction.execute({
                sql: `
                    UPDATE MeetGame
                    SET gameStatus = 'skipped', playOrder = NULL
                    WHERE meetId = ? AND gameStatus = 'played' ${keepPlayedCondition}
                `,
                args: [meetId, ...gameIds],
            })

            if (gameIds.length > 0) {
                await transaction.execute({
                    sql: `UPDATE MeetGame SET gameStatus = 'played' WHERE meetId = ? AND gameId IN (${placeholders})`,
                    args: [meetId, ...gameIds],
                })
                await transaction.batch(
                    gameIds.flatMap(gameId => [
                        {
                            sql: "INSERT OR IGNORE INTO MeetGame (meetId, gameId, gameStatus) VALUES (?, ?, 'played')",
                            args: [meetId, gameId],
                        },
                        // A game marked now goes after the ones already played, in the order sent.
                        appendToPlayOrder(meetId, gameId),
                    ]),
                )
            }

            await transaction.execute({ sql: 'DELETE FROM MeetPersonGame WHERE meetId = ?', args: [meetId] })
            const participantStatements: Array<InStatement> = []

            for (const game of games) {
                for (const groupPersonId of game.participantIds) {
                    participantStatements.push({
                        sql: 'INSERT OR IGNORE INTO MeetPersonGame (meetId, groupPersonId, gameId) VALUES (?, ?, ?)',
                        args: [meetId, groupPersonId, game.gameId],
                    })
                }
            }
            if (participantStatements.length > 0) await transaction.batch(participantStatements)

            await transaction.execute(deleteOrphanedResults(meetId))

            const result = await transaction.execute({
                sql: `SELECT gameId, gameStatus FROM MeetGame WHERE meetId = ? AND gameStatus IN ('played', 'skipped') ORDER BY ${BY_PLAY_ORDER}`,
                args: [meetId],
            })

            await recordInTransaction(transaction, activity)
            await transaction.commit()

            return {
                applied: true,
                playedGameIds: result.rows.filter(row => String(row[1]) === 'played').map(row => Number(row[0])),
                skippedGameIds: result.rows.filter(row => String(row[1]) === 'skipped').map(row => Number(row[0])),
                playedGameParticipants: [],
            }
        } catch (error) {
            await transaction.rollback()
            throw error
        } finally {
            transaction.close()
        }
    }

    async getPlayedGameIdsByMeetId(meetId: number): Promise<Array<number>> {
        const resultSet = await this.database.execute({
            sql: `SELECT gameId FROM MeetGame WHERE meetId = ? AND gameStatus = 'played' ORDER BY ${BY_PLAY_ORDER}`,
            args: [meetId],
        })

        return resultSet.rows.map(row => Number(row[0]))
    }

    async getMeetPlayedGameParticipants(meetId: number): Promise<Array<{ gameId: number; participantIds: Array<number> }>> {
        const resultSet = await this.database.execute({
            sql: `
                SELECT gameId, accountId
                FROM MeetAccountGame
                WHERE meetId = ?
                ORDER BY gameId ASC, accountId ASC
            `,
            args: [meetId],
        })

        const participantMap = new Map<number, Array<number>>()

        for (const row of resultSet.rows) {
            const gameId = Number(row[0])
            const participantIds = participantMap.get(gameId) ?? []

            participantIds.push(Number(row[1]))
            participantMap.set(gameId, participantIds)
        }

        return [...participantMap.entries()].map(([gameId, participantIds]) => ({ gameId, participantIds }))
    }

    getMeetsByGroupId(groupId: number) {
        return this.database.execute({
            sql: `
                SELECT id, groupId, createdBy, meetDate, isConfirmed,
                    status, timezone, notes
                FROM Meet
                WHERE groupId = ?
            `,
            args: [groupId],
        })
    }

    getMeetDetailsByIdForAccount(meetId: number, accountId: number) {
        return this.database.execute({
            sql: `
            SELECT 
                m.id,
                m.groupId,
                m.createdBy,
                m.meetDate,
                m.isConfirmed,
                (
                    SELECT json_group_array(ma.accountId)
                    FROM MeetAttendee ma
                    WHERE ma.meetId = m.id
                ) AS attendees,
                (
                    SELECT json_group_array(json_object(
                        'accountId', ma.accountId,
                        'rsvpStatus', ma.rsvpStatus,
                        'attendanceStatus', ma.attendanceStatus
                    ))
                    FROM MeetAttendee ma
                    WHERE ma.meetId = m.id
                ) AS attendeeStatuses,
                (
                    -- In the order they were played (#379): an ordered subquery is never flattened into an aggregate.
                    SELECT json_group_array(gameId)
                    FROM (SELECT gameId FROM MeetGame WHERE meetId = m.id AND gameStatus = 'played' ORDER BY ${BY_PLAY_ORDER})
                ) AS playedGames,
                (
                    SELECT json_group_array(mg.gameId)
                    FROM MeetGame mg
                    WHERE mg.meetId = m.id AND mg.gameStatus = 'planned'
                ) AS plannedGames,
                (
                    SELECT json_group_array(mg.gameId)
                    FROM MeetGame mg
                    WHERE mg.meetId = m.id AND mg.gameStatus = 'skipped'
                ) AS skippedGames,
                (
                    SELECT COALESCE(json_group_array(json_object(
                        'gameId', mg.gameId,
                        'participantIds', json(COALESCE((
                            SELECT json_group_array(mag.accountId)
                            FROM MeetAccountGame mag
                            WHERE mag.meetId = m.id AND mag.gameId = mg.gameId
                        ), '[]'))
                    )), '[]')
                    FROM MeetGame mg
                    WHERE mg.meetId = m.id AND mg.gameStatus = 'played'
                ) AS playedGameParticipants,
                m.status,
                m.timezone,
                m.notes,
                (
                    SELECT json_group_array(mpa.groupPersonId)
                    FROM MeetPersonAttendee mpa
                    WHERE mpa.meetId = m.id
                ) AS participants,
                (
                    SELECT json_group_array(json_object(
                        'groupPersonId', mpa.groupPersonId,
                        'rsvpStatus', mpa.rsvpStatus,
                        'attendanceStatus', mpa.attendanceStatus
                    ))
                    FROM MeetPersonAttendee mpa
                    WHERE mpa.meetId = m.id
                ) AS participantStatuses,
                (
                    SELECT COALESCE(json_group_array(json_object(
                        'gameId', mg.gameId,
                        'participantIds', json(COALESCE((
                            SELECT json_group_array(mpg.groupPersonId)
                            FROM MeetPersonGame mpg
                            WHERE mpg.meetId = m.id AND mpg.gameId = mg.gameId
                        ), '[]'))
                    )), '[]')
                    FROM MeetGame mg
                    WHERE mg.meetId = m.id AND mg.gameStatus = 'played'
                ) AS playedGamePersonParticipants,
                (
                    SELECT json_group_array(json_object(
                        'gameId', r.gameId,
                        'accountId', r.accountId,
                        'groupPersonId', r.groupPersonId,
                        'isWinner', r.isWinner,
                        'score', r.score
                    ))
                    FROM MeetGameResult r
                    WHERE r.meetId = m.id
                ) AS gameResults
            FROM Meet m
            INNER JOIN GroupMembership gm ON gm.groupId = m.groupId
            WHERE m.id = ? AND gm.accountId = ?
            `,
            args: [meetId, accountId],
        })
    }

    getMeetAttendeeForAccount(meetId: number, accountId: number) {
        return this.database.execute({
            sql: `
                SELECT ma.meetId, ma.accountId, ma.rsvpStatus, ma.attendanceStatus, ma.respondedAt, m.status, m.groupId
                FROM MeetAttendee ma
                INNER JOIN Meet m ON m.id = ma.meetId
                WHERE ma.meetId = ? AND ma.accountId = ?
            `,
            args: [meetId, accountId],
        })
    }

    /**
     * Saves an answer. A night started on the spot counts everyone as there: whoever then says they can't make it
     * no longer is, unless they played something.
     */
    async updateMeetAttendeeRsvp(meetId: number, accountId: number, rsvpStatus: 'accepted' | 'declined', activity?: GroupActivityEntry) {
        const [result] = await this.database.batch([
            {
                sql: `
                    UPDATE MeetAttendee
                    SET rsvpStatus = ?1, respondedAt = CURRENT_TIMESTAMP, attendanceStatus = CASE
                        WHEN ?1 = 'declined' AND attendanceStatus = 'attended' AND NOT EXISTS (
                            SELECT 1 FROM MeetAccountGame g WHERE g.meetId = MeetAttendee.meetId AND g.accountId = MeetAttendee.accountId
                        ) THEN 'unknown' ELSE attendanceStatus END
                    WHERE meetId = ?2 AND accountId = ?3
                `,
                args: [rsvpStatus, meetId, accountId],
            },
            ...activityStatements(activity, { onlyIfChanged: true }),
        ])

        return { rowsAffected: result?.rowsAffected ?? 0 }
    }

    async getMeetAttendeeIds(meetId: number): Promise<Array<number>> {
        const resultSet = await this.database.execute({
            sql: 'SELECT accountId FROM MeetAttendee WHERE meetId = ?',
            args: [meetId],
        })

        return resultSet.rows.map(row => Number(row[0]))
    }

    async getMeetPersonIds(meetId: number): Promise<Array<number>> {
        const resultSet = await this.database.execute({
            sql: 'SELECT groupPersonId FROM MeetPersonAttendee WHERE meetId = ?',
            args: [meetId],
        })

        return resultSet.rows.map(row => Number(row[0]))
    }

    async getMeetAttendedPersonIds(meetId: number): Promise<Array<number>> {
        const resultSet = await this.database.execute({
            sql: "SELECT groupPersonId FROM MeetPersonAttendee WHERE meetId = ? AND attendanceStatus = 'attended'",
            args: [meetId],
        })

        return resultSet.rows.map(row => Number(row[0]))
    }

    async getMeetPlayedGamePersonParticipants(meetId: number): Promise<Array<{ gameId: number; participantIds: Array<number> }>> {
        const resultSet = await this.database.execute({
            sql: `
                SELECT gameId, groupPersonId
                FROM MeetPersonGame
                WHERE meetId = ?
                ORDER BY gameId ASC, groupPersonId ASC
            `,
            args: [meetId],
        })

        const participantMap = new Map<number, Array<number>>()

        for (const row of resultSet.rows) {
            const gameId = Number(row[0])
            const participantIds = participantMap.get(gameId) ?? []

            participantIds.push(Number(row[1]))
            participantMap.set(gameId, participantIds)
        }

        return [...participantMap.entries()].map(([gameId, participantIds]) => ({ gameId, participantIds }))
    }

    getMeetPersonAttendeeForAccount(meetId: number, accountId: number) {
        return this.database.execute({
            sql: `
                SELECT mpa.meetId, mpa.groupPersonId, mpa.rsvpStatus, mpa.attendanceStatus, mpa.respondedAt, m.status, m.groupId
                FROM MeetPersonAttendee mpa
                INNER JOIN Meet m ON m.id = mpa.meetId
                INNER JOIN GroupPerson gp ON gp.id = mpa.groupPersonId
                WHERE mpa.meetId = ? AND gp.accountId = ?
            `,
            args: [meetId, accountId],
        })
    }

    /** As updateMeetAttendeeRsvp, for a group person. */
    async updateMeetPersonAttendeeRsvp(
        meetId: number,
        groupPersonId: number,
        rsvpStatus: 'accepted' | 'declined',
        activity?: GroupActivityEntry,
    ) {
        const [result] = await this.database.batch([
            {
                sql: `
                    UPDATE MeetPersonAttendee
                    SET rsvpStatus = ?1, respondedAt = CURRENT_TIMESTAMP, attendanceStatus = CASE
                        WHEN ?1 = 'declined' AND attendanceStatus = 'attended' AND NOT EXISTS (
                            SELECT 1 FROM MeetPersonGame g
                            WHERE g.meetId = MeetPersonAttendee.meetId AND g.groupPersonId = MeetPersonAttendee.groupPersonId
                        ) THEN 'unknown' ELSE attendanceStatus END
                    WHERE meetId = ?2 AND groupPersonId = ?3
                `,
                args: [rsvpStatus, meetId, groupPersonId],
            },
            ...activityStatements(activity, { onlyIfChanged: true }),
        ])

        return { rowsAffected: result?.rowsAffected ?? 0 }
    }

    async getMeetAttendedAccountIds(meetId: number): Promise<Array<number>> {
        const resultSet = await this.database.execute({
            sql: "SELECT accountId FROM MeetAttendee WHERE meetId = ? AND attendanceStatus = 'attended'",
            args: [meetId],
        })

        return resultSet.rows.map(row => Number(row[0]))
    }

    /**
     * The ids of one group's nights from the day before `day` (YYYY-MM-DD) to the day after, newest first, if the
     * account is in the group: enough for the client to keep those on `day` in each night's own time zone (#252).
     */
    async getGroupMeetIdsAround(accountId: number, groupId: number, day: string): Promise<Array<number>> {
        const resultSet = await this.database.execute({
            sql: `
                SELECT m.id
                FROM Meet m
                INNER JOIN GroupMembership gm ON gm.groupId = m.groupId AND gm.accountId = ?
                WHERE m.groupId = ?
                  AND datetime(m.meetDate) >= datetime(?, '-1 day')
                  AND datetime(m.meetDate) < datetime(?, '+2 days')
                ORDER BY datetime(m.meetDate) DESC, m.id DESC
                LIMIT ?
            `,
            args: [accountId, groupId, day, day, MEETS_AROUND_MAX],
        })

        return resultSet.rows.map(row => Number(row[0]))
    }

    /**
     * One page of the caller's completed nights, newest first (#252): at most `limit` ids, older than
     * the night `before` when given. Ask for one more than you show to know whether more remain.
     * Always bounded: no read answers every night at once (#298).
     */
    async getHistoryMeetIdsPage(accountId: number, filters: HistoryFilters, before: number | null, limit: number): Promise<Array<number>> {
        const nights = historyNights(accountId, filters)
        const cursor =
            before === null
                ? ''
                : `AND (
                      datetime(m.meetDate) < (SELECT datetime(c.meetDate) FROM Meet c WHERE c.id = ?)
                      OR (datetime(m.meetDate) = (SELECT datetime(c.meetDate) FROM Meet c WHERE c.id = ?) AND m.id < ?)
                  )`
        const resultSet = await this.database.execute({
            sql: `${nights.sql} ${cursor} ORDER BY datetime(m.meetDate) DESC, m.id DESC LIMIT ?`,
            args: [...nights.args, ...(before === null ? [] : [before, before, before]), limit],
        })

        return resultSet.rows.map(row => Number(row[0]))
    }

    /**
     * Totals over the caller's whole history in four queries, however long it is (#252): nights; games
     * played and the most played candidates; different people; and the games the caller played most.
     */
    async getHistorySummary(accountId: number, filters: HistoryFilters) {
        const nights = historyNights(accountId, filters)
        const mine = `WITH mine AS (${nights.sql})`
        const [count, games, people, myGames] = await Promise.all([
            this.database.execute({ sql: `${mine} SELECT COUNT(*) FROM mine`, args: nights.args }),
            this.database.execute({
                sql: `
                    ${mine}, played AS (${PLAYED_IN_MINE}),
                    perGame AS (SELECT gameId, COUNT(*) AS nights, SUM(plays) AS plays FROM played GROUP BY gameId)
                    SELECT gameId, nights,
                        (SELECT COUNT(*) FROM perGame) AS uniqueGames,
                        (SELECT SUM(plays) FROM perGame) AS gamesPlayed
                    FROM perGame
                    WHERE nights = (SELECT MAX(nights) FROM perGame)
                    ORDER BY gameId
                    LIMIT ?
                `,
                args: [...nights.args, MOST_PLAYED_CANDIDATES],
            }),
            // Everyone once, as the app lists them: a group person linked to an account is that account.
            this.database.execute({
                sql: `
                    ${mine}, played AS (${PLAYED_IN_MINE})
                    SELECT COUNT(DISTINCT person) FROM (
                        SELECT 'account:' || ma.accountId AS person
                        FROM MeetAttendee ma INNER JOIN mine ON mine.id = ma.meetId
                        WHERE ma.attendanceStatus = 'attended'
                        UNION ALL
                        SELECT CASE WHEN gp.accountId IS NULL THEN 'person:' || gp.id ELSE 'account:' || gp.accountId END
                        FROM MeetPersonAttendee mpa
                        INNER JOIN mine ON mine.id = mpa.meetId
                        INNER JOIN GroupPerson gp ON gp.id = mpa.groupPersonId
                        WHERE mpa.attendanceStatus = 'attended'
                        UNION ALL
                        SELECT 'account:' || mag.accountId
                        FROM MeetAccountGame mag
                        INNER JOIN played ON played.meetId = mag.meetId AND played.gameId = mag.gameId
                        UNION ALL
                        SELECT CASE WHEN gp.accountId IS NULL THEN 'person:' || gp.id ELSE 'account:' || gp.accountId END
                        FROM MeetPersonGame mpg
                        INNER JOIN played ON played.meetId = mpg.meetId AND played.gameId = mpg.gameId
                        INNER JOIN GroupPerson gp ON gp.id = mpg.groupPersonId
                    )
                `,
                args: nights.args,
            }),
            // The games the caller played as an account, as the You page has always counted them.
            this.database.execute({
                sql: `
                    ${mine}, played AS (${PLAYED_IN_MINE})
                    SELECT played.gameId, SUM(played.plays) AS plays,
                        SUM(EXISTS (
                            SELECT 1 FROM MeetGameResult r
                            WHERE r.meetId = played.meetId AND r.gameId = played.gameId AND r.accountId = ? AND r.isWinner = 1
                        )) AS wins
                    FROM played
                    WHERE EXISTS (
                        SELECT 1 FROM MeetAccountGame mag
                        WHERE mag.meetId = played.meetId AND mag.gameId = played.gameId AND mag.accountId = ?
                    )
                    GROUP BY played.gameId
                    ORDER BY plays DESC, wins DESC, played.gameId ASC
                    LIMIT 5
                `,
                args: [...nights.args, accountId, accountId],
            }),
        ])
        const [first] = games.rows

        return {
            nights: Number(count.rows[0]?.[0] ?? 0),
            uniqueGames: Number(first?.[2] ?? 0),
            gamesPlayed: Number(first?.[3] ?? 0),
            mostPlayedCandidates: games.rows.map(row => ({ gameId: Number(row[0]), nights: Number(row[1]) })),
            people: Number(people.rows[0]?.[0] ?? 0),
            myMostPlayed: myGames.rows.map(row => ({ gameId: Number(row[0]), plays: Number(row[1]), wins: Number(row[2]) })),
        }
    }

    /**
     * The games the account played on its completed nights, once each: as itself, or as a group person linked
     * to it, the same people Home asks to rate a night's games. Newest night first.
     */
    async getPlayedGameIds(accountId: number): Promise<Array<number>> {
        const nights = historyNights(accountId)
        const result = await this.database.execute({
            sql: `
                WITH mine AS (${nights.sql}), played AS (${PLAYED_IN_MINE})
                SELECT played.gameId, MAX(datetime(mine.meetDate)) AS lastPlayed
                FROM played
                INNER JOIN mine ON mine.id = played.meetId
                WHERE EXISTS (
                    SELECT 1 FROM MeetAccountGame mag
                    WHERE mag.meetId = played.meetId AND mag.gameId = played.gameId AND mag.accountId = ?
                ) OR EXISTS (
                    SELECT 1 FROM MeetPersonGame mpg
                    INNER JOIN GroupPerson gp ON gp.id = mpg.groupPersonId
                    WHERE mpg.meetId = played.meetId AND mpg.gameId = played.gameId AND gp.accountId = ?
                )
                GROUP BY played.gameId
                ORDER BY lastPlayed DESC, played.gameId ASC
            `,
            args: [...nights.args, accountId, accountId],
        })

        return result.rows.map(row => Number(row[0]))
    }

    /**
     * Records whether one invited person came, leaving everyone else as they are (#459). Whoever played a game was there
     * (ADR-0019), so taking them off changes nothing. The history entry gets everyone marked as there after the change.
     */
    async changeAttendance(
        meetId: number,
        person: Invitee,
        attended: boolean,
        activity: (attendedAccountIds: Array<number>, attendedPersonIds: Array<number>) => GroupActivityEntry,
    ): Promise<'changed' | 'unchanged' | 'conflict' | 'not-invited'> {
        const isAccount = 'accountId' in person
        const id = isAccount ? person.accountId : person.groupPersonId
        const [table, column, played] = isAccount
            ? ['MeetAttendee', 'accountId', 'MeetAccountGame']
            : ['MeetPersonAttendee', 'groupPersonId', 'MeetPersonGame']
        const transaction = await this.database.transaction('write')

        try {
            // Finished meanwhile is fine: who came can be recorded afterwards too.
            const statusGuard = await transaction.execute({
                sql: "UPDATE Meet SET updatedAt = CURRENT_TIMESTAMP WHERE id = ? AND status IN ('active', 'completed')",
                args: [meetId],
            })

            if (statusGuard.rowsAffected !== 1) {
                await transaction.rollback()
                return 'conflict'
            }
            const [invited] = (
                await transaction.execute({
                    sql: `SELECT attendanceStatus, EXISTS (SELECT 1 FROM ${played} WHERE meetId = ? AND ${column} = ?)
                        FROM ${table} WHERE meetId = ? AND ${column} = ?`,
                    args: [meetId, id, meetId, id],
                })
            ).rows

            if (!invited) {
                await transaction.rollback()
                return 'not-invited'
            }
            if ((invited[0] === 'attended') === attended || (!attended && Number(invited[1]) === 1)) {
                await transaction.rollback()
                return 'unchanged'
            }
            await transaction.execute({
                sql: `UPDATE ${table} SET attendanceStatus = ? WHERE meetId = ? AND ${column} = ?`,
                args: [attended ? 'attended' : 'absent', meetId, id],
            })
            const [accounts, people] = await transaction.batch([
                { sql: "SELECT accountId FROM MeetAttendee WHERE meetId = ? AND attendanceStatus = 'attended'", args: [meetId] },
                { sql: "SELECT groupPersonId FROM MeetPersonAttendee WHERE meetId = ? AND attendanceStatus = 'attended'", args: [meetId] },
            ])
            const ids = (result: typeof accounts) => (result?.rows ?? []).map(row => Number(row[0]))

            await recordInTransaction(transaction, activity(ids(accounts), ids(people)))
            await transaction.commit()
            return 'changed'
        } catch (error) {
            await transaction.rollback()
            throw error
        } finally {
            transaction.close()
        }
    }

    async updateMeetAttendance(meetId: number, attendedIds: Array<number>, activity?: GroupActivityEntry): Promise<void> {
        const transaction = await this.database.transaction('write')

        try {
            const attendanceCondition = attendedIds.length === 0 ? '0' : `accountId IN (${attendedIds.map(() => '?').join(', ')})`

            await transaction.execute({
                sql: `
                    UPDATE MeetAttendee
                    SET attendanceStatus = CASE
                        WHEN ${attendanceCondition} THEN 'attended'
                        ELSE 'absent'
                    END
                    WHERE meetId = ?
                `,
                args: [...attendedIds, meetId],
            })
            await recordInTransaction(transaction, activity)
            await transaction.commit()
        } catch (error) {
            await transaction.rollback()
            throw error
        } finally {
            transaction.close()
        }
    }

    async updateMeetPersonAttendance(meetId: number, attendedIds: Array<number>, activity?: GroupActivityEntry): Promise<void> {
        const transaction = await this.database.transaction('write')

        try {
            const attendanceCondition = attendedIds.length === 0 ? '0' : `groupPersonId IN (${attendedIds.map(() => '?').join(', ')})`

            await transaction.execute({
                sql: `
                    UPDATE MeetPersonAttendee
                    SET attendanceStatus = CASE
                        WHEN ${attendanceCondition} THEN 'attended'
                        ELSE 'absent'
                    END
                    WHERE meetId = ?
                `,
                args: [...attendedIds, meetId],
            })
            await recordInTransaction(transaction, activity)
            await transaction.commit()
        } catch (error) {
            await transaction.rollback()
            throw error
        } finally {
            transaction.close()
        }
    }

    async createCompletedSession(input: CompletedSessionInput) {
        const transaction = await this.database.transaction('write')

        try {
            const meetResult = await transaction.execute({
                sql: `
                INSERT INTO Meet (groupId, createdBy, meetDate, isConfirmed, status, timezone, notes, updatedAt)
                    VALUES (?, ?, ?, TRUE, 'completed', ?, ?, CURRENT_TIMESTAMP)
                `,
                args: [input.groupId, input.createdBy, input.sessionDate, input.timezone, input.notes ?? null],
            })
            const meetId = Number(meetResult.lastInsertRowid)
            // First, so a repeat of the same key fails here and its transaction creates nothing (#246).
            const statements: Array<InStatement> = input.idempotency ? [idempotencyStatement(input.idempotency, meetId)] : []

            for (const accountId of input.attendeeIds) {
                statements.push({
                    sql: `
                        INSERT INTO MeetAttendee (meetId, accountId, rsvpStatus, attendanceStatus)
                        VALUES (?, ?, 'accepted', 'attended')
                    `,
                    args: [meetId, accountId],
                })
            }

            for (const groupPersonId of input.groupPersonIds ?? []) {
                statements.push({
                    sql: `
                        INSERT INTO MeetPersonAttendee (meetId, groupPersonId, rsvpStatus, attendanceStatus)
                        VALUES (?, ?, 'accepted', 'attended')
                    `,
                    args: [meetId, groupPersonId],
                })
            }

            // The games come in the order they were played (#379); the plays, when sent, say the same.
            for (const [playOrder, game] of input.games.entries()) {
                statements.push({
                    sql: `
                        INSERT INTO MeetGame (meetId, gameId, gameStatus, playOrder)
                        VALUES (?, ?, 'played', ?)
                    `,
                    args: [meetId, game.gameId, playOrder],
                })

                for (const accountId of game.participantIds) {
                    statements.push({
                        sql: `
                            INSERT OR IGNORE INTO MeetAccountGame (meetId, accountId, gameId)
                            VALUES (?, ?, ?)
                        `,
                        args: [meetId, accountId, game.gameId],
                    })
                }
            }

            for (const game of input.personGames ?? []) {
                for (const groupPersonId of game.participantIds) {
                    statements.push({
                        sql: `
                            INSERT OR IGNORE INTO MeetPersonGame (meetId, groupPersonId, gameId)
                            VALUES (?, ?, ?)
                        `,
                        args: [meetId, groupPersonId, game.gameId],
                    })
                }
            }

            await transaction.batch([...statements, ...activityStatements(input.activity && { ...input.activity, meetId })])
            if (input.plays) await writePlays(transaction, meetId, input.plays)
            await transaction.commit()

            return { lastInsertRowid: meetId }
        } catch (error) {
            // A failed rollback must not hide why the write failed: a key conflict or a timeout decides what happens next.
            await transaction.rollback().catch(() => undefined)
            throw error
        } finally {
            transaction.close()
        }
    }

    async createScheduledSession(input: ScheduledSessionInput) {
        const transaction = await this.database.transaction('write')

        try {
            const meetResult = await transaction.execute({
                sql: `
                    INSERT INTO Meet (groupId, createdBy, meetDate, isConfirmed, status, timezone, notes, updatedAt)
                    VALUES (?, ?, ?, FALSE, ?, ?, ?, CURRENT_TIMESTAMP)
                `,
                args: [input.groupId, input.createdBy, input.sessionDate, input.status ?? 'scheduled', input.timezone, input.notes ?? null],
            })
            const meetId = Number(meetResult.lastInsertRowid)
            // First, so a repeat of the same key fails here and its transaction creates nothing (#246).
            const statements: Array<InStatement> = input.idempotency ? [idempotencyStatement(input.idempotency, meetId)] : []

            statements.push(
                ...input.attendeeIds.map(accountId => ({
                    sql: `
                    INSERT INTO MeetAttendee (meetId, accountId, rsvpStatus, attendanceStatus)
                    VALUES (?, ?, ${input.status === 'active' ? "'accepted', 'attended'" : "'pending', 'unknown'"})
                `,
                    args: [meetId, accountId],
                })),
            )

            for (const groupPersonId of input.groupPersonIds ?? []) {
                statements.push({
                    sql: `
                        INSERT INTO MeetPersonAttendee (meetId, groupPersonId, rsvpStatus, attendanceStatus)
                        VALUES (?, ?, ${input.status === 'active' ? "'accepted', 'attended'" : "'pending', 'unknown'"})
                    `,
                    args: [meetId, groupPersonId],
                })
            }

            for (const gameId of input.plannedGameIds) {
                statements.push({
                    sql: `
                        INSERT INTO MeetGame (meetId, gameId, gameStatus)
                        VALUES (?, ?, 'planned')
                    `,
                    args: [meetId, gameId],
                })
            }

            await transaction.batch([...statements, ...activityStatements(input.activity && { ...input.activity, meetId })])
            await transaction.commit()

            return { lastInsertRowid: meetId }
        } catch (error) {
            // A failed rollback must not hide why the write failed: a key conflict or a timeout decides what happens next.
            await transaction.rollback().catch(() => undefined)
            throw error
        } finally {
            transaction.close()
        }
    }

    addGroupMembersToMeeting(meetId: number, groupId: number) {
        return this.database.execute({
            sql: `
            INSERT OR IGNORE INTO MeetAttendee (meetId, accountId, rsvpStatus, attendanceStatus)
            SELECT ?, gm.accountId
                , 'pending', 'unknown'
            FROM GroupMembership gm
            WHERE gm.groupId = ?;
            `,
            args: [meetId, groupId],
        })
    }

    /**
     * Invites one person, or takes them off, against what is stored at that moment: everyone else stays invited, with
     * their answer (#459, #460). Someone already invited through their other identity (account or linked group person)
     * is not invited twice. The history entry is written only if something changed.
     */
    async changeInvite(
        meetId: number,
        expectedStatus: 'scheduled' | 'active',
        invitee: Invitee,
        invited: boolean,
        activity: GroupActivityEntry,
    ): Promise<'changed' | 'unchanged' | 'conflict' | 'played' | 'last-person'> {
        const isAccount = 'accountId' in invitee
        const id = isAccount ? invitee.accountId : invitee.groupPersonId
        const [table, column, played] = isAccount
            ? ['MeetAttendee', 'accountId', 'MeetAccountGame']
            : ['MeetPersonAttendee', 'groupPersonId', 'MeetPersonGame']
        const transaction = await this.database.transaction('write')

        try {
            const statusGuard = await transaction.execute({
                sql: 'UPDATE Meet SET updatedAt = CURRENT_TIMESTAMP WHERE id = ? AND status = ?',
                args: [meetId, expectedStatus],
            })

            if (statusGuard.rowsAffected !== 1) {
                await transaction.rollback()
                return 'conflict'
            }

            const otherIdentity = isAccount
                ? `SELECT 1 FROM MeetPersonAttendee a JOIN GroupPerson p ON p.id = a.groupPersonId WHERE a.meetId = ? AND p.accountId = ?`
                : `SELECT 1 FROM MeetAttendee a JOIN GroupPerson p ON p.accountId = a.accountId WHERE a.meetId = ? AND p.id = ?`
            const [state] = (
                await transaction.execute({
                    sql: `SELECT EXISTS (SELECT 1 FROM ${table} WHERE meetId = ? AND ${column} = ?),
                        EXISTS (${otherIdentity}),
                        EXISTS (SELECT 1 FROM ${played} WHERE meetId = ? AND ${column} = ?),
                        (SELECT COUNT(*) FROM MeetAttendee WHERE meetId = ?) + (SELECT COUNT(*) FROM MeetPersonAttendee WHERE meetId = ?)`,
                    args: [meetId, id, meetId, id, meetId, id, meetId, meetId],
                })
            ).rows
            const isInvited = Number(state?.[0]) === 1

            if (isInvited === invited || (invited && Number(state?.[1]) === 1)) {
                await transaction.rollback()
                return 'unchanged'
            }
            if (!invited && Number(state?.[2]) === 1) {
                await transaction.rollback()
                return 'played'
            }
            if (!invited && Number(state?.[3]) === 1) {
                await transaction.rollback()
                return 'last-person'
            }

            await transaction.batch(
                invited
                    ? [
                          {
                              sql: `INSERT INTO ${table} (meetId, ${column}, rsvpStatus, attendanceStatus) VALUES (?, ?, 'pending', 'unknown')`,
                              args: [meetId, id],
                          },
                      ]
                    : [
                          { sql: `DELETE FROM ${table} WHERE meetId = ? AND ${column} = ?`, args: [meetId, id] },
                          // Whoever is no longer invited no longer votes or brings games.
                          ...forgetWhoIsNotComing('?', [meetId]),
                      ],
            )
            await recordInTransaction(transaction, activity)
            await transaction.commit()
            return 'changed'
        } catch (error) {
            await transaction.rollback()
            throw error
        } finally {
            transaction.close()
        }
    }

    async replaceMeetAttendees(
        meetId: number,
        accountIds: Array<number>,
        expectedStatus: 'scheduled' | 'active',
        activity?: GroupActivityEntry,
    ): Promise<boolean> {
        const transaction = await this.database.transaction('write')

        try {
            const statusGuard = await transaction.execute({
                sql: 'UPDATE Meet SET updatedAt = CURRENT_TIMESTAMP WHERE id = ? AND status = ?',
                args: [meetId, expectedStatus],
            })

            if (statusGuard.rowsAffected !== 1) {
                await transaction.commit()
                return false
            }

            await transaction.execute({
                sql:
                    accountIds.length > 0
                        ? `DELETE FROM MeetAttendee WHERE meetId = ? AND accountId NOT IN (${accountIds.map(() => '?').join(', ')})`
                        : 'DELETE FROM MeetAttendee WHERE meetId = ?',
                args: accountIds.length > 0 ? [meetId, ...accountIds] : [meetId],
            })
            await transaction.batch(
                accountIds.map(accountId => ({
                    sql: `
                    INSERT OR IGNORE INTO MeetAttendee (meetId, accountId, rsvpStatus, attendanceStatus)
                    VALUES (?, ?, 'pending', 'unknown')
                    `,
                    args: [meetId, accountId],
                })),
            )
            await recordInTransaction(transaction, activity)
            await transaction.commit()
            return true
        } catch (error) {
            await transaction.rollback()
            throw error
        } finally {
            transaction.close()
        }
    }

    async replaceMeetPersonAttendees(
        meetId: number,
        groupPersonIds: Array<number>,
        expectedStatus: 'scheduled' | 'active',
        activity?: GroupActivityEntry,
    ): Promise<boolean> {
        const transaction = await this.database.transaction('write')

        try {
            const statusGuard = await transaction.execute({
                sql: 'UPDATE Meet SET updatedAt = CURRENT_TIMESTAMP WHERE id = ? AND status = ?',
                args: [meetId, expectedStatus],
            })

            if (statusGuard.rowsAffected !== 1) {
                await transaction.commit()
                return false
            }

            await transaction.execute({
                sql:
                    groupPersonIds.length > 0
                        ? `DELETE FROM MeetPersonAttendee WHERE meetId = ? AND groupPersonId NOT IN (${groupPersonIds.map(() => '?').join(', ')})`
                        : 'DELETE FROM MeetPersonAttendee WHERE meetId = ?',
                args: groupPersonIds.length > 0 ? [meetId, ...groupPersonIds] : [meetId],
            })
            await transaction.batch(
                groupPersonIds.map(groupPersonId => ({
                    sql: `
                        INSERT OR IGNORE INTO MeetPersonAttendee (meetId, groupPersonId, rsvpStatus, attendanceStatus)
                        VALUES (?, ?, 'pending', 'unknown')
                    `,
                    args: [meetId, groupPersonId],
                })),
            )
            await recordInTransaction(transaction, activity)
            await transaction.commit()
            return true
        } catch (error) {
            await transaction.rollback()
            throw error
        } finally {
            transaction.close()
        }
    }

    addGroupGamesToMeeting(meetId: number, groupId: number) {
        return this.database.execute({
            sql: `
            INSERT OR IGNORE INTO MeetGame (meetId, gameId)
            SELECT ?, og.gameId
            FROM OwnedGame og
            INNER JOIN GroupMembership gm ON og.accountId = gm.accountId
            WHERE gm.groupId = ?
            `,
            args: [meetId, groupId],
        })
    }

    async getPlayedGameParticipantIds(
        meetId: number,
        gameId: number,
    ): Promise<{ played: boolean; accountIds: Array<number>; personIds: Array<number> }> {
        const [game, accounts, people] = await Promise.all([
            this.database.execute({
                sql: "SELECT 1 FROM MeetGame WHERE meetId = ? AND gameId = ? AND gameStatus = 'played'",
                args: [meetId, gameId],
            }),
            this.database.execute({ sql: 'SELECT accountId FROM MeetAccountGame WHERE meetId = ? AND gameId = ?', args: [meetId, gameId] }),
            this.database.execute({
                sql: 'SELECT groupPersonId FROM MeetPersonGame WHERE meetId = ? AND gameId = ?',
                args: [meetId, gameId],
            }),
        ])

        return {
            played: game.rows.length > 0,
            accountIds: accounts.rows.map(row => Number(row[0])),
            personIds: people.rows.map(row => Number(row[0])),
        }
    }

    /**
     * Replaces the results of one game in one transaction; an empty list clears them. `previous`, when given, is what the
     * form was opened with: false, with nothing written, when others are stored by now (#459).
     */
    async replaceGameResults(
        meetId: number,
        gameId: number,
        results: Array<GameResultRow>,
        activity?: GroupActivityEntry,
        previous?: Array<GameResultRow>,
    ): Promise<boolean> {
        const statements: Array<InStatement> = [
            { sql: 'DELETE FROM MeetGameResult WHERE meetId = ? AND gameId = ?', args: [meetId, gameId] },
            ...results.map(result => ({
                sql: 'INSERT INTO MeetGameResult (meetId, gameId, accountId, groupPersonId, isWinner, score) VALUES (?, ?, ?, ?, ?, ?)',
                args: [meetId, gameId, result.accountId, result.groupPersonId, result.isWinner ? 1 : 0, result.score],
            })),
            {
                sql: `UPDATE MeetPlay SET details = json_set(details, '$.results', json(?)) WHERE meetId = ? AND gameId = ? AND (SELECT COUNT(*) FROM MeetPlay WHERE meetId = ? AND gameId = ?) = 1`,
                args: [
                    JSON.stringify(
                        results.map(row => ({
                            ...(row.accountId === null ? { groupPersonId: row.groupPersonId } : { accountId: row.accountId }),
                            isWinner: row.isWinner,
                            score: row.score,
                        })),
                    ),
                    meetId,
                    gameId,
                    meetId,
                    gameId,
                ],
            },
            ...activityStatements(activity),
        ]

        const transaction = await this.database.transaction('write')

        try {
            if (previous) {
                const { rows } = await transaction.execute({
                    sql: 'SELECT accountId, groupPersonId, isWinner, score FROM MeetGameResult WHERE meetId = ? AND gameId = ?',
                    args: [meetId, gameId],
                })
                const stored = rows.map(row => ({
                    accountId: row[0] === null ? null : Number(row[0]),
                    groupPersonId: row[1] === null ? null : Number(row[1]),
                    isWinner: Number(row[2]) === 1,
                    score: row[3] === null ? null : Number(row[3]),
                }))

                if (resultsKey(stored) !== resultsKey(previous)) {
                    await transaction.rollback()
                    return false
                }
            }
            await transaction.batch(statements)
            await transaction.commit()
            return true
        } catch (error) {
            await transaction.rollback()
            throw error
        } finally {
            transaction.close()
        }
    }
}
