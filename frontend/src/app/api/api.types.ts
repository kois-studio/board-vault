import type { Locale } from '../core/i18n/locales'

// #region User

export type UserType = {
    id: number
    email: string
    username: string
    displayName: string
    avatar: {
        backgroundColor: string
        iconName: string | null
        emoji: string | null
        type: 'icon' | 'emoji' | 'initials'
        initials: string
    }
    createdAt: string
    /** The interface language the person chose (ADR-0024); null until they choose one. Only on their own profile. */
    locale?: Locale | null
}

export type PublicUserType = Pick<UserType, 'id' | 'username' | 'displayName' | 'avatar'>

// #region Game

export type GameType = {
    id: number
    /** The title for this reader (ADR-0025); `titleLanguage` says which language it is in. */
    title?: string
    titleLanguage?: string
    imageUrl: string
    gameAvgDuration: number
    minPlayers: number
    maxPlayers: number
}

export type GameCompleteType = GameType & {
    /** Every known edition title by language code. */
    titleTranslations: Record<string, string>
}

export type GameWithTagsType = GameType & {
    tags: Array<{
        id: number
        name: string
        categoryName: string
    }>
}

/** A game on someone's shelf: `title` is the edition they own when they said which (ADR-0025). */
export type OwnedGameCompleteType = GameCompleteType & {
    /** The edition this copy is; null when the owner has not said. */
    ownedEditionId: number | null
}

/** One published edition of a game, for choosing which one a copy is (ADR-0025). */
export type GameEditionType = {
    id: number
    languageCode: string
    title: string
    isPrimary: boolean
}

export type GameViewType = {
    gameData: GameCompleteType
    ownedGameData: null | {
        purchaseDate: string | null
        purchasePrice: number | null
        purchaseNotes: string | null
        /** The edition this copy is; null when you have not said. */
        editionId: number | null
        /** The title of this copy: its edition's when `editionId` is set, else the title the page shows. */
        title: string
        titleLanguage: string
    }
    /** Every edition of the game, the primary one first. */
    editions: Array<GameEditionType>
    tags: Array<{
        tag: string
        category: string
    }>
    wishlistedGameData: null | {
        dateAdded: string
        notes: string
    }
    ratingData: {
        userRating: null | number
        avgGroupsRating: null | { review: number; count: number }
        avgGlobalRating: null | { review: number; count: number }
    }
    similarGames: Array<GameCompleteType>
}

// #region GameOwned
export type GameOwnedType = {
    accountId: number
    gameId: number
    purchaseDate: string | null
    purchasePrice: number | null
    purchaseNotes: string | null
    editionId: number | null
}

export type UpdateGameOwnedType = {
    purchaseDate?: string | null
    purchasePrice?: number | null
    purchaseNotes?: string | null
}

// #region Group
export type GroupType = {
    id: number
    name: string
    createdBy: number
    createdAt: string
}

export type CreatedGroupType = {
    success: true
    groupId: number
}

/**
 * One of your groups with its people and how many games each brings, never the games themselves, so it is the same
 * size however many games anyone owns (#262). A page about the group's games reads its `GroupShelfType`.
 */
export type GroupOverviewType = GroupType & {
    /** The group's games, each counted once. */
    gameCount: number
    members: Array<PublicUserType & { joinedAt: string; gameCount: number }>
    /** People in the group without an account (group-scoped placeholders). */
    placeholders: Array<{
        id: number
        displayName: string
        avatar: PublicUserType['avatar'] | null
        gameCount: number
    }>
}

/** Who brings which of a group's games: a member (`accountId`) or a person without an account (`groupPersonId`). */
export type GroupShelfOwnerType = { accountId: number | null; groupPersonId: number | null; gameIds: Array<number> }

/** A group's games once each, who owns them, and the members' ratings (#262). */
export type GroupShelfType = {
    games: Array<GameCompleteType>
    owners: Array<GroupShelfOwnerType>
    reviews: Array<GameReviewDto>
}

/** A group's overview with its shelf spread over its people, for a page about the group's games (#262). */
export type GroupWithShelfType = Omit<GroupOverviewType, 'members' | 'placeholders'> & {
    members: Array<GroupOverviewType['members'][number] & { games: Array<GameCompleteType>; reviews: Array<GameReviewDto> }>
    placeholders: Array<GroupOverviewType['placeholders'][number] & { gameIds: Array<number>; games: Array<GameCompleteType> }>
}

/** Where someone stands in a group (ADR-0018): history keeps people who left or deleted their account. */
export type GroupStanding = 'member' | 'left' | 'deleted'

/** What `POST /auth/sync-from-clerk` did with each field: already equal, copied, or held by another account. */
export type ClerkFieldSync = 'unchanged' | 'updated' | 'taken' | 'invalid'
export type ClerkSyncResultType = { username: ClerkFieldSync; email: ClerkFieldSync }

export type GroupPersonType = {
    id: number
    groupId: number
    accountId: number | null
    kind: 'placeholder' | 'linked'
    status: 'active' | 'archived'
    displayName: string
    avatar: PublicUserType['avatar'] | null
    /** Absent from older API responses: a member. */
    standing?: GroupStanding
    createdAt: string
    updatedAt: string
    claimedAt: string | null
}

export type GroupPersonOwnershipType = {
    gameId: number
    status: 'asserted' | 'rejected' | 'disputed'
    source: 'placeholder_setup' | 'account_collection' | 'claimed_import'
    enteredByAccountId: number
    confirmedByAccountId: number | null
    createdAt: string
    updatedAt: string
    /** For a game from a linked account's shelf: the title of the edition that copy is; null when not said. */
    copyTitle: string | null
    copyTitleLanguage: string | null
}

export type GroupPersonPreferenceType = {
    gameId: number
    preference: 'favorite' | 'like' | 'neutral' | 'avoid'
    source: 'placeholder_setup' | 'claimed_import' | 'account_profile'
    enteredByAccountId: number
    createdAt: string
    updatedAt: string
}

export type GroupPersonWorkspaceType = {
    person: GroupPersonType
    ownership: Array<GroupPersonOwnershipType>
    preferences: Array<GroupPersonPreferenceType>
    claimable: boolean
    /** An invitation to you suggested this person: shown first, as "Is this you?" (#278). */
    suggested: boolean
}

/** Someone you may say "this is me" about, with what the group recorded for them (#278). */
export type GroupPersonChoiceType = {
    person: GroupPersonType
    suggested: boolean
    games: Array<{ id: number; title: string | null }>
    nights: number
    lastNight: string | null
}

/** A takeover the group can still undo, for 30 days (ADR-0027). */
export type GroupPersonTakeoverType = {
    groupPersonId: number
    accountId: number
    previousName: string
    takenAt: string
    undoableUntil: string
}

/** One person in a group's standings; a group person linked to an account counts as that account. */
export type GroupStandingType = {
    accountId: number | null
    groupPersonId: number | null
    displayName: string
    avatar: PublicUserType['avatar'] | null
    sessions: number
    gamesPlayed: number
    wins: number
}

export type GroupInsightsType = {
    sessions: number
    gamesPlayed: number
    gamesWithWinner: number
    standings: Array<GroupStandingType>
    mostPlayed: Array<{ gameData: GameCompleteType; sessions: number; lastPlayedAt: string }>
    neverPlayed: Array<GameCompleteType>
    /** The same games with the group members' average rating (0–10, null when unrated), best first (#390). Older APIs leave it out. */
    neverPlayedRated?: Array<{ gameData: GameCompleteType; rating: number | null; ratings: number }>
    neverPlayedCount: number
}

/** Usage statistics of the last 30 days for admins (ADR-0021). */
export type UsageReportType = {
    recording: boolean
    people: number
    events: number
    optedOut: number
    days: Array<{ day: string; people: number; events: number }>
    pages: Array<{ page: string; views: number; people: number }>
    paths: Array<{ from: string; page: string; count: number }>
    actions: Array<{ name: string; events: number; people: number; views: Array<{ view: string | null; count: number }> }>
    funnels: Array<{ name: string; steps: Array<{ label: string; people: number }> }>
    months: Array<{ month: string; events: number; pageViews: number }>
}

/** One problem of the last 30 days, its days added up, with its latest sample (ADR-0028, admins only). */
export type ProblemSummaryType = {
    fingerprint: string
    source: 'app' | 'api'
    kind: 'error' | 'rejection' | 'chunk' | 'request' | 'exception'
    name: string
    message: string
    stack: string | null
    view: string | null
    endpoint: string | null
    status: number | null
    requestId: string | null
    release: string | null
    locale: string | null
    browser: string | null
    occurrences: number
    days: number
    firstSeenAt: string
    lastSeenAt: string
}

export type ProblemReportType = { problems: Array<ProblemSummaryType>; dailyLimit: number; limitReached: boolean }

export type PrivacySettingsType = { usageAnalytics: boolean }

/** The privacy settings as the API answers them: also whether the usage notice has been answered (#158). */
export type PrivacySettingsStateType = PrivacySettingsType & { noticeAnswered: boolean }

/** Where someone named in the group history stands now (ADR-0018). */
export type GroupActivityStanding = 'member' | 'left' | 'deleted'

export type GroupActivityNameType = {
    id: number
    name: string
    standing: GroupActivityStanding
    /** Accounts only: their current picture (#390); null or missing without one. */
    avatar?: PublicUserType['avatar'] | null
}

/** A group person in the history, with their account when they have one (null for someone without one). */
export type GroupActivityPersonType = GroupActivityNameType & { accountId?: number | null }

/** One entry of a group's history (ADR-0020): who changed what. Names are the current ones. */
export type GroupActivityType = {
    id: number
    type: string
    createdAt: string
    actor: GroupActivityNameType
    meetId: number | null
    /** The game night's stored date and timezone, so the entry can name it (#390); missing from older APIs. */
    meetDate?: string | null
    meetTimezone?: string | null
    person: GroupActivityPersonType | null
    game: { id: number; title: string | null; titleLanguage?: string | null } | null
    subject: GroupActivityNameType | null
    data: Record<string, unknown>
    accounts: Array<GroupActivityNameType>
    people: Array<GroupActivityPersonType>
    games: Array<{ id: number; title: string | null; titleLanguage?: string | null }>
}

export type GroupActivityPageType = {
    entries: Array<GroupActivityType>
    hasMore: boolean
}

/** One person's games in a group and their approximate worth at retail price, in whole euros. */
export type GroupCollectionPersonType = {
    accountId: number | null
    groupPersonId: number | null
    displayName: string
    avatar: PublicUserType['avatar'] | null
    games: Array<GameCompleteType>
    worth: number
    pricedGames: number
}

/** The group's games and their approximate worth (ADR-0016): retail prices, never what anyone paid. */
export type GroupCollectionType = {
    worth: number
    copies: number
    pricedCopies: number
    people: Array<GroupCollectionPersonType>
}

export type GroupAcquisitionEntryType = {
    gameData: GameCompleteType
    interestedBy: Array<PublicUserType>
    interestCount: number
    ownerCount: number
    firstInterestedAt: string
    decisionStatus: 'open' | 'planned' | 'not_now'
    decisionAt: string | null
    decisionBy: PublicUserType | null
}

// #region Invitation

export type InvitationType = {
    id: number
    groupId: number
    fromAccountId: number
    toAccountId: number
    sentAt: string
    expiresAt: string
}

export type InvitationWithExtraData = InvitationType & {
    fromAccount: PublicUserType
    group: GroupType
}

export type InvitationWithAccountsData = InvitationType & {
    fromAccount: PublicUserType
    toAccount: PublicUserType
}

// #region Notification

export type NotificationType = {
    id: number
    accountId: number
    type: string
    message: string
    createdAt: string
    isRead: boolean
    data?: Record<string, unknown>
    /** What `data` points at, sent with the inbox so the app can word it (ADR-0024). */
    context?: NotificationContextType
}

export type NotificationContextType = {
    accounts: Array<{ id: number; name: string | null; deleted: boolean }>
    groups: Array<{ id: number; name: string }>
    sessions: Array<{ id: number; date: string; timezone: string }>
    people: Array<{ id: number; name: string; accountId?: number | null }>
    games: Array<{ id: number; title: string; titleLanguage: string }>
}

export const NotificationTypeEnum = {
    InvitationAccepted: 'invitation_accepted',
}

// #region GameReview

export type GameReviewType = {
    accountId: number
    gameId: number
    review: number
    reviewDate: string
}

// #region Meeting

export type MeetType = {
    id: number
    groupId: number
    createdBy: number
    meetDate: string
    isConfirmed: boolean
    status: 'scheduled' | 'active' | 'completed' | 'cancelled'
    timezone: string
    notes: string | null
}

export type RsvpStatus = 'pending' | 'accepted' | 'declined'

/** A session in the caller's list, with their own answer (null when they are not invited). */
export type AccountMeetType = MeetType & { myRsvpStatus: RsvpStatus | null; gamesToBring: Array<number> }

export type MeetAttendeeStatusType = {
    accountId: number
    rsvpStatus: 'pending' | 'accepted' | 'declined'
    attendanceStatus: 'unknown' | 'attended' | 'absent'
}

export type MeetPlayedGameParticipantsType = {
    gameId: number
    participantIds: Array<number>
}

export type MeetPersonAttendeeStatusType = {
    groupPersonId: number
    rsvpStatus: 'pending' | 'accepted' | 'declined'
    attendanceStatus: 'unknown' | 'attended' | 'absent'
}

export type MeetWithAttendeesAndGamesType = MeetType & {
    attendees: Array<UserType['id']>
    attendeeStatuses: Array<MeetAttendeeStatusType>
    playedGames: Array<GameType['id']>
    plannedGames: Array<GameType['id']>
    skippedGames: Array<GameType['id']>
    playedGameParticipants: Array<MeetPlayedGameParticipantsType>
    participants?: Array<number>
    participantStatuses?: Array<MeetPersonAttendeeStatusType>
    playedGamePersonParticipants?: Array<MeetPlayedGameParticipantsType>
    /** Missing from servers older than results. */
    gameResults?: Array<MeetGameResultsType>
    /** Votes on shortlisted games, oldest first; games without votes are left out. */
    gameVotes: Array<MeetGameVotesType>
    /** Who brings each shortlisted game; games nobody has claimed are left out. */
    gameBringers: Array<MeetGameBringerType>
    /** Played games someone who was there said nobody in the group owns: the night stops asking who owns them (#382). Read as [] when missing. */
    notOwnedGameIds?: Array<number>
}

/** One participant's result in a played game: an account or a group person, never both. */
export type GameResultEntryType = {
    accountId: number | null
    groupPersonId: number | null
    isWinner: boolean
    score: number | null
}

export type MeetGameResultsType = {
    gameId: number
    results: Array<GameResultEntryType>
}

export type UpdateGameResultsRequest = {
    results: Array<{ accountId?: number; groupPersonId?: number; isWinner: boolean; score?: number | null }>
}

export type GameResultsUpdatedType = {
    sessionId: number
    gameId: number
    results: Array<GameResultEntryType>
}

export type CreatePlaySessionRequest = {
    groupId: number
    sessionDate: string
    timezone: string
    notes?: string
    attendeeIds?: Array<number>
    groupPersonIds?: Array<number>
    games: Array<{
        gameId: number
        participantIds?: Array<number>
        participantPersonIds?: Array<number>
        outcome?: 'team_win' | 'team_loss' | 'unscored'
        results?: Array<{ accountId?: number; groupPersonId?: number; isWinner: boolean; score?: number | null }>
    }>
}

export type SessionCreatedType = {
    sessionId: number
    status: 'completed'
}

export type ScheduleSessionRequest = {
    groupId: number
    sessionDate: string
    timezone: string
    notes?: string
    attendeeIds?: Array<number>
    groupPersonIds?: Array<number>
    plannedGameIds: Array<number>
}

export type ScheduledSessionCreatedType = {
    sessionId: number
    status: 'scheduled'
}

export type UpdateSessionStatusRequest = {
    status: 'active' | 'completed' | 'cancelled'
    /** Finishing with no game marked as played needs this: the organizer confirmed nothing was played. */
    noGamesPlayed?: boolean
}

export type UpdateSessionAttendeesRequest = {
    attendeeIds?: Array<number>
    groupPersonIds?: Array<number>
}

export type SessionStatusUpdatedType = {
    sessionId: number
    status: MeetType['status']
    /** Moved to now when a night is started or finished before its date. */
    sessionDate: string
}

export type SessionAttendeesUpdatedType = {
    sessionId: number
    attendeeIds: Array<number>
    groupPersonIds?: Array<number>
}

export type UpdateSessionShortlistRequest = {
    plannedGameIds: Array<number>
}

export type MeetGameVotesType = { gameId: number; accountIds: Array<number> }

export type MeetGameBringerType = {
    gameId: number
    accountId: number | null
    groupPersonId: number | null
    /** The title of the edition the bringer's copy is; null when they have not said (the game's own title applies). */
    copyTitle: string | null
    copyTitleLanguage: string | null
}

export type SessionGameBringersUpdatedType = { sessionId: number; gameBringers: Array<MeetGameBringerType> }

export type SessionNotOwnedGamesUpdatedType = { sessionId: number; notOwnedGameIds: Array<number> }

export type SessionGameProposedType = { sessionId: number; plannedGameIds: Array<number>; gameVotes: Array<MeetGameVotesType> }

export type SessionGameVotesUpdatedType = { sessionId: number; gameVotes: Array<MeetGameVotesType> }

export type SessionShortlistUpdatedType = {
    sessionId: number
    plannedGameIds: Array<number>
}

export type UpdateSessionPlayedGamesRequest = {
    playedGameIds: Array<number>
    games: Array<{
        gameId: number
        participantIds?: Array<number>
        participantPersonIds?: Array<number>
    }>
}

export type SessionPlayedGamesUpdatedType = {
    sessionId: number
    playedGameIds: Array<number>
    skippedGameIds: Array<number>
    playedGameParticipants: Array<MeetPlayedGameParticipantsType>
    playedGamePersonParticipants?: Array<MeetPlayedGameParticipantsType>
}

export type UpdateSessionRsvpRequest = {
    rsvpStatus: 'accepted' | 'declined'
}

export type SessionRsvpUpdatedType = {
    sessionId: number
    rsvpStatus: 'pending' | 'accepted' | 'declined'
}

export type UpdateSessionAttendanceRequest = {
    attendedIds?: Array<number>
    attendedPersonIds?: Array<number>
}

export type SessionAttendanceUpdatedType = {
    sessionId: number
    attendedIds: Array<number>
    attendedPersonIds?: Array<number>
}

export type UserStatsType = {
    totalGamesValue: number
}

// --------------------------------------------------------------------------
// #region collection
// --------------------------------------------------------------------------
export type GameReviewDto = {
    accountId: number
    gameId: number
    review: number
    reviewDate: string
}

export type GameReviewWithGameData = GameReviewDto & {
    gameData: GameCompleteType
}

export type GameLength = 'short' | 'medium' | 'long' | 'epic'
export type BrowseSort = 'title' | 'shortest' | 'newest'

/** Browse filters; they live in the page URL. */
export type BrowseFilters = {
    players: number | null
    length: GameLength | null
    tags: Array<number>
    hideOwned: boolean
    sort: BrowseSort
}

/** A tag that at least one catalogue game has. */
export type CatalogueTagType = {
    id: number
    name: string
    categoryName: string
    gameCount: number
}

export type BrowseGamesResultType = {
    games: Array<GameCompleteType>
    pagination: {
        currentPage: number
        totalPages: number
        totalItems: number
        itemsPerPage: number
    }
}

/** A catalogue data problem, as the admin Games filter names it. */
export type CatalogueIssue = 'no-title' | 'no-artwork' | 'no-primary' | 'no-length' | 'no-tags' | 'no-price'

/** One edition of a game as Administration lists it (ADR-0025). */
export type AdminGameEditionType = {
    id: number
    /** BCP 47 language, such as `de` or `pt-BR`. */
    languageCode: string
    title: string
    isPrimary: boolean
}

/** An edition to save. */
export type AdminEditionBodyType = { languageCode: string; title: string; isPrimary: boolean }

/** A title of a proposed game in another language. */
export type ProposalOtherTitleType = { languageCode: string; title: string }

export type AdminGameType = GameWithTagsType & {
    /** The primary edition's title; empty for a game without editions. */
    title: string
    /** The primary edition first, then by language code. */
    editions: Array<AdminGameEditionType>
    issues: Array<CatalogueIssue>
    /** Where the stored artwork was copied from; null for an upload or no artwork. */
    artworkSource: string | null
    /** Recommended retail price in euros; null when unknown. */
    retailPrice: number | null
}

export type AdminGamesFilters = {
    search?: string
    players?: number
    length?: GameLength
    tagIds?: Array<number>
    issue?: CatalogueIssue
}

export type AdminRankedGameType = { gameId: number; title: string; count: number }

/** What needs doing and the catalogue at a glance. */
export type AdminOverviewType = {
    proposals: { pending: number; oldestPendingAt: string | null }
    catalogueIssues: Record<CatalogueIssue, number>
    tags: { unused: number; emptyCategories: number }
    catalogue: {
        games: number
        approvedLast30Days: number
        mostOwned: Array<AdminRankedGameType>
        mostWantedUnowned: Array<AdminRankedGameType>
    }
    recentDecisions: Array<{
        proposalId: number
        title: string
        status: 'approved' | 'rejected' | 'duplicate'
        reviewedAt: string
        reviewerName: string | null
        createdGameId: number | null
    }>
}

/** The fields sent are saved together; `editions` is the whole new set. */
export type UpdateAdminGameType = {
    editions?: Array<AdminEditionBodyType>
    imageUrl?: string
    minPlayers?: number
    maxPlayers?: number
    gameAvgDuration?: number
    /** Euros; null removes the price. */
    retailPrice?: number | null
    tagIds?: Array<number>
}

export type AdminGamesResultType = {
    games: Array<AdminGameType>
    pagination: {
        currentPage: number
        totalPages: number
        totalItems: number
        itemsPerPage: number
    }
}

// --------------------------------------------------------------------------
// #region play
// --------------------------------------------------------------------------
export type HistoryPersonType = {
    id: number
    displayName: string
    avatar: PublicUserType['avatar'] | null
    accountId?: number | null
    standing?: GroupStanding
}

export type HistoryUserType = PublicUserType & { standing?: GroupStanding }

export type HistoryRecordType = {
    meetData: MeetType
    attendedBy: Array<HistoryUserType>
    attendedByPeople?: Array<HistoryPersonType>
    gamesPlayed: Array<{
        playCount?: number
        gameData: GameCompleteType
        playedBy: Array<HistoryUserType>
        playedByPeople?: Array<HistoryPersonType>
        winnerAccountIds?: Array<number>
        winnerPersonIds?: Array<number>
    }>
}

/** A page of your history, newest first (#252); `hasMore` says older nights remain. */
export type HistoryPageType = {
    entries: Array<HistoryRecordType>
    hasMore: boolean
}

/**
 * One group's nights from the day before a date to the day after, and the records of the completed ones (#252): what
 * the session wizard checks when you record a night older than the session list holds.
 */
export type MeetsAroundType = {
    meets: Array<MeetType>
    records: Array<HistoryRecordType>
}

/** Which part of your history to read: older than `before` (the last night seen), one group, or one game. */
export type HistoryPageOptions = { before?: number; limit?: number; groupId?: number; gameId?: number }

/** Totals over your whole history, counted by the server so no screen needs every night (#252). */
export type HistorySummaryType = {
    nights: number
    gamesPlayed: number
    uniqueGames: number
    people: number
    /** The game played on the most nights; null with none. */
    mostPlayed: { game: GameCompleteType; nights: number } | null
    /** The five games you played most, then won most. */
    myMostPlayed: Array<{ game: GameCompleteType; plays: number; wins: number }>
}

export type RecommendationType = {
    gameData: GameCompleteType
    score: number
    explanation: {
        reasons: Array<string>
        attendeeOwnerCount: number
        attendeeCount: number
        averageReview: number | null
        lastPlayedAt: string | null
        interestedCount: number
        notForUsCount: number
    }
}

export type RecommendationSignalType = {
    gameId: number
    interestedCount: number
    notForUsCount: number
    yourFeedback: 'interested' | 'not_for_us' | null
    interestedBy: Array<PublicUserType>
    lastUpdatedAt: string
}

export type RecommendationSignalsType = {
    groupId: number
    signals: Array<RecommendationSignalType>
}

export type RecommendationsType = {
    groupId: number
    attendeeIds: Array<number>
    participantIds?: Array<number>
    availableMinutes: number | null
    decisionLens: 'balanced' | 'fresh' | 'favorite'
    recommendations: Array<RecommendationType>
    noResultReason: string | null
}

// --------------------------------------------------------------------------
// #region collection activity
// --------------------------------------------------------------------------
export type CollectionActivityType = {
    id: number
    accountId: number
    gameId: number
    actionType: 'added' | 'rated' | 'wishlisted' | 'unwishlisted' | 'updated' | 'removed'
    actionDetails: null | { rating: null | number }
    createdAt: string
}

export type CollectionActivityWithGameDataType = CollectionActivityType & {
    gameData: GameCompleteType
}

// --------------------------------------------------------------------------
// #region admin
// --------------------------------------------------------------------------
/** A tag's or category's name in the languages other than English (ADR-0024); English is `name`. */
export type NameTranslationsType = Partial<Record<'es' | 'fr' | 'de' | 'it', string>>

export type TagCategoryType = {
    id: number
    name: string
    tags: Array<TagType['id']>
    gameCount: number
    translations: NameTranslationsType
}

export type TagType = {
    id: number
    name: string
    categoryId: TagCategoryType['id']
    gameCount: number
    translations: NameTranslationsType
}

// #region Game Proposal

export type GameProposalType = {
    id: number
    submittedBy: number
    status: 'pending' | 'approved' | 'rejected' | 'duplicate'
    title: string
    /** The language of `title`. */
    titleLanguage: string
    /** The title in other languages, when the proposer knew them. */
    otherTitles: Array<ProposalOtherTitleType>
    imageUrl: string | null
    gameAvgDuration: number | null
    minPlayers: number | null
    maxPlayers: number | null
    proposedTags: string | null
    notes: string | null
    reviewedBy: number | null
    reviewedAt: string | null
    reviewNotes: string | null
    createdGameId: number | null
    submittedAt: string
    /** Where the game goes for the proposer; while pending, the proposal itself is the entry there (#385). Missing from older servers. */
    addTo?: 'shelf' | 'wishlist' | null
}

export type CreateGameProposalType = {
    title: string
    /** Language of `title`; the server uses the page language when left out. */
    titleLanguage?: string
    otherTitles?: Array<ProposalOtherTitleType>
    imageUrl?: string
    gameAvgDuration?: number
    minPlayers?: number
    maxPlayers?: number
    proposedTags?: string
    notes?: string
    addTo?: 'shelf' | 'wishlist'
}

export type ProposalStatus = GameProposalType['status']

export type AdminGameProposalType = GameProposalType & {
    submitterId: number
    /** The proposer's display name, else their username (#327). */
    submitterName?: string
    reviewerId?: number
}

export type AdminGameProposalsType = {
    proposals: Array<AdminGameProposalType>
    pagination: {
        currentPage: number
        totalPages: number
        totalItems: number
        itemsPerPage: number
    }
    /** How many proposals have each status, for the filter tabs. */
    statusCounts: Record<ProposalStatus, number>
}

/** What an admin approves: every field overrides the proposal; players and length are required when it has none. */
export type ApproveGameProposalType = {
    reviewNotes?: string
    imageUrl?: string
    retailPrice?: number
    gameAvgDuration?: number
    minPlayers?: number
    maxPlayers?: number
    /** The game's editions; left out, the proposal's own title and other titles. */
    editions?: Array<AdminEditionBodyType>
    tagIds?: number[]
}

export type UserProposalStatsType = {
    totalProposals: number
    approvedProposals: number
    rejectedProposals: number
    duplicateProposals: number
    pendingProposals: number
    approvalRate: number
    reputationScore: number
}

export type HomePreferences = { pinnedGroupIds: number[]; groupOrder: 'recent' | 'upcoming' | 'name'; dismissedRatingGameIds: number[] }

export type SessionRecording = CreatePlaySessionRequest & {
    revision: number
    /** Accounts invited that declined; on a night going on, `attendeeIds` has them only if they came after all. */
    declinedAttendeeIds?: Array<number>
}
