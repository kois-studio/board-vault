import type { InStatement } from '@libsql/client'

/**
 * The order a night's games were played in (#379) is `MeetGame.playOrder`: 0 for the first game, 1 for the next.
 * Repeat plays of a game sit under it in `MeetPlay.position` order; a game's place is that of its first play.
 * Nights recorded before #379 have no order and keep the catalogue-id order they always showed.
 */
export const BY_PLAY_ORDER = 'playOrder IS NULL, playOrder, gameId'

/**
 * Numbers a night's played games 0, 1, 2… in the order they show now, and clears the order of the rest, so a game
 * that becomes played gets the next number from {@link appendToPlayOrder}. A night recorded before #379 keeps the
 * order it showed, which is the only one it has.
 */
export function freezePlayOrder(meetId: number): InStatement {
    return {
        // MATERIALIZED: ranked once, before any row changes. Otherwise SQLite may rank again for each row it
        // updates, seeing the numbers already given, and two games end up with the same place.
        sql: `WITH ranked AS MATERIALIZED (
                SELECT gameId, ROW_NUMBER() OVER (ORDER BY ${BY_PLAY_ORDER}) - 1 AS place
                FROM MeetGame WHERE meetId = ? AND gameStatus = 'played'
            )
            UPDATE MeetGame SET playOrder = (SELECT place FROM ranked WHERE ranked.gameId = MeetGame.gameId)
            WHERE meetId = ?`,
        args: [meetId, meetId],
    }
}

/** Puts a game that has just become played after the night's other played games. Run after {@link freezePlayOrder}. */
export function appendToPlayOrder(meetId: number, gameId: number): InStatement {
    return {
        sql: `UPDATE MeetGame SET playOrder = (
                SELECT COALESCE(MAX(other.playOrder), -1) + 1 FROM MeetGame other
                WHERE other.meetId = MeetGame.meetId AND other.gameStatus = 'played' AND other.gameId <> MeetGame.gameId
            )
            WHERE meetId = ? AND gameId = ? AND gameStatus = 'played' AND playOrder IS NULL`,
        args: [meetId, gameId],
    }
}

/**
 * Orders a night's games by their first play, after its plays were written. A game marked played without a play
 * (older nights hold some, from a per-account route since removed) keeps its place after them; games not played
 * lose theirs.
 */
export function playOrderFromPlays(meetId: number): InStatement {
    return {
        sql: `WITH ranked AS MATERIALIZED (
                SELECT mg.gameId, ROW_NUMBER() OVER (
                    ORDER BY firstPlay.position IS NULL, firstPlay.position, mg.playOrder IS NULL, mg.playOrder, mg.gameId
                ) - 1 AS place
                FROM MeetGame mg
                LEFT JOIN (SELECT gameId, MIN(position) AS position FROM MeetPlay WHERE meetId = ? GROUP BY gameId) firstPlay
                    ON firstPlay.gameId = mg.gameId
                WHERE mg.meetId = ? AND (mg.gameStatus = 'played' OR firstPlay.gameId IS NOT NULL)
            )
            UPDATE MeetGame SET playOrder = (SELECT place FROM ranked WHERE ranked.gameId = MeetGame.gameId)
            WHERE meetId = ?`,
        args: [meetId, meetId, meetId],
    }
}
