import type { NotificationContextType, NotificationType } from '../../api/api.types'
import { formatDateTime, intlLocale } from './format'

/**
 * A notification in the page's language (ADR-0024), worded from its `type`, `data`, and the
 * `context` the inbox sends with it. Without what a sentence needs (an older API, something since
 * deleted, a type this app does not know) it shows the English `message` the API stored.
 */
export function notificationText(notification: NotificationType): string {
    return (notification.context && wordNotification(notification, notification.context)) || notification.message
}

/** How many titles a sentence names before it counts the rest (as the API's English does). */
const NAMED_TITLES = 2

function wordNotification(notification: NotificationType, context: NotificationContextType): string | null {
    const data = notification.data ?? {}
    const account = (id: unknown) => {
        const found = context.accounts.find((item) => item.id === id)
        if (!found) return null
        return found.deleted || !found.name ? $localize`:A person whose account was deleted:Deleted account` : found.name
    }
    const group = context.groups.find((item) => item.id === data['group'])?.name ?? null
    const groupPerson = context.people.find((item) => item.id === data['person'])
    const person = groupPerson?.name ?? null
    const session = context.sessions.find((item) => item.id === data['meeting'])
    const when = session
        ? formatDateTime(
              new Date(session.date),
              { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' },
              session.timezone,
          )
        : null
    const titles = new Map(context.games.map((game) => [game.id, game.title]))
    const actor = account(data['account'])

    switch (notification.type) {
        case 'meeting_scheduled':
            return actor && group && when
                ? $localize`${actor}:person: planned a game night in ${group}:group: for ${when}:date:. Can you make it?`
                : null
        case 'session_started':
            return actor && group ? $localize`${actor}:person: started the ${group}:group: game night. Mark what you play as you go.` : null
        case 'session_finished':
            return group && when ? $localize`The ${group}:group: game night of ${when}:date: is finished. Rate what you played.` : null
        case 'session_cancelled':
            return actor && group && when ? $localize`${actor}:person: cancelled the ${group}:group: game night of ${when}:date:.` : null
        case 'user_joined_group':
            return actor && group ? $localize`${actor}:person: joined ${group}:group:.` : null
        case 'user_left_group': {
            const member = account(data['member'])
            if (!member || !group) return null
            return data['member'] === data['account']
                ? $localize`${member}:person: left ${group}:group:.`
                : actor && $localize`${actor}:remover: removed ${member}:removedPerson: from ${group}:group:.`
        }
        case 'shelf_changed':
            return actor ? shelfChange(actor, data, titles) : null
        case 'group_person_changed': {
            const game = titles.get(data['game'] as number) ?? null
            if (!actor || !person || !game || !group) return null
            // A member changing their own games: "Ana said they have Catan", not "Ana said Ana has Catan".
            const own = typeof groupPerson?.accountId === 'number' && groupPerson.accountId === data['account']
            // The reader is the person someone else changed (#390).
            if (data['you'] === 1) return yourChange(String(data['change'] ?? ''), actor, game, group)
            return own
                ? ownChange(String(data['change'] ?? ''), actor, game, group)
                : groupPersonChange(String(data['change'] ?? ''), actor, person, game, group)
        }
        case 'group_person_takeover_undone':
            return actor && person && group
                ? $localize`:Notification to someone whose takeover of a person in a group was undone; person is the name that person has again:${actor}:actor: undid your takeover of ${person}:person: in ${group}:group:. You’re in the group as yourself.`
                : null
        case 'game_proposal_approved':
            return typeof data['gameTitle'] === 'string' ? $localize`Your game proposal "${data['gameTitle']}:title:" was approved!` : null
        case 'game_proposal_submitted':
            return typeof data['gameTitle'] === 'string' ? $localize`New game proposal: "${data['gameTitle']}:title:"` : null
        case 'game_proposal_rejected': {
            if (typeof data['gameTitle'] !== 'string' || typeof data['reviewNotes'] !== 'string') return null
            const sentence = $localize`Your game proposal "${data['gameTitle']}:title:" was rejected: ${data['reviewNotes']}:reason:`
            // It waited for review on your shelf or wishlist, and left it (#385).
            const left = placeSentence(data['addTo'], 'left')
            return left ? `${withFullStop(sentence)} ${left}` : sentence
        }
        case 'game_proposal_duplicate': {
            if (typeof data['gameTitle'] !== 'string' || typeof data['duplicateOfTitle'] !== 'string') return null
            const sentence = $localize`Your game proposal "${data['gameTitle']}:title:" is already in Board Vault as "${data['duplicateOfTitle']}:existingTitle:".`
            // Its shelf or wishlist entry moved to the game already there (#385).
            const parts = [sentence, placeSentence(data['placedOn'], 'moved'), data['reviewNotes']]
            return parts.filter((part): part is string => typeof part === 'string' && part !== '').join(' ')
        }
        default:
            return null
    }
}

/** Where a reviewed proposal's entry is now (#385): moved to the game already there, or left after a rejection. */
function placeSentence(place: unknown, change: 'moved' | 'left'): string | null {
    if (change === 'moved') {
        if (place === 'shelf')
            return $localize`:Notification, after the sentence saying your proposed game is already in Board Vault:It’s on your shelf now.`
        if (place === 'wishlist')
            return $localize`:Notification, after the sentence saying your proposed game is already in Board Vault:It’s on your wishlist now.`
        return null
    }
    if (place === 'shelf')
        return $localize`:Notification, after the sentence saying your game proposal was rejected and why:It’s no longer on your shelf.`
    if (place === 'wishlist')
        return $localize`:Notification, after the sentence saying your game proposal was rejected and why:It’s no longer on your wishlist.`
    return null
}

/** A sentence another one follows, ended with a full stop when it has no ending of its own (an admin's reason). */
function withFullStop(sentence: string): string {
    return /[.!?…。！？]$/u.test(sentence) ? sentence : `${sentence}.`
}

function ownChange(change: string, actor: string, game: string, group: string): string | null {
    switch (change) {
        case 'owned':
            return $localize`:Notification, someone changing their own games or preferences in a group; person is a name, game is a game title:${actor}:person: added ${game}:game: to their games, in ${group}:group:.`
        case 'not_owned':
            return $localize`:Notification, someone changing their own games or preferences in a group; person is a name, game is a game title:${actor}:person: removed ${game}:game: from their games in ${group}:group:.`
        case 'unsure':
            return $localize`:Notification, someone changing their own games or preferences in a group; person is a name, game is a game title:${actor}:person: isn’t sure they have ${game}:game:, in ${group}:group:.`
        case 'preference':
            return $localize`:Notification, someone changing their own games or preferences in a group; person is a name, game is a game title:${actor}:person: changed how much they like ${game}:game:, in ${group}:group:.`
        case 'preference_removed':
            return $localize`:Notification, someone changing their own games or preferences in a group; person is a name, game is a game title:${actor}:person: removed what they think of ${game}:game:, in ${group}:group:.`
        default:
            return null
    }
}

/** To the person someone else changed: "Ana says you have Catan, in Friday Table." */
function yourChange(change: string, actor: string, game: string, group: string): string | null {
    switch (change) {
        case 'owned':
            return $localize`:Notification to someone whose games another member changed in a group; person is that member's name, game is a game title:${actor}:person: says you have ${game}:game:, in ${group}:group:.`
        case 'not_owned':
            return $localize`:Notification to someone whose games another member changed in a group; person is that member's name, game is a game title:${actor}:person: says you don’t have ${game}:game:, in ${group}:group:.`
        case 'unsure':
            return $localize`:Notification to someone whose games another member changed in a group; person is that member's name, game is a game title:${actor}:person: isn’t sure you have ${game}:game:, in ${group}:group:.`
        case 'preference':
            return $localize`:Notification to someone whose preferences another member changed in a group; person is that member's name, game is a game title:${actor}:person: changed how much you like ${game}:game:, in ${group}:group:.`
        case 'preference_removed':
            return $localize`:Notification to someone whose preferences another member changed in a group; person is that member's name, game is a game title:${actor}:person: removed what you think of ${game}:game:, in ${group}:group:.`
        default:
            return null
    }
}

function groupPersonChange(change: string, actor: string, person: string, game: string, group: string): string | null {
    switch (change) {
        case 'owned':
            return $localize`:Notification, someone adding a game to another person's games in a group; person and groupPerson are names, game is a game title:${actor}:person: added ${game}:game: to ${person}:groupPerson:’s games, in ${group}:group:.`
        case 'not_owned':
            return $localize`${actor}:person: removed ${game}:game: from ${person}:groupPerson:'s games in ${group}:group:.`
        case 'unsure':
            return $localize`${actor}:person: marked ${game}:game: as unsure for ${person}:groupPerson:, in ${group}:group:.`
        case 'preference':
            return $localize`${actor}:person: changed how much ${person}:groupPerson: likes ${game}:game:, in ${group}:group:.`
        case 'preference_removed':
            return $localize`${actor}:person: removed what ${person}:groupPerson: thinks of ${game}:game:, in ${group}:group:.`
        default:
            // Written before the API stored what changed: the stored message says it.
            return null
    }
}

const isIdList = (value: unknown): value is Array<number> => Array.isArray(value) && value.every((item) => typeof item === 'number')

/** "Ana added Catan to their shelf.", "… removed Azul from their shelf.", "… added Catan to their shelf and removed Azul." */
function shelfChange(actor: string, data: Record<string, unknown>, titles: Map<number, string>): string | null {
    const added = isIdList(data['added']) ? data['added'] : []
    const removed = isIdList(data['removed']) ? data['removed'] : []
    const addedList = added.length > 0 ? listGames(added, titles) : null
    const removedList = removed.length > 0 ? listGames(removed, titles) : null

    if (addedList && removedList)
        return $localize`${actor}:person: added ${addedList}:games: to their shelf and removed ${removedList}:otherGames:.`
    if (addedList) return $localize`${actor}:person: added ${addedList}:games: to their shelf.`
    if (removedList) return $localize`${actor}:person: removed ${removedList}:games: from their shelf.`
    return null
}

/**
 * "Catan", "Catan and Azul", "Catan, Azul and Root", "Catan, Azul and 3 other games". A game with no
 * title (gone from the catalogue) is counted instead: "Catan and one other game", "2 games".
 */
export function listGames(gameIds: Array<number>, titles: Map<number, string>): string {
    const candidates = gameIds.length <= NAMED_TITLES + 1 ? gameIds : gameIds.slice(0, NAMED_TITLES)
    const known = candidates.flatMap((gameId) => titles.get(gameId) ?? [])
    const rest = gameIds.length - known.length
    const others =
        known.length > 0
            ? rest === 1
                ? $localize`:A list of games ending in one more:one other game`
                : $localize`:A list of games ending in several more:${rest}:count: other games`
            : rest === 1
              ? $localize`:A game whose title is unknown:a game`
              : $localize`:Several games whose titles are unknown:${rest}:count: games`
    const named = rest === 0 ? known : [...known, others]

    return new Intl.ListFormat(intlLocale(), { type: 'conjunction' }).format(named)
}
