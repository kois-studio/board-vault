import type { HistoryRecordType } from '../../api/api.types'
import type { HistoryEntryView } from '../../components/history-entry/history-entry.component'
import { attendeeNames, formatAttendeeSummary } from './formatAttendeeSummary'
import { gameTitle } from './gameTitle'
import { formatWinners, type HistoryParticipant, mergeHistoryParticipants } from './historyParticipants'
import { initialsAvatar } from './initialsAvatar'
import { sessionDate, sessionDateParts } from './sessionTiming'

/** First letters of the first two words: "Love Letter" is "LL". */
export function gameInitials(title: string): string {
    return title
        .split(/\s+/)
        .filter(Boolean)
        .map((word) => word[0])
        .join('')
        .slice(0, 2)
        .toUpperCase()
}

/** People without an avatar (no account) show their initials. */
export function participantAvatar(person: HistoryParticipant): NonNullable<HistoryParticipant['avatar']> {
    return person.avatar ?? (initialsAvatar(person.displayName) as NonNullable<HistoryParticipant['avatar']>)
}

/** True when every attendee played the game, so the card can say "Everyone played". */
function playedEveryone(players: Array<HistoryParticipant>, attendees: Array<HistoryParticipant>): boolean {
    if (attendees.length < 2) return false
    const playerKeys = new Set(players.map((player) => player.key))
    return attendees.every((attendee) => playerKeys.has(attendee.key))
}

function isWinner(game: HistoryRecordType['gamesPlayed'][number], player: HistoryParticipant): boolean {
    return (
        (player.personId !== null && (game.winnerPersonIds ?? []).includes(player.personId)) ||
        (player.accountId !== null && (game.winnerAccountIds ?? []).includes(player.accountId))
    )
}

/**
 * The view of one recorded night for `<app-history-entry>`, shared by History and the group page
 * (#390). A past night shows its date without the time: recorded nights default to noon, so the
 * time says nothing.
 */
export function toHistoryEntryView(
    record: HistoryRecordType,
    context: { groupName: string; currentUserId: number | undefined },
): HistoryEntryView {
    const meet = record.meetData
    const when = sessionDateParts(meet)
    const attendees = mergeHistoryParticipants(record.attendedBy, record.attendedByPeople)
    const everyone = [...attendees, ...record.gamesPlayed.flatMap((game) => mergeHistoryParticipants(game.playedBy, game.playedByPeople))]
    const absent = context.currentUserId !== undefined && !everyone.some((person) => person.accountId === context.currentUserId)

    return {
        id: String(meet.id),
        title: context.groupName,
        dateLabel: sessionDate(meet, { day: 'numeric', month: 'long', year: 'numeric' }),
        weekday: when.weekday,
        day: when.day,
        link: ['/sessions', meet.id],
        attendees: attendees.map((person) => ({
            key: person.key,
            name: person.displayName,
            avatar: participantAvatar(person),
            standing: person.standing,
        })),
        attendeeSummary: formatAttendeeSummary(attendees),
        notes: meet.notes,
        absent,
        games: record.gamesPlayed.map((gamePlayed) => {
            const title = gameTitle(gamePlayed.gameData)
            const players = mergeHistoryParticipants(gamePlayed.playedBy, gamePlayed.playedByPeople)
            const severalPlays = (gamePlayed.playCount ?? 1) > 1
            const winners = severalPlays ? [] : players.filter((player) => isWinner(gamePlayed, player))
            return {
                key: String(gamePlayed.gameData.id),
                title,
                initials: gameInitials(title),
                imageUrl: gamePlayed.gameData.imageUrl || null,
                link: ['/games', gamePlayed.gameData.id],
                winners: formatWinners(winners.map((player) => player.displayName)),
                playCount: gamePlayed.playCount,
                playedBy: players.length === 0 ? null : attendeeNames(players),
                everyonePlayed: playedEveryone(players, attendees),
                players: players.map((player) => ({
                    key: player.key,
                    name: player.displayName,
                    avatar: participantAvatar(player),
                    muted: player.standing !== 'member',
                    highlight: winners.includes(player),
                })),
            }
        }),
    }
}
