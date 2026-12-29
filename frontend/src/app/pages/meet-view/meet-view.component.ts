import { HttpErrorResponse } from '@angular/common/http'
import { afterNextRender, ChangeDetectorRef, Component, DestroyRef, effect, Injector, inject, signal, untracked } from '@angular/core'
import { ActivatedRoute, Router, RouterLink } from '@angular/router'
import { firstValueFrom, type Observable } from 'rxjs'
import { Api } from '../../api/api'
import type {
    ChangeAttendanceRequest,
    ChangeSessionInviteRequest,
    ChangeShortlistRequest,
    GameCompleteType,
    GameResultEntryType,
    GameType,
    GroupPersonWorkspaceType,
    GroupStanding,
    GroupWithShelfType,
    MeetType,
    MeetWithAttendeesAndGamesType,
    PublicUserType,
    RecommendationsType,
    SessionRecording,
    UserType,
} from '../../api/api.types'
import { ImageProfileComponent } from '../../components/image-profile/image-profile.component'
import { RecommendationCardComponent } from '../../components/recommendation-card/recommendation-card.component'
import { type SessionStat, SessionSummaryComponent } from '../../components/session-summary/session-summary.component'
import { SkeletonPlayedGamesComponent } from '../../components/skeletons/skeleton-played-games/skeleton-played-games.component'
import { SkeletonSessionActionsComponent } from '../../components/skeletons/skeleton-session-actions/skeleton-session-actions.component'
import { SkeletonSessionBodyComponent } from '../../components/skeletons/skeleton-session-body/skeleton-session-body.component'
import { SkeletonSessionPageComponent } from '../../components/skeletons/skeleton-session-page/skeleton-session-page.component'
import { ToastService } from '../../components/toast/toast.service'
import { ASYNC } from '../../components/ui/async/async.component'
import { ButtonComponent } from '../../components/ui/button/button.component'
import { ContainerWrapperComponent } from '../../components/ui/container-wrapper/container-wrapper.component'
import { DialogDirective } from '../../components/ui/dialog/dialog.directive'
import { GameFactsComponent } from '../../components/ui/game-facts/game-facts.component'
import { IconComponent } from '../../components/ui/icon/icon.component'
import { ImageBackgroundComponent } from '../../components/ui/image-background/image-background.component'
import { InPageLinkDirective } from '../../components/ui/in-page-link/in-page-link.directive'
import { StarRatingComponent } from '../../components/ui/star-rating/star-rating.component'
import { loadingState, type ResourceState, readyState } from '../../core/async/resource-state'
import { formatList, intlLocale } from '../../core/i18n/format'
import { PlayersPipe } from '../../core/pipes/count.pipe'
import { CustomDatePipe } from '../../core/pipes/customDate.pipe'
import { CoverAltPipe } from '../../core/pipes/game-title.pipe'
import { DataService } from '../../core/services/data.service'
import { ShelfEditionService } from '../../core/services/shelf-edition.service'
import type { Nullable } from '../../core/types/commons.type'
import { isSaveOutcomeUnknown } from '../../core/utils/apiUnavailable'
import { gameTitle } from '../../core/utils/gameTitle'
import { canTakePart } from '../../core/utils/groupPeople'
import { formatWinners, nameWithStanding } from '../../core/utils/historyParticipants'
import { isNotFound } from '../../core/utils/notFound'
import { rsvpToast } from '../../core/utils/rsvp'
import { downloadSessionIcs, googleCalendarUrl } from '../../core/utils/sessionCalendar'
import { relativeDay, type SessionDateParts, sessionDate, sessionDateParts, upcomingState } from '../../core/utils/sessionTiming'
/** Someone in this session: a member account, or a group person in sessions recorded with group people. */
export type SessionPerson = {
    /** `a<accountId>` or `p<groupPersonId>`, the same key the results use. */
    key: string
    accountId: number | null
    personId: number | null
    /** With "(left)" for someone who left the group. */
    displayName: string
    avatar: PublicUserType['avatar']
    /** Past sessions keep people who left or deleted their account (ADR-0018). */
    standing: GroupStanding
}

/**
 * Why the last change to who is invited was not saved, or may not have been. The message sits under the invite
 * chips and the chip that was pressed points to it. `checked` says whether the night could be read again afterwards,
 * and `changed` that it was refused because someone else had changed the night, which now shows as stored.
 */
export type InviteSaveError = { key: string; name: string; adding: boolean; maybeSaved: boolean; checked: boolean; changed?: boolean }

type ResultDraft = Record<string, { isWinner: boolean; score: number | null }>

const resultKey = (entry: Pick<GameResultEntryType, 'accountId' | 'groupPersonId'>): string =>
    entry.accountId !== null ? `a${entry.accountId}` : `p${entry.groupPersonId}`

/** One read of the night's plays, numbered in the order they were asked for; null when it failed. */
type RecordingRead = { read: number; recording: SessionRecording | null }

@Component({
    imports: [
        InPageLinkDirective,
        CoverAltPipe,
        PlayersPipe,
        GameFactsComponent,
        ButtonComponent,
        SessionSummaryComponent,
        RouterLink,
        CustomDatePipe,
        IconComponent,
        ImageProfileComponent,
        ImageBackgroundComponent,
        ContainerWrapperComponent,
        DialogDirective,
        RecommendationCardComponent,
        StarRatingComponent,
        ASYNC,
        SkeletonSessionPageComponent,
        SkeletonSessionBodyComponent,
        SkeletonSessionActionsComponent,
        SkeletonPlayedGamesComponent,
    ],
    templateUrl: 'meet-view.component.html',
})
export class MeetViewComponent {
    /** Arrived straight from saving a recording: the confirmation and follow-ups show this once. */
    public justSaved = false
    private readonly router = inject(Router)
    /** Until the night itself arrives: its header shows then, and the rest while it loads (#258). */
    public readonly isLoading = signal(true)
    /** The night itself could not be loaded: the page says so instead of anything else. */
    public readonly loadError = signal(false)
    /** The night is not there for you (404): deleted, or of a group you are not in. Retry would not help. */
    public readonly notFound = signal(false)
    /**
     * The night's group, its people and catalogue (#260): everything under the header waits on them, with a skeleton
     * in its shape, and says so under the header when they could not be loaded.
     */
    public readonly detailsState = signal<ResourceState<true>>(loadingState())
    /** The night's plays: the played games wait on them, with their own placeholder. A failure says so next to them. */
    public readonly recordingState = signal<ResourceState<true>>(loadingState())

    /** The night, its group and its people have arrived; the plays may still be on their way. */
    public get loaded(): boolean {
        return this.detailsState().status === 'ready'
    }
    private requestedMeetId: number | null = null
    /** Bumped on every load, so a Retry's answers replace the earlier ones and never the other way round. */
    private loadVersion = 0

    // DataService data (filled on init -> effect)
    public userData: ReturnType<typeof this.dataService.currentUser> = null
    public groupData: Nullable<GroupWithShelfType> = null
    public groupPeople: Array<GroupPersonWorkspaceType> = []
    public groupPersonCatalog: Array<GameCompleteType> = []
    public meetData: Nullable<MeetWithAttendeesAndGamesType> = null
    public meetDataCopyOriginal: Nullable<MeetWithAttendeesAndGamesType> = null // to compare changes

    // Component state
    public recording: SessionRecording | null = null
    public ownershipTarget: Record<number, string> = {}
    public ownershipSaving: Record<number, boolean> = {}
    public ownershipSaved: Record<number, boolean> = {}
    public recordingError = false
    /** Reads of the plays asked for so far, and the newest one shown: an older answer never replaces a newer one. */
    #recordingReads = 0
    #recordingShown = 0
    #recordingRefresh: Promise<void> = Promise.resolve()
    public resultPlay: number | null = null
    public roundOutcome: SessionRecording['games'][number]['outcome']
    readonly outcomeLabels = {
        team_win: $localize`:Shared result for a cooperative game:We won together`,
        team_loss: $localize`:Shared result for a cooperative game:We lost together`,
        unscored: $localize`:The group intentionally skipped scoring:No score kept`,
    }
    readonly outcomes = ['team_win', 'team_loss', 'unscored'] as const
    public roundResultDraft: Record<number, { isWinner: boolean; score: number | null }> = {}
    public savingRound = false
    public gameReviews: Record<GameType['id'], Record<UserType['id'], number>> = {}
    public avgReviewsIndex: Record<GameType['id'], number> = {}
    public lastMeeting: Nullable<MeetType> = null
    public isUpdatingStatus = false
    public isUpdatingRsvp = false
    public isUpdatingAttendance = false
    public isUpdatingShortlist = false
    public isPersistingChanges = false
    /** The invite chip whose change is being saved; it says it is busy until the answer comes. */
    public readonly invitePendingKey = signal<string | null>(null)
    public readonly inviteSaveError = signal<InviteSaveError | null>(null)
    private readonly destroyRef = inject(DestroyRef)
    private readonly injector = inject(Injector)
    public readonly actionError = signal<string | null>(null)
    public readonly pendingStatus = signal<'active' | 'completed' | 'cancelled' | null>(null)
    public plannedGameIdsDraft: Array<number> = []
    public postSessionRatings: Record<number, number> = {}
    public savingPostSessionRatings: Record<number, boolean> = {}
    public isEditingInvites = false
    public editingResultsGameId: number | null = null
    public resultsDraft: ResultDraft = {}
    public isSavingResults = false
    /** Suggestions for a scheduled night, from the games of the people coming. */
    public readonly suggestions = signal<RecommendationsType | null>(null)
    public readonly suggestionsLoading = signal(false)
    public readonly suggestionsError = signal(false)
    private suggestionsRequest = 0
    // Components are OnPush by default: state set after an await needs a nudge to render.
    private readonly changeDetector = inject(ChangeDetectorRef)

    constructor(
        private readonly api: Api,
        private readonly route: ActivatedRoute,
        private readonly dataService: DataService,
        private readonly shelfEditions: ShelfEditionService,
        private readonly toastService: ToastService,
    ) {
        this.dataService.use(['reviews'])
        // Show the confirmation once: a reload or a shared link must not say it was just saved.
        this.justSaved = this.route.snapshot.queryParamMap?.get('saved') === '1'
        if (this.justSaved)
            void this.router.navigate([], {
                relativeTo: this.route,
                queryParams: { saved: null },
                queryParamsHandling: 'merge',
                replaceUrl: true,
            })
        effect(() => {
            this.userData = this.dataService.currentUser()

            // Only the address and who you are: the night never waits for the list of your groups (#258).
            const sessionId = Number.parseInt(this.route.snapshot.paramMap.get('sessionId') || '', 10)
            if (!this.userData || Number.isNaN(sessionId) || this.requestedMeetId === sessionId) {
                return
            }

            this.requestedMeetId = sessionId
            untracked(() => void this.loadMeetDetails(sessionId))
        })
    }

    /** Loads the whole night again, its group asked for afresh: it may be one you have just joined. */
    public retryLoad(): void {
        const sessionId = Number.parseInt(this.route.snapshot.paramMap.get('sessionId') || '', 10)
        if (Number.isNaN(sessionId)) return

        this.requestedMeetId = sessionId
        void this.loadMeetDetails(sessionId, true)
    }

    /**
     * Three waves at most (#258): the night and its plays, which need only the address; then its group, people,
     * catalogue and suggestions, which need its group; then, rarely, a shortlisted or played game no one in the
     * group has.
     * The header shows as soon as the night arrives, the rest once its group has, and the played games once the
     * plays have (#260). A Retry keeps the header on screen while the night is asked for again.
     */
    private async loadMeetDetails(meetId: number, freshGroup = false): Promise<void> {
        const version = ++this.loadVersion
        const current = () => version === this.loadVersion && !this.destroyRef.destroyed
        let nightArrived = false
        if (!this.meetData) this.isLoading.set(true)
        this.loadError.set(false)
        this.notFound.set(false)
        this.detailsState.set(loadingState())
        this.recordingState.set(loadingState())
        try {
            // Asked for with the night; it never fails the page (its own message offers Retry).
            const recording = this.#fetchRecording(meetId, current)
            const meetData = await firstValueFrom(this.api.getSessionDetailsById(meetId))
            if (!current()) return
            if (!meetData) throw new Error('No session')
            nightArrived = true
            this.meetData = meetData
            this.plannedGameIdsDraft = [...meetData.plannedGames]
            this.meetDataCopyOriginal = JSON.parse(JSON.stringify(meetData))
            this.isLoading.set(false)
            this.changeDetector.markForCheck()
            void this.loadSuggestions()

            const [groupData, groupPeople, groupPersonCatalog] = await Promise.all([
                this.#groupOf(meetData.groupId, freshGroup),
                // Archived and former people too: the session may have them, and keeps them (ADR-0018).
                typeof this.api.getGroupPeople === 'function'
                    ? firstValueFrom(this.api.getGroupPeople(meetData.groupId, true)).then((answer) => answer.people)
                    : [],
                this.isGroupPersonSession && typeof this.api.getGroupPersonCatalog === 'function'
                    ? firstValueFrom(this.api.getGroupPersonCatalog(meetData.groupId))
                    : [],
            ])
            if (!current()) return
            this.groupData = groupData
            this.groupPeople = groupPeople
            this.groupPersonCatalog = groupPersonCatalog

            // After getting group data, index all reviews by gameId
            this.#indexReviews(groupData)
            // A shortlisted game no one in the group has any more (its owner took it off their shelf) stays on the
            // shortlist, as nobody's, and one unmarked as played can be marked again. Rare: read before the shortlist shows, so it does not grow under the reader.
            // If it cannot be read, the shortlist shows without it, as it did before.
            await this.#addGamesOutsideGroup([...meetData.plannedGames, ...(meetData.skippedGames ?? [])], current).catch(() => undefined)
            if (!current()) return
            this.detailsState.set(readyState(true))
            this.changeDetector.markForCheck()

            const played = await recording
            if (!current()) return
            await this.#applyRecording(played, current)
            if (!current()) return
            // Shown even when the plays failed: the games marked as played, with the failure and its Retry.
            this.recordingState.set(readyState(true))
        } catch (error: unknown) {
            if (!current()) return
            // The night is on screen: only what waits on its group says it failed. Otherwise the whole page does.
            if (nightArrived) this.detailsState.set({ status: 'error', value: undefined, error })
            else if (isNotFound(error)) this.notFound.set(true)
            else this.loadError.set(true)
        } finally {
            if (current()) {
                this.isLoading.set(false)
                this.changeDetector.markForCheck()
            }
        }
    }

    /**
     * The night's group, with its members' games and reviews: the one already listed when your groups have
     * loaded, or else that group alone, rather than waiting for all of them (#258), with its shelf (#262).
     */
    #groupOf(groupId: number, fresh: boolean): Promise<GroupWithShelfType> {
        return this.dataService.groupWithShelf(groupId, fresh)
    }

    /** The plays of a night; null when they could not be read, which the page says next to them. */
    async #fetchRecording(meetId: number, current: () => boolean): Promise<RecordingRead> {
        const read = ++this.#recordingReads
        if (typeof this.api.getSessionRecording !== 'function') return { read, recording: null }
        this.recordingError = false
        try {
            return { read, recording: await firstValueFrom(this.api.getSessionRecording(meetId)) }
        } catch {
            if (current() && read === this.#recordingReads) this.recordingError = true
            return { read, recording: null }
        }
    }

    /**
     * Reads the plays again after a change to the night. Any change moves the night's revision on, so results saved
     * with the plays read before it are refused; and who won is part of them. If they cannot be read, the old ones go
     * too: the page says so and offers Retry.
     */
    #refreshRecording(): Promise<void> {
        const meet = this.meetData
        if (!meet || typeof this.api.getSessionRecording !== 'function') return Promise.resolve()
        const version = this.loadVersion
        const current = () => version === this.loadVersion && !this.destroyRef.destroyed
        this.#recordingRefresh = (async () => {
            const answer = await this.#fetchRecording(meet.id, current)
            if (!answer.recording && this.resultPlay === null && current() && answer.read === this.#recordingReads) this.recording = null
            await this.#applyRecording(answer, current)
            if (current()) this.changeDetector.markForCheck()
        })()
        return this.#recordingRefresh
    }

    #samePlay(recording: SessionRecording | null, position: number): boolean {
        return JSON.stringify(recording?.games[position]) === JSON.stringify(this.recording?.games[position])
    }

    /** After a save: only when the plays are on screen, one by one, or about to be (the night is being finished). */
    #refreshShownPlays(): void {
        if (this.isUpdatingStatus || this.meetData?.status === 'completed' || this.requiresRecordingEditor) void this.#refreshRecording()
    }

    /**
     * Shows the plays, with the details of any game played that no one in the group has. `current` says whether
     * the load that asked for them still counts: a newer load or leaving the page makes them count for nothing.
     */
    async #applyRecording({ read, recording }: RecordingRead, current: () => boolean): Promise<void> {
        if (!recording || !current() || read < this.#recordingShown) return
        // Someone else changed the play whose results are being filled in: keep the plays as read, so saving is
        // refused and says so, instead of writing over theirs. Closing the form reads them again.
        if (this.resultPlay !== null && !this.#samePlay(recording, this.resultPlay)) return
        this.#recordingShown = read
        this.recording = recording
        try {
            await this.#addGamesOutsideGroup(
                recording.games.map((play) => play.gameId),
                current,
            )
        } catch {
            if (current()) this.recordingError = true
        }
    }

    /**
     * Reads the details of the games the night names that no one in the group has, so they still show: played on
     * the night, or shortlisted and then taken off their owner's shelf. The ones read still show when another
     * cannot be read; then it rejects.
     */
    async #addGamesOutsideGroup(gameIds: Array<number>, current: () => boolean): Promise<void> {
        const missingFrom = (ids: Array<number>) => {
            const known = new Set(this.totalGames.map((game) => game.id))
            return [...new Set(ids)].filter((id) => !known.has(id))
        }
        const missing = missingFrom(gameIds)
        const accountId = this.userData?.id
        if (!accountId || missing.length === 0) return
        const reads = await Promise.allSettled(missing.map((id) => firstValueFrom(this.api.getGameView(accountId, id))))
        if (!current()) return
        const games = reads.flatMap((read) => (read.status === 'fulfilled' ? [read.value.gameData] : []))
        // Another read (the Retry next to the plays) may have added some meanwhile.
        const stillMissing = new Set(missingFrom(games.map((game) => game.id)))
        this.groupPersonCatalog = [...this.groupPersonCatalog, ...games.filter((game) => stillMissing.has(game.id))]
        if (games.length < missing.length) throw new Error('Some games of the night could not be read')
    }

    /** Retry next to the plays: reads them again, unless the night is loaded again meanwhile. */
    public async loadRecordingDetails(): Promise<void> {
        if (!this.meetData) return
        const version = this.loadVersion
        const current = () => version === this.loadVersion && !this.destroyRef.destroyed
        await this.#applyRecording(await this.#fetchRecording(this.meetData.id, current), current)
        if (current()) this.changeDetector.markForCheck()
    }

    get hasRepeatedPlays(): boolean {
        return Boolean(this.recording && new Set(this.recording.games.map((play) => play.gameId)).size !== this.recording.games.length)
    }
    get hasMixedPlayers(): boolean {
        return Boolean(this.meetData?.attendees.length && this.meetData.participants?.length)
    }
    get requiresRecordingEditor(): boolean {
        return this.hasRepeatedPlays || this.hasMixedPlayers || !!this.recording?.games.some((play) => play.outcome)
    }
    playsOf(gameId: number) {
        return (this.recording?.games ?? []).map((play, position) => ({ ...play, position })).filter((play) => play.gameId === gameId)
    }
    roundPlayers(position: number): Array<SessionPerson> {
        const play = this.recording?.games[position]
        return this.recordedPeople(play?.participantIds ?? [], play?.participantPersonIds ?? [])
    }
    roundScore(position: number, person: SessionPerson): number | null {
        return this.roundEntry(position, person)?.score ?? null
    }
    roundEntry(position: number, person: SessionPerson) {
        return this.recording?.games[position]?.results?.find((result) =>
            person.personId !== null ? result.groupPersonId === person.personId : result.accountId === person.accountId,
        )
    }
    beginRoundResults(position: number): void {
        this.roundOutcome = this.recording?.games[position]?.outcome
        this.resultPlay = position
        this.roundResultDraft = Object.fromEntries(
            this.roundPlayers(position).map((person, index) => [
                index,
                { isWinner: this.roundEntry(position, person)?.isWinner ?? false, score: this.roundScore(position, person) },
            ]),
        )
    }
    /** Closes the form without saving, and shows the plays as they are now: a change made meanwhile was held back. */
    cancelRoundResults(): void {
        this.resultPlay = null
        this.#refreshShownPlays()
    }
    async saveRoundResults(): Promise<void> {
        if (this.resultPlay === null || !this.recording || !this.meetData || this.savingRound) return
        const results = this.roundOutcome
            ? []
            : this.roundPlayers(this.resultPlay)
                  .map((person, index) => ({
                      ...(person.personId === null ? { accountId: person.accountId as number } : { groupPersonId: person.personId }),
                      isWinner: this.roundResultDraft[index]?.isWinner ?? false,
                      score: this.roundResultDraft[index]?.score ?? null,
                  }))
                  .filter((result) => result.isWinner || result.score !== null)
        if (results.some((result) => result.score !== null && (!Number.isInteger(result.score) || Math.abs(result.score) > 1000000))) {
            this.toastService.error(
                $localize`:Toast when a score on a game night is not a whole number or is too big:Scores must be whole numbers between −1000000 and 1000000.`,
            )
            return
        }
        this.savingRound = true
        try {
            // A change saved just before moves the revision on: use the one it left.
            await this.#recordingRefresh
            if (!this.recording) throw new Error('The plays could not be read')
            const readsBefore = this.#recordingReads
            this.recording = await firstValueFrom(
                this.api.savePlayResults(this.meetData.id, this.resultPlay, {
                    revision: this.recording.revision,
                    results,
                    outcome: this.roundOutcome,
                }),
            )
            const changedMeanwhile = this.#recordingReads !== readsBefore
            this.#recordingShown = ++this.#recordingReads
            this.resultPlay = null
            // Another change saved meanwhile may have moved the revision on.
            if (changedMeanwhile) this.#refreshShownPlays()
            this.dataService.refreshUserHistory()
            this.toastService.success(
                $localize`:Toast after saving who won one play of a game on a game night:Results saved for this play.`,
            )
        } catch {
            this.actionError.set(
                $localize`:Error on a game night's page when the results of one play could not be saved:The results could not be saved. The session may have changed; reload it before trying again.`,
            )
            // If only the revision had moved on, trying again works; if this play changed, it is refused again.
            this.#refreshShownPlays()
        } finally {
            this.savingRound = false
            this.changeDetector.markForCheck()
        }
    }
    get ownershipPeople() {
        return this.groupPeople.filter((person) => person.person.accountId === null && person.person.status === 'active')
    }
    ownershipTargetName(gameId: number): string {
        const target = this.ownershipTarget[gameId]
        return target === 'me'
            ? $localize`:Your own collection, as a choice of owner for a game played on a game night:My Games`
            : (this.ownershipPeople.find((person) => String(person.person.id) === target)?.person.displayName ??
                  $localize`:First choice of the owner list for a game played on a game night:Choose an owner`)
    }
    async recordOwnership(gameId: number): Promise<void> {
        const target = this.ownershipTarget[gameId]
        if (!target || !this.meetData || !this.userData || this.ownershipSaving[gameId]) return
        this.ownershipSaving[gameId] = true
        try {
            if (target === 'me') {
                // A game with several editions asks which one is on the shelf (ADR-0025).
                const game = this.playedGameDetails.find((candidate) => candidate.id === gameId) ?? {}
                if (!(await this.shelfEditions.addToShelf(this.userData.id, { id: gameId }, gameTitle(game)))) return
            } else {
                await firstValueFrom(this.api.updateGroupPersonOwnership(this.meetData.groupId, Number(target), gameId, 'asserted'))
            }
            this.ownershipSaved[gameId] = true
            this.dataService.refreshUserGames()
            this.dataService.refreshUserGroups()
            this.toastService.success(
                $localize`:Toast after recording who owns a game played on a game night; the placeholder is a name or My Games:Ownership recorded for ${this.ownershipTargetName(gameId)}:owner:.`,
            )
        } catch {
            this.toastService.error(
                $localize`:Toast when the owner of a game played on a game night could not be recorded:Could not record ownership. Your session is already saved; try again.`,
            )
        } finally {
            this.ownershipSaving[gameId] = false
            this.changeDetector.markForCheck()
        }
    }

    // #region who owns a played game nobody in the group has (#382)

    /**
     * Games you have just put on your shelf from the question, until the group's shelves are read again. It belongs to
     * this night: the page is created again for another night (PR 307), so it never carries over.
     */
    readonly #claimedGameIds = new Set<number>()
    /** The answer being saved, if any: its button shows it, and every question's buttons wait. */
    public readonly ownerAnswer = signal<{ gameId: number; answer: 'mine' | 'not-ours' } | null>(null)

    /** Someone in the group has the game: a member's shelf, or ownership recorded for a group person who has not left. */
    groupOwnsGame(gameId: number): boolean {
        if (this.groupData?.members.some((member) => member.games.some((game) => game.id === gameId))) return true
        return this.groupPeople.some(
            (entry) =>
                (entry.person.standing ?? 'member') === 'member' &&
                entry.ownership.some((ownership) => ownership.gameId === gameId && ownership.status === 'asserted'),
        )
    }

    /**
     * Whether a finished night asks you who owns a played game: you were there (the people who can correct what was
     * played: players, ADR-0019), nobody in the group has it, and nobody has said it is nobody's in the group. Only you can
     * say it is yours, so everyone who was there is asked; one answer settles it for all of them.
     */
    asksWhoOwns(gameId: number): boolean {
        if (this.meetData?.status !== 'completed' || !this.groupData || !this.userData || !this.hasPlayerRole) return false
        if (this.meetData.notOwnedGameIds?.includes(gameId) || this.#claimedGameIds.has(gameId)) return false
        return !this.groupOwnsGame(gameId)
    }

    /** "It's mine": the game goes on your shelf (asking which edition when it has several), and the question goes. */
    async claimPlayedGame(game: GameCompleteType): Promise<void> {
        if (!this.userData || this.ownerAnswer() !== null) return
        this.ownerAnswer.set({ gameId: game.id, answer: 'mine' })
        try {
            if (!(await this.shelfEditions.addToShelf(this.userData.id, { id: game.id }, gameTitle(game)))) return
            this.#claimedGameIds.add(game.id)
            this.dataService.refreshUserGames()
            this.dataService.refreshUserGroups()
            this.#focusPlayedGame(game.id)
            this.toastService.success(
                $localize`:Toast after adding a game played on a game night to your shelf from the question about who owns it; the placeholder is the game title:${gameTitle(game)}:title: is on your shelf now.`,
            )
        } catch {
            this.toastService.error(
                $localize`:Toast when a game played on a game night could not be added to your shelf:Could not add it to your shelf. Try again.`,
            )
        } finally {
            this.ownerAnswer.set(null)
            this.changeDetector.markForCheck()
        }
    }

    /**
     * "Not ours" (a café's game, a borrowed one): the night stops asking about the game, for everyone, with Undo.
     * `meetId` is the night asked about: Undo can come after the page has moved to another night. Undo (`notOwned` false)
     * has no button on the page, so it never waits for, nor holds up, an answer being saved.
     */
    async answerNotOwned(game: GameCompleteType, notOwned: boolean, meetId = this.meetData?.id): Promise<void> {
        if (meetId === undefined || (notOwned && this.ownerAnswer() !== null)) return
        if (notOwned) this.ownerAnswer.set({ gameId: game.id, answer: 'not-ours' })
        try {
            const result = await firstValueFrom(this.api.setSessionGameNotOwned(meetId, game.id, notOwned))
            if (this.meetData?.id === meetId) this.meetData.notOwnedGameIds = result.notOwnedGameIds
            if (notOwned) {
                this.#focusPlayedGame(game.id)
                this.toastService.success(
                    $localize`:Toast after saying nobody in the group owns a game played on a game night; the placeholder is the game title:This game night won’t ask who owns ${gameTitle(game)}:title: again.`,
                    {
                        label: $localize`:Button on a toast that reverts what you just did:Undo`,
                        run: () => void this.answerNotOwned(game, false, meetId),
                    },
                )
            }
        } catch {
            this.toastService.error(
                $localize`:Toast when the answer about who owns a game played on a game night could not be saved:Could not save your answer. Try again.`,
            )
        } finally {
            if (notOwned) this.ownerAnswer.set(null)
            this.changeDetector.markForCheck()
        }
    }

    /** Names the question's buttons for screen readers: which game they answer for. */
    whoOwnsLabel(title: string): string {
        return $localize`:Accessible name of the question under a played game that nobody in the group owns; the placeholder is the game title:Who owns ${title}:title:?`
    }

    /** The question's buttons go once it is answered: focus moves to the game it was about, unless it has moved on. */
    #focusPlayedGame(gameId: number): void {
        if (this.destroyRef.destroyed) return
        afterNextRender(
            () => {
                const active = document.activeElement
                if (active !== null && active !== document.body && active.isConnected) return
                document.getElementById(`played-game-link-${gameId}`)?.focus()
            },
            { injector: this.injector },
        )
    }

    // #endregion

    get myPlayedGames() {
        return this.playedGameDetails.filter((game) => this.playersOf(game.id).some((person) => person.accountId === this.userData?.id))
    }
    /** Played games with no winner or score yet, for the link in the "Saved" message. */
    get gamesWithoutResults(): number {
        return this.playedGameDetails.filter((game) => {
            const plays = this.playsOf(game.id)
            if (plays.length && (this.meetData?.status === 'completed' || this.requiresRecordingEditor)) {
                return plays.some((play) => !play.outcome && !play.results?.some((result) => result.isWinner || result.score != null))
            }
            return this.winnersOf(game.id).length === 0 && this.scoresOf(game.id).length === 0
        }).length
    }

    get myUnratedGames() {
        return this.myPlayedGames.filter((game) => this.getMyRating(game.id) === null)
    }

    #indexReviews(groupData: GroupWithShelfType): void {
        // Built afresh on every load: a Retry must not keep the reviews of someone who has left since.
        this.gameReviews = {}
        this.avgReviewsIndex = {}
        // Step 1: Index all reviews by gameId and userId
        for (const member of groupData.members) {
            for (const review of member.reviews) {
                const gameReviews = this.gameReviews[review.gameId] ?? {}
                gameReviews[member.id] = review.review
                this.gameReviews[review.gameId] = gameReviews
            }
        }

        // Step 2: Calculate average review for each game
        for (const [gameId, value] of Object.entries(this.gameReviews)) {
            const reviews = Object.values(value)
            const sum = reviews.reduce((acc, review) => acc + review, 0)
            this.avgReviewsIndex[Number(gameId)] = Number((sum / reviews.length).toFixed(2))
        }
    }

    // #region Getters

    /** Whoever planned the night, or the group owner: shapes the night (invites, shortlist) and can cancel it (ADR-0019). */
    get isOrganizer(): boolean {
        const userId = this.userData?.id
        return Boolean(
            this.meetData && userId !== undefined && (this.meetData.createdBy === userId || this.groupData?.createdBy === userId),
        )
    }

    /** The organizer, or anyone invited who has not declined: runs the night (start, play, attendance, finish). */
    get hasPlayerRole(): boolean {
        const rsvp = this.currentRsvpStatus
        return this.isOrganizer || (rsvp !== null && rsvp !== 'declined')
    }

    /** Can record play and start or finish the night right now. */
    get canRunNight(): boolean {
        return this.hasPlayerRole && this.canEditSession
    }

    /** Can change who is invited and the shortlist right now. */
    get canShapeNight(): boolean {
        return this.isOrganizer && this.canEditSession
    }

    /** Who can correct what was played: the same people who can run the night, once it has started (ADR-0022). */
    get canCorrectRecording(): boolean {
        return this.hasPlayerRole && (this.meetData?.status === 'active' || this.meetData?.status === 'completed')
    }

    get canEditSession(): boolean {
        return this.meetData?.status === 'scheduled' || this.meetData?.status === 'active'
    }

    /**
     * A night whose evening is over and nobody finished, planned or started: Upcoming lists it under
     * "Waiting for results", so the page asks for results instead of answers. Starting it keeps its date.
     */
    get isAwaitingResults(): boolean {
        return Boolean(this.meetData && upcomingState(this.meetData) === 'wrap-up')
    }

    get attendeeCount(): number {
        return (this.meetData?.participants?.length ?? 0) + (this.meetData?.attendees.length ?? 0)
    }

    /** Group people are invited; accounts may be too, on a night corrected to add someone without an account (#460). */
    get isGroupPersonSession(): boolean {
        return (this.meetData?.participants?.length ?? 0) > 0
    }

    get playedGamesCount(): number {
        return this.meetData?.playedGames.length ?? 0
    }

    get skippedGamesCount(): number {
        return this.meetData?.skippedGames.length ?? 0
    }

    get remainingPlannedGamesCount(): number {
        if (!this.meetData) return 0
        return this.meetData.plannedGames.filter((gameId) => !this.meetData?.playedGames.includes(gameId)).length
    }

    get attendedCount(): number {
        return [...(this.meetData?.participantStatuses ?? []), ...(this.meetData?.attendeeStatuses ?? [])].filter(
            (attendee) => attendee.attendanceStatus === 'attended',
        ).length
    }

    /** The counts under the session title. */
    get sessionStats(): Array<SessionStat> {
        const upcoming = this.meetData?.status === 'scheduled' || this.meetData?.status === 'active'
        return [
            // Once a night is over, who came is what counts; "Invited" beside it mostly repeated the number.
            ...(upcoming
                ? [{ label: $localize`:Count at the top of a game night's page, people invited:Invited`, value: this.attendeeCount }]
                : []),
            upcoming
                ? {
                      label: $localize`:going count|Count at the top of a game night's page, people who said they are going:Going`,
                      value: this.goingCount,
                  }
                : { label: $localize`:Count at the top of a game night's page, people who came:Attended`, value: this.attendedCount },
            // A night recorded afterwards had no shortlist; a 0 there only raises the question of what it is.
            ...(upcoming || this.plannedGames.length > 0
                ? [{ label: $localize`:Count on a game night's page, games on the shortlist:Shortlisted`, value: this.plannedGames.length }]
                : []),
            ...(this.meetData?.status === 'scheduled' && !this.playedGamesCount
                ? []
                : [{ label: $localize`:Count on a game night's page, games played:Played`, value: this.playedGamesCount }]),
            ...(this.skippedGamesCount > 0
                ? [{ label: $localize`:Count on a game night's page, shortlisted games not played:Skipped`, value: this.skippedGamesCount }]
                : []),
        ]
    }

    get dateParts(): SessionDateParts | null {
        return this.meetData ? sessionDateParts(this.meetData) : null
    }

    get relativeDate(): string {
        return this.meetData ? relativeDay(this.meetData.meetDate) : ''
    }

    /** "Sat 24 Oct", for the dialog that starts a night early. */
    get plannedDayLabel(): string {
        return this.meetData ? sessionDate(this.meetData, { weekday: 'short', day: 'numeric', month: 'short' }) : ''
    }

    // #region People

    /** The last group person was taken off on this page: they are still offered, to invite them again. */
    #hadGroupPeople = false

    get #offersGroupPeople(): boolean {
        return this.isGroupPersonSession || this.#hadGroupPeople
    }

    /** Everyone invited, in group order. */
    get invitedPeople(): Array<SessionPerson> {
        if (!this.meetData) return []
        if (this.#offersGroupPeople) return this.recordedPeople(this.meetData.attendees, this.meetData.participants ?? [])
        const invited = new Set(this.meetData.attendees)
        return (this.groupData?.members ?? []).filter((member) => invited.has(member.id)).map((member) => this.#fromAccount(member))
    }

    /** Everyone who could be invited: the members, or the group people. Whoever is invited by account shows once, as that account. */
    get invitablePeople(): Array<SessionPerson & { slot?: string }> {
        if (this.#offersGroupPeople) {
            const accounts = this.invitedPeople.filter((person) => person.personId === null)
            const people = this.groupPeople.filter(canTakePart).map((person) => {
                const account = accounts.find((entry) => entry.accountId === person.person.accountId)
                return account && !this.meetData?.participants?.includes(person.person.id)
                    ? { ...account, slot: `p${person.person.id}` }
                    : this.#fromGroupPerson(person)
            })
            return [...people, ...accounts.filter((account) => !people.some((person) => person.key === account.key))]
        }
        return (this.groupData?.members ?? []).map((member) => this.#fromAccount(member))
    }

    isInvited(person: SessionPerson): boolean {
        return person.personId !== null
            ? Boolean(this.meetData?.participants?.includes(person.personId))
            : Boolean(person.accountId !== null && this.meetData?.attendees.includes(person.accountId))
    }

    /** `chip` is the button pressed: saving disables it, so focus goes back to it once the answer comes. */
    async toggleInvite(person: SessionPerson, chip: EventTarget | null = null): Promise<void> {
        const saved =
            person.personId !== null
                ? await this.onClickGroupPerson(person.personId)
                : person.accountId !== null && (await this.onClickMember(person.accountId))
        // Nothing to give back when no save ran (a removal that is not allowed, or another change still saving).
        if (saved && chip instanceof HTMLElement) this.#refocusInviteChip(chip)
    }

    /** Opens or closes the invite editor; closing it puts away the message about a change that wasn't saved. */
    toggleInviteEditor(): void {
        this.isEditingInvites = !this.isEditingInvites
        if (!this.isEditingInvites) this.inviteSaveError.set(null)
    }

    /** The message under the invite chips; `null` when the last change was saved. */
    get inviteSaveErrorMessage(): string | null {
        const error = this.inviteSaveError()
        if (!error) return null
        if (error.changed) return nightChangedMessage()
        if (error.maybeSaved) {
            return error.checked
                ? $localize`:Under the invite editor of a game night, when Board Vault did not answer in time, so inviting or removing the person may or may not be saved; the night was read again and the list shows what is stored:We couldn’t confirm the change for ${error.name}:name: was saved. The list shows what is stored.`
                : $localize`:Under the invite editor of a game night, when Board Vault did not answer in time, so inviting or removing the person may or may not be saved, and the night could not be read again:We couldn’t confirm the change for ${error.name}:name: was saved. Reload the page to see what is stored.`
        }
        return error.adding
            ? $localize`:Under the invite editor of a game night, when adding a person to the night could not be saved; the list did not change:Couldn’t add ${error.name}:name: to the night. Try again.`
            : $localize`:Under the invite editor of a game night, when taking a person off the night could not be saved; the list did not change:Couldn’t take ${error.name}:name: off the night. Try again.`
    }

    isInviteLocked(person: SessionPerson): boolean {
        return person.personId !== null
            ? this.isGroupPersonAttendeeRemovalBlocked(person.personId)
            : person.accountId !== null && this.isAttendeeRemovalBlocked(person.accountId)
    }

    inviteToggleLabel(person: SessionPerson): string {
        return person.personId !== null
            ? this.getGroupPersonToggleLabel(person.personId)
            : this.getAttendeeToggleLabel(person.accountId ?? 0)
    }

    rsvpOf(person: SessionPerson): 'pending' | 'accepted' | 'declined' {
        const status =
            person.personId !== null
                ? this.meetData?.participantStatuses?.find((attendee) => attendee.groupPersonId === person.personId)?.rsvpStatus
                : this.meetData?.attendeeStatuses.find((attendee) => attendee.accountId === person.accountId)?.rsvpStatus
        return status ?? 'pending'
    }

    rsvpLabel(person: SessionPerson): string {
        const rsvp = this.rsvpOf(person)
        if (rsvp === 'accepted') return $localize`:Answer of a person invited to a game night:Going`
        if (rsvp === 'declined') return $localize`:Answer of a person invited to a game night:Can’t make it`
        // Group people without an account can't answer; the organizer speaks for them.
        return person.personId !== null && person.accountId === null
            ? $localize`:Under a person without an account invited to a game night, who cannot answer:No reply needed`
            : $localize`:Under a person invited to a game night who has not answered:Hasn’t answered`
    }

    attended(person: SessionPerson): boolean {
        const statuses =
            person.personId !== null
                ? this.meetData?.participantStatuses?.find((attendee) => attendee.groupPersonId === person.personId)
                : this.meetData?.attendeeStatuses.find((attendee) => attendee.accountId === person.accountId)
        return statuses?.attendanceStatus === 'attended'
    }

    toggleAttended(person: SessionPerson): void {
        if (person.personId !== null) void this.toggleGroupPersonAttendance(person.personId)
        else if (person.accountId !== null) void this.toggleAttendance(person.accountId)
    }

    get goingCount(): number {
        return this.invitedPeople.filter((person) => this.rsvpOf(person) === 'accepted').length
    }

    // #region Players and results

    /** The people recorded for a played game. */
    playersOf(gameId: number): Array<SessionPerson> {
        return this.recordedPeople(this.getGameParticipantIds(gameId), this.getGameParticipantPersonIds(gameId))
    }

    /** Keep both identity namespaces in old recordings; results must round-trip without dropping either source. */
    private recordedPeople(accountIds: Array<number>, personIds: Array<number>): Array<SessionPerson> {
        const people = this.groupPeople
            .filter((person) => personIds.includes(person.person.id))
            .map((person) => this.#fromGroupPerson(person))
        const accounts = accountIds.map((id): SessionPerson => {
            const member = this.groupData?.members.find((member) => member.id === id)
            const linked = this.groupPeople.find((person) => person.person.accountId === id)
            const person = member
                ? this.#fromAccount(member)
                : linked
                  ? this.#fromGroupPerson(linked)
                  : ({
                        key: `a${id}`,
                        accountId: id,
                        personId: null,
                        displayName: $localize`:Name shown for someone who played on a game night and has left the group:Former player`,
                        standing: 'left',
                        avatar: { type: 'initials', initials: '?', backgroundColor: '#64748b', iconName: null, emoji: null },
                    } satisfies SessionPerson)
            return {
                ...person,
                key: `a${id}`,
                personId: null,
                displayName: people.some((entry) => entry.accountId === id)
                    ? $localize`:A name on a game night recorded twice, once by account and once as a group person:${person.displayName}:name: (separate account entry)`
                    : person.displayName,
            }
        })
        return [...people, ...accounts]
    }

    isPlayer(gameId: number, person: SessionPerson): boolean {
        return person.personId !== null
            ? this.isGroupPersonGameParticipant(gameId, person.personId)
            : this.isGameParticipant(gameId, person.accountId ?? 0)
    }

    /** Whoever played a game was there (ADR-0019), so their attendance cannot be turned off. */
    playedAnyGame(person: SessionPerson): boolean {
        return (this.meetData?.playedGames ?? []).some((gameId) => this.isPlayer(gameId, person))
    }

    togglePlayer(gameId: number, person: SessionPerson): void {
        if (person.personId !== null) void this.toggleGroupPersonGameParticipant(gameId, person.personId)
        else if (person.accountId !== null) void this.toggleGameParticipant(gameId, person.accountId)
    }

    /** Anyone in the group can record results once games are being played. */
    get canRecordResults(): boolean {
        return this.meetData?.status === 'active' || this.meetData?.status === 'completed'
    }

    resultsOf(gameId: number): Array<GameResultEntryType> {
        return this.meetData?.gameResults?.find((game) => game.gameId === gameId)?.results ?? []
    }

    winnersOf(gameId: number): Array<SessionPerson> {
        const winners = new Set(
            this.resultsOf(gameId)
                .filter((result) => result.isWinner)
                .map(resultKey),
        )
        return this.playersOf(gameId).filter((person) => winners.has(person.key))
    }

    /** Players with a score, highest first. */
    scoresOf(gameId: number): Array<{ person: SessionPerson; score: number }> {
        const scores = new Map(
            this.resultsOf(gameId)
                .filter((result) => result.score !== null)
                .map((result) => [resultKey(result), result.score as number]),
        )
        return this.playersOf(gameId)
            .filter((person) => scores.has(person.key))
            .map((person) => ({ person, score: scores.get(person.key) as number }))
            .sort((a, b) => b.score - a.score)
    }

    namesOf(people: Array<SessionPerson>): string {
        return formatList(people.map((person) => person.displayName))
    }

    // #region Labels

    private readonly customDate = new CustomDatePipe()

    viewLabel(title: string): string {
        return $localize`:Accessible name of a game's cover link in a recorded game night; the placeholder is the game title:View ${title}:title:`
    }

    playedByLabel(names: string): string {
        return $localize`:Who played a game in a recorded night; the placeholder is a list of names:Played by ${names}:names:`
    }

    unmarkLabel(title: string): string {
        return $localize`:Accessible name of the Unmark button of a played game; the placeholder is the game title:Unmark ${title}:title: as played`
    }

    whoPlayedLabel(title: string): string {
        return $localize`:Accessible name of the people buttons of a played game; the placeholder is the game title:Who played ${title}:title:`
    }

    scoreLabel(name: string): string {
        return $localize`:Accessible name of a person's score field; the placeholder is their name:Score for ${name}:name:`
    }

    wonLabel(name: string): string {
        return $localize`:Accessible name of the Won button of a person; the placeholder is their name:${name}:name: won`
    }

    wasThereLabel(name: string): string {
        return $localize`:Accessible name of the There button of a person on a game night; the placeholder is their name:${name}:name: was there`
    }

    readonly playedSoThereLabel =
        $localize`:Tooltip of the There button of a person who played a game on the night, so it cannot be unmarked:Played a game, so was there`

    /** "Take back your vote for Catan, 2 votes" / "I’d play Catan, 1 vote", for the vote button. */
    voteLabel(title: string, voted: boolean, count: number): string {
        const one = new Intl.PluralRules(intlLocale()).select(count) === 'one'
        if (voted) {
            return one
                ? $localize`:vote button with your vote, one|Accessible name of the vote button of a shortlisted game you voted for; the game title, then how many votes:Take back your vote for ${title}:title:, ${count}:count: vote`
                : $localize`:vote button with your vote, other|Accessible name of the vote button of a shortlisted game you voted for; the game title, then how many votes:Take back your vote for ${title}:title:, ${count}:count: votes`
        }
        return one
            ? $localize`:vote button without your vote, one|Accessible name of the vote button of a shortlisted game; the game title, then how many votes:I’d play ${title}:title:, ${count}:count: vote`
            : $localize`:vote button without your vote, other|Accessible name of the vote button of a shortlisted game; the game title, then how many votes:I’d play ${title}:title:, ${count}:count: votes`
    }

    /** "Last played 2 October 2026", or "New to this group", on a suggestion's card. */
    lastPlayedLabel(lastPlayedAt: string | null): string {
        return lastPlayedAt
            ? $localize`:On a suggested game's card; the placeholder is the date the group last played it:Last played ${this.customDate.transform(lastPlayedAt)}:date:`
            : $localize`:On a suggested game's card when the group has never played it:New to this group`
    }

    winnersSummary(gameId: number): string {
        return formatWinners(this.winnersOf(gameId).map((person) => person.displayName))
    }

    startEditingResults(gameId: number): void {
        // One form at a time: the one being saved still needs its draft if the API refuses it.
        if (this.isSavingResults) return
        const results = new Map(this.resultsOf(gameId).map((result) => [resultKey(result), result]))
        this.resultsDraft = Object.fromEntries(
            this.playersOf(gameId).map((person) => {
                const result = results.get(person.key)
                return [person.key, { isWinner: result?.isWinner ?? false, score: result?.score ?? null }]
            }),
        )
        this.#resultsOpened = this.resultsOf(gameId)
        this.editingResultsGameId = gameId
    }

    /** The results the form was opened with, or read since: the API refuses the save when others are stored (#459). */
    #resultsOpened: Array<GameResultEntryType> = []

    /**
     * After a refused save, with the night read again: what you changed stays in the form and the rest is as stored.
     * `saved` when the form then says what is stored, `dropped` when a player you changed is no longer in the game,
     * `gone` when the game no longer takes results here.
     */
    #rebaseResults(gameId: number): 'saved' | 'changed' | 'same' | 'dropped' | 'gone' {
        const perPlay = this.playsOf(gameId).length > 0 && (this.meetData?.status === 'completed' || this.requiresRecordingEditor)
        if (perPlay || !this.meetData?.playedGames.includes(gameId)) return 'gone'

        const stored = this.resultsOf(gameId)
        const opened = this.#resultsOpened
        const entryOf = (results: Array<GameResultEntryType>, key: string) => {
            const result = results.find((entry) => resultKey(entry) === key)
            return { isWinner: result?.isWinner ?? false, score: result?.score ?? null }
        }
        const same = (a: { isWinner: boolean; score: number | null }, b: { isWinner: boolean; score: number | null }) =>
            a.isWinner === b.isWinner && a.score === b.score
        const keys = this.playersOf(gameId).map((person) => person.key)
        const everyone = [...new Set([...keys, ...stored.map(resultKey), ...opened.map(resultKey)])]
        const changed = everyone.some((key) => !same(entryOf(stored, key), entryOf(opened, key)))

        const dropped = Object.entries(this.resultsDraft).some(([key, draft]) => !keys.includes(key) && !same(draft, entryOf(opened, key)))

        this.resultsDraft = Object.fromEntries(
            keys.map((key) => {
                const draft = this.resultsDraft[key]
                return [key, draft && !same(draft, entryOf(opened, key)) ? draft : entryOf(stored, key)]
            }),
        )
        this.#resultsOpened = stored
        if (dropped) return 'dropped'
        if (!changed) return 'same'
        return keys.every((key) => same(this.resultsDraft[key] ?? entryOf([], key), entryOf(stored, key))) ? 'saved' : 'changed'
    }

    cancelEditingResults(): void {
        this.editingResultsGameId = null
        this.resultsDraft = {}
    }

    toggleDraftWinner(key: string): void {
        const entry = this.resultsDraft[key]
        if (entry) entry.isWinner = !entry.isWinner
    }

    setDraftScore(key: string, value: string): void {
        const entry = this.resultsDraft[key]
        if (!entry) return
        const score = Number.parseInt(value, 10)
        entry.score = value.trim() === '' || Number.isNaN(score) ? null : score
    }

    /** The games whose results were saved from this page, in order: a night read before one of them must not undo it on screen. */
    readonly #resultsSaved: Array<number> = []

    async saveResults(): Promise<void> {
        const gameId = this.editingResultsGameId
        const meet = this.meetData
        if (!meet || gameId === null || !this.canRecordResults || this.isSavingResults) return

        const results = this.playersOf(gameId)
            .flatMap((person) => {
                const draft = this.resultsDraft[person.key]
                return draft && (draft.isWinner || draft.score !== null) ? [{ person, draft }] : []
            })
            .map(({ person, draft }) => ({
                ...(person.personId !== null ? { groupPersonId: person.personId } : { accountId: person.accountId as number }),
                isWinner: draft.isWinner,
                score: draft.score,
            }))

        this.actionError.set(null)
        this.isSavingResults = true
        try {
            const previousResults = this.#resultsOpened.map(({ accountId, groupPersonId, isWinner, score }) => ({
                ...(accountId === null ? { groupPersonId: groupPersonId as number } : { accountId }),
                isWinner,
                score,
            }))
            const saved = await firstValueFrom(this.api.updateGameResults(meet.id, gameId, { results, previousResults }))
            this.#resultsSaved.push(gameId)
            const shown = this.#shownNight(meet)
            shown.gameResults = [
                ...(shown.gameResults ?? []).filter((game) => game.gameId !== gameId),
                ...(saved.results.length > 0 ? [{ gameId, results: saved.results }] : []),
            ]
            this.#refreshShownPlays()
            this.#afterResultsSaved()
        } catch (error) {
            const read = isRefused(error) ? await this.#readPlayedAgain(meet, this.#resultsSaved.length, error) : null
            if (this.destroyRef.destroyed) return
            const now = read ? this.#rebaseResults(gameId) : 'same'
            // Its first answer was lost, or someone else saved the same: nothing is left to save.
            if (now === 'saved') {
                this.#afterResultsSaved()
                return
            }
            if (now === 'gone') this.cancelEditingResults()
            this.actionError.set(
                now === 'changed'
                    ? $localize`:Error on a game night's page when who won a game could not be saved because someone else saved other results for it; the form stays open:Someone else saved results for this game meanwhile. What you changed is still in the form; check it and save again.`
                    : now === 'gone' || now === 'dropped'
                      ? nightChangedMessage()
                      : $localize`:Error on a game night's page when the results could not be saved:Could not save the results. Your changes are still in the form; try again.`,
            )
            this.toastService.error(
                $localize`:Toast when the results of a game on a game night could not be saved:Could not save the results.`,
            )
        } finally {
            this.changeDetector.markForCheck()
            this.isSavingResults = false
        }
    }

    /** The night on screen, which may have been read again while a change to `meet` was saving. */
    #shownNight(meet: MeetWithAttendeesAndGamesType): MeetWithAttendeesAndGamesType {
        return this.meetData?.id === meet.id ? this.meetData : meet
    }

    #afterResultsSaved(): void {
        this.cancelEditingResults()
        // Winners show in Play › History and the group page.
        this.dataService.refreshUserHistory()
        this.toastService.success($localize`:Toast after saving who won a game on a game night:Results saved.`)
    }

    // #region Calendar

    get canAddToCalendar(): boolean {
        return (this.meetData?.status === 'scheduled' || this.meetData?.status === 'active') && !this.isAwaitingResults
    }

    get googleCalendarLink(): string {
        return this.meetData ? googleCalendarUrl(this.meetData, this.groupData?.name ?? 'Board Vault') : ''
    }

    downloadCalendarFile(): void {
        if (this.meetData) downloadSessionIcs(this.meetData, this.groupData?.name ?? 'Board Vault')
    }

    // #endregion

    gameTitle(game: GameCompleteType): string {
        return gameTitle(game)
    }

    /** Before its date, starting the night asks first: the night is then dated now (#94). */
    public requestStart(): void {
        if (!this.canRunNight || this.isUpdatingStatus) return
        if (this.isDatedInFuture) this.pendingStatus.set('active')
        else void this.updateStatus('active')
    }

    public requestStatusUpdate(status: 'completed' | 'cancelled'): void {
        if ((status === 'cancelled' ? !this.canShapeNight : !this.canRunNight) || this.isUpdatingStatus) return
        this.pendingStatus.set(status)
    }

    public cancelStatusUpdate(): void {
        this.pendingStatus.set(null)
    }

    /** `status` overrides the requested one: finishing a night with no games offers to cancel it instead. */
    public confirmStatusUpdate(status = this.pendingStatus()): void {
        if (!status) return

        this.pendingStatus.set(null)
        // The dialog has shown that nothing is marked as played, so finishing is confirmed.
        void this.updateStatus(status, status === 'completed' && this.playedGamesCount === 0)
    }

    get isDatedInFuture(): boolean {
        return Boolean(this.meetData && Date.parse(this.meetData.meetDate) > Date.now())
    }

    get currentRsvpStatus(): 'pending' | 'accepted' | 'declined' | null {
        const currentUserId = this.userData?.id
        if (!currentUserId || !this.meetData) return null

        return (this.#myAccountStatus ?? this.#myPersonStatus)?.rsvpStatus ?? null
    }

    /** Your invitation by account: it answers before the one as a group person, as in the API. */
    get #myAccountStatus() {
        return this.meetData?.attendeeStatuses.find((attendee) => attendee.accountId === this.userData?.id)
    }

    /** Your invitation as a group person of this group. */
    get #myPersonStatus() {
        const myPersonId = this.groupPeople.find((person) => person.person.accountId === this.userData?.id)?.person.id
        return this.meetData?.participantStatuses?.find((attendee) => attendee.groupPersonId === myPersonId)
    }

    /**
     * While the group loads, whether "Can you make it?" is likely to show, so its place is held (#260). With group
     * people, who you are among them is only known once they arrive: a night that takes answers holds it.
     */
    get mayAskForAnswer(): boolean {
        if (!this.canEditSession || this.isAwaitingResults) return false
        return this.isGroupPersonSession || this.currentRsvpStatus !== null
    }

    get canRespondToRsvp(): boolean {
        return Boolean(this.currentRsvpStatus && this.canEditSession && !this.isAwaitingResults)
    }

    get canRecordAttendance(): boolean {
        return this.hasPlayerRole && (this.meetData?.status === 'active' || this.meetData?.status === 'completed')
    }

    get canLeaveFeedback(): boolean {
        return Boolean(
            this.meetData?.status === 'completed' &&
                this.userData &&
                [this.#myAccountStatus, this.#myPersonStatus].some((attendee) => attendee?.attendanceStatus === 'attended'),
        )
    }

    get playedGameDetails(): Array<GameCompleteType & { active: boolean }> {
        if (!this.meetData) return []
        const gamesById = new Map(this.totalGames.map((game) => [game.id, game]))
        return this.meetData.playedGames
            .map((gameId) => gamesById.get(gameId))
            .filter((game): game is GameCompleteType & { active: boolean } => game !== undefined)
    }

    /** Who played, or who is offered as playing: those marked as there, or else those coming (nobody who declined). */
    getGameParticipantIds(gameId: number): Array<number> {
        const recorded = this.meetData?.playedGameParticipants.find((game) => game.gameId === gameId)?.participantIds
        if (recorded) return recorded
        // Only group people are recorded as playing it: no account did.
        if (playersOfGame(this.meetData?.playedGamePersonParticipants, gameId).length > 0) return []

        const attendedIds = (this.meetData?.attendeeStatuses ?? [])
            .filter((attendee) => attendee.attendanceStatus === 'attended')
            .map((attendee) => attendee.accountId)
        if (this.attendedCount > 0) return attendedIds
        // Everyone declined, and yet a game is being marked: offer everyone invited, as a game needs a player.
        return this.comingCount > 0 ? this.comingAccountIds : [...(this.meetData?.attendees ?? [])]
    }

    getGameParticipantPersonIds(gameId: number): Array<number> {
        const recorded = this.meetData?.playedGamePersonParticipants?.find((game) => game.gameId === gameId)?.participantIds
        if (recorded) return recorded
        if (playersOfGame(this.meetData?.playedGameParticipants, gameId).length > 0) return []

        const attendedIds = (this.meetData?.participantStatuses ?? [])
            .filter((attendee) => attendee.attendanceStatus === 'attended')
            .map((attendee) => attendee.groupPersonId)
        if (this.attendedCount > 0) return attendedIds
        return this.comingCount > 0 ? this.comingPersonIds : [...(this.meetData?.participants ?? [])]
    }

    isGameParticipant(gameId: number, memberId: number): boolean {
        return this.getGameParticipantIds(gameId).includes(memberId)
    }

    isGroupPersonGameParticipant(gameId: number, personId: number): boolean {
        return this.getGameParticipantPersonIds(gameId).includes(personId)
    }

    getMyRating(gameId: number): number | null {
        return this.postSessionRatings[gameId] ?? this.dataService.userReviews().find((review) => review.gameId === gameId)?.review ?? null
    }

    async savePostSessionRating(gameId: number, review: number): Promise<void> {
        if (!this.userData || !this.canLeaveFeedback || this.savingPostSessionRatings[gameId]) return

        this.savingPostSessionRatings[gameId] = true
        try {
            await firstValueFrom(this.api.saveGameReview(this.userData.id, gameId, review))
            this.postSessionRatings[gameId] = review
            this.dataService.refreshGameReviews()
            this.toastService.success($localize`:Toast after rating a game you played on a game night:Your rating was saved.`)
        } catch {
            this.toastService.error($localize`:Toast when your rating of a game could not be saved:Could not save your rating.`)
        } finally {
            this.changeDetector.markForCheck()
            this.savingPostSessionRatings[gameId] = false
        }
    }

    isGroupPersonAttendeeRemovalBlocked(personId: number): boolean {
        if (!this.meetData?.participants?.includes(personId)) return false
        if (this.attendeeCount <= 1) return true
        return Boolean(this.meetData.playedGamePersonParticipants?.some((game) => game.participantIds.includes(personId)))
    }

    getGroupPersonToggleLabel(personId: number): string {
        const name = this.#groupPersonName(personId)
        if (!this.meetData?.participants?.includes(personId)) return inviteAddLabel(name)
        if (this.attendeeCount <= 1) return inviteLastLabel(name)
        if (this.meetData.playedGamePersonParticipants?.some((game) => game.participantIds.includes(personId))) {
            return invitePlayedLabel(name)
        }
        return inviteRemoveLabel(name)
    }

    isAttendeeRemovalBlocked(memberId: number): boolean {
        if (!this.meetData?.attendees.includes(memberId)) return false
        if (this.attendeeCount <= 1) return true
        return this.meetData.playedGameParticipants.some((game) => game.participantIds.includes(memberId))
    }

    get hasPlayedGameAttendeeLock(): boolean {
        return Boolean(
            this.meetData?.playedGameParticipants.some((game) =>
                game.participantIds.some((memberId) => this.meetData?.attendees.includes(memberId)),
            ),
        )
    }

    getAttendeeToggleLabel(memberId: number): string {
        const name = this.#memberName(memberId)
        if (!this.meetData?.attendees.includes(memberId)) return inviteAddLabel(name)
        if (this.attendeeCount <= 1) return inviteLastLabel(name)
        if (this.meetData.playedGameParticipants.some((game) => game.participantIds.includes(memberId))) {
            return invitePlayedLabel(name)
        }
        return inviteRemoveLabel(name)
    }

    async updateStatus(status: 'active' | 'completed' | 'cancelled', noGamesPlayed = false): Promise<void> {
        if (!this.meetData || (status === 'cancelled' ? !this.canShapeNight : !this.canRunNight)) return

        this.actionError.set(null)
        this.isUpdatingStatus = true
        try {
            const result = await firstValueFrom(
                this.api.updateSessionStatus(this.meetData.id, noGamesPlayed ? { status, noGamesPlayed } : { status }),
            )
            // A finished night shows its plays one by one: read them first, with the winners marked while it was live.
            if (result.status === 'completed') await this.#refreshRecording()
            this.meetData.status = result.status
            this.meetData.meetDate = result.sessionDate
            this.meetDataCopyOriginal = JSON.parse(JSON.stringify(this.meetData))
            this.dataService.refreshUserMeets()
            // A completed session joins the history shown in Play › History and on Home.
            if (result.status === 'completed') this.dataService.refreshUserHistory()
            this.toastService.success(statusToast(status))
        } catch {
            this.actionError.set(
                $localize`:Error on a game night's page when it could not be started, finished or cancelled:Could not update the session status. Try again from this page.`,
            )
            this.toastService.error(
                $localize`:Toast when a game night could not be started, finished or cancelled:Could not update the session status.`,
            )
        } finally {
            this.changeDetector.markForCheck()
            this.isUpdatingStatus = false
        }
    }

    /** Someone who can't make it is no longer there, unless they played something: the same rule as the API. */
    #showAnswer(
        invited: { rsvpStatus: string; attendanceStatus: string },
        answer: 'pending' | 'accepted' | 'declined',
        played: Array<{ participantIds: Array<number> }> | undefined,
        id: number | undefined,
    ): void {
        invited.rsvpStatus = answer
        const hasPlayed = (played ?? []).some((game) => game.participantIds.some((participantId) => participantId === id))
        if (answer === 'declined' && invited.attendanceStatus === 'attended' && !hasPlayed) invited.attendanceStatus = 'unknown'
    }

    async updateRsvp(rsvpStatus: 'accepted' | 'declined'): Promise<void> {
        if (!this.meetData || !this.canRespondToRsvp || this.isUpdatingRsvp) return

        this.actionError.set(null)
        this.isUpdatingRsvp = true
        try {
            const result = await firstValueFrom(this.api.updateSessionRsvp(this.meetData.id, { rsvpStatus }))
            const account = this.#myAccountStatus
            const person = this.#myPersonStatus
            if (account) this.#showAnswer(account, result.rsvpStatus, this.meetData.playedGameParticipants, account.accountId)
            else if (person) this.#showAnswer(person, result.rsvpStatus, this.meetData.playedGamePersonParticipants, person.groupPersonId)
            this.#refreshShownPlays()
            this.toastService.success(rsvpToast(result.rsvpStatus))
            // Home and Upcoming show your answer too.
            this.dataService.refreshUserMeets()
            void this.loadSuggestions()
        } catch {
            this.actionError.set(
                $localize`:Error on a game night's page when your answer could not be saved:Could not save your RSVP. Try again from this page.`,
            )
            this.toastService.error($localize`:Toast when your answer to a game night could not be saved:Could not save your RSVP.`)
        } finally {
            this.changeDetector.markForCheck()
            this.isUpdatingRsvp = false
        }
    }

    async toggleAttendance(memberId: number): Promise<void> {
        const shown = this.meetData?.attendeeStatuses.find((attendee) => attendee.accountId === memberId)
        if (shown) await this.#saveAttendance(shown, { accountId: memberId })
    }

    async toggleGroupPersonAttendance(personId: number): Promise<void> {
        const shown = this.meetData?.participantStatuses?.find((attendee) => attendee.groupPersonId === personId)
        if (shown) await this.#saveAttendance(shown, { groupPersonId: personId })
    }

    /** Marks or unmarks one person as there, and shows whom others marked meanwhile (#459). */
    async #saveAttendance(
        shown: { attendanceStatus: 'unknown' | 'attended' | 'absent' },
        person: Omit<ChangeAttendanceRequest, 'attended'>,
    ): Promise<void> {
        const meet = this.meetData
        if (!meet || !this.canRecordAttendance || this.isUpdatingAttendance) return

        this.actionError.set(null)
        const before = shown.attendanceStatus
        const attended = before !== 'attended'
        shown.attendanceStatus = attended ? 'attended' : 'absent'

        this.isUpdatingAttendance = true
        try {
            const stored = await firstValueFrom(this.api.changeSessionAttendance(meet.id, { ...person, attended }))
            const night = this.#shownNight(meet)
            // Only who came: the answers save on their own and may be changing.
            for (const attendee of night.attendeeStatuses) {
                const saved = stored.attendeeStatuses.find((status) => status.accountId === attendee.accountId)
                if (saved) attendee.attendanceStatus = saved.attendanceStatus
            }
            for (const attendee of night.participantStatuses ?? []) {
                const saved = stored.participantStatuses?.find((status) => status.groupPersonId === attendee.groupPersonId)
                if (saved) attendee.attendanceStatus = saved.attendanceStatus
            }
            this.#refreshShownPlays()
            this.toastService.success($localize`:Toast after saving who came to a game night:Attendance saved.`)
        } catch (error) {
            shown.attendanceStatus = before
            const changed = isRefused(error) && (await this.#readNightIfChanged(meet, false))
            this.actionError.set(
                changed
                    ? nightChangedMessage()
                    : $localize`:Error on a game night's page when who came could not be saved:Could not save attendance. Your previous attendance state was restored; try again.`,
            )
            this.toastService.error($localize`:Toast when who came to a game night could not be saved:Could not save attendance.`)
        } finally {
            this.changeDetector.markForCheck()
            this.isUpdatingAttendance = false
        }
    }

    // Collapsed by default: the shortlist editor and games nobody attending owns.
    public isEditingShortlist = false
    public showAllGamesForPlayed = false

    get hiddenPlayableGameCount(): number {
        if (!this.canRunNight) return 0
        return this.totalGames.length - this.playedSectionGamesOnOffer.length
    }

    /** Read-only sessions show only what was played; editable ones show what can be marked. */
    get playedSectionGames(): Array<GameCompleteType & { active: boolean }> {
        const played = (game: GameCompleteType) => Boolean(this.meetData?.playedGames?.includes(game.id))
        if (!this.canRunNight) return this.totalGames.filter(played)
        return this.showAllGamesForPlayed ? this.totalGames : this.playedSectionGamesOnOffer
    }

    /** What can be marked without asking for more: the games of the people coming and those already on the night. */
    private get playedSectionGamesOnOffer(): Array<GameCompleteType & { active: boolean }> {
        return this.totalGames.filter((game) => game.active || this.isOnTheNight(game.id))
    }

    /** Shortlisted, played, or unmarked as played: it can be marked whoever owns it. */
    isOnTheNight(gameId: number): boolean {
        const night = this.meetData
        return [night?.plannedGames, night?.playedGames, night?.skippedGames].some((ids) => ids?.includes(gameId))
    }

    /** Invited accounts who have not declined: their games are on offer for the night. */
    get comingAccountIds(): Array<number> {
        const declined = new Set(
            (this.meetData?.attendeeStatuses ?? []).filter((status) => status.rsvpStatus === 'declined').map((status) => status.accountId),
        )
        return (this.meetData?.attendees ?? []).filter((accountId) => !declined.has(accountId))
    }

    /** Invited group people who have not declined. */
    get comingPersonIds(): Array<number> {
        const declined = new Set(
            (this.meetData?.participantStatuses ?? [])
                .filter((status) => status.rsvpStatus === 'declined')
                .map((status) => status.groupPersonId),
        )
        return (this.meetData?.participants ?? []).filter((personId) => !declined.has(personId))
    }

    get comingCount(): number {
        return this.comingPersonIds.length + this.comingAccountIds.length
    }

    get totalGames(): Array<GameCompleteType & { active: boolean }> {
        const games: Array<GameCompleteType & { active: boolean }> = this.groupPersonCatalog.map((game) => ({ ...game, active: false }))

        if (!this.groupData) {
            return []
        }

        if (this.isGroupPersonSession) {
            const selectedPersonIds = new Set(this.comingPersonIds)
            const availableGameIds = new Set<number>()
            for (const person of this.groupPeople) {
                if (!selectedPersonIds.has(person.person.id)) continue
                for (const ownership of person.ownership) {
                    if (ownership.status === 'asserted') availableGameIds.add(ownership.gameId)
                }
                if (person.person.accountId !== null) {
                    const linkedMember = this.groupData.members.find((member) => member.id === person.person.accountId)
                    for (const game of linkedMember?.games ?? []) availableGameIds.add(game.id)
                }
            }
            const comingAccounts = new Set(this.comingAccountIds)
            for (const member of this.groupData.members) {
                if (comingAccounts.has(member.id)) for (const game of member.games) availableGameIds.add(game.id)
            }
            const personGames = new Map<number, GameCompleteType & { active: boolean }>()
            for (const game of this.groupPersonCatalog) personGames.set(game.id, { ...game, active: availableGameIds.has(game.id) })
            for (const member of this.groupData.members) {
                for (const game of member.games) {
                    if (!personGames.has(game.id)) personGames.set(game.id, { ...game, active: availableGameIds.has(game.id) })
                }
            }
            return [...personGames.values()].sort((a, b) => {
                const aReview = this.avgReviewsIndex[a.id] ?? -1
                const bReview = this.avgReviewsIndex[b.id] ?? -1
                return bReview - aReview
            })
        }

        const comingAccountIds = new Set(this.comingAccountIds)
        for (const member of this.groupData.members) {
            // The games of people not coming (not invited, or declined) are listed but not on offer.
            if (!comingAccountIds.has(member.id)) {
                for (const game of member.games) {
                    if (!games.find((g) => g.id === game.id)) {
                        games.push({ ...game, active: false })
                    }
                }
            }
            // add the games of the selected members as active
            else {
                for (const game of member.games) {
                    if (!games.find((g) => g.id === game.id)) {
                        games.push({ ...game, active: true })
                    } else {
                        // if was already added, simply update the active flag
                        const existing = games.find((g) => g.id === game.id)
                        if (existing) existing.active = true
                    }
                }
            }
        }

        return games.sort((a, b) => {
            const a_review = this.avgReviewsIndex[a.id] ?? -1
            const b_review = this.avgReviewsIndex[b.id] ?? -1
            return b_review - a_review
        })
    }

    /** The shortlist, most-voted first; ties keep the order games were added. */
    get plannedGames(): Array<GameCompleteType & { active: boolean }> {
        if (!this.meetData) return []
        const gamesById = new Map(this.totalGames.map((game) => [game.id, game]))
        return this.meetData.plannedGames
            .map((gameId) => gamesById.get(gameId))
            .filter((game): game is GameCompleteType & { active: boolean } => game !== undefined)
            .map((game, index) => ({ game, index, votes: this.votesFor(game.id).length }))
            .sort((a, b) => b.votes - a.votes || a.index - b.index)
            .map(({ game }) => game)
    }

    /** The accounts that would play this shortlisted game, oldest vote first. */
    votesFor(gameId: number): Array<number> {
        return this.meetData?.gameVotes?.find((votes) => votes.gameId === gameId)?.accountIds ?? []
    }

    hasMyVote(gameId: number): boolean {
        return this.userData !== null && this.votesFor(gameId).includes(this.userData.id)
    }

    /** An account's name: a member's, or the one the group keeps of someone who left and is still on the night. */
    #accountName(accountId: number): string {
        const member = this.groupData?.members.find((entry) => entry.id === accountId)
        return (
            member?.displayName ||
            member?.username ||
            this.groupPeople.find((entry) => entry.person.accountId === accountId)?.person.displayName ||
            $localize`:Name shown for a person whose name is not known:Someone`
        )
    }

    /** "Ana, Bo" for the people who voted, by their names in the group. */
    voterNames(gameId: number): string {
        const names = this.votesFor(gameId).map((accountId) =>
            accountId === this.userData?.id
                ? $localize`:You, in the list of who wants to play a game on a game night, such as Wanted by Ana and you:you`
                : this.#accountName(accountId),
        )
        return formatList(names)
    }

    // #region who brings what (#115)

    /** Whether a person owns the game: their shelf, or ownership recorded for their group person. */
    personOwnsGame(person: SessionPerson, gameId: number): boolean {
        const shelf =
            person.accountId === null ? [] : (this.groupData?.members.find((member) => member.id === person.accountId)?.games ?? [])
        if (shelf.some((game) => game.id === gameId)) return true
        const groupPerson =
            person.personId !== null
                ? this.groupPeople.find((entry) => entry.person.id === person.personId)
                : this.groupPeople.find((entry) => entry.person.accountId === person.accountId)
        return Boolean(groupPerson?.ownership.some((ownership) => ownership.gameId === gameId && ownership.status === 'asserted'))
    }

    /** The people coming (invited, not declined) who own the game. */
    comingOwners(gameId: number): Array<SessionPerson> {
        return this.invitedPeople.filter((person) => this.rsvpOf(person) !== 'declined' && this.personOwnsGame(person, gameId))
    }

    /** `copy` is the edition of the bringer's copy when it is not the title already shown (ADR-0025 rule 1). */
    bringerOf(gameId: number): { name: string; isMe: boolean; copy: { title: string; language: string } | null } | null {
        const bringer = this.meetData?.gameBringers?.find((entry) => entry.gameId === gameId)
        if (!bringer) return null
        const shown = this.totalGames.find((game) => game.id === gameId)
        const copy =
            bringer.copyTitle && bringer.copyTitleLanguage && (!shown || bringer.copyTitle !== gameTitle(shown))
                ? { title: bringer.copyTitle, language: bringer.copyTitleLanguage }
                : null
        if (bringer.accountId !== null) {
            return {
                name: this.#accountName(bringer.accountId),
                isMe: bringer.accountId === this.userData?.id,
                copy,
            }
        }
        const person = this.groupPeople.find((entry) => entry.person.id === bringer.groupPersonId)
        return {
            name: person?.person.displayName ?? $localize`:Name shown for a person whose name is not known:Someone`,
            isMe: false,
            copy,
        }
    }

    /** You are coming and own the game, so you can say you'll bring it. */
    canBring(gameId: number): boolean {
        return this.canProposeGames && this.comingOwners(gameId).some((person) => person.accountId === this.userData?.id)
    }

    /** People without an account who own the game and are coming: the organizer can say they bring it. */
    placeholderOwners(gameId: number): Array<SessionPerson> {
        if (!this.canShapeNight) return []
        return this.comingOwners(gameId).filter((person) => person.personId !== null && person.accountId === null)
    }

    public readonly bringingGameId = signal<number | null>(null)

    async setBringer(gameId: number, bringer: { groupPersonId?: number } | null): Promise<void> {
        if (!this.meetData || this.bringingGameId() !== null) return
        this.bringingGameId.set(gameId)
        try {
            const result = await firstValueFrom(this.api.setSessionGameBringer(this.meetData.id, gameId, bringer))
            this.meetData.gameBringers = result.gameBringers
            this.#refreshShownPlays()
            // Home lists what you are bringing.
            this.dataService.refreshUserMeets()
        } catch {
            this.toastService.error(
                $localize`:Toast when who brings a game to a game night could not be saved:Could not save who brings the game. Try again.`,
            )
        } finally {
            this.bringingGameId.set(null)
            this.changeDetector.markForCheck()
        }
    }

    // #endregion

    /** Anyone coming can vote and add games while the night is open (ADR-0019, #114). */
    get canProposeGames(): boolean {
        return this.canRunNight
    }

    public readonly votingGameId = signal<number | null>(null)

    async toggleVote(gameId: number): Promise<void> {
        if (!this.meetData || !this.canProposeGames || this.votingGameId() !== null) return
        this.votingGameId.set(gameId)
        try {
            const result = await firstValueFrom(this.api.setSessionGameVote(this.meetData.id, gameId, !this.hasMyVote(gameId)))
            this.meetData.gameVotes = result.gameVotes
        } catch {
            this.toastService.error(
                $localize`:Toast when your vote for a shortlisted game could not be saved:Your vote could not be saved. Try again.`,
            )
        } finally {
            this.votingGameId.set(null)
            this.changeDetector.markForCheck()
        }
    }

    get plannedGameIdsDraftChanged(): boolean {
        return JSON.stringify([...this.plannedGameIdsDraft].sort()) !== JSON.stringify([...(this.meetData?.plannedGames ?? [])].sort())
    }

    /** What the shortlist editor changes in the list on screen. */
    #shortlistChange(): ChangeShortlistRequest {
        const shown = this.meetData?.plannedGames ?? []
        return {
            addGameIds: this.plannedGameIdsDraft.filter((id) => !shown.includes(id)),
            removeGameIds: shown.filter((id) => !this.plannedGameIdsDraft.includes(id)),
        }
    }

    isPlannedGame(gameId: number): boolean {
        return this.plannedGameIdsDraft.includes(gameId)
    }

    togglePlannedGame(gameId: number): void {
        if (!this.canShapeNight || this.isUpdatingShortlist) return

        this.plannedGameIdsDraft = this.isPlannedGame(gameId)
            ? this.plannedGameIdsDraft.filter((id) => id !== gameId)
            : [...this.plannedGameIdsDraft, gameId]
    }

    /** How many changes to the played games this page has started: a night read before one must not undo it on screen. */
    #gameChanges = 0

    async savePlannedGames(): Promise<void> {
        if (!this.meetData || !this.canShapeNight || this.isUpdatingShortlist) return

        this.actionError.set(null)
        const meet = this.meetData
        const change = this.#shortlistChange()
        const resultsSaved = this.#resultsSaved.length
        const gameChanges = this.#gameChanges
        this.isUpdatingShortlist = true
        try {
            // Only what you changed: games others proposed meanwhile stay (#459).
            const stored = await firstValueFrom(this.api.changeSessionShortlist(meet.id, change))
            const night = this.#shownNight(meet)
            night.plannedGames = [...stored.plannedGames]
            night.gameVotes = stored.gameVotes
            night.gameBringers = stored.gameBringers
            this.plannedGameIdsDraft = [...stored.plannedGames]
            // Games marked from this page meanwhile are newer than the ones in this answer.
            const gamesChanged = night !== meet || gameChanges !== this.#gameChanges || this.isPersistingChanges
            // A game just put back on the shortlist is no longer skipped, whatever an older answer said.
            night.skippedGames = night.skippedGames.filter((gameId) => !stored.plannedGames.includes(gameId))
            this.#showStoredGames(night, gamesChanged ? night : stored, resultsSaved)
            this.toastService.success($localize`:Toast after saving a game night's shortlist:Shortlist saved.`)
        } catch (error) {
            // A game refused may be one nobody in the group has any more, which the night itself does not show.
            const changed = isRefused(error) && (await this.#readNightIfChanged(meet, error.status === 400 && change.addGameIds.length > 0))
            if (this.meetData === meet) this.plannedGameIdsDraft = [...meet.plannedGames]
            this.actionError.set(
                changed
                    ? nightChangedMessage()
                    : $localize`:Error on a game night's page when the shortlist could not be saved:Could not save the shortlist. Your previous shortlist is still active; try again.`,
            )
            this.toastService.error($localize`:Toast when a game night's shortlist could not be saved:Could not save the shortlist.`)
        } finally {
            this.changeDetector.markForCheck()
            this.isUpdatingShortlist = false
        }
    }

    /** Loads suggestions for a scheduled night from the people coming; the latest request wins. */
    async loadSuggestions(): Promise<void> {
        const meet = this.meetData
        const coming = this.isGroupPersonSession ? this.comingPersonIds : this.comingAccountIds
        if (meet?.status !== 'scheduled' || coming.length === 0) {
            // Nobody coming: nothing to suggest, and the API needs at least one person.
            this.suggestionsRequest++
            this.suggestions.set(null)
            this.suggestionsLoading.set(false)
            this.suggestionsError.set(false)
            return
        }
        const request = ++this.suggestionsRequest
        this.suggestionsLoading.set(true)
        this.suggestionsError.set(false)
        try {
            const result = await firstValueFrom(
                this.isGroupPersonSession
                    ? this.api.getParticipantRecommendations({ groupId: meet.groupId, groupPersonIds: coming })
                    : this.api.getRecommendations({ groupId: meet.groupId, attendeeIds: coming }),
            )
            if (request === this.suggestionsRequest) this.suggestions.set(result)
        } catch {
            if (request === this.suggestionsRequest) {
                this.suggestions.set(null)
                this.suggestionsError.set(true)
            }
        } finally {
            if (request === this.suggestionsRequest) this.suggestionsLoading.set(false)
            this.changeDetector.markForCheck()
        }
    }

    /** The four best fits, for the night page; the full list lives on What to play. */
    get topSuggestions(): RecommendationsType['recommendations'] {
        return this.suggestions()?.recommendations.slice(0, 4) ?? []
    }

    /** Adds a suggested game to the shortlist with your vote; anyone coming can. */
    async addSuggestionToShortlist(gameId: number): Promise<void> {
        if (!this.meetData || !this.canProposeGames || this.isUpdatingShortlist || this.meetData.plannedGames.includes(gameId)) return
        this.isUpdatingShortlist = true
        try {
            const result = await firstValueFrom(this.api.proposeSessionGame(this.meetData.id, gameId))
            // Changes in the open editor, not saved yet, stay.
            const { addGameIds, removeGameIds } = this.#shortlistChange()
            this.meetData.plannedGames = result.plannedGameIds
            this.meetData.gameVotes = result.gameVotes
            this.plannedGameIdsDraft = [...new Set([...result.plannedGameIds, ...addGameIds])].filter((id) => !removeGameIds.includes(id))
            this.meetDataCopyOriginal = JSON.parse(JSON.stringify(this.meetData))
            this.#refreshShownPlays()
            this.toastService.success(
                $localize`:Toast after adding a suggested game to a game night's shortlist:Added to the shortlist, with your vote.`,
            )
        } catch {
            this.toastService.error(
                $localize`:Toast when a suggested game could not be added to a game night's shortlist:Could not add the game to the shortlist.`,
            )
        } finally {
            this.isUpdatingShortlist = false
            this.changeDetector.markForCheck()
        }
    }

    get skippedGames(): Array<GameCompleteType & { active: boolean }> {
        if (!this.meetData) return []
        const gamesById = new Map(this.totalGames.map((game) => [game.id, game]))
        return this.meetData.skippedGames
            .map((gameId) => gamesById.get(gameId))
            .filter((game): game is GameCompleteType & { active: boolean } => game !== undefined)
    }

    // #region Button Clicks
    // TODO: rethink the click system, it should be done with a straightforward click(id) instead of so much logic

    async onClickMember(memberId: number): Promise<boolean> {
        if (!this.meetData || !this.canShapeNight || this.isPersistingChanges) {
            return false
        }

        if (this.isAttendeeRemovalBlocked(memberId)) {
            this.toastService.error(
                this.attendeeCount <= 1
                    ? $localize`:Toast when you try to uninvite the only person invited to a game night:A session must retain at least one attendee.`
                    : $localize`:Toast when you try to uninvite a person who played a game on the night:Remove this person from played games before removing them from the session.`,
            )
            return false
        }

        const adding = !this.meetData.attendees.includes(memberId)
        return this.#saveInvite({ key: `a${memberId}`, name: this.#memberName(memberId), adding }, { accountId: memberId, invited: adding })
    }

    async onClickGroupPerson(personId: number): Promise<boolean> {
        if (!this.meetData || !this.#offersGroupPeople || !this.canShapeNight || this.isPersistingChanges) return false

        if (this.isGroupPersonAttendeeRemovalBlocked(personId)) {
            this.toastService.error(
                this.attendeeCount <= 1
                    ? $localize`:Toast when you try to uninvite the only person invited to a game night:A session must retain at least one attendee.`
                    : $localize`:Toast when you try to uninvite a person who played a game on the night:Remove this person from played games before removing them from the session.`,
            )
            return false
        }

        const adding = !this.meetData.participants?.includes(personId)
        return this.#saveInvite(
            { key: `p${personId}`, name: this.#groupPersonName(personId), adding },
            { groupPersonId: personId, invited: adding },
        )
    }

    /**
     * Invites one person or takes them off; everyone else stays as stored (#459, #460). The chips keep showing what is
     * stored until the answer comes, and only then change. A change that wasn't saved leaves them as they were and says
     * so under them. When the outcome is unknown (no answer in time) or the change was refused, the night is read again
     * so they show what is stored. True once a save was sent and answered.
     */
    async #saveInvite(change: Pick<InviteSaveError, 'key' | 'name' | 'adding'>, body: ChangeSessionInviteRequest): Promise<boolean> {
        const meet = this.meetData
        if (!meet) return false

        this.inviteSaveError.set(null)
        this.invitePendingKey.set(change.key)
        this.isPersistingChanges = true
        try {
            const stored = await firstValueFrom(this.api.changeSessionInvite(meet.id, body))
            if (this.meetData !== meet) return true
            this.#showStoredInvites(meet, stored)
        } catch (error) {
            if (isRefused(error)) {
                const changed = await this.#readNightIfChanged(meet, change.adding && error.status === 400)
                if (this.destroyRef.destroyed || (this.meetData !== meet && !changed)) return true
                this.inviteSaveError.set({ ...change, maybeSaved: false, checked: changed, changed })
                return true
            }
            const maybeSaved = isSaveOutcomeUnknown(error)
            const checked = maybeSaved && (await this.#readInvitesAgain(meet))
            if (this.meetData !== meet) return true
            this.inviteSaveError.set({ ...change, maybeSaved, checked })
        } finally {
            this.invitePendingKey.set(null)
            this.isPersistingChanges = false
            this.changeDetector.markForCheck()
        }
        if (this.#missesInvited) {
            this.#missesInvited = false
            if (!this.destroyRef.destroyed) await this.loadMeetDetails(meet.id, true)
        }
        return true
    }

    /**
     * Reads who is invited again after a change whose outcome is unknown. False if it failed. Only the invite lists
     * are taken: the answers and who was there may be changing meanwhile (attendance and RSVP save on their own).
     */
    async #readInvitesAgain(meet: MeetWithAttendeesAndGamesType): Promise<boolean> {
        try {
            const stored = await firstValueFrom(this.api.getSessionDetailsById(meet.id))
            if (this.meetData !== meet) return false
            this.#showStoredInvites(meet, stored)
            return true
        } catch {
            return false
        }
    }

    /** Someone else invited a person this page has not read: they joined the group, or were added to it, meanwhile. */
    #missesInvited = false

    /** Takes who is invited from the night as stored. Those already shown keep their answer and whether they came. */
    #showStoredInvites(meet: MeetWithAttendeesAndGamesType, stored: MeetWithAttendeesAndGamesType): void {
        this.#hadGroupPeople ||= this.isGroupPersonSession
        const isNew = (id: number, shown: Array<number> | undefined) => this.groupData !== null && !shown?.includes(id)
        this.#missesInvited =
            stored.attendees.some((id) => isNew(id, meet.attendees) && !this.groupData?.members.some((member) => member.id === id)) ||
            (stored.participants ?? []).some(
                (id) => isNew(id, meet.participants) && !this.groupPeople.some((person) => person.person.id === id),
            )
        meet.attendees = [...stored.attendees]
        meet.participants = stored.participants ? [...stored.participants] : stored.participants
        meet.attendeeStatuses = stored.attendeeStatuses.map(
            (status) => meet.attendeeStatuses.find((shown) => shown.accountId === status.accountId) ?? status,
        )
        meet.participantStatuses = stored.participantStatuses?.map(
            (status) => meet.participantStatuses?.find((shown) => shown.groupPersonId === status.groupPersonId) ?? status,
        )
        if (this.meetDataCopyOriginal) {
            this.meetDataCopyOriginal.attendees = [...meet.attendees]
            this.meetDataCopyOriginal.participants = [...(meet.participants ?? [])]
        }
        // Whoever is taken off no longer votes or brings games.
        meet.gameVotes = stored.gameVotes
        meet.gameBringers = stored.gameBringers
        this.#refreshShownPlays()
        void this.loadSuggestions()
    }

    /**
     * After a refused change: loads the whole night again, with its group, if someone else had changed it. True if so.
     * `outOfDate`: refused because the person left the group, which the night itself does not show.
     */
    async #readNightIfChanged(meet: MeetWithAttendeesAndGamesType, outOfDate: boolean): Promise<boolean> {
        try {
            const night = await firstValueFrom(this.api.getSessionDetailsById(meet.id))
            if (this.meetData !== meet) return false
            if (
                !outOfDate &&
                night.status === meet.status &&
                invitedKey(night) === invitedKey(meet) &&
                playedKey(night) === playedKey(meet)
            )
                return false
            this.#hadGroupPeople ||= this.isGroupPersonSession
            await this.loadMeetDetails(meet.id, true)
            return true
        } catch {
            return false
        }
    }

    /** Gives focus back to the invite chip that saving disabled, unless focus has moved somewhere else meanwhile. */
    #refocusInviteChip(chip: HTMLElement): void {
        if (this.destroyRef.destroyed) return
        afterNextRender(
            () => {
                const active = document.activeElement
                if (chip.isConnected && (active === null || active === document.body)) chip.focus()
            },
            { injector: this.injector },
        )
    }

    #memberName(memberId: number): string {
        const member = this.groupData?.members.find((candidate) => candidate.id === memberId)
        return (
            member?.displayName ||
            member?.username ||
            this.groupPeople.find((candidate) => candidate.person.accountId === memberId)?.person.displayName ||
            $localize`:Stands for a member whose name is not known, in a button label such as Add this member to session attendees:this member`
        )
    }

    #groupPersonName(personId: number): string {
        return (
            this.groupPeople.find((candidate) => candidate.person.id === personId)?.person.displayName ??
            $localize`:Stands for a person whose name is not known, in a button label such as Add this person to session attendees:this person`
        )
    }

    async onClickGame(gameId: number): Promise<void> {
        if (!this.meetData || !this.canRunNight || this.isPersistingChanges) {
            return
        }

        const marking = !this.meetData.playedGames.includes(gameId)
        const players = this.isGroupPersonSession
            ? { participantPersonIds: this.getGameParticipantPersonIds(gameId) }
            : { participantIds: this.getGameParticipantIds(gameId) }
        await this.#savePlayedChange(
            (meet) => {
                meet.playedGames = meet.playedGames.filter((id) => id !== gameId)
                meet.playedGameParticipants = meet.playedGameParticipants.filter((game) => game.gameId !== gameId)
                meet.playedGamePersonParticipants = (meet.playedGamePersonParticipants ?? []).filter((game) => game.gameId !== gameId)
                if (!marking) return
                meet.playedGames.push(gameId)
                if (players.participantPersonIds)
                    meet.playedGamePersonParticipants.push({ gameId, participantIds: players.participantPersonIds })
                else meet.playedGameParticipants.push({ gameId, participantIds: players.participantIds ?? [] })
            },
            (meetId) => (marking ? this.api.markPlayedGame(meetId, gameId, players) : this.api.unmarkPlayedGame(meetId, gameId)),
            (night) => night.playedGames.includes(gameId) === marking,
            $localize`:Error on a game night's page when marking a game as played could not be saved:Could not save the played-game state. Your previous state was restored; try again.`,
        )
    }

    async toggleGameParticipant(gameId: number, memberId: number): Promise<void> {
        if (!this.meetData || !this.canRunNight || this.isPersistingChanges || !this.meetData.playedGames.includes(gameId)) return

        const currentParticipantIds = this.getGameParticipantIds(gameId)
        if (currentParticipantIds.includes(memberId) && currentParticipantIds.length === 1) {
            this.toastService.error(
                $localize`:Toast when you try to take the last player out of a played game:Keep at least one participant for each played game.`,
            )
            return
        }

        const played = !currentParticipantIds.includes(memberId)
        const participantIds = played ? [...currentParticipantIds, memberId] : currentParticipantIds.filter((id) => id !== memberId)
        await this.#savePlayedChange(
            (meet) => {
                meet.playedGameParticipants = [
                    ...meet.playedGameParticipants.filter((game) => game.gameId !== gameId),
                    { gameId, participantIds },
                ]
            },
            (meetId) => this.api.changeGamePlayer(meetId, gameId, { accountId: memberId, played }),
            (night) =>
                night.playedGames.includes(gameId) && playersOfGame(night.playedGameParticipants, gameId).includes(memberId) === played,
            $localize`:Error on a game night's page when who played a game could not be saved:Could not save the played-game participants. Your previous state was restored; try again.`,
            $localize`:Toast when who played a game on a game night could not be saved:Could not save the played game changes.`,
        )
    }

    async toggleGroupPersonGameParticipant(gameId: number, personId: number): Promise<void> {
        if (
            !this.meetData ||
            !this.isGroupPersonSession ||
            !this.canRunNight ||
            this.isPersistingChanges ||
            !this.meetData.playedGames.includes(gameId)
        )
            return

        const currentParticipantIds = this.getGameParticipantPersonIds(gameId)
        if (currentParticipantIds.includes(personId) && currentParticipantIds.length === 1) {
            this.toastService.error(
                $localize`:Toast when you try to take the last player out of a played game:Keep at least one participant for each played game.`,
            )
            return
        }

        const played = !currentParticipantIds.includes(personId)
        const participantIds = played ? [...currentParticipantIds, personId] : currentParticipantIds.filter((id) => id !== personId)
        await this.#savePlayedChange(
            (meet) => {
                meet.playedGamePersonParticipants = [
                    ...(meet.playedGamePersonParticipants ?? []).filter((game) => game.gameId !== gameId),
                    { gameId, participantIds },
                ]
            },
            (meetId) => this.api.changeGamePlayer(meetId, gameId, { groupPersonId: personId, played }),
            (night) =>
                night.playedGames.includes(gameId) &&
                playersOfGame(night.playedGamePersonParticipants, gameId).includes(personId) === played,
            $localize`:Error on a game night's page when who played a game could not be saved:Could not save the played-game participants. Your previous state was restored; try again.`,
            $localize`:Toast when who played a game on a game night could not be saved:Could not save the played game changes.`,
        )
    }

    // #region private methods

    #fromAccount(member: PublicUserType): SessionPerson {
        return {
            key: `a${member.id}`,
            accountId: member.id,
            personId: null,
            displayName: member.displayName || member.username,
            avatar: member.avatar,
            standing: 'member',
        }
    }

    #fromGroupPerson({ person }: GroupPersonWorkspaceType): SessionPerson {
        const linked = person.accountId === null ? undefined : this.groupData?.members.find((member) => member.id === person.accountId)
        const standing = person.standing ?? 'member'
        return {
            key: `p${person.id}`,
            accountId: person.accountId,
            personId: person.id,
            displayName: nameWithStanding(person.displayName, standing),
            standing,
            avatar: person.avatar ??
                linked?.avatar ?? {
                    type: 'initials',
                    initials: initialsOf(person.displayName),
                    backgroundColor: '#64748b',
                    iconName: null,
                    emoji: null,
                },
        }
    }

    /**
     * Shows one change to the games played or their players at once and sends only that change (#459): a list read
     * earlier would erase what others recorded since. The answer is the night as stored, so their games, players and
     * results show too. When it can't be saved the page goes back to what is stored, or to what it showed before if
     * that can't be read either.
     */
    async #savePlayedChange(
        show: (meet: MeetWithAttendeesAndGamesType) => void,
        send: (meetId: number) => Observable<MeetWithAttendeesAndGamesType>,
        isStored: (night: MeetWithAttendeesAndGamesType) => boolean,
        errorMessage: string,
        errorToast?: string,
    ): Promise<void> {
        const meet = this.meetData
        if (!meet) return

        this.actionError.set(null)
        const before = structuredClone({
            playedGames: meet.playedGames,
            playedGameParticipants: meet.playedGameParticipants,
            playedGamePersonParticipants: meet.playedGamePersonParticipants,
        })
        const resultsSaved = this.#resultsSaved.length
        // Changed on a copy, so what `before` and others hold stays as it was.
        meet.playedGames = [...meet.playedGames]
        meet.playedGameParticipants = [...meet.playedGameParticipants]
        show(meet)

        this.#gameChanges++
        this.isPersistingChanges = true
        try {
            const stored = await firstValueFrom(send(meet.id))
            if (this.meetData !== meet) return
            this.#showStoredGames(meet, stored, resultsSaved)
        } catch (error) {
            if (this.meetData !== meet) return
            Object.assign(meet, before)
            const read = await this.#readPlayedAgain(meet, resultsSaved, error)
            // It was saved after all: only its answer was lost, and the page now shows it.
            if (this.destroyRef.destroyed || (read && isStored(read.night))) return
            if (!read && isSaveOutcomeUnknown(error)) {
                this.actionError.set(
                    $localize`:Error on a game night's page when it is not known whether marking a game or a player was saved:We couldn’t confirm whether the change was saved. Reload the page to check.`,
                )
                return
            }
            this.actionError.set(read?.changed ? nightChangedMessage() : errorMessage)
            if (errorToast) this.toastService.error(errorToast)
        } finally {
            this.changeDetector.markForCheck()
            this.isPersistingChanges = false
        }
    }

    /**
     * Reads the night again after a change that wasn't saved, or may have been. Answers it, and whether it is not as the
     * page had it; null when it can't be read.
     */
    async #readPlayedAgain(
        meet: MeetWithAttendeesAndGamesType,
        resultsSaved: number,
        error: unknown,
    ): Promise<{ night: MeetWithAttendeesAndGamesType; changed: boolean } | null> {
        try {
            const night = await firstValueFrom(this.api.getSessionDetailsById(meet.id))
            if (this.meetData !== meet) return { night, changed: true }
            if (night.status !== meet.status || invitedKey(night) !== invitedKey(meet)) {
                // Finished meanwhile, or with other people invited: more of the page changes than its games.
                await this.loadMeetDetails(meet.id)
                return { night, changed: true }
            }
            const changed = playedKey(night) !== playedKey(meet)
            this.#showStoredGames(meet, night, resultsSaved)
            // Refused perhaps because its plays are now kept one by one: with them read, the page offers their editor instead.
            if (error instanceof HttpErrorResponse && error.status === 409) await this.#refreshRecording()
            return { night, changed: changed || this.requiresRecordingEditor }
        } catch {
            return null
        }
    }

    /**
     * Takes the played games, their players and their results from the night as stored. Not the answers or who was
     * there: those save on their own and may be changing.
     */
    #showStoredGames(meet: MeetWithAttendeesAndGamesType, stored: MeetWithAttendeesAndGamesType, resultsSaved: number): void {
        meet.playedGames = [...stored.playedGames]
        meet.skippedGames = [...stored.skippedGames]
        meet.playedGameParticipants = stored.playedGameParticipants
        meet.playedGamePersonParticipants = stored.playedGamePersonParticipants
        // Results saved from this page meanwhile are newer than the ones just read; the rest are as stored.
        const mine = new Set(this.#resultsSaved.slice(resultsSaved))
        meet.gameResults = [
            ...(stored.gameResults ?? []).filter((game) => !mine.has(game.gameId)),
            ...(meet.gameResults ?? []).filter((game) => mine.has(game.gameId) && stored.playedGames.includes(game.gameId)),
        ]
        const offTheShortlist = new Set([...stored.playedGames, ...stored.skippedGames])
        meet.plannedGames = meet.plannedGames.filter((gameId) => !offTheShortlist.has(gameId))
        // Edits to the shortlist not saved yet stay, without the games that just left it.
        this.plannedGameIdsDraft = this.plannedGameIdsDraft.filter((gameId) => !offTheShortlist.has(gameId))

        // Update the original copy for future comparisons after the server confirms the canonical state.
        this.meetDataCopyOriginal = structuredClone(meet)
        this.#refreshShownPlays()
        // Someone else may have marked a game this page has not read: a friend's, added to their shelf tonight.
        const version = this.loadVersion
        const current = () => version === this.loadVersion && !this.destroyRef.destroyed
        void this.#addGamesOutsideGroup([...meet.plannedGames, ...meet.playedGames, ...meet.skippedGames], current)
            .catch(() => undefined)
            .then(() => {
                if (current()) this.changeDetector.markForCheck()
            })
    }
}

/** The API answered that the change can't be made: what the page shows may be out of date. */
function isRefused(error: unknown): error is HttpErrorResponse {
    return error instanceof HttpErrorResponse && (error.status === 400 || error.status === 409)
}

function nightChangedMessage(): string {
    return $localize`:Error on a game night's page when marking a game or a player could not be saved because someone else changed the night:The game night changed meanwhile. You now see what is saved.`
}

/** Everyone invited, whatever the order. */
function invitedKey(night: MeetWithAttendeesAndGamesType): string {
    const sorted = (ids: Array<number> | undefined) => [...(ids ?? [])].sort((a, b) => a - b)
    return JSON.stringify([sorted(night.attendees), sorted(night.participants)])
}

function playersOfGame(games: MeetWithAttendeesAndGamesType['playedGameParticipants'] | undefined, gameId: number): Array<number> {
    return [...(games?.find((game) => game.gameId === gameId)?.participantIds ?? [])].sort((a, b) => a - b)
}

/** The played games in order, each with its players, to tell whether two readings of a night say the same. */
function playedKey(night: MeetWithAttendeesAndGamesType): string {
    return JSON.stringify(
        night.playedGames.map((gameId) => [
            gameId,
            playersOfGame(night.playedGameParticipants, gameId),
            playersOfGame(night.playedGamePersonParticipants, gameId),
        ]),
    )
}

function inviteAddLabel(name: string): string {
    return $localize`:Accessible name of a person's button in the invite list of a game night:Add ${name}:name: to session attendees`
}

function inviteLastLabel(name: string): string {
    return $localize`:Accessible name of the button of the only person invited to a game night, which cannot be removed:Keep ${name}:name: as the session attendee`
}

function invitePlayedLabel(name: string): string {
    return $localize`:Accessible name of the button of a person invited to a game night who played a game, so cannot be removed:Keep ${name}:name: as an attendee because they are recorded for a played game`
}

function inviteRemoveLabel(name: string): string {
    return $localize`:Accessible name of a person's button in the invite list of a game night:Remove ${name}:name: from session attendees`
}

function statusToast(status: 'active' | 'completed' | 'cancelled'): string {
    if (status === 'active') return $localize`:Toast after starting a game night:Session marked as active.`
    if (status === 'completed') return $localize`:Toast after finishing a game night:Session marked as completed.`
    return $localize`:Toast after cancelling a game night:Session marked as cancelled.`
}

function initialsOf(name: string): string {
    return name
        .split(/\s+/)
        .filter(Boolean)
        .map((word) => word[0])
        .join('')
        .slice(0, 2)
        .toUpperCase()
}
