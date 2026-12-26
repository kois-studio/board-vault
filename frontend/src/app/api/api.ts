import { HttpClient, HttpContext } from '@angular/common/http'
import { Injectable } from '@angular/core'
import { map } from 'rxjs'
import * as z from 'zod/mini'
import { environment } from '../../environments/environment'
import type { Locale } from '../core/i18n/locales'
import { withoutSlowDownNotice } from '../core/interceptors/rate-limit.interceptor'
import { asReadOnly, REQUEST_TIMEOUT_MS, withoutReadRetry } from '../core/interceptors/resilience.interceptor'
import {
    acceptInvitationSchema,
    adminApprovalResponseSchema,
    adminGameProposalSchema,
    adminGameProposalsSchema,
    adminGameSchema,
    adminGamesSchema,
    adminOverviewSchema,
    adminSuccessResponseSchema,
    adminTagCategoriesSchema,
    adminTagsSchema,
    browseGamesSchema,
    catalogueTagsSchema,
    clerkAuthStatusSchema,
    clerkSyncResultSchema,
    createdGroupSchema,
    gameCompleteListSchema,
    gameCompleteSchema,
    gameEditionsSchema,
    gameOwnedSchema,
    gameProposalSchema,
    gameResultsUpdatedSchema,
    gamesSchema,
    gameViewSchema,
    groupAcquisitionBoardSchema,
    groupActivityPageSchema,
    groupCollectionSchema,
    groupInsightsSchema,
    groupInvitationsSchema,
    groupOverviewSchema,
    groupOverviewsSchema,
    groupPeopleSchema,
    groupPersonChoicesSchema,
    groupPersonSchemaResponse,
    groupPersonTakeoversSchema,
    groupShelfSchema,
    historyPageSchema,
    historySummarySchema,
    homePreferencesSchema,
    liveSessionCreatedSchema,
    meetDetailsSchema,
    meetSchema,
    meetsAroundSchema,
    mergeTagResultSchema,
    privacySettingsSchema,
    problemReportSchema,
    publicUserSchema,
    recommendationSignalsSchema,
    recommendationsSchema,
    scheduledSessionCreatedSchema,
    sessionCreatedSchema,
    sessionGameBringersUpdatedSchema,
    sessionGameProposedSchema,
    sessionGameVotesUpdatedSchema,
    sessionNotOwnedGamesUpdatedSchema,
    sessionRecordingSchema,
    sessionRsvpUpdatedSchema,
    sessionStatusUpdatedSchema,
    successSchema,
    tagCategorySchema,
    tagSchema,
    undoGroupPersonTakeoverSchema,
    usageReportSchema,
    userCollectionActivitySchema,
    userGamesSchema,
    userHistorySchema,
    userInvitationsSchema,
    userMeetsSchema,
    userNotificationsSchema,
    userProposalStatsSchema,
    userProposalsSchema,
    userReviewsSchema,
    userSchema,
    userStatsSchema,
    wishlistResponseSchema,
} from './api.schemas'
import type {
    AccountMeetType,
    AdminGameProposalsType,
    AdminGameProposalType,
    AdminGamesFilters,
    AdminGamesResultType,
    AdminGameType,
    AdminOverviewType,
    ApproveGameProposalType,
    BrowseFilters,
    BrowseGamesResultType,
    CatalogueTagType,
    ChangeAttendanceRequest,
    ChangeGamePlayerRequest,
    ChangeSessionInviteRequest,
    ChangeShortlistRequest,
    ClerkSyncResultType,
    CollectionActivityWithGameDataType,
    CreateGameProposalType,
    CreatePlaySessionRequest,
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
    GroupPersonType,
    GroupPersonWorkspaceType,
    GroupShelfType,
    HistoryPageOptions,
    HistoryPageType,
    HistoryRecordType,
    HistorySummaryType,
    HomePreferences,
    InvitationWithAccountsData,
    InvitationWithExtraData,
    MarkPlayedGameRequest,
    MeetsAroundType,
    MeetType,
    MeetWithAttendeesAndGamesType,
    NameTranslationsType,
    NotificationType,
    PrivacySettingsStateType,
    PrivacySettingsType,
    ProblemReportType,
    PublicUserType,
    RecommendationSignalsType,
    RecommendationsType,
    ScheduledSessionCreatedType,
    ScheduleSessionRequest,
    SessionCreatedType,
    SessionGameBringersUpdatedType,
    SessionGameProposedType,
    SessionGameVotesUpdatedType,
    SessionNotOwnedGamesUpdatedType,
    SessionRecording,
    SessionRsvpUpdatedType,
    SessionStatusUpdatedType,
    TagCategoryType,
    TagType,
    UpdateAdminGameType,
    UpdateGameOwnedType,
    UpdateGameResultsRequest,
    UpdateSessionRsvpRequest,
    UpdateSessionStatusRequest,
    UsageReportType,
    UserProposalStatsType,
    UserStatsType,
    UserType,
} from './api.types'

/** An artwork upload is up to 4 MB, resized by the API: 90 s instead of the 20 s of an ordinary write (#240). */
const ARTWORK_UPLOAD_TIMEOUT_MS = 90_000

/** The `Idempotency-Key` header for a creation, or no header without a key (#246). */
function idempotencyHeaders(idempotencyKey: string | undefined): Record<string, string> {
    return idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}
}

@Injectable({ providedIn: 'root' })
export class Api {
    private readonly url = environment.apiUrl

    constructor(private readonly http: HttpClient) {}

    // #region auth

    /** Not tried again on failure: the sign-in handoff tries again on its own schedule (#238, #240). */
    clerkAuthStatus() {
        return this.http
            .get<unknown>(`${this.url}/auth/clerk/status`, { context: withoutReadRetry() })
            .pipe(map((response) => clerkAuthStatusSchema.parse(response)))
    }

    // #region users

    updateUser(
        userId: number,
        requesBody: {
            displayName?: string
            avatar?: UserType['avatar']
            locale?: Locale
        },
    ) {
        return this.http
            .put<{ success: true }>(`${this.url}/users/${userId}`, requesBody)
            .pipe(map((response) => successSchema.parse(response)))
    }

    updateUserGames(userId: number, gamesToAdd: Array<number>, gamesToRemove: Array<number>) {
        return this.http
            .put<{ success: true }>(`${this.url}/users/${userId}/games`, { gamesToAdd, gamesToRemove })
            .pipe(map((response) => successSchema.parse(response)))
    }

    // #region groups

    getGroupInvitations(groupId: number) {
        return this.http
            .get<Array<InvitationWithAccountsData>>(`${this.url}/groups/${groupId}/invitations`)
            .pipe(map((response) => groupInvitationsSchema.parse(response)))
    }

    claimGroupPerson(
        groupId: number,
        personId: number,
        body: {
            ownershipGameIds?: Array<number>
            preferenceGameIds?: Array<number>
            importOwnershipToCollection?: boolean
        },
    ) {
        return this.http
            .post<{ success: true; alreadyClaimed: boolean }>(`${this.url}/groups/${groupId}/people/${personId}/claim`, body)
            .pipe(map((response) => response))
    }

    joinGroupAsNewPerson(groupId: number) {
        return this.http.post<GroupPersonType>(`${this.url}/groups/${groupId}/people/join`, {})
    }

    /** The people you may say "this is me" about; empty when you are one of the group's people already (#278). */
    getGroupPersonChoices(groupId: number) {
        return this.http
            .get<unknown>(`${this.url}/groups/${groupId}/people/choices`)
            .pipe(map((response) => groupPersonChoicesSchema.parse(response).choices))
    }

    /** Takeovers in the group that can still be undone (ADR-0027). */
    getGroupPersonTakeovers(groupId: number) {
        return this.http
            .get<unknown>(`${this.url}/groups/${groupId}/people/takeovers`)
            .pipe(map((response) => groupPersonTakeoversSchema.parse(response).takeovers))
    }

    undoGroupPersonTakeover(groupId: number, personId: number) {
        return this.http
            .post<unknown>(`${this.url}/groups/${groupId}/people/${personId}/takeover/undo`, {})
            .pipe(map((response) => undoGroupPersonTakeoverSchema.parse(response)))
    }

    // #region games

    getHomePreferences() {
        return this.http.get<unknown>(`${this.url}/profile/home`).pipe(map((response) => homePreferencesSchema.parse(response)))
    }

    saveHomePreferences(preferences: HomePreferences) {
        return this.http
            .put<unknown>(`${this.url}/profile/home`, preferences)
            .pipe(map((response) => homePreferencesSchema.parse(response)))
    }

    getGames() {
        return this.http.get<Array<GameType>>(`${this.url}/games`).pipe(map((response) => gamesSchema.parse(response)))
    }

    // #region invitations

    deleteInvitation(invitationId: number) {
        return this.http
            .delete<{ success: true }>(`${this.url}/invitations/${invitationId}`)
            .pipe(map((response) => successSchema.parse(response)))
    }

    rejectInvitation(invitationId: number) {
        return this.http
            .post<{ success: true }>(`${this.url}/invitations/${invitationId}/reject`, {})
            .pipe(map((response) => successSchema.parse(response)))
    }

    createInvitation(groupId: number, username: string, groupPersonId?: number | null) {
        return this.http
            .post<PublicUserType>(`${this.url}/invitations/byUsername`, {
                groupId,
                username,
                ...(groupPersonId === undefined || groupPersonId === null ? {} : { groupPersonId }),
            })
            .pipe(map((response) => publicUserSchema.parse(response)))
    }

    // #region notifications

    deleteNotification(notificationId: number) {
        return this.http
            .delete<{ success: true }>(`${this.url}/notifications/${notificationId}`)
            .pipe(map((response) => successSchema.parse(response)))
    }

    updateNotification(notificationId: number, partialNotification: Partial<NotificationType>) {
        return this.http
            .put<{ success: true }>(`${this.url}/notifications/${notificationId}`, {
                isRead: partialNotification.isRead,
            })
            .pipe(map((response) => successSchema.parse(response)))
    }

    // #region meetings

    getMeetById(meetId: number) {
        return this.http.get<MeetType>(`${this.url}/meets/${meetId}`).pipe(map((response) => meetSchema.parse(response)))
    }

    getMeetDetailsById(meetId: number) {
        return this.http
            .get<MeetWithAttendeesAndGamesType>(`${this.url}/meets/${meetId}/details`)
            .pipe(map((response) => meetDetailsSchema.parse(response)))
    }

    getSessionDetailsById(sessionId: number) {
        return this.http
            .get<MeetWithAttendeesAndGamesType>(`${this.url}/sessions/${sessionId}`)
            .pipe(map((response) => meetDetailsSchema.parse(response)))
    }

    getSessionRecording(sessionId: number) {
        return this.http
            .get<unknown>(`${this.url}/sessions/${sessionId}/recording`)
            .pipe(map((response) => sessionRecordingSchema.parse(response)))
    }

    savePlayResults(
        sessionId: number,
        position: number,
        body: {
            revision: number
            outcome?: CreatePlaySessionRequest['games'][number]['outcome']
            results: NonNullable<CreatePlaySessionRequest['games'][number]['results']>
        },
    ) {
        return this.http
            .put<unknown>(`${this.url}/sessions/${sessionId}/plays/${position}/results`, body)
            .pipe(map((response) => sessionRecordingSchema.parse(response)))
    }

    correctSession(sessionId: number, body: SessionRecording) {
        return this.http
            .put<unknown>(`${this.url}/sessions/${sessionId}/recording`, body)
            .pipe(map((response) => sessionRecordingSchema.parse(response)))
    }

    /** `idempotencyKey`: the same UUID for every try of one submission, so a retry never creates the night twice (#246). */
    startLiveSession(body: ScheduleSessionRequest, idempotencyKey?: string) {
        return this.http
            .post<unknown>(`${this.url}/sessions/live`, body, { headers: idempotencyHeaders(idempotencyKey) })
            .pipe(map((response) => liveSessionCreatedSchema.parse(response)))
    }

    createPlaySession(body: CreatePlaySessionRequest, idempotencyKey?: string) {
        return this.http
            .post<SessionCreatedType>(`${this.url}/sessions`, body, { headers: idempotencyHeaders(idempotencyKey) })
            .pipe(map((response) => sessionCreatedSchema.parse(response)))
    }

    scheduleSession(body: ScheduleSessionRequest, idempotencyKey?: string) {
        return this.http
            .post<ScheduledSessionCreatedType>(`${this.url}/sessions/scheduled`, body, { headers: idempotencyHeaders(idempotencyKey) })
            .pipe(map((response) => scheduledSessionCreatedSchema.parse(response)))
    }

    updateSessionStatus(sessionId: number, body: UpdateSessionStatusRequest) {
        return this.http
            .patch<SessionStatusUpdatedType>(`${this.url}/sessions/${sessionId}/status`, body)
            .pipe(map((response) => sessionStatusUpdatedSchema.parse(response)))
    }

    /** Invites one person to a night, or takes them off (#459, #460). Answers the night as it is stored. */
    changeSessionInvite(sessionId: number, body: ChangeSessionInviteRequest) {
        return this.http
            .patch<MeetWithAttendeesAndGamesType>(`${this.url}/sessions/${sessionId}/invites`, body)
            .pipe(map((response) => meetDetailsSchema.parse(response)))
    }

    /** Adds games to a night's shortlist and takes others off (organizer, #459). Answers the night as it is stored. */
    changeSessionShortlist(sessionId: number, body: ChangeShortlistRequest) {
        return this.http
            .patch<MeetWithAttendeesAndGamesType>(`${this.url}/sessions/${sessionId}/shortlist/games`, body)
            .pipe(map((response) => meetDetailsSchema.parse(response)))
    }

    /** Adds a game to a night's shortlist, with the caller's vote (anyone coming, ADR-0019). */
    proposeSessionGame(sessionId: number, gameId: number) {
        return this.http
            .post<SessionGameProposedType>(`${this.url}/sessions/${sessionId}/shortlist/${gameId}`, {})
            .pipe(map((response) => sessionGameProposedSchema.parse(response)))
    }

    /** Says who brings a shortlisted game: yourself (no body), a group person (organizer), or nobody (`null`). */
    setSessionGameBringer(sessionId: number, gameId: number, bringer: { groupPersonId?: number } | null) {
        const url = `${this.url}/sessions/${sessionId}/games/${gameId}/bringer`
        return (
            bringer === null
                ? this.http.delete<SessionGameBringersUpdatedType>(url)
                : this.http.put<SessionGameBringersUpdatedType>(url, bringer)
        ).pipe(map((response) => sessionGameBringersUpdatedSchema.parse(response)))
    }

    /** Says a game played on a finished night is nobody's in the group (`true`), or takes that back (#382). */
    setSessionGameNotOwned(sessionId: number, gameId: number, notOwned: boolean) {
        const url = `${this.url}/sessions/${sessionId}/games/${gameId}/not-owned`
        return (
            notOwned ? this.http.put<SessionNotOwnedGamesUpdatedType>(url, {}) : this.http.delete<SessionNotOwnedGamesUpdatedType>(url)
        ).pipe(map((response) => sessionNotOwnedGamesUpdatedSchema.parse(response)))
    }

    setSessionGameVote(sessionId: number, gameId: number, voted: boolean) {
        const url = `${this.url}/sessions/${sessionId}/votes/${gameId}`
        return (voted ? this.http.put<SessionGameVotesUpdatedType>(url, {}) : this.http.delete<SessionGameVotesUpdatedType>(url)).pipe(
            map((response) => sessionGameVotesUpdatedSchema.parse(response)),
        )
    }

    /** Marks one game as played on a night, with who played it (#459). Answers the night as it is stored. */
    markPlayedGame(sessionId: number, gameId: number, players: MarkPlayedGameRequest) {
        return this.http
            .put<MeetWithAttendeesAndGamesType>(`${this.url}/sessions/${sessionId}/played-games/${gameId}`, players)
            .pipe(map((response) => meetDetailsSchema.parse(response)))
    }

    /** Takes one game out of the played ones, with its players and results. Answers the night as it is stored. */
    unmarkPlayedGame(sessionId: number, gameId: number) {
        return this.http
            .delete<MeetWithAttendeesAndGamesType>(`${this.url}/sessions/${sessionId}/played-games/${gameId}`)
            .pipe(map((response) => meetDetailsSchema.parse(response)))
    }

    /** Adds one player to a played game, or takes them out. Answers the night as it is stored. */
    changeGamePlayer(sessionId: number, gameId: number, player: ChangeGamePlayerRequest) {
        return this.http
            .patch<MeetWithAttendeesAndGamesType>(`${this.url}/sessions/${sessionId}/played-games/${gameId}/players`, player)
            .pipe(map((response) => meetDetailsSchema.parse(response)))
    }

    updateGameResults(sessionId: number, gameId: number, body: UpdateGameResultsRequest) {
        return this.http
            .put<GameResultsUpdatedType>(`${this.url}/sessions/${sessionId}/games/${gameId}/results`, body)
            .pipe(map((response) => gameResultsUpdatedSchema.parse(response)))
    }

    updateSessionRsvp(sessionId: number, body: UpdateSessionRsvpRequest) {
        return this.http
            .patch<SessionRsvpUpdatedType>(`${this.url}/sessions/${sessionId}/rsvp`, body)
            .pipe(map((response) => sessionRsvpUpdatedSchema.parse(response)))
    }

    /** Records whether one invited person came (#459). Answers the night as it is stored. */
    changeSessionAttendance(sessionId: number, body: ChangeAttendanceRequest) {
        return this.http
            .patch<MeetWithAttendeesAndGamesType>(`${this.url}/sessions/${sessionId}/attendance/person`, body)
            .pipe(map((response) => meetDetailsSchema.parse(response)))
    }

    // --------------------------------------------------------------------------
    // #region admin
    // --------------------------------------------------------------------------
    getAdminTagCategories() {
        return this.http
            .get<Array<TagCategoryType>>(`${this.url}/admin/tag-categories`)
            .pipe(map((response) => adminTagCategoriesSchema.parse(response)))
    }

    createAdminTagCategory(name: string, translations?: NameTranslationsType) {
        return this.http
            .post<TagCategoryType>(`${this.url}/admin/tag-categories`, { name, translations })
            .pipe(map((response) => tagCategorySchema.parse(response)))
    }

    updateAdminTagCategory(id: number, name: string, translations?: NameTranslationsType) {
        return this.http
            .put<TagCategoryType>(`${this.url}/admin/tag-categories/${id}`, { name, translations })
            .pipe(map((response) => tagCategorySchema.parse(response)))
    }

    deleteAdminTagCategory(id: number) {
        return this.http
            .delete<{ success: true }>(`${this.url}/admin/tag-categories/${id}`)
            .pipe(map((response) => successSchema.parse(response)))
    }

    getAdminTags() {
        return this.http.get<Array<TagType>>(`${this.url}/admin/tags`).pipe(map((response) => adminTagsSchema.parse(response)))
    }

    createAdminTag(payload: { name: string; categoryId: number; translations?: NameTranslationsType }) {
        return this.http.post<TagType>(`${this.url}/admin/tags`, payload).pipe(map((response) => tagSchema.parse(response)))
    }

    updateAdminTag(id: number, payload: { name: string; categoryId: number; translations?: NameTranslationsType }) {
        return this.http.put<TagType>(`${this.url}/admin/tags/${id}`, payload).pipe(map((response) => tagSchema.parse(response)))
    }

    deleteAdminTag(id: number) {
        return this.http.delete<{ success: true }>(`${this.url}/admin/tags/${id}`).pipe(map((response) => successSchema.parse(response)))
    }

    // #region Admin Games

    getAdminGames(filters: AdminGamesFilters = {}, page = 1, limit = 10) {
        const params = new URLSearchParams()
        if (filters.search) params.append('search', filters.search)
        if (filters.players) params.append('players', String(filters.players))
        if (filters.length) params.append('length', filters.length)
        if (filters.tagIds?.length) params.append('tags', filters.tagIds.join(','))
        if (filters.issue) params.append('issue', filters.issue)
        params.append('page', page.toString())
        params.append('limit', limit.toString())

        return this.http
            .get<AdminGamesResultType>(`${this.url}/admin/games?${params.toString()}`)
            .pipe(map((response) => adminGamesSchema.parse(response)))
    }

    getAdminGame(gameId: number) {
        return this.http.get<AdminGameType>(`${this.url}/admin/games/${gameId}`).pipe(map((response) => adminGameSchema.parse(response)))
    }

    /** Saves the fields sent, together; an empty Spanish title removes it. */
    updateAdminGame(gameId: number, body: UpdateAdminGameType) {
        return this.http
            .patch<AdminGameType>(`${this.url}/admin/games/${gameId}`, body)
            .pipe(map((response) => adminGameSchema.parse(response)))
    }

    /** Replaces a game's artwork with an image file, such as a photo of the box. */
    uploadGameArtwork(gameId: number, image: Blob) {
        return this.http
            .put<AdminGameType>(`${this.url}/admin/games/${gameId}/artwork`, image, {
                headers: { 'Content-Type': image.type },
                // Up to 4 MB on a slow connection, then resized by the API: longer than an ordinary write.
                context: new HttpContext().set(REQUEST_TIMEOUT_MS, ARTWORK_UPLOAD_TIMEOUT_MS),
            })
            .pipe(map((response) => adminGameSchema.parse(response)))
    }

    getAdminOverview() {
        return this.http.get<AdminOverviewType>(`${this.url}/admin/overview`).pipe(map((response) => adminOverviewSchema.parse(response)))
    }

    mergeAdminTag(tagId: number, intoTagId: number) {
        return this.http
            .post<{ gamesMoved: number }>(`${this.url}/admin/tags/${tagId}/merge`, { intoTagId })
            .pipe(map((response) => mergeTagResultSchema.parse(response)))
    }

    // #endregion

    // --------------------------------------------------------------------------
    // #region collection
    // --------------------------------------------------------------------------
    getUserGames(userId: number) {
        return this.http
            .get<Array<GameCompleteType>>(`${this.url}/collection/users/${userId}/games`)
            .pipe(map((response) => userGamesSchema.parse(response)))
    }

    browseGamesNotOwnedByUser(userId: number, search: string, page: number, limit: number, filters: BrowseFilters) {
        const params = new URLSearchParams({ search, page: page.toString(), limit: limit.toString(), sort: filters.sort })
        if (filters.players !== null) params.set('players', filters.players.toString())
        if (filters.length !== null) params.set('length', filters.length)
        if (filters.tags.length > 0) params.set('tags', filters.tags.join(','))
        if (filters.hideOwned) params.set('hideOwned', 'true')
        return this.http
            .get<BrowseGamesResultType>(`${this.url}/collection/users/${userId}/browse/games?${params.toString()}`)
            .pipe(map((response) => browseGamesSchema.parse(response)))
    }

    getCatalogueTags() {
        return this.http
            .get<Array<CatalogueTagType>>(`${this.url}/collection/tags`)
            .pipe(map((response) => catalogueTagsSchema.parse(response)))
    }

    getGameView(userId: number, gameId: number) {
        return this.http
            .get<GameViewType>(`${this.url}/collection/users/${userId}/games/${gameId}`)
            .pipe(map((response) => gameViewSchema.parse(response)))
    }

    /** `editionId` says which edition the person owns; it must be an edition of the game (ADR-0025). */
    addGameToUserCollection(userId: number, gameId: number, editionId?: number | null) {
        return this.http
            .post<{ success: true }>(
                `${this.url}/collection/users/${userId}/games/${gameId}`,
                editionId === undefined || editionId === null ? {} : { editionId },
            )
            .pipe(map((response) => successSchema.parse(response)))
    }

    /** A game's editions, the primary one first, to choose which one a copy is. */
    getGameEditions(gameId: number) {
        return this.http
            .get<Array<GameEditionType>>(`${this.url}/collection/games/${gameId}/editions`)
            .pipe(map((response) => gameEditionsSchema.parse(response)))
    }

    /** Says which edition a copy on the shelf is, or clears it with null. */
    setOwnedEdition(userId: number, gameId: number, editionId: number | null) {
        return this.http
            .patch<{ success: true }>(`${this.url}/collection/users/${userId}/games/${gameId}/edition`, { editionId })
            .pipe(map((response) => successSchema.parse(response)))
    }

    removeGameFromUserCollection(userId: number, gameId: number) {
        return this.http
            .delete<{ success: true }>(`${this.url}/collection/users/${userId}/games/${gameId}`)
            .pipe(map((response) => successSchema.parse(response)))
    }

    patchGameOwnership(userId: number, gameId: number, ownedGameDto: UpdateGameOwnedType) {
        return this.http
            .patch<GameOwnedType>(`${this.url}/collection/users/${userId}/games/${gameId}/ownership`, ownedGameDto)
            .pipe(map((response) => gameOwnedSchema.parse(response)))
    }

    toggleWishlist(userId: number, gameId: number) {
        return this.http
            .put<{ isWishlisted: boolean }>(`${this.url}/collection/users/${userId}/games/${gameId}/wishlist`, {})
            .pipe(map((response) => wishlistResponseSchema.parse(response)))
    }

    getUserReviews(userId: number) {
        return this.http
            .get<Array<GameReviewWithGameData>>(`${this.url}/collection/users/${userId}/reviews`)
            .pipe(map((response) => userReviewsSchema.parse(response)))
    }

    saveGameReview(userId: number, gameId: number, review: number) {
        return this.http
            .post<{ success: true }>(`${this.url}/collection/users/${userId}/reviews/${gameId}`, { review })
            .pipe(map((response) => successSchema.parse(response)))
    }

    getUserWishlist(userId: number) {
        return this.http
            .get<Array<GameCompleteType>>(`${this.url}/collection/users/${userId}/wishlist`)
            .pipe(map((response) => userGamesSchema.parse(response)))
    }

    getUserCollectionActivity(userId: number) {
        return this.http
            .get<Array<CollectionActivityWithGameDataType>>(`${this.url}/collection/users/${userId}/recent-activity`)
            .pipe(map((response) => userCollectionActivitySchema.parse(response)))
    }

    // --------------------------------------------------------------------------
    // #region dashboard
    // --------------------------------------------------------------------------
    getUserStats(userId: number) {
        return this.http
            .get<UserStatsType>(`${this.url}/dashboard/users/${userId}/stats`)
            .pipe(map((response) => userStatsSchema.parse(response)))
    }

    /** Your groups with their people and game counts, the same size however many games anyone owns (#262). */
    getGroupOverviews(userId: number) {
        return this.http
            .get<Array<GroupOverviewType>>(`${this.url}/dashboard/users/${userId}/group-overviews`)
            .pipe(map((response) => groupOverviewsSchema.parse(response)))
    }

    /** One of your groups, as in `getGroupOverviews`: for a page about that group, without loading them all (#258). */
    getGroupOverview(userId: number, groupId: number) {
        return this.http
            .get<GroupOverviewType>(`${this.url}/dashboard/users/${userId}/group-overviews/${groupId}`)
            .pipe(map((response) => groupOverviewSchema.parse(response)))
    }

    /** A group's games once each, who owns them, and the members' ratings (#262). */
    getGroupShelf(userId: number, groupId: number) {
        return this.http
            .get<GroupShelfType>(`${this.url}/dashboard/users/${userId}/groups/${groupId}/shelf`)
            .pipe(map((response) => groupShelfSchema.parse(response)))
    }

    createGroup(userId: number, groupName: string) {
        return this.http
            .post<{ success: true; groupId: number }>(
                `${this.url}/dashboard/users/${userId}/groups/create/${encodeURIComponent(groupName)}`,
                {},
            )
            .pipe(map((response) => createdGroupSchema.parse(response)))
    }

    deleteGroup(userId: number, groupId: number) {
        return this.http
            .delete<{ success: true }>(`${this.url}/dashboard/users/${userId}/groups/${groupId}`, {})
            .pipe(map((response) => successSchema.parse(response)))
    }

    getGroupMeetings(userId: number, groupId: number) {
        return this.http
            .get<Array<HistoryRecordType>>(`${this.url}/dashboard/users/${userId}/groups/${groupId}/meetings`)
            .pipe(map((response) => userHistorySchema.parse(response)))
    }

    /** Everyone's games in the group and their approximate worth at retail price. */
    getGroupCollection(groupId: number) {
        return this.http
            .get<GroupCollectionType>(`${this.url}/groups/${groupId}/collection`)
            .pipe(map((response) => groupCollectionSchema.parse(response)))
    }

    /** Counts a page view for usage statistics (ADR-0021): route templates only, never addresses. */
    recordNavigation(page: string, from?: string) {
        // In the background, so a 429 (more than 120 a minute) passes silently.
        return this.http.post<void>(`${this.url}/navigation`, from ? { page, from } : { page }, { context: withoutSlowDownNotice() })
    }

    getPrivacySettings() {
        return this.http
            .get<PrivacySettingsStateType>(`${this.url}/settings/privacy`)
            .pipe(map((response) => privacySettingsSchema.parse(response)))
    }

    updatePrivacySettings(settings: PrivacySettingsType) {
        return this.http
            .put<PrivacySettingsStateType>(`${this.url}/settings/privacy`, settings)
            .pipe(map((response) => privacySettingsSchema.parse(response)))
    }

    /** Problems the app and the API ran into in the last 30 days (ADR-0028, admins only). */
    getAdminProblems() {
        return this.http.get<ProblemReportType>(`${this.url}/admin/problems`).pipe(map((response) => problemReportSchema.parse(response)))
    }

    getAdminUsage() {
        return this.http.get<UsageReportType>(`${this.url}/admin/usage`).pipe(map((response) => usageReportSchema.parse(response)))
    }

    /** A page of the group's history, newest first; pass the last id seen as `before` for older entries. */
    getGroupActivity(groupId: number, options: { before?: number; limit?: number } = {}) {
        const params: Record<string, number> = {}
        if (options.before !== undefined) params['before'] = options.before
        if (options.limit !== undefined) params['limit'] = options.limit
        return this.http
            .get<GroupActivityPageType>(`${this.url}/groups/${groupId}/activity`, { params })
            .pipe(map((response) => groupActivityPageSchema.parse(response)))
    }

    getGroupInsights(groupId: number) {
        return this.http
            .get<GroupInsightsType>(`${this.url}/groups/${groupId}/insights`)
            .pipe(map((response) => groupInsightsSchema.parse(response)))
    }

    getGroupAcquisitionBoard(groupId: number) {
        return this.http
            .get<Array<GroupAcquisitionEntryType>>(`${this.url}/groups/${groupId}/acquisition-board`)
            .pipe(map((response) => groupAcquisitionBoardSchema.parse(response)))
    }

    getGroupPeople(groupId: number, includeArchived = false) {
        return this.http
            .get<{ people: Array<GroupPersonWorkspaceType> }>(`${this.url}/groups/${groupId}/people`, {
                params: includeArchived ? { includeArchived: 'true' } : {},
            })
            .pipe(map((response) => groupPeopleSchema.parse(response)))
    }

    getGroupPersonCatalog(groupId: number, search = '') {
        return this.http
            .get<Array<GameCompleteType>>(`${this.url}/groups/${groupId}/people/catalog`, { params: { search } })
            .pipe(map((response) => z.array(gameCompleteSchema).parse(response)))
    }

    createGroupPerson(groupId: number, displayName: string) {
        return this.http
            .post<GroupPersonType>(`${this.url}/groups/${groupId}/people`, { displayName })
            .pipe(map((response) => groupPersonSchemaResponse.parse(response)))
    }

    updateGroupPerson(groupId: number, personId: number, body: { displayName?: string; status?: 'active' | 'archived' }) {
        return this.http
            .patch<GroupPersonType>(`${this.url}/groups/${groupId}/people/${personId}`, body)
            .pipe(map((response) => groupPersonSchemaResponse.parse(response)))
    }

    updateGroupPersonOwnership(groupId: number, personId: number, gameId: number, status: 'asserted' | 'rejected' | 'disputed') {
        return this.http
            .put<{ success: true }>(`${this.url}/groups/${groupId}/people/${personId}/ownership`, { gameId, status })
            .pipe(map((response) => successSchema.parse(response)))
    }

    updateGroupPersonPreference(groupId: number, personId: number, gameId: number, preference: 'favorite' | 'like' | 'neutral' | 'avoid') {
        return this.http
            .put<{ success: true }>(`${this.url}/groups/${groupId}/people/${personId}/preferences`, { gameId, preference })
            .pipe(map((response) => successSchema.parse(response)))
    }

    deleteGroupPersonPreference(groupId: number, personId: number, gameId: number) {
        return this.http
            .delete<{ success: true }>(`${this.url}/groups/${groupId}/people/${personId}/preferences/${gameId}`)
            .pipe(map((response) => successSchema.parse(response)))
    }

    addGroupAcquisitionInterest(groupId: number, gameId: number) {
        return this.http
            .post<{ success: true }>(`${this.url}/groups/${groupId}/acquisition-board`, { gameId })
            .pipe(map((response) => successSchema.parse(response)))
    }

    removeGroupAcquisitionInterest(groupId: number, gameId: number) {
        return this.http
            .delete<{ success: true }>(`${this.url}/groups/${groupId}/acquisition-board/${gameId}`)
            .pipe(map((response) => successSchema.parse(response)))
    }

    updateGroupAcquisitionDecision(groupId: number, gameId: number, status: 'open' | 'planned' | 'not_now') {
        return this.http
            .put<{ success: true }>(`${this.url}/groups/${groupId}/acquisition-board/${gameId}/decision`, { status })
            .pipe(map((response) => successSchema.parse(response)))
    }

    /** Copies the signed-in user's username and primary email from Clerk now, instead of waiting for the webhook (ADR-0017). */
    syncFromClerk() {
        return this.http
            .post<ClerkSyncResultType>(`${this.url}/auth/sync-from-clerk`, {})
            .pipe(map((response) => clerkSyncResultSchema.parse(response)))
    }

    /** Deletes the signed-in account (ADR-0018). Cannot be undone. */
    deleteAccount() {
        return this.http.delete<void>(`${this.url}/auth/account`)
    }

    leaveGroup(userId: number, groupId: number) {
        return this.http
            .delete<{ success: true }>(`${this.url}/dashboard/users/${userId}/groups/${groupId}/members`, {})
            .pipe(map((response) => successSchema.parse(response)))
    }

    removeMember(userId: number, groupId: number, memberId: number) {
        return this.http
            .delete<{ success: true }>(`${this.url}/dashboard/users/${userId}/groups/${groupId}/members/${memberId}`, {})
            .pipe(map((response) => successSchema.parse(response)))
    }

    // --------------------------------------------------------------------------
    // #region play
    // --------------------------------------------------------------------------
    /** A page of your history, newest first; pass the last night's id as `before` for older ones (#252). */
    getUserGamesHistory(userId: number, options: HistoryPageOptions = {}) {
        const params: Record<string, number> = {}
        for (const key of ['before', 'limit', 'groupId', 'gameId'] as const) {
            const value = options[key]
            if (value !== undefined) params[key] = value
        }
        return this.http
            .get<HistoryPageType>(`${this.url}/play/users/${userId}/history/page`, { params })
            .pipe(map((response) => historyPageSchema.parse(response)))
    }

    /** Totals over your whole history, or the nights of one group or with one game (#252). */
    /** Every game you played on a finished night, once each, newest first: what Reviews offers to rate. */
    getUserPlayedGames(userId: number) {
        return this.http
            .get<Array<GameCompleteType>>(`${this.url}/play/users/${userId}/history/played-games`)
            .pipe(map((response) => gameCompleteListSchema.parse(response)))
    }

    getUserHistorySummary(userId: number, filters: { groupId?: number; gameId?: number } = {}) {
        const params: Record<string, number> = {}
        if (filters.groupId !== undefined) params['groupId'] = filters.groupId
        if (filters.gameId !== undefined) params['gameId'] = filters.gameId
        return this.http
            .get<HistorySummaryType>(`${this.url}/play/users/${userId}/history/summary`, { params })
            .pipe(map((response) => historySummarySchema.parse(response)))
    }

    /** One group's nights around `date` (YYYY-MM-DD), for a day older than `getUserMeets` holds (#252). */
    getMeetsAround(userId: number, groupId: number, date: string) {
        return this.http
            .get<MeetsAroundType>(`${this.url}/play/users/${userId}/meets/around`, { params: { groupId, date } })
            .pipe(map((response) => meetsAroundSchema.parse(response)))
    }

    /** `context`: see `withoutReadRetry` for a quiet refresh. */
    getUserMeets(userId: number, context?: HttpContext) {
        return this.http
            .get<Array<AccountMeetType>>(`${this.url}/play/users/${userId}/meets`, { context })
            .pipe(map((response) => userMeetsSchema.parse(response)))
    }

    /** A `POST` that only reads: treated as a read by `resilienceInterceptor` (`asReadOnly`). */
    getRecommendations(body: {
        groupId: number
        attendeeIds: Array<number>
        availableMinutes?: number
        preferLonger?: boolean
        decisionLens?: 'balanced' | 'fresh' | 'favorite'
    }) {
        return this.http
            .post<RecommendationsType>(`${this.url}/play/recommendations`, body, { context: asReadOnly() })
            .pipe(map((response) => recommendationsSchema.parse(response)))
    }

    /** A `POST` that only reads; see `getRecommendations`. */
    getParticipantRecommendations(body: {
        groupId: number
        groupPersonIds: Array<number>
        availableMinutes?: number
        preferLonger?: boolean
        decisionLens?: 'balanced' | 'fresh' | 'favorite'
    }) {
        return this.http
            .post<RecommendationsType>(`${this.url}/play/recommendations/participants`, body, { context: asReadOnly() })
            .pipe(map((response) => recommendationsSchema.parse(response)))
    }

    createRecommendationFeedback(body: {
        groupId: number
        gameId: number
        attendeeIds: Array<number>
        feedback: 'interested' | 'not_for_us' | 'played'
    }) {
        return this.http
            .post<{ success: true }>(`${this.url}/play/recommendations/feedback`, body)
            .pipe(map((response) => successSchema.parse(response)))
    }

    createParticipantRecommendationFeedback(body: {
        groupId: number
        gameId: number
        participantIds: Array<number>
        feedback: 'interested' | 'not_for_us' | 'played'
    }) {
        return this.http
            .post<{ success: true }>(`${this.url}/play/recommendations/participants/feedback`, body)
            .pipe(map((response) => successSchema.parse(response)))
    }

    getRecommendationSignals(groupId: number) {
        return this.http
            .get<RecommendationSignalsType>(`${this.url}/play/recommendations/signals?groupId=${groupId}`)
            .pipe(map((response) => recommendationSignalsSchema.parse(response)))
    }

    // --------------------------------------------------------------------------
    // #region profile
    // --------------------------------------------------------------------------
    getUserById(id: number, context?: HttpContext) {
        return this.http.get<UserType>(`${this.url}/profile/users/${id}`, { context }).pipe(map((response) => userSchema.parse(response)))
    }

    getUserNotifications(userId: number, context?: HttpContext) {
        return this.http
            .get<Array<NotificationType>>(`${this.url}/profile/users/${userId}/notifications`, { context })
            .pipe(map((response) => userNotificationsSchema.parse(response)))
    }

    getUserInvitations(userId: number, context?: HttpContext) {
        return this.http
            .get<Array<InvitationWithExtraData>>(`${this.url}/profile/users/${userId}/invitations`, { context })
            .pipe(map((response) => userInvitationsSchema.parse(response)))
    }

    acceptInvitation(userId: number, invitationId: number) {
        return this.http
            .post<unknown>(`${this.url}/profile/users/${userId}/invitations/${invitationId}/accept`, {})
            .pipe(map((response) => acceptInvitationSchema.parse(response)))
    }

    // #region Game Proposals

    createGameProposal(userId: number, proposalData: CreateGameProposalType) {
        return this.http
            .post<GameProposalType>(`${this.url}/profile/users/${userId}/proposals`, proposalData)
            .pipe(map((response) => gameProposalSchema.parse(response)))
    }

    getUserProposals(userId: number) {
        return this.http
            .get<Array<GameProposalType>>(`${this.url}/profile/users/${userId}/proposals`)
            .pipe(map((response) => userProposalsSchema.parse(response)))
    }

    getUserProposalStats(userId: number) {
        return this.http
            .get<UserProposalStatsType>(`${this.url}/profile/users/${userId}/proposal-stats`)
            .pipe(map((response) => userProposalStatsSchema.parse(response)))
    }

    // #endregion

    // #region Admin - Game Proposals

    getAdminGameProposals(status?: 'pending' | 'approved' | 'rejected' | 'duplicate', page = 1, limit = 10) {
        const params = new URLSearchParams()
        if (status) params.append('status', status)
        params.append('page', page.toString())
        params.append('limit', limit.toString())

        return this.http
            .get<AdminGameProposalsType>(`${this.url}/admin/proposals?${params.toString()}`)
            .pipe(map((response) => adminGameProposalsSchema.parse(response)))
    }

    getAdminGameProposal(id: number) {
        return this.http
            .get<AdminGameProposalType>(`${this.url}/admin/proposals/${id}`)
            .pipe(map((response) => adminGameProposalSchema.parse(response)))
    }

    approveGameProposal(id: number, approvalData: ApproveGameProposalType) {
        return this.http
            .post<{ success: boolean; createdGameId?: number }>(`${this.url}/admin/proposals/${id}/approve`, approvalData)
            .pipe(map((response) => adminApprovalResponseSchema.parse(response)))
    }

    rejectGameProposal(id: number, rejectionData: { reviewNotes: string }) {
        return this.http
            .post<{ success: boolean }>(`${this.url}/admin/proposals/${id}/reject`, rejectionData)
            .pipe(map((response) => adminSuccessResponseSchema.parse(response)))
    }

    markGameProposalAsDuplicate(id: number, body: { duplicateOfGameId: number; reviewNotes?: string }) {
        return this.http
            .post<{ success: boolean }>(`${this.url}/admin/proposals/${id}/duplicate`, body)
            .pipe(map((response) => adminSuccessResponseSchema.parse(response)))
    }

    deleteGameProposal(id: number) {
        return this.http
            .delete<{ success: boolean }>(`${this.url}/admin/proposals/${id}`)
            .pipe(map((response) => adminSuccessResponseSchema.parse(response)))
    }

    // #endregion
}
