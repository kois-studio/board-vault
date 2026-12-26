import { CommonModule } from '@angular/common'
import { afterNextRender, Component, computed, DestroyRef, effect, Injector, inject, signal, untracked } from '@angular/core'
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop'
import { ActivatedRoute, Router, RouterLink } from '@angular/router'
import { firstValueFrom, map } from 'rxjs'
import { Api } from '../../api/api'
import type {
    GameCompleteType,
    GroupAcquisitionEntryType,
    GroupCollectionPersonType,
    GroupCollectionType,
    GroupInsightsType,
    GroupPersonPreferenceType,
    GroupPersonWorkspaceType,
    GroupShelfType,
    GroupStandingType,
    HistoryRecordType,
    PublicUserType,
} from '../../api/api.types'
import { GroupActivityFeedComponent } from '../../components/group-activity-feed/group-activity-feed.component'
import { HistoryEntryComponent, type HistoryEntryView } from '../../components/history-entry/history-entry.component'
import { ImageProfileComponent } from '../../components/image-profile/image-profile.component'
import { PeopleFacesComponent, type PersonFace } from '../../components/people-faces/people-faces.component'
import { SkeletonGroupPageComponent } from '../../components/skeletons/skeleton-group-page/skeleton-group-page.component'
import { SkeletonRecentSessionsComponent } from '../../components/skeletons/skeleton-recent-sessions/skeleton-recent-sessions.component'
import { SkeletonStandingsComponent } from '../../components/skeletons/skeleton-standings/skeleton-standings.component'
import { ToastService } from '../../components/toast/toast.service'
import { ASYNC } from '../../components/ui/async/async.component'
import { ButtonComponent } from '../../components/ui/button/button.component'
import { ContainerWrapperComponent } from '../../components/ui/container-wrapper/container-wrapper.component'
import { DialogDirective } from '../../components/ui/dialog/dialog.directive'
import { GameFactsComponent } from '../../components/ui/game-facts/game-facts.component'
import { IconComponent } from '../../components/ui/icon/icon.component'
import { ImageBackgroundComponent } from '../../components/ui/image-background/image-background.component'
import { InPageLinkDirective } from '../../components/ui/in-page-link/in-page-link.directive'
import { PageHeaderComponent } from '../../components/ui/page-header/page-header.component'
import { ReviewDisplayComponent } from '../../components/ui/review-display/review-display.component'
import { isFirstLoad, loadingState, type ResourceState, readyState } from '../../core/async/resource-state'
import { formatList, formatNumber, intlLocale } from '../../core/i18n/format'
import { CustomDatePipe } from '../../core/pipes/customDate.pipe'
import { GameTitlePipe } from '../../core/pipes/game-title.pipe'
import { DataService } from '../../core/services/data.service'
import { isSaveOutcomeUnknown } from '../../core/utils/apiUnavailable'
import { attendeeNames, formatAttendeeSummary } from '../../core/utils/formatAttendeeSummary'
import { gameCoverAlt, gameTitle } from '../../core/utils/gameTitle'
import { groupGameCount, groupPeopleCount } from '../../core/utils/groupCounts'
import { withShelf } from '../../core/utils/groupShelf'
import { toHistoryEntryView } from '../../core/utils/historyEntryView'
import { formatWinners, historyWinnerNames, mergeHistoryParticipants } from '../../core/utils/historyParticipants'
import { initialsAvatar } from '../../core/utils/initialsAvatar'
import { isPlainName } from '../../core/utils/plainName'
import { sessionDateParts, upcomingState } from '../../core/utils/sessionTiming'
import { DISPLAY_NAME_MAX_LENGTH } from '../../core/utils/shortName'
import { GroupViewService } from './group-view.service'

type GroupLibraryContext = {
    ownerNames: Array<string>
    /** Who owns it, as faces on the card (#392). */
    owners: Array<PersonFace>
    playCount: number
}

export function shouldShowFirstGroupSetup(input: {
    memberCount: number
    gameCount: number
    historyCount: number
    hasUpcomingSession: boolean
    historyLoading: boolean
    historyError: boolean
    /** Your game nights have not loaded, or could not be: an open night may be there (#260). */
    sessionsUnknown?: boolean
}): boolean {
    if (input.historyLoading || input.historyError || input.sessionsUnknown) return false

    return input.memberCount <= 1 && input.gameCount === 0 && input.historyCount === 0 && !input.hasUpcomingSession
}

@Component({
    imports: [
        GameTitlePipe,
        GroupActivityFeedComponent,
        GameFactsComponent,
        RouterLink,
        ContainerWrapperComponent,
        CommonModule,
        CustomDatePipe,
        ImageBackgroundComponent,
        IconComponent,
        ImageProfileComponent,
        ButtonComponent,
        DialogDirective,
        SkeletonGroupPageComponent,
        SkeletonRecentSessionsComponent,
        SkeletonStandingsComponent,
        ...ASYNC,
        PageHeaderComponent,
        InPageLinkDirective,
        ReviewDisplayComponent,
        HistoryEntryComponent,
        PeopleFacesComponent,
    ],
    templateUrl: 'group-view.component.html',
    styleUrls: ['group-view.component.scss'],
})
export class GroupViewComponent {
    private readonly api = inject(Api)
    private readonly router = inject(Router)
    private readonly route = inject(ActivatedRoute)
    private readonly dataService = inject(DataService)
    private readonly groupViewService = inject(GroupViewService)
    private readonly toastService = inject(ToastService)
    /**
     * The group in the address. Angular keeps this page when only the id changes (the group
     * switcher), so it is read as a signal: a one-time snapshot would keep showing the first group.
     */
    private readonly routeGroupId = toSignal(this.route.paramMap.pipe(map((params) => Number.parseInt(params.get('groupId') || '', 10))), {
        requireSync: true,
    })
    /** A section to open on, `/groups/1#library` from Home's group card. */
    private readonly routeFragment = toSignal(this.route.fragment, { initialValue: null })
    private readonly injector = inject(Injector)
    private readonly destroyRef = inject(DestroyRef)
    private scrolledToFragment: string | null = null

    // --------------------------------------------------------------------------
    //        Services signals
    // --------------------------------------------------------------------------
    // dataService
    public readonly currentUser$ = this.dataService.currentUser
    public readonly userGroups$ = this.dataService.userGroups
    /** The group's shelf (#262) is on its way, or could not be read; what is shown stays while it is read again. */
    private readonly shelfLoading = signal(false)
    private readonly shelfError = signal(false)
    /** Which group and which revision of the shelves the page shows, so it is read once per change. */
    private shelfKey: string | null = null
    /** The shelf last read, so a change to the group itself (a name, someone leaving) shows at once. */
    private shelf: { groupId: number; shelf: GroupShelfType } | null = null
    private shelfVersion = 0

    /** Only a failure with nothing to show: a failed refresh keeps the page (#260). */
    public readonly userGroupsError = computed(() => {
        const state = this.dataService.userGroupsState()
        return (state.status === 'error' && state.value === undefined) || (this.shelfError() && !this.groupData$())
    })
    public readonly userMeets$ = this.dataService.userMeets
    public readonly invitationsGroupIndex$ = this.dataService.invitationsGroupIndex
    public readonly groupHistoryByGroupId$ = this.dataService.groupHistoryByGroupId
    /** The page skeleton is for the first load only: a refresh keeps the page as it is (#260). */
    public readonly isLoadingGroups = computed(
        () => isFirstLoad(this.dataService.userGroupsState()) || (this.shelfLoading() && !this.groupData$()),
    )

    // groupViewService
    public readonly groupData$ = this.groupViewService.groupData
    public readonly pageTitle = computed(
        () => this.groupData$()?.name ?? $localize`:Title of the group page while the group loads or is missing:Group home`,
    )
    public readonly playerCount$ = this.groupViewService.playerCount
    public readonly PLAYER_COUNTS = [2, 3, 4, 5, 6]
    public readonly avgReviewsIndexComputed = this.groupViewService.avgReviewsIndexComputed
    public readonly formatList = formatList

    /** Averages are stored out of 10 and shown out of 5, as on the game page. */
    public outOfFive(review: number): string {
        return formatNumber(review / 2, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
    }
    public readonly totalUniqueGamesComputed = this.groupViewService.totalUniqueGamesComputed
    // Group pulse: everyone in the group, with or without an account, as on Home.
    public readonly dateParts = sessionDateParts
    public readonly groupPeopleCount = groupPeopleCount
    public readonly groupGameCount = groupGameCount

    // --------------------------------------------------------------------------
    //        Component props
    // --------------------------------------------------------------------------
    public readonly isLoading = signal(false)
    public readonly groupHistoryError = signal(false)
    public readonly groupHistory$ = signal<Array<HistoryRecordType>>([])
    /** The group and history revision last read, so other changes on the page do not read it again. */
    private historyKey: string | null = null
    private historyVersion = 0
    public readonly acquisitionBoard$ = signal<Array<GroupAcquisitionEntryType>>([])
    public readonly insights$ = signal<GroupInsightsType | null>(null)
    public readonly insightsError = signal(false)
    /** Everyone's games and their approximate worth; null until loaded, or when it could not be. */
    public readonly collection$ = signal<GroupCollectionType | null>(null)
    public readonly collectionLoading = signal(false)
    public readonly collectionError = signal(false)
    private collectionRequest = 0
    private activeInsightsGroupId: number | null = null
    public readonly acquisitionBoardLoading = signal(false)
    public readonly acquisitionBoardError = signal(false)
    public readonly acquisitionMutationGameId = signal<number | null>(null)
    public readonly acquisitionDecisionMutationGameId = signal<number | null>(null)
    public readonly acquisitionMutationErrors = signal<Record<number, string>>({})
    public readonly acquisitionDecisionErrors = signal<Record<number, string>>({})
    public readonly groupPeople$ = signal<Array<GroupPersonWorkspaceType>>([])
    public readonly groupPersonCatalog$ = signal<Array<GameCompleteType>>([])
    public readonly groupPeopleLoading = signal(false)
    public readonly groupPeopleError = signal(false)
    public readonly includeArchivedGroupPeople = signal(false)
    public readonly newGroupPersonName = signal('')
    public readonly groupPersonMutationId = signal<number | null>(null)
    /** The last change in a person's games editor that did not go through (#242), shown under its row. */
    public readonly groupPersonSaveError = signal<{ personId: number; gameId: number; maybeSaved: boolean } | null>(null)
    public readonly isLeaveDialogOpen = signal(false)
    public readonly isLeavingGroup = signal(false)

    /** The person an invitation suggested to you, while you are not one of the group's people yet (#278). */
    public readonly claimableGroupPersonComputed = computed(
        () => this.groupPeople$().find((person) => person.claimable && person.suggested) ?? null,
    )
    /** Whether you may say "this is me" about someone without an account (#278). */
    public readonly canChooseGroupPersonComputed = computed(() => this.groupPeople$().some((person) => person.claimable))
    /** The people list: members who left or deleted their account show only with the archived people (ADR-0018). */
    public readonly visibleGroupPeopleComputed = computed(() =>
        this.groupPeople$().filter(
            (person) =>
                person.person.kind === 'placeholder' ||
                (person.person.standing ?? 'member') === 'member' ||
                this.includeArchivedGroupPeople(),
        ),
    )
    public readonly currentUserHasGroupPersonComputed = computed(() => {
        const userId = this.currentUser$()?.id
        return (
            userId !== undefined &&
            this.groupPeople$().some((person) => person.person.accountId === userId && person.person.kind === 'linked')
        )
    })
    public readonly groupPersonAvailableGamesComputed = computed(() => {
        const games = new Map<number, GameCompleteType>()
        for (const game of this.totalUniqueGamesComputed()) games.set(game.id, game)
        for (const game of this.groupPersonCatalog$()) games.set(game.id, game)
        return [...games.values()]
    })
    private activeSelectionGroupId: number | null = null
    private activeAcquisitionGroupId: number | null = null
    private activePeopleGroupId: number | null = null

    // --------------------------------------------------------------------------
    //        Computed
    // --------------------------------------------------------------------------
    public readonly sortedGroupHistoryComputed = computed(() => {
        return [...this.groupHistory$()].sort((a, b) => new Date(b.meetData.meetDate).getTime() - new Date(a.meetData.meetDate).getTime())
    })

    public readonly recentGroupHistoryComputed = computed(() => this.sortedGroupHistoryComputed().slice(0, 3))

    public readonly upcomingMeetingsComputed = computed(() => {
        const groupId = this.groupData$()?.id
        if (!groupId) return []

        // A night running now comes first, then the planned ones, soonest first. A planned or started night
        // that is over is waiting for results (Play › Upcoming), not the next one (#96).
        const order = { live: 0, planned: 1 } as const
        return this.userMeets$()
            .map((meet) => ({ meet, state: upcomingState(meet) }))
            .filter(
                (entry): entry is { meet: (typeof entry)['meet']; state: 'live' | 'planned' } =>
                    entry.meet.groupId === groupId && (entry.state === 'live' || entry.state === 'planned'),
            )
            .sort((a, b) => order[a.state] - order[b.state] || new Date(a.meet.meetDate).getTime() - new Date(b.meet.meetDate).getTime())
            .map(({ meet }) => meet)
    })

    public readonly nextMeetingComputed = computed(() => this.upcomingMeetingsComputed()[0] ?? null)

    /** Your game nights could not be loaded and none are known: no "Nothing planned yet" then (#260). */
    private readonly meetsUnknown = computed(() => {
        const state = this.dataService.userMeetsState()
        return state.status === 'loading' || (state.status === 'error' && state.value === undefined)
    })

    /**
     * The next game night as one state (#260): "Nothing planned yet" only once your game nights have loaded. A
     * refresh, or a failed one, keeps what is shown without a note, which would not read on the primary card.
     */
    public readonly nextMeetingState = computed<ResourceState<ReturnType<typeof this.nextMeetingComputed>>>(() => {
        const state = this.dataService.userMeetsState()
        if (state.status === 'loading') return loadingState()
        if (state.status === 'error' && state.value === undefined) return { status: 'error', value: undefined, error: state.error }
        return readyState(this.nextMeetingComputed())
    })

    /** Recent game nights (#260): a skeleton while they load, never "starts here" for nights that could not load. */
    public readonly historyState = computed<ResourceState<Array<HistoryRecordType>>>(() => {
        if (this.groupHistoryError()) return { status: 'error', value: undefined, error: true }
        if (this.isLoading()) return loadingState()
        return readyState(this.groupHistory$())
    })

    /** Standings and stats (#260). */
    public readonly insightsState = computed<ResourceState<GroupInsightsType>>(() => {
        if (this.insightsError()) return { status: 'error', value: undefined, error: true }
        const insights = this.insights$()
        return insights ? readyState(insights) : loadingState()
    })

    /** A group with nothing to rank yet shows no Standings section, once that is known (#260). */
    public readonly hidesInsights = computed(() => {
        const state = this.insightsState()
        return state.status === 'ready' && state.value.sessions === 0 && state.value.neverPlayedCount === 0
    })

    /** The collection worth and who brings what (#260). */
    public readonly collectionState = computed<ResourceState<GroupCollectionType>>(() => {
        if (this.collectionError()) return { status: 'error', value: undefined, error: true }
        const collection = this.collection$()
        return collection && !this.collectionLoading() ? readyState(collection) : loadingState()
    })

    /** Any night not finished yet, including one waiting for results: the group is already under way. */
    public readonly hasOpenSessionComputed = computed(() => {
        const groupId = this.groupData$()?.id
        return this.userMeets$().some((meet) => meet.groupId === groupId && upcomingState(meet) !== null)
    })

    public readonly needsFirstGroupSetup = computed(() => {
        const group = this.groupData$()
        if (!group) return false

        return shouldShowFirstGroupSetup({
            memberCount: group.members.length,
            gameCount: this.totalUniqueGamesComputed().length,
            historyCount: this.groupHistory$().length,
            hasUpcomingSession: this.hasOpenSessionComputed(),
            historyLoading: this.isLoading(),
            historyError: this.groupHistoryError(),
            sessionsUnknown: this.meetsUnknown(),
        })
    })

    public readonly mostPlayedGamesComputed = computed(() => {
        const games = new Map<number, { gameData: GameCompleteType; sessionCount: number; playerCount: number }>()
        for (const record of this.groupHistory$()) {
            for (const playedGame of record.gamesPlayed) {
                const existing = games.get(playedGame.gameData.id)
                const participantCount = mergeHistoryParticipants(playedGame.playedBy, playedGame.playedByPeople).length
                if (existing) {
                    existing.sessionCount += 1
                    existing.playerCount += participantCount
                } else {
                    games.set(playedGame.gameData.id, {
                        gameData: playedGame.gameData,
                        sessionCount: 1,
                        playerCount: participantCount,
                    })
                }
            }
        }
        return [...games.values()]
            .sort((a, b) => b.sessionCount - a.sessionCount || b.playerCount - a.playerCount || a.gameData.id - b.gameData.id)
            .slice(0, 5)
    })

    public readonly recentlyPlayedGamesComputed = computed(() => {
        const games = new Map<number, { gameData: GameCompleteType; lastPlayedAt: string; participantCount: number }>()
        for (const record of this.sortedGroupHistoryComputed()) {
            for (const playedGame of record.gamesPlayed) {
                if (!games.has(playedGame.gameData.id)) {
                    games.set(playedGame.gameData.id, {
                        gameData: playedGame.gameData,
                        lastPlayedAt: record.meetData.meetDate,
                        participantCount: mergeHistoryParticipants(playedGame.playedBy, playedGame.playedByPeople).length,
                    })
                }
            }
        }

        return [...games.values()].slice(0, 5)
    })

    public readonly revisitGamesComputed = computed(() => {
        const recentlyPlayedIds = new Set(
            this.recentlyPlayedGamesComputed()
                .slice(0, 3)
                .map((game) => game.gameData.id),
        )
        return this.mostPlayedGamesComputed()
            .filter((game) => !recentlyPlayedIds.has(game.gameData.id))
            .slice(0, 5)
    })

    public readonly groupLibraryContextComputed = computed<Record<number, GroupLibraryContext>>(() => {
        const context: Record<number, GroupLibraryContext> = {}

        const owners = [
            ...(this.groupData$()?.members ?? []).map((member) => ({
                key: `account:${member.id}`,
                name: member.displayName || member.username,
                avatar: member.avatar,
                games: member.games,
            })),
            ...(this.groupData$()?.placeholders ?? []).map((person) => ({
                key: `person:${person.id}`,
                name: person.displayName,
                avatar: person.avatar,
                games: person.games,
            })),
        ]
        const empty = (): GroupLibraryContext => ({ ownerNames: [], owners: [], playCount: 0 })

        for (const owner of owners) {
            for (const game of owner.games) {
                const existing = context[game.id] ?? empty()
                if (!existing.ownerNames.includes(owner.name)) {
                    existing.ownerNames.push(owner.name)
                    existing.owners.push({ key: owner.key, name: owner.name, avatar: owner.avatar })
                }
                context[game.id] = existing
            }
        }

        for (const record of this.groupHistory$()) {
            for (const playedGame of record.gamesPlayed) {
                const existing = context[playedGame.gameData.id] ?? empty()
                existing.playCount += 1
                context[playedGame.gameData.id] = existing
            }
        }

        return context
    })

    /** Who owns a game in the library, for screen readers and the faces' tooltip. */
    public ownedByLabel(ownerNames: Array<string>): string {
        // Named `names`, as the landing's message: one message, one translation.
        const names = formatList(ownerNames)
        return $localize`:Who owns a game in the group's library; the placeholder is a list of names:Owned by ${names}:names:`
    }

    /** The name of the link from a library game's play count to its nights in History. */
    public playedNightsLabel(game: GameCompleteType): string {
        return $localize`:Accessible name of the link on a game in the group's library that opens History filtered to that game; the placeholder is the game title:See the nights ${gameTitle(game)}:title: was played`
    }

    /** Never-played games with the group's rating, best first; an older API sends them unrated (#390). */
    public neverPlayedRated(insights: GroupInsightsType): NonNullable<GroupInsightsType['neverPlayedRated']> {
        return insights.neverPlayedRated ?? insights.neverPlayed.map((gameData) => ({ gameData, rating: null, ratings: 0 }))
    }

    /** A recorded night as the History card shows it (#390). */
    public toHistoryEntry(record: HistoryRecordType): HistoryEntryView {
        return toHistoryEntryView(record, { groupName: '', currentUserId: this.currentUser$()?.id })
    }

    public getAttendeeSummary(attendees: Array<PublicUserType>, people: HistoryRecordType['attendedByPeople'] = []): string {
        // Older sessions list the same people as accounts and as group people: count each once.
        return formatAttendeeSummary(mergeHistoryParticipants(attendees, people))
    }

    public getWinners(game: HistoryRecordType['gamesPlayed'][number]): string {
        return formatWinners(historyWinnerNames(game))
    }

    public getPlayerCount(game: HistoryRecordType['gamesPlayed'][number]): number {
        return mergeHistoryParticipants(game.playedBy, game.playedByPeople).length
    }

    public readonly isGroupOwnerComputed = computed(() => {
        if (!this.groupData$() || !this.currentUser$()) {
            return false
        }
        return this.groupData$()?.createdBy === this.currentUser$()?.id
    })

    constructor() {
        this.dataService.use(['groups', 'groupInvitations', 'meets'])
        // Scroll to the section once what sits above it has loaded, so it does not move away again.
        effect(() => {
            const fragment = this.routeFragment()
            if (!fragment || !this.groupData$() || this.isLoading() || this.collectionLoading() || isFirstLoad(this.insightsState())) return
            const key = `${this.routeGroupId()}#${fragment}`
            if (this.scrolledToFragment === key) return
            this.scrolledToFragment = key
            afterNextRender(
                {
                    read: () => {
                        document.getElementById(fragment)?.scrollIntoView()
                        if (fragment === 'people') document.getElementById('new-group-person-name')?.focus({ preventScroll: true })
                    },
                },
                { injector: this.injector },
            )
        })

        effect(() => {
            const currentUser = this.currentUser$()
            const groupId = this.routeGroupId()
            const group = this.userGroups$().find((group) => group.id === groupId)

            if (this.activeSelectionGroupId !== groupId) {
                this.activeSelectionGroupId = groupId
                this.activeAcquisitionGroupId = null
                this.groupData$.set(null)
                this.groupHistory$.set([])
                this.groupHistoryError.set(false)
                this.historyKey = null
                this.historyVersion++
                // The previous group's loads no longer finish here (isShowing); this group's loads set them again.
                this.isLoading.set(false)
                this.acquisitionBoardLoading.set(false)
                this.groupPeopleLoading.set(false)
                this.acquisitionBoard$.set([])
                this.acquisitionBoardError.set(false)
                this.insights$.set(null)
                this.insightsError.set(false)
                this.collection$.set(null)
                this.collectionLoading.set(false)
                this.collectionError.set(false)
                this.activeInsightsGroupId = null
                this.groupPeople$.set([])
                this.groupPeopleError.set(false)
                this.activePeopleGroupId = null
            }

            if (Number.isNaN(groupId) || !currentUser || !group) {
                this.groupData$.set(null)
                this.shelfKey = null
                this.shelfLoading.set(false)
                this.shelfError.set(false)
                return
            }

            // The group with its games: its shelf, read again when your groups or games load again (#262).
            this.loadShelf(groupId, this.dataService.groupShelvesRevision())

            if (this.activeAcquisitionGroupId !== groupId) {
                this.activeAcquisitionGroupId = groupId
                this.loadAcquisitionBoard(groupId)
            }

            if (this.activeInsightsGroupId !== groupId) {
                this.activeInsightsGroupId = groupId
                this.loadInsights(groupId)
                this.loadCollection(groupId)
            }

            if (this.activePeopleGroupId !== groupId) {
                this.activePeopleGroupId = groupId
                this.loadGroupPeople(groupId)
            }

            // The group's history: what is kept shows at once, and each visit, or change to your history, reads it again.
            const kept = this.groupHistoryByGroupId$()[groupId]
            const historyKey = this.historyKeyOf(groupId, this.dataService.userHistoryRevision())

            if (kept !== undefined) {
                this.groupHistoryError.set(false)
                this.groupHistory$.set(kept)
            }
            if (this.historyKey !== historyKey) {
                this.loadGroupHistory(currentUser.id, groupId, kept !== undefined)
            }
        })
    }

    private loadShelf(groupId: number, revision: number): void {
        const key = `${groupId}:${revision}`
        if (this.shelfKey === key) {
            const group = this.userGroups$().find((candidate) => candidate.id === groupId)
            if (group && this.shelf?.groupId === groupId) this.groupData$.set(withShelf(group, this.shelf.shelf))
            return
        }
        this.shelfKey = key
        const version = ++this.shelfVersion
        this.shelfLoading.set(true)
        this.shelfError.set(false)
        this.dataService.groupShelf(groupId).then(
            (shelf) => {
                if (version !== this.shelfVersion) return
                this.shelfLoading.set(false)
                this.shelf = { groupId, shelf }
                const group = this.userGroups$().find((candidate) => candidate.id === groupId)
                this.groupData$.set(group ? withShelf(group, shelf) : null)
            },
            () => {
                if (version !== this.shelfVersion) return
                this.shelfLoading.set(false)
                this.shelfError.set(true)
                // Retry reads it again.
                this.shelfKey = null
            },
        )
    }

    public retryGroupHistory(): void {
        const currentUser = this.currentUser$()
        const groupId = this.routeGroupId()
        if (!currentUser || Number.isNaN(groupId)) return

        this.loadGroupHistory(currentUser.id, groupId)
    }

    /** Your game nights, behind the next one on this page. */
    public retryMeets(): void {
        this.dataService.refreshUserMeets()
    }

    public retryGroups(): void {
        this.dataService.refreshUserGroups()
    }

    public retryAcquisitionBoard(): void {
        const groupId = this.groupData$()?.id
        if (!groupId) return

        this.loadAcquisitionBoard(groupId)
    }

    public retryGroupPeople(): void {
        const groupId = this.groupData$()?.id
        if (groupId) this.loadGroupPeople(groupId)
    }

    public toggleArchivedGroupPeople(): void {
        const groupId = this.groupData$()?.id
        if (!groupId) return
        this.includeArchivedGroupPeople.update((value) => !value)
        this.loadGroupPeople(groupId)
    }

    public retryGroupPersonCatalog(): void {
        const groupId = this.groupData$()?.id
        if (groupId) this.loadGroupPersonCatalog(groupId)
    }

    public async addGroupPerson(): Promise<void> {
        const groupId = this.groupData$()?.id
        const displayName = this.newGroupPersonName().trim()
        if (!groupId || !this.isGroupOwnerComputed() || !displayName || this.groupPersonMutationId()) return
        if (!isPlainName(displayName)) {
            this.toastService.error(
                $localize`:Error under a name field with characters a name can't have, such as long lines or invisible characters:Use letters, numbers, emoji and ordinary punctuation; lines and invisible characters aren’t allowed.`,
            )
            return
        }

        this.groupPersonMutationId.set(-1)
        try {
            await firstValueFrom(this.api.createGroupPerson(groupId, displayName))
            this.newGroupPersonName.set('')
            this.toastService.success(
                $localize`:Toast after adding a person without an account to a group:${displayName}:name: was added to the group.`,
            )
            this.loadGroupPeople(groupId)
            // The library and the group's counts come from the groups overview.
            this.dataService.refreshUserGroups()
        } catch {
            this.toastService.error($localize`:Toast when a person could not be added to a group:Could not add this person to the group.`)
        } finally {
            this.groupPersonMutationId.set(null)
        }
    }

    public async archiveGroupPerson(person: GroupPersonWorkspaceType): Promise<void> {
        const groupId = this.groupData$()?.id
        if (!groupId || !this.isGroupOwnerComputed() || this.groupPersonMutationId()) return

        this.groupPersonMutationId.set(person.person.id)
        try {
            const nextStatus = person.person.status === 'archived' ? 'active' : 'archived'
            await firstValueFrom(this.api.updateGroupPerson(groupId, person.person.id, { status: nextStatus }))
            this.toastService.success(
                nextStatus === 'active'
                    ? $localize`:Toast after bringing back an archived person of a group:The group person was restored.`
                    : $localize`:Toast after archiving a person of a group:The group person was archived.`,
            )
            this.loadGroupPeople(groupId)
            this.dataService.refreshUserGroups()
        } catch {
            this.toastService.error(
                $localize`:Toast when a person of a group could not be archived or restored:Could not archive this group person.`,
            )
        } finally {
            this.groupPersonMutationId.set(null)
        }
    }

    public ownsGroupPersonGame(person: GroupPersonWorkspaceType, gameId: number): boolean {
        return person.ownership.some((ownership) => ownership.gameId === gameId && ownership.status === 'asserted')
    }

    public getGroupPersonOwnershipStatus(
        person: GroupPersonWorkspaceType,
        gameId: number,
    ): GroupPersonWorkspaceType['ownership'][number]['status'] | null {
        return person.ownership.find((ownership) => ownership.gameId === gameId)?.status ?? null
    }

    public getGroupPersonOwnershipSource(person: GroupPersonWorkspaceType, gameId: number): string | null {
        const source = person.ownership.find((ownership) => ownership.gameId === gameId)?.source
        if (source === 'account_collection')
            return $localize`:Where a game on a group person's list comes from, under the game in the group page's editor:synced from linked collection`
        if (source === 'claimed_import')
            return $localize`:Where a game on a group person's list comes from, under the game in the group page's editor:accepted during claim`
        if (source === 'placeholder_setup')
            return $localize`:Where a game on a group person's list comes from, under the game in the group page's editor:entered by a member`
        return null
    }

    // One person's game editor open at a time, with a title filter.
    public readonly editingGroupPersonId = signal<number | null>(null)
    public readonly groupPersonGameFilter = signal('')

    public toggleGroupPersonEditor(personId: number): void {
        this.groupPersonGameFilter.set('')
        this.groupPersonSaveError.set(null)
        this.editingGroupPersonId.update((current) => (current === personId ? null : personId))
    }

    /** Games this person owns, by title, for the compact card. */
    public getGroupPersonOwnedGames(person: GroupPersonWorkspaceType): Array<GameCompleteType> {
        const owned = new Set(person.ownership.filter((ownership) => ownership.status === 'asserted').map((ownership) => ownership.gameId))
        return this.groupPersonAvailableGamesComputed().filter((game) => owned.has(game.id))
    }

    /** The Edit button's name for screen readers, with whose games it edits. */
    public editPersonLabel(name: string): string {
        return $localize`:Accessible name of the Edit button on a person of the group page; the placeholder is their name:Edit ${name}:name:’s games and preferences`
    }

    /** On a game someone else added for a member: it is not on their own shelf. */
    public addedByGroupLabel(): string {
        return $localize`:On a game in a member's games on the group page that someone else added; it is not on their own shelf:Added by the group, not on their shelf`
    }

    /** A game someone else added for a member with an account: it is not on their own shelf (#390). */
    public isAddedByGroup(person: GroupPersonWorkspaceType, gameId: number): boolean {
        if (person.person.kind !== 'linked') return false
        const sources = person.ownership.filter((ownership) => ownership.gameId === gameId && ownership.status === 'asserted')
        // Not on their shelf, and someone other than them said so.
        return (
            sources.length > 0 &&
            sources.every(
                (ownership) => ownership.source !== 'account_collection' && ownership.enteredByAccountId !== person.person.accountId,
            )
        )
    }

    /** Editor rows: filtered by title, games with something recorded first. */
    public getGroupPersonEditorGames(person: GroupPersonWorkspaceType): Array<GameCompleteType> {
        const query = this.groupPersonGameFilter().trim().toLowerCase()
        const recorded = (gameId: number) =>
            this.getGroupPersonOwnershipStatus(person, gameId) !== null || this.getGroupPersonPreference(person, gameId) !== null
        const collator = new Intl.Collator(intlLocale())
        const matches = (game: GameCompleteType) =>
            [game.title, ...Object.values(game.titleTranslations ?? {})].some((title) => title?.toLowerCase().includes(query))
        return this.groupPersonAvailableGamesComputed()
            .filter((game) => !query || matches(game))
            .sort((a, b) => Number(recorded(b.id)) - Number(recorded(a.id)) || collator.compare(gameTitle(a), gameTitle(b)))
    }

    public getGroupPersonOwnedGameCount(person: GroupPersonWorkspaceType): number {
        return person.ownership.filter((ownership) => ownership.status === 'asserted').length
    }

    /** The row's message when its last change did not go through (#242). */
    public groupPersonSaveErrorFor(personId: number, gameId: number): { maybeSaved: boolean } | null {
        const error = this.groupPersonSaveError()
        return error?.personId === personId && error.gameId === gameId ? error : null
    }

    public async setGroupPersonOwnership(person: GroupPersonWorkspaceType, gameId: number, event: Event): Promise<void> {
        const select = event.target as HTMLSelectElement
        // The menu shows what was picked; anything not stored puts it back (`[value]` alone would not: it did not change).
        const showStored = () => {
            select.value = this.getGroupPersonOwnershipStatus(person, gameId) ?? ''
        }
        const groupId = this.groupData$()?.id
        const status = select.value
        if (!groupId || this.groupPersonMutationId() || !['asserted', 'rejected', 'disputed'].includes(status)) {
            showStored()
            return
        }

        this.groupPersonMutationId.set(person.person.id)
        this.groupPersonSaveError.set(null)
        try {
            await firstValueFrom(
                this.api.updateGroupPersonOwnership(groupId, person.person.id, gameId, status as 'asserted' | 'rejected' | 'disputed'),
            )
            this.loadGroupPeople(groupId, { quiet: true })
            this.dataService.refreshUserGroups()
        } catch (error) {
            this.groupPersonSaveFailed(groupId, person, gameId, error, showStored)
        } finally {
            this.groupPersonMutationId.set(null)
            this.refocusGroupPersonMenu(select)
        }
    }

    public getGroupPersonPreference(person: GroupPersonWorkspaceType, gameId: number): GroupPersonPreferenceType['preference'] | null {
        return person.preferences.find((preference) => preference.gameId === gameId)?.preference ?? null
    }

    public async setGroupPersonPreference(person: GroupPersonWorkspaceType, gameId: number, event: Event): Promise<void> {
        const select = event.target as HTMLSelectElement
        const showStored = () => {
            select.value = this.getGroupPersonPreference(person, gameId) ?? ''
        }
        const groupId = this.groupData$()?.id
        const preference = select.value
        if (!groupId || this.groupPersonMutationId() || !['', 'favorite', 'like', 'neutral', 'avoid'].includes(preference)) {
            showStored()
            return
        }

        this.groupPersonMutationId.set(person.person.id)
        this.groupPersonSaveError.set(null)
        try {
            if (preference === '') {
                await firstValueFrom(this.api.deleteGroupPersonPreference(groupId, person.person.id, gameId))
            } else {
                await firstValueFrom(
                    this.api.updateGroupPersonPreference(
                        groupId,
                        person.person.id,
                        gameId,
                        preference as GroupPersonPreferenceType['preference'],
                    ),
                )
            }
            this.loadGroupPeople(groupId, { quiet: true })
        } catch (error) {
            this.groupPersonSaveFailed(groupId, person, gameId, error, showStored)
        } finally {
            this.groupPersonMutationId.set(null)
            this.refocusGroupPersonMenu(select)
        }
    }

    /**
     * A change in a person's games editor did not go through (#242): the menu goes back to the stored value and the
     * row says so. When Board Vault did not answer in time the change may be stored after all, so the people are
     * read again and the menus then show whichever it is.
     */
    private groupPersonSaveFailed(
        groupId: number,
        person: GroupPersonWorkspaceType,
        gameId: number,
        error: unknown,
        showStored: () => void,
    ): void {
        showStored()
        const maybeSaved = isSaveOutcomeUnknown(error)
        this.groupPersonSaveError.set({ personId: person.person.id, gameId, maybeSaved })
        if (maybeSaved) this.loadGroupPeople(groupId, { quiet: true })
    }

    /**
     * The menus are locked while a change saves, and a locked menu loses focus; once they are open again it goes back
     * to the menu that was used, unless the person has moved on or left the page.
     */
    private refocusGroupPersonMenu(select: HTMLSelectElement): void {
        if (this.destroyRef.destroyed) return
        afterNextRender(
            () => {
                const focused = document.activeElement
                if (select.isConnected && (!focused || focused === document.body)) select.focus()
            },
            { injector: this.injector },
        )
    }

    public async joinAsNewGroupPerson(): Promise<void> {
        const groupId = this.groupData$()?.id
        if (!groupId || this.currentUserHasGroupPersonComputed() || this.groupPersonMutationId()) return

        this.groupPersonMutationId.set(-1)
        try {
            // Also reads your groups again, for this group's people and counts (#316).
            await this.dataService.joinGroupAsNewPerson(groupId)
            this.toastService.success($localize`:Toast after adding yourself to a group's people:You joined this group as a new person.`)
            this.loadGroupPeople(groupId)
        } catch {
            this.toastService.error($localize`:Toast when you could not be added to a group's people:Could not add you as a group person.`)
        } finally {
            this.groupPersonMutationId.set(null)
        }
    }

    public isCurrentUserInterested(entry: GroupAcquisitionEntryType): boolean {
        const currentUserId = this.currentUser$()?.id
        return currentUserId !== undefined && entry.interestedBy.some((member) => member.id === currentUserId)
    }

    public getInterestNames(entry: GroupAcquisitionEntryType): string {
        return attendeeNames(entry.interestedBy)
    }

    public getAcquisitionDecisionLabel(status: GroupAcquisitionEntryType['decisionStatus']): string {
        switch (status) {
            case 'planned':
                return $localize`:Status of a game the group might buy, and the group owner's button that sets it:Plan to acquire`
            case 'not_now':
                return $localize`:Status of a game the group might buy, and the group owner's button that sets it:Not now`
            default:
                return $localize`:Status of a game the group might buy, before the group owner decides:Open for discussion`
        }
    }

    public async updateAcquisitionDecision(gameId: number, status: GroupAcquisitionEntryType['decisionStatus']): Promise<void> {
        const groupId = this.groupData$()?.id
        if (!groupId || !this.isGroupOwnerComputed() || this.acquisitionDecisionMutationGameId()) return

        this.acquisitionDecisionMutationGameId.set(gameId)
        this.acquisitionDecisionErrors.update((errors) => {
            const nextErrors = { ...errors }
            delete nextErrors[gameId]
            return nextErrors
        })
        try {
            await firstValueFrom(this.api.updateGroupAcquisitionDecision(groupId, gameId, status))
            this.toastService.success(
                $localize`:Toast after the group owner decides about a game the group might buy; the placeholder is the new status, such as Plan to acquire:Acquisition decision updated: ${this.getAcquisitionDecisionLabel(status)}:status:.`,
            )
            this.loadAcquisitionBoard(groupId)
        } catch {
            this.acquisitionDecisionErrors.update((errors) => ({
                ...errors,
                [gameId]: $localize`:Error under a game the group might buy:Could not update this group decision. Try again.`,
            }))
            this.toastService.error(
                $localize`:Toast when the decision about a game the group might buy could not be saved:Could not update the group acquisition decision.`,
            )
        } finally {
            this.acquisitionDecisionMutationGameId.set(null)
        }
    }

    public async addAcquisitionInterest(gameId: number): Promise<void> {
        const groupId = this.groupData$()?.id
        if (!groupId || this.acquisitionMutationGameId()) return

        this.acquisitionMutationGameId.set(gameId)
        this.acquisitionMutationErrors.update((errors) => {
            const nextErrors = { ...errors }
            delete nextErrors[gameId]
            return nextErrors
        })
        try {
            await firstValueFrom(this.api.addGroupAcquisitionInterest(groupId, gameId))
            this.toastService.success(
                $localize`:Toast after saying you are interested in a game the group might buy:Your interest was added to the group shortlist.`,
            )
            this.loadAcquisitionBoard(groupId)
        } catch {
            this.acquisitionMutationErrors.update((errors) => ({
                ...errors,
                [gameId]: $localize`:Error under a game the group might buy:Could not add your interest. Try again.`,
            }))
            this.toastService.error(
                $localize`:Toast when your interest in a game the group might buy could not be saved:Could not add your interest to the group board.`,
            )
        } finally {
            this.acquisitionMutationGameId.set(null)
        }
    }

    public async removeAcquisitionInterest(gameId: number): Promise<void> {
        const groupId = this.groupData$()?.id
        if (!groupId || this.acquisitionMutationGameId()) return

        this.acquisitionMutationGameId.set(gameId)
        this.acquisitionMutationErrors.update((errors) => {
            const nextErrors = { ...errors }
            delete nextErrors[gameId]
            return nextErrors
        })
        try {
            await firstValueFrom(this.api.removeGroupAcquisitionInterest(groupId, gameId))
            this.loadAcquisitionBoard(groupId)
        } catch {
            // Keep the last known board visible: a failed removal is an
            // action-level error, not evidence that the board itself vanished.
            this.acquisitionMutationErrors.update((errors) => ({
                ...errors,
                [gameId]: $localize`:Error under a game the group might buy:Could not remove your interest. Try again.`,
            }))
            this.toastService.error(
                $localize`:Toast when your interest in a game the group might buy could not be removed:Could not remove your interest from the group board.`,
            )
        } finally {
            this.acquisitionMutationGameId.set(null)
        }
    }

    /** The group's collection worth and who brings what, in Group pulse. A failure says so, with a retry. */
    private loadCollection(groupId: number): void {
        const request = ++this.collectionRequest
        this.collectionLoading.set(true)
        this.collectionError.set(false)
        this.api.getGroupCollection(groupId).subscribe({
            next: (collection) => {
                // An answer for a group this page no longer shows, or for an older retry, is dropped.
                if (!this.isShowing(groupId) || request !== this.collectionRequest) return
                this.collection$.set(collection)
                this.collectionLoading.set(false)
            },
            error: () => {
                if (!this.isShowing(groupId) || request !== this.collectionRequest) return
                this.collection$.set(null)
                this.collectionLoading.set(false)
                this.collectionError.set(true)
            },
        })
    }

    public retryCollection(): void {
        const groupId = this.groupData$()?.id
        if (groupId) this.loadCollection(groupId)
    }

    /** A person's page in this group: members by account, people without an account by their group person. */
    public personLink(groupId: number, person: GroupCollectionPersonType): Array<string | number> {
        return person.accountId !== null
            ? ['/groups', groupId, 'members', person.accountId]
            : ['/groups', groupId, 'people', person.groupPersonId ?? 0]
    }

    public loadInsights(groupId: number): void {
        this.insightsError.set(false)
        this.api.getGroupInsights(groupId).subscribe({
            next: (insights) => this.isShowing(groupId) && this.insights$.set(insights),
            error: () => this.isShowing(groupId) && this.insightsError.set(true),
        })
    }

    /** People without an account or avatar show their initials. */
    public readonly initialsAvatar = initialsAvatar
    public readonly nameMaxLength = DISPLAY_NAME_MAX_LENGTH

    /** "3 wins · 7 games · 4 nights" */
    public standingSummary(standing: GroupStandingType): string {
        const one = (count: number) => new Intl.PluralRules(intlLocale()).select(count) === 'one'
        const { wins, gamesPlayed: games, sessions: nights } = standing
        return [
            one(wins)
                ? $localize`:Part of a line in a group's standings, wins, one:${wins}:count: win`
                : $localize`:Part of a line in a group's standings, wins, several:${wins}:count: wins`,
            one(games)
                ? $localize`:Part of a line in a group's standings, games played, one:${games}:count: game`
                : $localize`:Part of a line in a group's standings, games played, several:${games}:count: games`,
            one(nights)
                ? $localize`:Part of a line in a group's standings, game nights, one:${nights}:count: night`
                : $localize`:Part of a line in a group's standings, game nights, several:${nights}:count: nights`,
        ].join(' · ')
    }

    /** The cover's description for screen readers. */
    public coverAlt(game: Parameters<typeof gameTitle>[0]): string {
        return gameCoverAlt(gameTitle(game))
    }

    /** The name of a cover that opens the game's page. */
    public viewGameLabel(game: Parameters<typeof gameTitle>[0]): string {
        return $localize`:Name of a game's cover that opens its page; the placeholder is the game title:View ${gameTitle(game)}:title:`
    }

    /** Who brings what: a face that opens the person's games. */
    public bringsLabel(name: string): string {
        return $localize`:Name of a face under Who brings what on the group page, which opens the person's games:${name}:name:: games they bring`
    }

    /** The library's player filter. */
    public gamesForLabel(count: number): string {
        return new Intl.PluralRules(intlLocale()).select(count) === 'one'
            ? $localize`:Button that shows only the games in the group's library for this many players, one:Games for ${count}:count: player`
            : $localize`:Button that shows only the games in the group's library for this many players:Games for ${count}:count: players`
    }

    public ownedGamesLabel(name: string): string {
        return $localize`:Name of the list of games a person of the group owns, on the group page:Games ${name}:name: owns`
    }

    public ownershipLabel(game: Parameters<typeof gameTitle>[0], name: string): string {
        return $localize`:Name of the menu on the group page that says whether a person owns a game:${gameTitle(game)}:title: ownership for ${name}:name:`
    }

    public preferenceLabel(game: Parameters<typeof gameTitle>[0], name: string): string {
        return $localize`:Name of the menu on the group page that says what a person thinks of a game:${gameTitle(game)}:title: preference for ${name}:name:`
    }

    public inviteLabel(name: string): string {
        return $localize`:Link on a person without an account on the group page, to the group's settings to invite them:Invite ${name}:name:`
    }

    private loadAcquisitionBoard(groupId: number): void {
        this.acquisitionBoardLoading.set(true)
        this.acquisitionBoardError.set(false)
        this.api.getGroupAcquisitionBoard(groupId).subscribe({
            next: (entries) => this.isShowing(groupId) && this.acquisitionBoard$.set(entries),
            error: () => {
                if (!this.isShowing(groupId)) return
                this.acquisitionBoardLoading.set(false)
                this.acquisitionBoardError.set(true)
                this.acquisitionBoard$.set([])
            },
            complete: () => this.isShowing(groupId) && this.acquisitionBoardLoading.set(false),
        })
    }

    /** The badge on a group person: no account, a member, or someone no longer in the group. */
    /** A tag only for the exceptions: having an account is the usual case, so a member has none (#390). */
    public groupPersonBadge(person: GroupPersonWorkspaceType['person']): string | null {
        if (person.standing === 'deleted') return $localize`:Name shown for someone who deleted their account:Deleted account`
        if (person.standing === 'left')
            return person.kind === 'linked'
                ? $localize`:Note on someone in a group's history who left the group:Left the group`
                : $localize`:Badge on a person of the group page that the group owner archived:Archived`
        return person.kind === 'linked' ? null : $localize`:Badge on a person of the group page who has no account:No account yet`
    }

    /**
     * Reads the group's people. `quiet` keeps the list on screen while it reads (after a change in a person's games
     * editor), so the open editor keeps its place and focus; a failed read still says so in place of the list.
     */
    public loadGroupPeople(groupId: number, { quiet = false }: { quiet?: boolean } = {}): void {
        if (!quiet) this.groupPeopleLoading.set(true)
        this.groupPeopleError.set(false)
        this.api.getGroupPeople(groupId, this.includeArchivedGroupPeople()).subscribe({
            next: (response) => this.isShowing(groupId) && this.groupPeople$.set(response.people),
            error: () => {
                if (!this.isShowing(groupId)) return
                this.groupPeopleLoading.set(false)
                this.groupPeopleError.set(true)
                this.groupPeople$.set([])
            },
            complete: () => this.isShowing(groupId) && this.groupPeopleLoading.set(false),
        })
        this.loadGroupPersonCatalog(groupId)
    }

    private loadGroupPersonCatalog(groupId: number): void {
        this.api.getGroupPersonCatalog(groupId).subscribe({
            next: (games) => this.isShowing(groupId) && this.groupPersonCatalog$.set(games),
            error: () => this.isShowing(groupId) && this.groupPersonCatalog$.set([]),
        })
    }

    private historyKeyOf(groupId: number, revision: number): string {
        return `${groupId}:${revision}`
    }

    /** `quiet` keeps what is shown while it reads, and if it fails. Only the latest read counts. */
    private loadGroupHistory(userId: number, groupId: number, quiet = false): void {
        const version = ++this.historyVersion
        this.historyKey = this.historyKeyOf(groupId, untracked(this.dataService.userHistoryRevision))
        const isCurrent = () => version === this.historyVersion && this.isShowing(groupId)
        this.isLoading.set(!quiet)
        if (!quiet) this.groupHistoryError.set(false)
        this.api
            .getGroupMeetings(userId, groupId)
            .pipe(takeUntilDestroyed(this.destroyRef))
            .subscribe({
                next: (groupMeetings) => {
                    if (!isCurrent()) return
                    this.groupHistory$.set(groupMeetings)
                    this.dataService.groupHistoryByGroupId.set({
                        ...this.dataService.groupHistoryByGroupId(),
                        [groupId]: groupMeetings,
                    })
                },
                error: (error) => {
                    console.error(error)
                    if (!isCurrent() || quiet) return
                    this.isLoading.set(false)
                    this.groupHistoryError.set(true)
                    // Nothing is kept, so Retry, or your groups loading again, asks for it again.
                    this.historyKey = null
                    this.groupHistory$.set([])
                },
                complete: () => isCurrent() && this.isLoading.set(false),
            })
    }

    /** An answer for another group, asked for before the switcher moved on, must not land on this one. */
    private isShowing(groupId: number): boolean {
        return this.routeGroupId() === groupId
    }

    // #region Getters

    // #region Button Clicks

    onClickMeeting(meetId: number): void {
        this.router.navigate(['/sessions', meetId])
    }

    onClickEditGroup() {
        // Only once the group is known: never /groups/undefined/edit.
        const groupId = this.groupData$()?.id
        if (groupId) this.router.navigate(['/groups', groupId, 'edit'])
    }

    onClickLeaveGroup() {
        if (this.isGroupOwnerComputed() || !this.groupData$()) return
        this.isLeaveDialogOpen.set(true)
    }

    public cancelLeaveGroup(): void {
        if (this.isLeavingGroup()) return
        this.isLeaveDialogOpen.set(false)
    }

    public async confirmLeaveGroup(): Promise<void> {
        const groupId = this.groupData$()?.id
        if (!groupId || this.isGroupOwnerComputed() || this.isLeavingGroup()) return

        this.isLeavingGroup.set(true)
        try {
            await firstValueFrom(this.dataService.leaveGroup(groupId))
            await this.router.navigate(['/dashboard'])
        } catch {
            // The data service already said why in a toast; nothing is left unhandled (#247).
        } finally {
            this.isLeavingGroup.set(false)
        }
    }

    onClickNewMeet(): void {
        const groupId = this.groupData$()?.id
        if (groupId) this.router.navigate(['/groups', groupId, 'sessions', 'new'])
    }

    onGoBack() {
        this.router.navigate(['/dashboard'])
    }

    // #region Filters

    /** Shows only games for this many players; choosing it again shows every game. */
    public setPlayerCount(count: number): void {
        this.playerCount$.update((current) => (current === count ? null : count))
    }
}
