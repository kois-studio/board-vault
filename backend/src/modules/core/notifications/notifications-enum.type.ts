export enum NotificationTypeEnum {
    MEETING_SCHEDULED = 'meeting_scheduled',
    SESSION_STARTED = 'session_started',
    SESSION_FINISHED = 'session_finished',
    SESSION_CANCELLED = 'session_cancelled',
    SHELF_CHANGED = 'shelf_changed',
    USER_JOINED_GROUP = 'user_joined_group',
    USER_LEFT_GROUP = 'user_left_group',
    GROUP_PERSON_CHANGED = 'group_person_changed',
    GROUP_PERSON_TAKEOVER_UNDONE = 'group_person_takeover_undone',
    GAME_PROPOSAL_APPROVED = 'game_proposal_approved',
    GAME_PROPOSAL_REJECTED = 'game_proposal_rejected',
    GAME_PROPOSAL_SUBMITTED = 'game_proposal_submitted',
    GAME_PROPOSAL_DUPLICATE = 'game_proposal_duplicate',
}

/** What someone changed in another member's entry for a group person (ADR-0020). */
export const GROUP_PERSON_CHANGES = ['owned', 'not_owned', 'unsure', 'preference', 'preference_removed'] as const
export type GroupPersonChange = (typeof GROUP_PERSON_CHANGES)[number]

type SessionNotificationData = {
    account: number
    meeting: number
    group: number
}

export type ShelfNotificationData = {
    account: number
    group: number
    added: number[]
    removed: number[]
}

export type NotificationDataMap = {
    // {account} scheduled a {meeting} for {group}
    [NotificationTypeEnum.MEETING_SCHEDULED]: {
        account: number
        meeting: number
        group: number
    }
    // {account} started / finished / cancelled the {meeting} of {group}
    [NotificationTypeEnum.SESSION_STARTED]: SessionNotificationData
    [NotificationTypeEnum.SESSION_FINISHED]: SessionNotificationData
    [NotificationTypeEnum.SESSION_CANCELLED]: SessionNotificationData
    // {account} added {added[]} to and removed {removed[]} from their shelf, since you last read it.
    // One unread notification per person whose shelf changed, kept up to date (ShelfNotifications).
    // {group} is a group you share with them, where their games are shown.
    [NotificationTypeEnum.SHELF_CHANGED]: ShelfNotificationData
    // {account} joined {group}
    [NotificationTypeEnum.USER_JOINED_GROUP]: {
        account: number
        group: number
    }
    // {member} left {group}, or {account} (its owner) removed them from it
    [NotificationTypeEnum.USER_LEFT_GROUP]: {
        account: number
        group: number
        member: number
    }
    // {account} changed a game or preference you entered for {person} in {group} (ADR-0020),
    // or, with `you`, a game or preference of yours: {person} is you (#390)
    [NotificationTypeEnum.GROUP_PERSON_CHANGED]: {
        account: number
        group: number
        person: number
        game: number
        /** What changed; rows written before it was stored only have it in their message. */
        change?: GroupPersonChange
        /** 1 when the reader is the person changed: "Ana says you have Catan". */
        you?: 1
    }
    // {account} undid your takeover of {person} in {group}: {person} is back as before, and you are in it as yourself (ADR-0027)
    [NotificationTypeEnum.GROUP_PERSON_TAKEOVER_UNDONE]: {
        account: number
        group: number
        person: number
    }
    // Your game proposal "{gameTitle}" was approved
    [NotificationTypeEnum.GAME_PROPOSAL_APPROVED]: {
        gameTitle: string
        proposalId: number
        createdGameId?: number
    }
    // New game proposal "{gameTitle}" from {submittedBy}, sent to every admin
    [NotificationTypeEnum.GAME_PROPOSAL_SUBMITTED]: {
        gameTitle: string
        proposalId: number
        submittedBy: number
    }
    // Your game proposal "{gameTitle}" was rejected: {reviewNotes} It is no longer on your {addTo}.
    [NotificationTypeEnum.GAME_PROPOSAL_REJECTED]: {
        gameTitle: string
        proposalId: number
        reviewNotes: string
        /** Where it waited for review (#385); missing when it was proposed for neither. */
        addTo?: 'shelf' | 'wishlist'
    }
    // Your game proposal "{gameTitle}" is already in Board Vault as "{duplicateOfTitle}". It is on your {placedOn} now. {reviewNotes}
    [NotificationTypeEnum.GAME_PROPOSAL_DUPLICATE]: {
        gameTitle: string
        proposalId: number
        duplicateOfGameId: number
        duplicateOfTitle: string
        /** Where the existing game is for the proposer now (#385); missing when it went nowhere. */
        placedOn?: 'shelf' | 'wishlist'
        reviewNotes?: string
    }
}
