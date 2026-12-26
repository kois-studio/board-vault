import * as z from 'zod/mini'
import { SUPPORTED_LOCALES } from '../core/i18n/locales'
import { noResultText, reasonsText } from '../core/i18n/recommendation-text'
import { resolveArtworkUrl } from '../core/utils/artworkUrl'
import { shortGroupName, shortName } from '../core/utils/shortName'
import type {
    AccountMeetType,
    AdminGameProposalsType,
    AdminGamesResultType,
    AdminGameType,
    AdminOverviewType,
    BrowseGamesResultType,
    CatalogueTagType,
    ClerkSyncResultType,
    CollectionActivityWithGameDataType,
    CreatedGroupType,
    GameCompleteType,
    GameEditionType,
    GameOwnedType,
    GameProposalType,
    GameResultsUpdatedType,
    GameReviewWithGameData,
    GameType,
    GameViewType,
    GroupAcquisitionEntryType,
    GroupActivityPageType,
    GroupCollectionType,
    GroupInsightsType,
    GroupOverviewType,
    GroupShelfType,
    GroupType,
    HistoryPageType,
    HistoryRecordType,
    HistorySummaryType,
    InvitationWithAccountsData,
    InvitationWithExtraData,
    MeetAttendeeStatusType,
    MeetsAroundType,
    MeetType,
    MeetWithAttendeesAndGamesType,
    NameTranslationsType,
    NotificationType,
    OwnedGameCompleteType,
    PrivacySettingsStateType,
    ProblemReportType,
    RecommendationSignalsType,
    RecommendationsType,
    ScheduledSessionCreatedType,
    SessionAttendanceUpdatedType,
    SessionAttendeesUpdatedType,
    SessionCreatedType,
    SessionGameBringersUpdatedType,
    SessionGameProposedType,
    SessionGameVotesUpdatedType,
    SessionNotOwnedGamesUpdatedType,
    SessionPlayedGamesUpdatedType,
    SessionRsvpUpdatedType,
    SessionShortlistUpdatedType,
    SessionStatusUpdatedType,
    TagCategoryType,
    TagType,
    UsageReportType,
    UserProposalStatsType,
    UserStatsType,
    UserType,
} from './api.types'

/** A person's name, cut to the shared limit so it reads the same everywhere (see shortName). */
/** What the API calls a deleted account wherever it still appears (ADR-0018). */
const DELETED_ACCOUNT_NAME = 'Deleted account'

/** Names are cut once, here; a deleted account reads in the page's language. */
const displayNameSchema = z.pipe(
    z.string(),
    z.transform((name) =>
        name === DELETED_ACCOUNT_NAME ? $localize`:A person whose account was deleted:Deleted account` : shortName(name),
    ),
)

/** Group names are made readable and cut once, here, like people's names (#350). */
const groupNameSchema = z.pipe(
    z.string(),
    z.transform((name) => shortGroupName(name)),
)

/** A game's artwork: stored artwork arrives as a path on the API and leaves here as a full address. */
const artworkUrlSchema = z.pipe(
    z.string(),
    z.transform((imageUrl) => resolveArtworkUrl(imageUrl)),
)

const gameCompleteObject = z.object({
    id: z.number(),
    title: z.optional(z.string()),
    titleLanguage: z.optional(z.string()),
    imageUrl: artworkUrlSchema,
    gameAvgDuration: z.number(),
    minPlayers: z.number(),
    maxPlayers: z.number(),
    titleTranslations: z.record(z.string(), z.string()),
})

export const gameCompleteSchema: z.ZodMiniType<GameCompleteType> = gameCompleteObject
export const gameCompleteListSchema = z.array(gameCompleteSchema)

/** Shelf entries say which edition the copy is; the wishlist's entries do not, which reads as "not said". */
const ownedGameCompleteSchema: z.ZodMiniType<OwnedGameCompleteType> = z.extend(gameCompleteObject, {
    ownedEditionId: z._default(z.nullable(z.number()), null),
})

export const gameEditionSchema: z.ZodMiniType<GameEditionType> = z.object({
    id: z.number(),
    languageCode: z.string(),
    title: z.string(),
    isPrimary: z.boolean(),
})

export const gameEditionsSchema = z.array(gameEditionSchema)

const gameSchema: z.ZodMiniType<GameType> = z.object({
    id: z.number(),
    title: z.optional(z.string()),
    titleLanguage: z.optional(z.string()),
    imageUrl: artworkUrlSchema,
    gameAvgDuration: z.number(),
    minPlayers: z.number(),
    maxPlayers: z.number(),
})

export const gamesSchema = z.array(gameSchema)
export const userGamesSchema = z.array(ownedGameCompleteSchema)

const paginationSchema = z.object({
    currentPage: z.number(),
    totalPages: z.number(),
    totalItems: z.number(),
    itemsPerPage: z.number(),
})

/** Absent from an API older than the translations, which reads as "none yet". */
const nameTranslationsSchema: z.ZodMiniType<NameTranslationsType> = z._default(
    z.optional(
        z.object({ es: z.optional(z.string()), fr: z.optional(z.string()), de: z.optional(z.string()), it: z.optional(z.string()) }),
    ),
    {},
)

export const tagCategorySchema: z.ZodMiniType<TagCategoryType> = z.object({
    id: z.number(),
    name: z.string(),
    tags: z.array(z.number()),
    gameCount: z.number(),
    translations: nameTranslationsSchema,
})

export const tagSchema: z.ZodMiniType<TagType> = z.object({
    id: z.number(),
    name: z.string(),
    categoryId: z.number(),
    gameCount: z.number(),
    translations: nameTranslationsSchema,
})

export const adminTagCategoriesSchema = z.array(tagCategorySchema)
export const adminTagsSchema = z.array(tagSchema)

export const catalogueTagsSchema: z.ZodMiniType<Array<CatalogueTagType>> = z.array(
    z.object({ id: z.number(), name: z.string(), categoryName: z.string(), gameCount: z.number() }),
)

export const adminGameSchema: z.ZodMiniType<AdminGameType> = z.object({
    id: z.number(),
    title: z.string(),
    imageUrl: artworkUrlSchema,
    gameAvgDuration: z.number(),
    minPlayers: z.number(),
    maxPlayers: z.number(),
    editions: z.array(z.object({ id: z.number(), languageCode: z.string(), title: z.string(), isPrimary: z.boolean() })),
    tags: z.array(z.object({ id: z.number(), name: z.string(), categoryName: z.string() })),
    issues: z.array(z.enum(['no-title', 'no-artwork', 'no-primary', 'no-length', 'no-tags', 'no-price'])),
    artworkSource: z.nullable(z.string()),
    retailPrice: z.nullable(z.number()),
})

export const adminGamesSchema: z.ZodMiniType<AdminGamesResultType> = z.object({
    games: z.array(adminGameSchema),
    pagination: paginationSchema,
})

const rankedGamesSchema = z.array(z.object({ gameId: z.number(), title: z.string(), count: z.number() }))

export const adminOverviewSchema: z.ZodMiniType<AdminOverviewType> = z.object({
    proposals: z.object({ pending: z.number(), oldestPendingAt: z.nullable(z.string()) }),
    catalogueIssues: z.object({
        'no-title': z.number(),
        'no-artwork': z.number(),
        'no-primary': z.number(),
        'no-length': z.number(),
        'no-tags': z.number(),
        'no-price': z.number(),
    }),
    tags: z.object({ unused: z.number(), emptyCategories: z.number() }),
    catalogue: z.object({
        games: z.number(),
        approvedLast30Days: z.number(),
        mostOwned: rankedGamesSchema,
        mostWantedUnowned: rankedGamesSchema,
    }),
    recentDecisions: z.array(
        z.object({
            proposalId: z.number(),
            title: z.string(),
            status: z.enum(['approved', 'rejected', 'duplicate']),
            reviewedAt: z.string(),
            reviewerName: z.nullable(displayNameSchema),
            createdGameId: z.nullable(z.number()),
        }),
    ),
})

export const mergeTagResultSchema = z.object({ gamesMoved: z.number() })

export const browseGamesSchema: z.ZodMiniType<BrowseGamesResultType> = z.object({
    games: z.array(gameCompleteSchema),
    pagination: paginationSchema,
})

export const gameOwnedSchema: z.ZodMiniType<GameOwnedType> = z.object({
    accountId: z.number(),
    gameId: z.number(),
    purchaseDate: z.nullable(z.string()),
    purchasePrice: z.nullable(z.number()),
    purchaseNotes: z.nullable(z.string()),
    editionId: z._default(z.nullable(z.number()), null),
})

const gameViewRatingSchema = z.object({
    userRating: z.nullable(z.number()),
    avgGroupsRating: z.nullable(z.object({ review: z.number(), count: z.number() })),
    avgGlobalRating: z.nullable(z.object({ review: z.number(), count: z.number() })),
})

export const gameViewSchema: z.ZodMiniType<GameViewType> = z.object({
    gameData: gameCompleteSchema,
    ownedGameData: z.nullable(
        z.object({
            purchaseDate: z.nullable(z.string()),
            purchasePrice: z.nullable(z.number()),
            purchaseNotes: z.nullable(z.string()),
            editionId: z.nullable(z.number()),
            title: z.string(),
            titleLanguage: z.string(),
        }),
    ),
    editions: z.array(gameEditionSchema),
    tags: z.array(z.object({ tag: z.string(), category: z.string() })),
    wishlistedGameData: z.nullable(z.object({ dateAdded: z.string(), notes: z.string() })),
    ratingData: gameViewRatingSchema,
    similarGames: z.array(gameCompleteSchema),
})

const avatarSchema = z.object({
    backgroundColor: z.string(),
    iconName: z.nullable(z.string()),
    emoji: z.nullable(z.string()),
    type: z.enum(['icon', 'emoji', 'initials']),
    initials: z.string(),
})

/** Where someone stands in a group (ADR-0018); absent from older API responses, which means a member. */
const standingSchema = z.optional(z.enum(['member', 'left', 'deleted']))

export const publicUserSchema = z.object({
    id: z.number(),
    username: z.string(),
    displayName: displayNameSchema,
    avatar: avatarSchema,
})

export const userSchema: z.ZodMiniType<UserType> = z.object({
    ...publicUserSchema.shape,
    // Clerk decides which emails are valid; a stricter rule here would lock those people out.
    email: z.string(),
    createdAt: z.string(),
    locale: z.optional(z.nullable(z.enum(SUPPORTED_LOCALES))),
})

export const clerkAuthStatusSchema = z.object({
    isValid: z.literal(true),
    userId: z.number(),
    isAdmin: z.boolean(),
    clerkUserId: z.string(),
    // The account itself, so finishing sign-in takes one request (#343). Optional while an older API is still live.
    user: z.optional(userSchema),
})

const groupSchema: z.ZodMiniType<GroupType> = z.object({
    id: z.number(),
    name: groupNameSchema,
    createdBy: z.number(),
    createdAt: z.string(),
})

const groupAcquisitionEntrySchema: z.ZodMiniType<GroupAcquisitionEntryType> = z.object({
    gameData: gameCompleteSchema,
    interestedBy: z.array(publicUserSchema),
    interestCount: z.int().check(z.nonnegative()),
    ownerCount: z.int().check(z.nonnegative()),
    firstInterestedAt: z.string(),
    decisionStatus: z.enum(['open', 'planned', 'not_now']),
    decisionAt: z.nullable(z.string()),
    decisionBy: z.nullable(publicUserSchema),
})

export const groupAcquisitionBoardSchema = z.array(groupAcquisitionEntrySchema)

export const groupCollectionSchema: z.ZodMiniType<GroupCollectionType> = z.object({
    worth: z.number(),
    copies: z.number(),
    pricedCopies: z.number(),
    people: z.array(
        z.object({
            accountId: z.nullable(z.number()),
            groupPersonId: z.nullable(z.number()),
            displayName: displayNameSchema,
            avatar: z.nullable(avatarSchema),
            games: z.array(gameCompleteSchema),
            worth: z.number(),
            pricedGames: z.number(),
        }),
    ),
})

export const privacySettingsSchema: z.ZodMiniType<PrivacySettingsStateType> = z.object({
    usageAnalytics: z.boolean(),
    noticeAnswered: z.boolean(),
})

export const usageReportSchema: z.ZodMiniType<UsageReportType> = z.object({
    recording: z.boolean(),
    people: z.number(),
    events: z.number(),
    optedOut: z.number(),
    days: z.array(z.object({ day: z.string(), people: z.number(), events: z.number() })),
    pages: z.array(z.object({ page: z.string(), views: z.number(), people: z.number() })),
    paths: z.array(z.object({ from: z.string(), page: z.string(), count: z.number() })),
    actions: z.array(
        z.object({
            name: z.string(),
            events: z.number(),
            people: z.number(),
            views: z.array(z.object({ view: z.nullable(z.string()), count: z.number() })),
        }),
    ),
    funnels: z.array(z.object({ name: z.string(), steps: z.array(z.object({ label: z.string(), people: z.number() })) })),
    months: z.array(z.object({ month: z.string(), events: z.number(), pageViews: z.number() })),
})

export const problemReportSchema: z.ZodMiniType<ProblemReportType> = z.object({
    problems: z.array(
        z.object({
            fingerprint: z.string(),
            source: z.enum(['app', 'api']),
            kind: z.enum(['error', 'rejection', 'chunk', 'request', 'exception']),
            name: z.string(),
            message: z.string(),
            stack: z.nullable(z.string()),
            view: z.nullable(z.string()),
            endpoint: z.nullable(z.string()),
            status: z.nullable(z.number()),
            requestId: z.nullable(z.string()),
            release: z.nullable(z.string()),
            locale: z.nullable(z.string()),
            browser: z.nullable(z.string()),
            occurrences: z.number(),
            days: z.number(),
            firstSeenAt: z.string(),
            lastSeenAt: z.string(),
        }),
    ),
    dailyLimit: z.number(),
    limitReached: z.boolean(),
})

const groupActivityNameSchema = z.object({
    id: z.number(),
    name: displayNameSchema,
    standing: z.enum(['member', 'left', 'deleted']),
    avatar: z.optional(z.nullable(avatarSchema)),
})
// The account behind a group person, so a line about someone's own games reads "Ana said they have Catan".
const groupActivityPersonSchema = z.extend(groupActivityNameSchema, { accountId: z.optional(z.nullable(z.number())) })
const groupActivityGameSchema = z.object({
    id: z.number(),
    title: z.nullable(z.string()),
    titleLanguage: z.optional(z.nullable(z.string())),
})

export const groupActivityPageSchema: z.ZodMiniType<GroupActivityPageType> = z.object({
    entries: z.array(
        z.object({
            id: z.number(),
            type: z.string(),
            createdAt: z.string(),
            actor: groupActivityNameSchema,
            meetId: z.nullable(z.number()),
            meetDate: z.optional(z.nullable(z.string())),
            meetTimezone: z.optional(z.nullable(z.string())),
            person: z.nullable(groupActivityPersonSchema),
            game: z.nullable(groupActivityGameSchema),
            subject: z.nullable(groupActivityNameSchema),
            data: z.record(z.string(), z.unknown()),
            accounts: z.array(groupActivityNameSchema),
            people: z.array(groupActivityPersonSchema),
            games: z.array(groupActivityGameSchema),
        }),
    ),
    hasMore: z.boolean(),
})

export const groupInsightsSchema: z.ZodMiniType<GroupInsightsType> = z.object({
    sessions: z.number(),
    gamesPlayed: z.number(),
    gamesWithWinner: z.number(),
    standings: z.array(
        z.object({
            accountId: z.nullable(z.number()),
            groupPersonId: z.nullable(z.number()),
            displayName: displayNameSchema,
            avatar: z.nullable(avatarSchema),
            sessions: z.number(),
            gamesPlayed: z.number(),
            wins: z.number(),
        }),
    ),
    mostPlayed: z.array(z.object({ gameData: gameCompleteSchema, sessions: z.number(), lastPlayedAt: z.string() })),
    neverPlayed: z.array(gameCompleteSchema),
    neverPlayedRated: z.optional(z.array(z.object({ gameData: gameCompleteSchema, rating: z.nullable(z.number()), ratings: z.number() }))),
    neverPlayedCount: z.number(),
})

const gameReviewSchema = z.object({
    accountId: z.number(),
    gameId: z.number(),
    review: z.number(),
    reviewDate: z.string(),
})

const gameReviewWithGameDataSchema: z.ZodMiniType<GameReviewWithGameData> = z.extend(gameReviewSchema, {
    gameData: gameCompleteSchema,
})

export const userReviewsSchema = z.array(gameReviewWithGameDataSchema)

const collectionActivitySchema = z.object({
    id: z.number(),
    accountId: z.number(),
    gameId: z.number(),
    actionType: z.enum(['added', 'rated', 'wishlisted', 'unwishlisted', 'updated', 'removed']),
    actionDetails: z.nullable(z.object({ rating: z.nullable(z.number()) })),
    createdAt: z.string(),
})

const collectionActivityWithGameDataSchema: z.ZodMiniType<CollectionActivityWithGameDataType> = z.extend(collectionActivitySchema, {
    gameData: gameCompleteSchema,
})

export const userCollectionActivitySchema = z.array(collectionActivityWithGameDataSchema)

const gameProposalShape = z.object({
    id: z.number(),
    submittedBy: z.number(),
    status: z.enum(['pending', 'approved', 'rejected', 'duplicate']),
    title: z.string(),
    titleLanguage: z.string(),
    otherTitles: z.array(z.object({ languageCode: z.string(), title: z.string() })),
    imageUrl: z.nullable(z.string()),
    gameAvgDuration: z.nullable(z.number()),
    minPlayers: z.nullable(z.number()),
    maxPlayers: z.nullable(z.number()),
    proposedTags: z.nullable(z.string()),
    notes: z.nullable(z.string()),
    reviewedBy: z.nullable(z.number()),
    reviewedAt: z.nullable(z.string()),
    reviewNotes: z.nullable(z.string()),
    createdGameId: z.nullable(z.number()),
    submittedAt: z.string(),
    addTo: z.optional(z.nullable(z.enum(['shelf', 'wishlist']))),
})

export const gameProposalSchema: z.ZodMiniType<GameProposalType> = gameProposalShape

export const adminGameProposalSchema = z.extend(gameProposalShape, {
    submitterId: z.number(),
    // Optional while an older API is still deployed next to a newer app.
    submitterName: z.optional(displayNameSchema),
    reviewerId: z.optional(z.number()),
})

export const userProposalsSchema = z.array(gameProposalSchema)
export const userProposalStatsSchema: z.ZodMiniType<UserProposalStatsType> = z.object({
    totalProposals: z.number(),
    approvedProposals: z.number(),
    rejectedProposals: z.number(),
    duplicateProposals: z.number(),
    pendingProposals: z.number(),
    approvalRate: z.number(),
    reputationScore: z.number(),
})

export const adminGameProposalsSchema: z.ZodMiniType<AdminGameProposalsType> = z.object({
    proposals: z.array(adminGameProposalSchema),
    pagination: paginationSchema,
    statusCounts: z.object({ pending: z.number(), approved: z.number(), rejected: z.number(), duplicate: z.number() }),
})
export const adminApprovalResponseSchema = z.object({
    success: z.boolean(),
    createdGameId: z.optional(z.number()),
})
export const adminSuccessResponseSchema = z.object({ success: z.boolean() })

export const groupOverviewSchema: z.ZodMiniType<GroupOverviewType, unknown> = z.object({
    id: z.number(),
    name: groupNameSchema,
    createdBy: z.number(),
    createdAt: z.string(),
    gameCount: z.number(),
    members: z.array(z.object({ ...publicUserSchema.shape, joinedAt: z.string(), gameCount: z.number() })),
    placeholders: z.array(
        z.object({ id: z.number(), displayName: displayNameSchema, avatar: z.nullable(avatarSchema), gameCount: z.number() }),
    ),
})
export const groupOverviewsSchema = z.array(groupOverviewSchema)

export const groupShelfSchema: z.ZodMiniType<GroupShelfType, unknown> = z.object({
    games: z.array(gameCompleteSchema),
    owners: z.array(z.object({ accountId: z.nullable(z.number()), groupPersonId: z.nullable(z.number()), gameIds: z.array(z.number()) })),
    reviews: z.array(gameReviewSchema),
})

const groupPersonSchema = z.object({
    id: z.number(),
    groupId: z.number(),
    accountId: z.nullable(z.number()),
    kind: z.enum(['placeholder', 'linked']),
    status: z.enum(['active', 'archived']),
    displayName: displayNameSchema,
    avatar: z.nullable(avatarSchema),
    standing: standingSchema,
    createdAt: z.string(),
    updatedAt: z.string(),
    claimedAt: z.nullable(z.string()),
})

const groupPersonOwnershipSchema = z.object({
    gameId: z.number(),
    status: z.enum(['asserted', 'rejected', 'disputed']),
    source: z.enum(['placeholder_setup', 'account_collection', 'claimed_import']),
    enteredByAccountId: z.number(),
    confirmedByAccountId: z.nullable(z.number()),
    createdAt: z.string(),
    updatedAt: z.string(),
    copyTitle: z._default(z.nullable(z.string()), null),
    copyTitleLanguage: z._default(z.nullable(z.string()), null),
})

const groupPersonPreferenceSchema = z.object({
    gameId: z.number(),
    preference: z.enum(['favorite', 'like', 'neutral', 'avoid']),
    source: z.enum(['placeholder_setup', 'claimed_import', 'account_profile']),
    enteredByAccountId: z.number(),
    createdAt: z.string(),
    updatedAt: z.string(),
})

export const groupPeopleSchema = z.object({
    people: z.array(
        z.object({
            person: groupPersonSchema,
            ownership: z.array(groupPersonOwnershipSchema),
            preferences: z.array(groupPersonPreferenceSchema),
            claimable: z._default(z.boolean(), false),
            suggested: z._default(z.boolean(), false),
        }),
    ),
})

/** The people a new member may say "this is me" about (#278). */
export const groupPersonChoicesSchema = z.object({
    choices: z.array(
        z.object({
            person: groupPersonSchema,
            suggested: z.boolean(),
            games: z.array(z.object({ id: z.number(), title: z.nullable(z.string()) })),
            nights: z.number(),
            lastNight: z.nullable(z.string()),
        }),
    ),
})

/** Takeovers the group can still undo (ADR-0027). */
export const groupPersonTakeoversSchema = z.object({
    takeovers: z.array(
        z.object({
            groupPersonId: z.number(),
            accountId: z.number(),
            previousName: displayNameSchema,
            takenAt: z.string(),
            undoableUntil: z.string(),
        }),
    ),
})

export const undoGroupPersonTakeoverSchema = z.object({ groupPersonId: z.number(), newPersonId: z.number() })

export const acceptInvitationSchema = z.object({
    success: z.literal(true),
    // Older API versions answered only `success`: nothing to choose then.
    groupId: z.optional(z.number()),
    choosePerson: z._default(z.boolean(), false),
})

export const groupPersonSchemaResponse = groupPersonSchema

export const groupInvitationsSchema: z.ZodMiniType<Array<InvitationWithAccountsData>> = z.array(
    z.object({
        id: z.number(),
        groupId: z.number(),
        fromAccountId: z.number(),
        toAccountId: z.number(),
        sentAt: z.string(),
        expiresAt: z.string(),
        fromAccount: publicUserSchema,
        toAccount: publicUserSchema,
    }),
)

export const userInvitationsSchema: z.ZodMiniType<Array<InvitationWithExtraData>> = z.array(
    z.object({
        id: z.number(),
        groupId: z.number(),
        fromAccountId: z.number(),
        toAccountId: z.number(),
        sentAt: z.string(),
        expiresAt: z.string(),
        fromAccount: publicUserSchema,
        group: groupSchema,
    }),
)

const gameResultEntrySchema = z.object({
    accountId: z.nullable(z.number()),
    groupPersonId: z.nullable(z.number()),
    isWinner: z.boolean(),
    score: z.nullable(z.number()),
})

const meetFields = z.object({
    id: z.number(),
    groupId: z.number(),
    createdBy: z.number(),
    meetDate: z.string(),
    isConfirmed: z.boolean(),
    status: z.enum(['scheduled', 'active', 'completed', 'cancelled']),
    timezone: z.string(),
    notes: z.nullable(z.string()),
})

export const meetSchema: z.ZodMiniType<MeetType> = meetFields

const gameVotesSchema = z.object({ gameId: z.number(), accountIds: z.array(z.number()) })

const gameBringerSchema = z.object({
    gameId: z.number(),
    accountId: z.nullable(z.number()),
    groupPersonId: z.nullable(z.number()),
    copyTitle: z._default(z.nullable(z.string()), null),
    copyTitleLanguage: z._default(z.nullable(z.string()), null),
})

export const meetDetailsSchema: z.ZodMiniType<MeetWithAttendeesAndGamesType> = z.extend(meetFields, {
    attendees: z.array(z.number()),
    attendeeStatuses: z.array(
        z.object({
            accountId: z.number(),
            rsvpStatus: z.enum(['pending', 'accepted', 'declined']),
            attendanceStatus: z.enum(['unknown', 'attended', 'absent']),
        }) satisfies z.ZodMiniType<MeetAttendeeStatusType>,
    ),
    playedGames: z.array(z.number()),
    plannedGames: z.array(z.number()),
    skippedGames: z.array(z.number()),
    playedGameParticipants: z.array(
        z.object({
            gameId: z.number(),
            participantIds: z.array(z.number()),
        }),
    ),
    participants: z._default(z.optional(z.array(z.number())), []),
    participantStatuses: z._default(
        z.optional(
            z.array(
                z.object({
                    groupPersonId: z.number(),
                    rsvpStatus: z.enum(['pending', 'accepted', 'declined']),
                    attendanceStatus: z.enum(['unknown', 'attended', 'absent']),
                }),
            ),
        ),
        [],
    ),
    playedGamePersonParticipants: z._default(
        z.optional(
            z.array(
                z.object({
                    gameId: z.number(),
                    participantIds: z.array(z.number()),
                }),
            ),
        ),
        [],
    ),
    gameResults: z.optional(
        z.array(
            z.object({
                gameId: z.number(),
                results: z.array(gameResultEntrySchema),
            }),
        ),
    ),
    gameVotes: z._default(z.optional(z.array(gameVotesSchema)), []),
    gameBringers: z._default(z.optional(z.array(gameBringerSchema)), []),
    notOwnedGameIds: z._default(z.optional(z.array(z.number())), []),
})

const historyPersonSchema = z.object({
    id: z.number(),
    displayName: displayNameSchema,
    avatar: z.nullable(avatarSchema),
    accountId: z.optional(z.nullable(z.number())),
    standing: standingSchema,
})

const historyUserSchema = z.object({ ...publicUserSchema.shape, standing: standingSchema })

const historyRecordSchema: z.ZodMiniType<HistoryRecordType> = z.object({
    meetData: meetFields,
    attendedBy: z.array(historyUserSchema),
    attendedByPeople: z.optional(z.array(historyPersonSchema)),
    gamesPlayed: z.array(
        z.object({
            playCount: z.optional(z.number()),
            gameData: gameCompleteSchema,
            playedBy: z.array(historyUserSchema),
            playedByPeople: z.optional(z.array(historyPersonSchema)),
            winnerAccountIds: z.optional(z.array(z.number())),
            winnerPersonIds: z.optional(z.array(z.number())),
        }),
    ),
})

export const userHistorySchema = z.array(historyRecordSchema)

export const historyPageSchema: z.ZodMiniType<HistoryPageType> = z.object({
    entries: userHistorySchema,
    hasMore: z.boolean(),
})

export const meetsAroundSchema: z.ZodMiniType<MeetsAroundType> = z.object({
    meets: z.array(meetSchema),
    records: userHistorySchema,
})

export const historySummarySchema: z.ZodMiniType<HistorySummaryType> = z.object({
    nights: z.number(),
    gamesPlayed: z.number(),
    uniqueGames: z.number(),
    people: z.number(),
    mostPlayed: z.nullable(z.object({ game: gameCompleteSchema, nights: z.number() })),
    myMostPlayed: z.array(z.object({ game: gameCompleteSchema, plays: z.number(), wins: z.number() })),
})

export const userMeetsSchema: z.ZodMiniType<Array<AccountMeetType>> = z.array(
    z.extend(meetFields, {
        myRsvpStatus: z._default(z.optional(z.nullable(z.enum(['pending', 'accepted', 'declined']))), null),
        gamesToBring: z._default(z.optional(z.array(z.number())), []),
    }),
)

export const userStatsSchema: z.ZodMiniType<UserStatsType> = z.object({
    totalGamesValue: z.number(),
})

export const sessionRsvpUpdatedSchema: z.ZodMiniType<SessionRsvpUpdatedType> = z.object({
    sessionId: z.number(),
    rsvpStatus: z.enum(['pending', 'accepted', 'declined']),
})

export const sessionAttendanceUpdatedSchema: z.ZodMiniType<SessionAttendanceUpdatedType> = z.object({
    sessionId: z.number(),
    attendedIds: z.array(z.number()),
    attendedPersonIds: z.optional(z.array(z.number())),
})

export const userNotificationsSchema: z.ZodMiniType<Array<NotificationType>> = z.array(
    z.object({
        id: z.number(),
        accountId: z.number(),
        type: z.string(),
        message: z.string(),
        createdAt: z.string(),
        isRead: z.boolean(),
        data: z.optional(z.record(z.string(), z.unknown())),
        context: z.optional(
            z.object({
                accounts: z.array(z.object({ id: z.number(), name: z.nullable(displayNameSchema), deleted: z.boolean() })),
                groups: z.array(z.object({ id: z.number(), name: groupNameSchema })),
                sessions: z.array(z.object({ id: z.number(), date: z.string(), timezone: z.string() })),
                people: z.array(z.object({ id: z.number(), name: displayNameSchema, accountId: z.optional(z.nullable(z.number())) })),
                games: z.array(z.object({ id: z.number(), title: z.string(), titleLanguage: z.string() })),
            }),
        ),
    }),
)

export const sessionCreatedSchema: z.ZodMiniType<SessionCreatedType> = z.object({
    sessionId: z.number(),
    status: z.literal('completed'),
})

export const scheduledSessionCreatedSchema: z.ZodMiniType<ScheduledSessionCreatedType> = z.object({
    sessionId: z.number(),
    status: z.literal('scheduled'),
})

export const sessionStatusUpdatedSchema: z.ZodMiniType<SessionStatusUpdatedType> = z.object({
    sessionId: z.number(),
    status: z.enum(['scheduled', 'active', 'completed', 'cancelled']),
    sessionDate: z.string(),
})

export const sessionAttendeesUpdatedSchema: z.ZodMiniType<SessionAttendeesUpdatedType> = z.object({
    sessionId: z.number(),
    attendeeIds: z.array(z.number()),
    groupPersonIds: z.optional(z.array(z.number())),
})

export const sessionShortlistUpdatedSchema: z.ZodMiniType<SessionShortlistUpdatedType> = z.object({
    sessionId: z.number(),
    plannedGameIds: z.array(z.number()),
})

export const sessionGameProposedSchema: z.ZodMiniType<SessionGameProposedType> = z.object({
    sessionId: z.number(),
    plannedGameIds: z.array(z.number()),
    gameVotes: z.array(gameVotesSchema),
})

export const sessionGameBringersUpdatedSchema: z.ZodMiniType<SessionGameBringersUpdatedType> = z.object({
    sessionId: z.number(),
    gameBringers: z.array(gameBringerSchema),
})

export const sessionNotOwnedGamesUpdatedSchema: z.ZodMiniType<SessionNotOwnedGamesUpdatedType> = z.object({
    sessionId: z.number(),
    notOwnedGameIds: z.array(z.number()),
})

export const sessionGameVotesUpdatedSchema: z.ZodMiniType<SessionGameVotesUpdatedType> = z.object({
    sessionId: z.number(),
    gameVotes: z.array(gameVotesSchema),
})

export const sessionPlayedGamesUpdatedSchema: z.ZodMiniType<SessionPlayedGamesUpdatedType> = z.object({
    sessionId: z.number(),
    playedGameIds: z.array(z.number()),
    skippedGameIds: z.array(z.number()),
    playedGameParticipants: z.array(
        z.object({
            gameId: z.number(),
            participantIds: z.array(z.number()),
        }),
    ),
    playedGamePersonParticipants: z.optional(
        z.array(
            z.object({
                gameId: z.number(),
                participantIds: z.array(z.number()),
            }),
        ),
    ),
})

const reasonCodeSchema = z.object({ code: z.string(), values: z.optional(z.record(z.string(), z.number())) })

/** Reasons arrive as codes and leave here as sentences in the page's language (ADR-0024). */
export const recommendationsSchema: z.ZodMiniType<RecommendationsType> = z.pipe(
    z.object({
        groupId: z.number(),
        attendeeIds: z.array(z.number()),
        participantIds: z.optional(z.array(z.number())),
        availableMinutes: z.nullable(z.number()),
        decisionLens: z.enum(['balanced', 'fresh', 'favorite']),
        recommendations: z.array(
            z.object({
                gameData: gameCompleteSchema,
                score: z.number(),
                explanation: z.object({
                    reasons: z.array(z.string()),
                    reasonCodes: z.optional(z.array(reasonCodeSchema)),
                    attendeeOwnerCount: z.number(),
                    attendeeCount: z.number(),
                    averageReview: z.nullable(z.number()),
                    lastPlayedAt: z.nullable(z.string()),
                    interestedCount: z.number(),
                    notForUsCount: z.number(),
                }),
            }),
        ),
        noResultReason: z.nullable(z.string()),
        noResultReasonCode: z.optional(z.nullable(reasonCodeSchema)),
    }),
    z.transform(({ noResultReasonCode, ...result }) => ({
        ...result,
        recommendations: result.recommendations.map(({ explanation: { reasonCodes, ...explanation }, ...recommendation }) => ({
            ...recommendation,
            explanation: { ...explanation, reasons: reasonsText(explanation.reasons, reasonCodes) },
        })),
        noResultReason: (noResultReasonCode && noResultText(noResultReasonCode)) || result.noResultReason,
    })),
)

export const recommendationSignalsSchema: z.ZodMiniType<RecommendationSignalsType> = z.object({
    groupId: z.number(),
    signals: z.array(
        z.object({
            gameId: z.number(),
            interestedCount: z.number(),
            notForUsCount: z.number(),
            yourFeedback: z.nullable(z.enum(['interested', 'not_for_us'])),
            interestedBy: z.array(publicUserSchema),
            lastUpdatedAt: z.string(),
        }),
    ),
})

export const successSchema = z.object({ success: z.literal(true) })

const clerkFieldSyncSchema = z.enum(['unchanged', 'updated', 'taken', 'invalid'])
export const clerkSyncResultSchema: z.ZodMiniType<ClerkSyncResultType> = z.object({
    username: clerkFieldSyncSchema,
    email: clerkFieldSyncSchema,
})
export const createdGroupSchema: z.ZodMiniType<CreatedGroupType> = z.object({
    success: z.literal(true),
    groupId: z.int().check(z.positive()),
})

export const wishlistResponseSchema = z.object({ isWishlisted: z.boolean() })

export const gameResultsUpdatedSchema: z.ZodMiniType<GameResultsUpdatedType> = z.object({
    sessionId: z.number(),
    gameId: z.number(),
    results: z.array(gameResultEntrySchema),
})

export const homePreferencesSchema = z.object({
    pinnedGroupIds: z.array(z.number()),
    groupOrder: z.enum(['recent', 'upcoming', 'name']),
    dismissedRatingGameIds: z.array(z.number()),
})

export const sessionRecordingSchema = z.object({
    groupId: z.number(),
    sessionDate: z.string(),
    timezone: z.string(),
    notes: z.optional(z.string()),
    attendeeIds: z.optional(z.array(z.number())),
    groupPersonIds: z.optional(z.array(z.number())),
    declinedAttendeeIds: z.optional(z.array(z.number())),
    revision: z.number(),
    games: z.array(
        z.object({
            gameId: z.number(),
            participantIds: z.optional(z.array(z.number())),
            participantPersonIds: z.optional(z.array(z.number())),
            outcome: z.optional(z.enum(['team_win', 'team_loss', 'unscored'])),
            results: z.optional(
                z.array(
                    z.object({
                        accountId: z.optional(z.number()),
                        groupPersonId: z.optional(z.number()),
                        isWinner: z.boolean(),
                        score: z.optional(z.nullable(z.number())),
                    }),
                ),
            ),
        }),
    ),
})
export const liveSessionCreatedSchema = z.object({ sessionId: z.number(), status: z.literal('active') })
