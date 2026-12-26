import { CommonModule } from '@angular/common'
import { afterNextRender, Component, computed, DestroyRef, ElementRef, effect, Injector, inject, signal, untracked } from '@angular/core'
import { takeUntilDestroyed } from '@angular/core/rxjs-interop'
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms'
import { ActivatedRoute, Router, RouterLink } from '@angular/router'
import { combineLatest, firstValueFrom, from, of } from 'rxjs'
import { Api } from '../../api/api'
import type {
    CreatePlaySessionRequest,
    GameCompleteType,
    GameReviewDto,
    GroupOverviewType,
    GroupPersonWorkspaceType,
    MeetsAroundType,
    PublicUserType,
    ScheduleSessionRequest,
    SessionRecording,
} from '../../api/api.types'
import { ButtonComponent } from '../../components/ui/button/button.component'
import { ContainerWrapperComponent } from '../../components/ui/container-wrapper/container-wrapper.component'
import { IconComponent } from '../../components/ui/icon/icon.component'
import { PageHeaderComponent } from '../../components/ui/page-header/page-header.component'
import { SpinnerComponent } from '../../components/ui/spinner/spinner.component'
import { isPending } from '../../core/async/resource-state'
import { formatDateTime, formatList, intlLocale, isoDay } from '../../core/i18n/format'
import { DataService } from '../../core/services/data.service'
import { isSaveOutcomeUnknown } from '../../core/utils/apiUnavailable'
import { gameTitle } from '../../core/utils/gameTitle'
import { canTakePart } from '../../core/utils/groupPeople'
import { withShelf } from '../../core/utils/groupShelf'
import { upcomingState } from '../../core/utils/sessionTiming'
import { SubmissionKey } from '../../core/utils/submissionKey'
import { ImageProfileComponent } from '../image-profile/image-profile.component'
import { SkeletonPeopleGridComponent } from '../skeletons/skeleton-people-grid/skeleton-people-grid.component'
import { ToastService } from '../toast/toast.service'
import { GameFactsComponent } from '../ui/game-facts/game-facts.component'
import { ImageBackgroundComponent } from '../ui/image-background/image-background.component'

type SessionStep = 'who' | 'games' | 'save'

const STEP_ORDER: Array<SessionStep> = ['who', 'games', 'save']

interface AttendeeSelection {
    user: PublicUserType & {
        joinedAt: string
        games: Array<GameCompleteType>
        reviews: Array<GameReviewDto>
    }
    selected: boolean
}

interface GameSelection {
    game: GameCompleteType
    selected: boolean
}

interface MatrixCell {
    attendeeId: number
    gameId: number
    selected: boolean
}

type PlayChoice = {
    outcome?: CreatePlaySessionRequest['games'][number]['outcome']
    key: number
    gameId: number
    participantIds: number[]
    results: Record<number, { isWinner: boolean; score: number | null }>
}

interface StepInfo {
    key: SessionStep
    label: string
    description: string
}

/**
 * Days back the session list surely covers: it holds the last 30 days (#252; RECENT_MEETS_DAYS on the server), less a day for nights whose own time zone
 * puts them on another date, and one more to spare. An older day asks the server for its nights.
 */
const DAYS_IN_SESSION_LIST = 28

/** Today in the browser's timezone, as the date input expects it (YYYY-MM-DD). */
function todayInputValue(): string {
    const now = new Date()
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
}

/**
 * Records a game night that already happened, in three steps: who came and
 * when, what they played (and who played each game), and an optional note.
 */
@Component({
    selector: 'app-log-session-wizard',
    templateUrl: './log-session-wizard.component.html',
    imports: [
        SkeletonPeopleGridComponent,
        GameFactsComponent,
        CommonModule,
        ReactiveFormsModule,
        SpinnerComponent,
        PageHeaderComponent,
        ContainerWrapperComponent,
        IconComponent,
        ImageProfileComponent,
        ImageBackgroundComponent,
        ButtonComponent,
        RouterLink,
    ],
})
export class LogSessionWizardComponent {
    // --------------------------------------------------------------------------
    //        DATA from services
    // --------------------------------------------------------------------------
    private readonly dataService = inject(DataService)
    private readonly router = inject(Router)
    private readonly api = inject(Api)
    private readonly toastService = inject(ToastService)
    private readonly route = inject(ActivatedRoute)
    private readonly destroyRef = inject(DestroyRef)
    private readonly injector = inject(Injector)
    private readonly host = inject<ElementRef<HTMLElement>>(ElementRef)
    readonly editingId = Number(this.route.snapshot.queryParamMap.get('sessionId')) || null
    readonly isLive = signal(this.route.snapshot.queryParamMap.get('mode') === 'live' && !this.editingId)
    readonly requestedGroupId = Number(this.route.snapshot.queryParamMap.get('groupId')) || null
    readonly recordingError = signal('')
    /** One key for every try of the same night, so a retry after an unconfirmed save never creates it twice (#246). */
    private readonly recordSubmission = new SubmissionKey<CreatePlaySessionRequest>()
    private readonly liveSubmission = new SubmissionKey<ScheduleSessionRequest>()
    readonly loadingRecording = signal(Boolean(this.editingId))
    readonly catalogLoading = signal(false)
    readonly catalogError = signal(false)
    /** Catalogue games matching the search, for games nobody here owns (borrowed, just bought). */
    readonly catalogResults = signal<GameCompleteType[]>([])
    readonly otherGames = computed(() => {
        const offered = new Set(this.games().map((selection) => selection.game.id))
        return this.catalogResults().filter((game) => !offered.has(game.id))
    })
    readonly extras = signal<GameCompleteType[]>([])
    readonly additionalPlays = signal<PlayChoice[]>([])
    readonly primaryOutcomes = signal<Record<number, PlayChoice['outcome']>>({})
    readonly primaryResults = signal<Record<number, PlayChoice['results']>>({})
    private pendingRecording: SessionRecording | null = null
    private revision = 0
    private nextPlayKey = 1
    private recordingRestored = false
    private groupLoadVersion = 0
    /** The chosen group's nights around a day older than the session list holds, read from the server (#252). */
    private readonly nightsAround = signal<MeetsAroundType | null>(null)
    /** Only the id, so a refreshed group list does not ask for the same nights again. */
    private readonly selectedGroupId = computed(() => this.selectedGroup()?.id)
    private readonly currentUserId = computed(() => this.dataService.currentUser?.()?.id)
    readonly sameDaySessions = computed(() => {
        const date = this.dateChoice()
        const group = this.selectedGroup()
        const listed = this.dataService.userMeets?.() ?? []
        const listedIds = new Set(listed.map((session) => session.id))
        const older = (this.nightsAround()?.meets ?? []).filter((session) => !listedIds.has(session.id))
        return [...listed, ...older].filter(
            (session) =>
                session.id !== this.editingId &&
                session.groupId === group?.id &&
                isoDay(new Date(session.meetDate), session.timezone) === date,
        )
    })
    readonly dateChoice = signal(todayInputValue())
    /**
     * A night under way in the chosen group: open it rather than starting a second one. One started long ago and
     * never finished is waiting for results instead (Upcoming), and does not stop the group starting tonight's.
     */
    readonly liveSession = computed(() => {
        const group = this.selectedGroup()
        return (
            (this.dataService.userMeets?.() ?? []).find((session) => session.groupId === group?.id && upcomingState(session) === 'live') ??
            null
        )
    })

    public currentUser = this.dataService.currentUser
    public userGroups = this.dataService.userGroups
    public userGroupsError = computed(() => this.dataService.userGroupsState().status === 'error')

    // --------------------------------------------------------------------------
    //        LOADING STATES
    // --------------------------------------------------------------------------
    public isLoadingGroups = computed(() => isPending(this.dataService.userGroupsState()))

    // --------------------------------------------------------------------------
    //        WIZARD STATE
    // --------------------------------------------------------------------------
    public currentStep = signal<SessionStep>('who')
    public isLoading = signal<boolean>(false)

    public steps: [StepInfo, ...StepInfo[]] = [
        {
            key: 'who',
            label: $localize`:First step of the form that records a game night:Who and when`,
            description: $localize`:Under the first step of the form that records a game night:Pick the group, the day, and who came.`,
        },
        {
            key: 'games',
            label: $localize`:Second step of the form that records a game night:Games`,
            description: $localize`:Under the second step of the form that records a game night:Tick the games you played. Everyone who came is marked as a player; untick anyone who sat a game out.`,
        },
        {
            key: 'save',
            label: $localize`:Last step of the form that records a game night:Note and save`,
            description: $localize`:Under the last step of the form that records a game night:Add a note if you like, check the details, and save.`,
        },
    ]

    // --------------------------------------------------------------------------
    //        STEP 1: WHO AND WHEN
    // --------------------------------------------------------------------------
    public selectedGroup = signal<GroupOverviewType | null>(null)
    public groupPeople = signal<Array<GroupPersonWorkspaceType>>([])
    public groupPersonCatalog = signal<Array<GameCompleteType>>([])
    public usesGroupPeople = signal(false)
    /** How many people the chosen group says it has, for the tiles held while its people load (#261). */
    public readonly expectedPeople = computed(() => {
        const group = this.selectedGroup()
        return group ? group.members.length + (group.placeholders?.length ?? 0) : 3
    })
    /** The group's people (and the games only they own) are on their way; who came can't be settled yet. */
    public readonly peopleLoading = signal(false)
    /** The group's people couldn't be loaded, so people without an account would be missing from the list. */
    public readonly peopleError = signal(false)
    /** The night being corrected lists group people, but none of them came back with the group. */
    public readonly recordingPeopleMissing = signal(false)
    public readonly today = todayInputValue()

    public sessionDate = new FormControl(this.today, [
        Validators.required,
        (control) => (!control.value || control.value <= todayInputValue() ? null : { futureDate: true }),
    ])

    public attendees = signal<AttendeeSelection[]>([])

    // --------------------------------------------------------------------------
    //        STEP 2: GAMES AND PLAYERS
    // --------------------------------------------------------------------------
    public games = signal<GameSelection[]>([])
    /**
     * The chosen games' ids in the order they were played (#379): the order they were ticked, then moved. The offer
     * stays alphabetical; this order is what is saved. It may hold games no longer chosen, which are ignored.
     */
    public readonly playOrder = signal<number[]>([])
    /** Said to screen readers after a game moves: its new place. */
    public readonly orderAnnouncement = signal('')
    public matrix = signal<MatrixCell[]>([])
    /** Player choices the person made, kept when an attendee or game is removed and added back. */
    private readonly playerChoices = new Map<string, boolean>()
    public gameQuery = signal('')
    /** The offered games matching the search; chosen games always stay visible. */
    public readonly visibleGames = computed(() => {
        const normalize = (value: string) =>
            value
                .toLowerCase()
                .normalize('NFD')
                .replace(/[\u0300-\u036f]/g, '')
                .replace(/[^\p{L}\p{N}]+/gu, ' ')
                .trim()
        const query = normalize(this.gameQuery())
        return this.games().filter(
            (selection) =>
                selection.selected ||
                !query ||
                [this.getGameTitle(selection.game), ...Object.values(selection.game.titleTranslations)].some((title) =>
                    normalize(title).includes(query),
                ),
        )
    })

    // --------------------------------------------------------------------------
    //        STEP 3: NOTE AND SAVE
    // --------------------------------------------------------------------------
    public sessionNotes = new FormControl('', [Validators.maxLength(1000)])

    // --------------------------------------------------------------------------
    //        STEP COMPLETION
    // --------------------------------------------------------------------------
    /** A step is complete once it is valid and the person has moved past it. */
    public isStepComplete = (step: SessionStep): boolean =>
        STEP_ORDER.indexOf(step) < STEP_ORDER.indexOf(this.currentStep()) && this.isStepValid(step)

    private isStepValid(step: SessionStep): boolean {
        switch (step) {
            case 'who':
                return (
                    this.selectedGroup() !== null &&
                    this.sessionDate.valid &&
                    this.sessionDate.value !== null &&
                    this.attendees().some((a) => a.selected)
                )
            case 'games':
                return this.hasParticipantsForEveryGame()
            case 'save':
                return this.isStepValid('who') && this.isStepValid('games') && this.sessionNotes.valid
        }
    }

    public getStepSummary = (step: SessionStep): string => {
        if (!this.isStepComplete(step)) return ''

        switch (step) {
            case 'who': {
                const people = this.getSelectedAttendees().length
                const group = this.selectedGroup()?.name
                return new Intl.PluralRules(intlLocale()).select(people) === 'one'
                    ? $localize`:wizard who summary, one|Under the first step once done; the group name, then how many people came:${group}:group: · ${people}:count: person`
                    : $localize`:wizard who summary, other|Under the first step once done; the group name, then how many people came:${group}:group: · ${people}:count: people`
            }
            case 'games': {
                const games = this.getSelectedGames().length
                return new Intl.PluralRules(intlLocale()).select(games) === 'one'
                    ? $localize`:wizard games summary, one|Under the second step once done; how many games were played:${games}:count: game`
                    : $localize`:wizard games summary, other|Under the second step once done; how many games were played:${games}:count: games`
            }
            default:
                return ''
        }
    }

    constructor() {
        this.dataService.use(['groups', 'history', 'meets'])
        this.sessionDate.valueChanges.pipe(takeUntilDestroyed()).subscribe((value) => this.dateChoice.set(value ?? ''))
        if (this.editingId) void this.loadRecording()

        // A day older than the session list holds: ask the server which nights the group already has around it.
        effect((onCleanup) => {
            const date = this.dateChoice()
            const groupId = this.selectedGroupId()
            const userId = this.currentUserId()
            untracked(() => this.nightsAround.set(null))
            if (!groupId || !userId || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return
            if (date >= isoDay(Date.now() - DAYS_IN_SESSION_LIST * 86_400_000)) return
            // The warning only helps: without an answer, the wizard records as before.
            const request = this.api.getMeetsAround(userId, groupId, date).subscribe({
                next: (around) => this.nightsAround.set(around),
                error: () => this.nightsAround.set(null),
            })
            onCleanup(() => request.unsubscribe())
        })

        // Typing in the one search box also looks beyond the games of the people who came.
        effect((onCleanup) => {
            const query = this.gameQuery().trim()
            const group = this.selectedGroup()
            if (!group || query.length < 2 || this.currentStep() !== 'games') {
                untracked(() => this.catalogResults.set([]))
                return
            }
            const timer = setTimeout(() => void this.searchCatalog(), 300)
            onCleanup(() => clearTimeout(timer))
        })
        // With a single group there is nothing to choose.
        effect(() => {
            const groups = this.userGroups()
            const [onlyGroup] = groups
            const requested = groups.find((group) => group.id === (this.pendingRecording?.groupId ?? this.requestedGroupId))
            if (requested && untracked(() => this.selectedGroup()) === null) {
                this.selectGroup(requested)
                return
            }
            if (!this.requestedGroupId && groups.length === 1 && onlyGroup && untracked(() => this.selectedGroup()) === null)
                this.selectGroup(onlyGroup)
        })

        effect(() => {
            const group = this.selectedGroup()
            if (!group) return

            // Only choosing a group resets the wizard. Signals read while initializing must not be
            // tracked, or a later change to them would clear the attendees.
            untracked(() => this.initializeForGroup(group))
        })

        // Offer the games the people who came own, keeping any game already ticked that is still offered.
        effect(() => {
            const selectedAttendees = this.attendees().filter((a) => a.selected)
            const chosenGameIds = new Set(
                untracked(() => this.games())
                    .filter((selection) => selection.selected)
                    .map((selection) => selection.game.id),
            )

            const availableGames = new Map<number, GameCompleteType>()
            for (const game of this.extras()) availableGames.set(game.id, game)
            for (const attendee of selectedAttendees) {
                for (const game of attendee.user.games) availableGames.set(game.id, game)
            }

            this.games.set(
                [...availableGames.values()]
                    .sort((a, b) => this.getGameTitle(a).localeCompare(this.getGameTitle(b)))
                    .map((game) => ({ game, selected: chosenGameIds.has(game.id) })),
            )
        })

        // One cell per attendee and chosen game. New cells start ticked; existing ones keep their value.
        effect(() => {
            const selectedAttendees = this.attendees().filter((a) => a.selected)
            const selectedGames = this.games().filter((g) => g.selected)
            const previous = new Map(untracked(() => this.matrix()).map((cell) => [`${cell.attendeeId}:${cell.gameId}`, cell.selected]))

            this.matrix.set(
                selectedAttendees.flatMap((attendee) =>
                    selectedGames.map((game) => ({
                        attendeeId: attendee.user.id,
                        gameId: game.game.id,
                        selected:
                            previous.get(`${attendee.user.id}:${game.game.id}`) ??
                            this.playerChoices.get(`${attendee.user.id}:${game.game.id}`) ??
                            true,
                    })),
                ),
            )
        })
    }

    private initializeForGroup(group: GroupOverviewType): void {
        this.groupLoadVersion++
        // Their games arrive with the group's shelf (#262), read with its people.
        this.attendees.set(group.members.map((member) => ({ user: { ...member, games: [], reviews: [] }, selected: false })))
        for (const id of this.pendingRecording?.attendeeIds ?? []) {
            if (this.attendees().some((attendee) => attendee.user.id === id)) continue
            this.attendees.update((attendees) => [
                ...attendees,
                {
                    user: {
                        id,
                        username: $localize`:Name shown for someone who played on a game night and has left the group:Former player`,
                        displayName: $localize`:Name shown for someone who played on a game night and has left the group:Former player`,
                        avatar: { backgroundColor: '#64748b', iconName: null, emoji: null, type: 'initials', initials: 'FP' },
                        joinedAt: '',
                        games: [],
                        reviews: [],
                    },
                    selected: false,
                },
            ])
        }
        this.games.set([])
        this.playOrder.set([])
        this.matrix.set([])
        this.playerChoices.clear()
        this.groupPersonCatalog.set([])
        this.groupPeople.set([])
        this.usesGroupPeople.set(false)
        this.peopleError.set(false)
        this.recordingPeopleMissing.set(false)
        this.additionalPlays.set([])
        this.primaryResults.set({})
        if (!this.pendingRecording) this.extras.set([])
        this.loadGroupPeople(group)
        this.restoreRecording()
    }

    /** Loads the group's people again after it failed, keeping who is already ticked. */
    public retryGroupPeople(): void {
        const group = this.selectedGroup()
        if (!group || this.peopleLoading()) return
        // A newer load wins over any answer still on its way.
        this.groupLoadVersion++
        this.loadGroupPeople(group, true)
    }

    /** The Retry button goes away once the people load: put focus on the first person instead of losing it. */
    #focusFirstPerson(): void {
        afterNextRender(
            () => {
                if (this.destroyRef.destroyed) return
                const active = document.activeElement
                if (active !== null && active !== document.body) return
                this.host.nativeElement.querySelector<HTMLElement>('[data-testid="people-grid"] button')?.focus()
            },
            { injector: this.injector },
        )
    }

    /**
     * Loads the group's people together with its shelf (#262), which gives each member their games. Without the
     * shelf the people's games would be missing, so the page says so with its Retry, as when the people fail.
     */
    private loadGroupPeople(overview: GroupOverviewType, retrying = false): void {
        this.peopleLoading.set(true)

        // Ignore a slow response for a group that is no longer selected.
        const version = this.groupLoadVersion
        const isCurrentGroup = () => this.selectedGroup()?.id === overview.id && this.groupLoadVersion === version
        const fail = () => {
            if (!isCurrentGroup()) return
            this.peopleLoading.set(false)
            this.peopleError.set(true)
        }

        const loader = this.api.getGroupPeople
        const people$ = typeof loader === 'function' ? loader.call(this.api, overview.id, Boolean(this.editingId)) : of(null)
        combineLatest([from(this.dataService.groupShelf(overview.id, retrying)), people$]).subscribe({
            next: ([shelf, response]) => {
                if (!isCurrentGroup()) return
                const group = withShelf(overview, shelf)
                const members = new Map(group.members.map((member) => [member.id, member]))
                // Members ticked meanwhile stay ticked, now with their games.
                this.attendees.update((attendees) =>
                    attendees.map((attendee) => {
                        const member = members.get(attendee.user.id)
                        return member ? { ...attendee, user: member } : attendee
                    }),
                )
                if (!response) {
                    this.peopleLoading.set(false)
                    this.peopleError.set(false)
                    return
                }
                const activePeople = response.people.filter(
                    (person) => canTakePart(person) || this.pendingRecording?.groupPersonIds?.includes(person.person.id),
                )
                if (activePeople.length === 0) {
                    // A group without people (yet) is recorded by member accounts, as before.
                    this.peopleLoading.set(false)
                    this.peopleError.set(false)
                    this.recordingPeopleMissing.set(Boolean(this.pendingRecording?.groupPersonIds?.length))
                    if (retrying) this.#focusFirstPerson()
                    return
                }

                const groupGames = new Map<number, GameCompleteType>()
                for (const member of group.members) {
                    for (const game of member.games) groupGames.set(game.id, game)
                }

                const applyPeople = (catalog: Array<GameCompleteType>) => {
                    if (!isCurrentGroup()) return
                    this.peopleLoading.set(false)
                    this.peopleError.set(false)
                    if (retrying) this.#focusFirstPerson()
                    // Members ticked before the people list arrived stay selected as their linked person.
                    const selectedAccountIds = new Set(
                        this.usesGroupPeople()
                            ? []
                            : this.attendees()
                                  .filter((attendee) => attendee.selected)
                                  .map((attendee) => attendee.user.id),
                    )
                    for (const game of catalog) groupGames.set(game.id, game)
                    this.groupPersonCatalog.set(catalog)
                    this.groupPeople.set(activePeople)
                    this.usesGroupPeople.set(true)
                    // Invited by account: kept as that account, also when they declined, never offered as another person.
                    const legacyAccountIds = new Set([
                        ...(this.pendingRecording?.attendeeIds ?? []),
                        ...(this.pendingRecording?.declinedAttendeeIds ?? []),
                    ])
                    this.attendees.set(
                        activePeople
                            .filter(
                                (person) =>
                                    person.person.accountId === null ||
                                    !legacyAccountIds.has(person.person.accountId) ||
                                    this.pendingRecording?.groupPersonIds?.includes(person.person.id),
                            )
                            .map((person) => {
                                const ownedGameIds = new Set(
                                    person.ownership
                                        .filter((ownership) => ownership.status === 'asserted')
                                        .map((ownership) => ownership.gameId),
                                )
                                const games = [...groupGames.values()].filter((game) => ownedGameIds.has(game.id))
                                // A linked person's avatar and username live on their account.
                                const member =
                                    person.person.accountId === null
                                        ? undefined
                                        : group.members.find((candidate) => candidate.id === person.person.accountId)
                                return {
                                    user: {
                                        id: person.person.id,
                                        username: member?.username ?? person.person.displayName.toLowerCase().replace(/\s+/g, '-'),
                                        displayName: person.person.displayName,
                                        avatar: person.person.avatar ??
                                            member?.avatar ?? {
                                                backgroundColor: '#64748b',
                                                iconName: null,
                                                emoji: null,
                                                type: 'initials' as const,
                                                initials: person.person.displayName.slice(0, 2).toUpperCase(),
                                            },
                                        joinedAt: person.person.createdAt,
                                        games,
                                        reviews: [],
                                    },
                                    selected: person.person.accountId !== null && selectedAccountIds.has(person.person.accountId),
                                }
                            }),
                    )
                    if (this.pendingRecording) {
                        const legacy = [...legacyAccountIds].map((accountId) => {
                            const member = group.members.find((member) => member.id === accountId)
                            const person = response.people.find((person) => person.person.accountId === accountId)?.person
                            const name =
                                member?.displayName ||
                                person?.displayName ||
                                $localize`:Name shown for someone who played on a game night and has left the group:Former player`
                            return {
                                user: {
                                    id: -accountId,
                                    username: member?.username ?? name,
                                    displayName: this.pendingRecording?.groupPersonIds?.some((id) =>
                                        response.people.some((entry) => entry.person.id === id && entry.person.accountId === accountId),
                                    )
                                        ? $localize`:A name on a game night recorded twice, once by account and once as a group person:${name}:name: (separate account entry)`
                                        : name,
                                    avatar: member?.avatar ??
                                        person?.avatar ?? {
                                            backgroundColor: '#64748b',
                                            iconName: null,
                                            emoji: null,
                                            type: 'initials' as const,
                                            initials: name.slice(0, 2).toUpperCase(),
                                        },
                                    joinedAt: member?.joinedAt ?? '',
                                    games: member?.games ?? [],
                                    reviews: member?.reviews ?? [],
                                },
                                selected: false,
                            }
                        })
                        this.attendees.update((attendees) => [...attendees, ...legacy])
                        this.recordingRestored = false
                    }
                    this.restoreRecording()
                }

                if (typeof this.api.getGroupPersonCatalog === 'function') {
                    this.api.getGroupPersonCatalog(group.id).subscribe({
                        next: (catalog) => applyPeople(catalog),
                        // Without the catalogue, games only group people own would be missing: say so instead.
                        error: fail,
                    })
                } else {
                    applyPeople([])
                }
            },
            error: fail,
        })
    }

    // --------------------------------------------------------------------------
    //        STEP NAVIGATION
    // --------------------------------------------------------------------------
    public canProceedToNextStep(): boolean {
        if (this.isLive() && this.liveSession()) return false
        return (
            !this.loadingRecording() &&
            !this.peopleLoading() &&
            !this.peopleError() &&
            !this.recordingPeopleMissing() &&
            (!this.editingId || this.recordingRestored) &&
            this.isStepValid(this.currentStep())
        )
    }

    public nextStep(): void {
        if (!this.canProceedToNextStep()) return
        if (this.isLive()) {
            void this.submitLive()
            return
        }
        const step = this.currentStep()
        if (step === 'save') {
            void this.submitSession()
            return
        }
        const next = STEP_ORDER[STEP_ORDER.indexOf(step) + 1]
        if (next) this.currentStep.set(next)
    }

    public previousStep(): void {
        const index = STEP_ORDER.indexOf(this.currentStep())
        const previous = STEP_ORDER[index - 1]
        if (index > 0 && previous) this.currentStep.set(previous)
    }

    /** Steps already passed can be reopened from the progress bar. */
    public goToStep(step: SessionStep): void {
        if (STEP_ORDER.indexOf(step) < STEP_ORDER.indexOf(this.currentStep())) this.currentStep.set(step)
    }

    // --------------------------------------------------------------------------
    //        GROUP AND ATTENDEES
    // --------------------------------------------------------------------------
    public selectGroup(group: GroupOverviewType): void {
        if (this.editingId && this.pendingRecording && group.id !== this.pendingRecording.groupId) return
        this.selectedGroup.set(group)
    }

    public toggleAttendee(attendeeId: number): void {
        this.attendees.update((attendees) =>
            attendees.map((attendee) => (attendee.user.id === attendeeId ? { ...attendee, selected: !attendee.selected } : attendee)),
        )
    }

    public selectAllAttendees(): void {
        this.attendees.update((attendees) => attendees.map((attendee) => ({ ...attendee, selected: true })))
    }

    public deselectAllAttendees(): void {
        this.attendees.update((attendees) => attendees.map((attendee) => ({ ...attendee, selected: false })))
    }

    // --------------------------------------------------------------------------
    //        GAMES AND PLAYERS
    // --------------------------------------------------------------------------
    public toggleGame(gameId: number): void {
        const choosing = !this.games().some((game) => game.game.id === gameId && game.selected)
        this.games.update((games) => games.map((game) => (game.game.id === gameId ? { ...game, selected: !game.selected } : game)))
        // A game ticked now was played after the ones already ticked.
        this.playOrder.update((order) => [...order.filter((id) => id !== gameId), ...(choosing ? [gameId] : [])])
    }

    /** Moves a chosen game one place earlier (-1) or later (1) in the order played, keeping focus on the control. */
    public moveGame(gameId: number, step: -1 | 1): void {
        const order = this.getSelectedGames().map((selection) => selection.game.id)
        const from = order.indexOf(gameId)
        const to = from + step
        if (from < 0 || to < 0 || to >= order.length) return
        ;[order[from], order[to]] = [order[to] as number, gameId]
        this.playOrder.set(order)
        const title = this.playTitle(gameId)
        const place = to + 1
        const total = order.length
        this.orderAnnouncement.set(
            $localize`:Read by screen readers after a game moves in the order a game night's games were played; the game, its new place and how many games there are:${title}:title: is now number ${place}:place: of ${total}:total:`,
        )
        // The row moved: put focus back on the same control, or on the other one when this one has reached the end.
        afterNextRender(
            () => {
                const row = this.host.nativeElement.querySelector(`[data-play-order="${gameId}"]`)
                const same = row?.querySelector<HTMLButtonElement>(`[data-move="${step < 0 ? 'earlier' : 'later'}"]`)
                const other = row?.querySelector<HTMLButtonElement>(`[data-move="${step < 0 ? 'later' : 'earlier'}"]`)
                ;(same && !same.disabled ? same : other)?.focus()
            },
            { injector: this.injector },
        )
    }

    /** "Move Catan earlier", for the buttons that reorder the games played. */
    public moveLabel(direction: 'earlier' | 'later', title: string): string {
        return direction === 'earlier'
            ? $localize`:Accessible name of the button that moves a game one place earlier in the order a game night's games were played:Move ${title}:title: earlier`
            : $localize`:Accessible name of the button that moves a game one place later in the order a game night's games were played:Move ${title}:title: later`
    }

    public toggleMatrixCell(attendeeId: number, gameId: number): void {
        this.matrix.update((matrix) =>
            matrix.map((cell) => {
                if (cell.attendeeId !== attendeeId || cell.gameId !== gameId) return cell
                this.playerChoices.set(`${attendeeId}:${gameId}`, !cell.selected)
                return { ...cell, selected: !cell.selected }
            }),
        )
    }

    public isMatrixCellSelected(attendeeId: number, gameId: number): boolean {
        return this.matrix().some((cell) => cell.attendeeId === attendeeId && cell.gameId === gameId && cell.selected)
    }

    public getSelectedParticipantCount(gameId: number): number {
        return this.matrix().filter((cell) => cell.gameId === gameId && cell.selected).length
    }

    public hasParticipantsForEveryGame(): boolean {
        const selectedGames = this.getSelectedGames()

        return (
            selectedGames.length > 0 &&
            this.recordedPlays().every(
                (play) =>
                    (play.participantIds?.length ?? 0) + (play.participantPersonIds?.length ?? 0) > 0 &&
                    (play.results ?? []).every(
                        (result) =>
                            result.score === null ||
                            result.score === undefined ||
                            (Number.isInteger(result.score) && Math.abs(result.score) <= 1000000),
                    ),
            )
        )
    }

    // --------------------------------------------------------------------------
    //        SUBMISSION
    // --------------------------------------------------------------------------
    private async submitSession(): Promise<void> {
        const group = this.selectedGroup()
        const sessionDate = this.sessionDate.value
        const selectedAttendees = this.attendees().filter((attendee) => attendee.selected)
        const selectedGames = this.getSelectedGames()

        if (!group || !sessionDate || selectedAttendees.length === 0 || selectedGames.length === 0) {
            this.toastService.error(
                $localize`:Toast when the form that records a game night is saved too early:Choose a group, who came, and at least one game before saving.`,
            )
            return
        }

        const games = selectedGames.map(({ game }) => ({
            gameId: game.id,
            participantIds: this.matrix()
                .filter((cell) => cell.gameId === game.id && cell.selected)
                .map((cell) => cell.attendeeId),
        }))

        if (games.some((game) => game.participantIds.length === 0)) {
            this.toastService.error(
                $localize`:Toast when a game in the form that records a game night has no players:Select at least one player for every game.`,
            )
            return
        }

        this.isLoading.set(true)

        try {
            const body: CreatePlaySessionRequest = {
                groupId: group.id,
                sessionDate:
                    this.editingId &&
                    this.pendingRecording &&
                    isoDay(new Date(this.pendingRecording.sessionDate), this.pendingRecording.timezone) === sessionDate
                        ? this.pendingRecording.sessionDate
                        : new Date(`${sessionDate}T12:00:00`).toISOString(),
                timezone: this.pendingRecording?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
                notes: this.sessionNotes.value?.trim() || undefined,
                ...(selectedAttendees.some((attendee) => !this.usesGroupPeople() || attendee.user.id < 0)
                    ? {
                          attendeeIds: selectedAttendees
                              .filter((attendee) => !this.usesGroupPeople() || attendee.user.id < 0)
                              .map((attendee) => Math.abs(attendee.user.id)),
                      }
                    : {}),
                ...(this.usesGroupPeople() && selectedAttendees.some((attendee) => attendee.user.id > 0)
                    ? { groupPersonIds: selectedAttendees.filter((attendee) => attendee.user.id > 0).map((attendee) => attendee.user.id) }
                    : {}),
                games: this.recordedPlays(),
            }
            let sessionId: number
            if (this.editingId) {
                await firstValueFrom(this.api.correctSession(this.editingId, { ...body, revision: this.revision }))
                sessionId = this.editingId
            } else {
                const { key, request } = this.recordSubmission.prepare(body, () => body)
                sessionId = (await firstValueFrom(this.api.createPlaySession(request, key))).sessionId
                this.recordSubmission.clear()
            }

            this.toastService.success($localize`:Toast after recording a game night:Session saved.`)
            // Play › History and Home read these cached lists; reload them so the new session shows up.
            this.dataService.refreshUserHistory()
            this.dataService.refreshUserMeets()
            await this.router.navigate(['/sessions', sessionId], { queryParams: { saved: 1 } })
        } catch (error) {
            const status = (error as { status?: number }).status
            const maybeCreated = !this.editingId && isSaveOutcomeUnknown(error)
            if (maybeCreated) {
                this.recordSubmission.keep()
                this.dataService.refreshUserHistory()
                this.dataService.refreshUserMeets()
            } else if (!this.editingId) this.recordSubmission.clear()
            this.recordingError.set(
                status === 409
                    ? $localize`:Error when a recorded game night changed while you corrected it:This session changed while you were editing. Your changes have not been saved. Reload the recording before trying again.`
                    : maybeCreated
                      ? $localize`:Error when Board Vault did not answer in time after recording a game night, so it may or may not be saved:We couldn’t confirm the session was saved. Your choices are still here: try again without changing them and it won’t be saved twice.`
                      : $localize`:Error when a game night could not be recorded:Could not save the session. Your choices are still here; check your connection and try again.`,
            )
            this.toastService.error(this.recordingError())
        } finally {
            this.isLoading.set(false)
        }
    }

    public setDay(offset: number): void {
        this.sessionDate.setValue(this.dayValue(offset))
    }

    public async searchCatalog(): Promise<void> {
        const group = this.selectedGroup()
        const query = this.gameQuery().trim()
        if (!group || !query) return
        this.catalogLoading.set(true)
        this.catalogError.set(false)
        try {
            const games = await firstValueFrom(this.api.getGroupPersonCatalog(group.id, query))
            if (this.selectedGroup()?.id === group.id && this.gameQuery().trim() === query) this.catalogResults.set(games)
        } catch {
            this.catalogError.set(true)
        } finally {
            this.catalogLoading.set(false)
        }
    }

    /** Adds a catalogue game nobody here owns, already ticked; recording a play never adds ownership. */
    public addCatalogGame(game: GameCompleteType): void {
        if (!this.games().some((selection) => selection.game.id === game.id && selection.selected))
            this.playOrder.update((order) => [...order.filter((id) => id !== game.id), game.id])
        this.extras.update((previous) => (previous.some((item) => item.id === game.id) ? previous : [...previous, game]))
        this.games.update((games) =>
            games.some((selection) => selection.game.id === game.id)
                ? games.map((selection) => (selection.game.id === game.id ? { ...selection, selected: true } : selection))
                : [...games, { game, selected: true }],
        )
    }

    /** Switches this form to starting a night now, keeping the group and people already chosen. */
    public switchToLive(): void {
        this.isLive.set(true)
        void this.router.navigate([], {
            relativeTo: this.route,
            queryParams: { mode: 'live' },
            queryParamsHandling: 'merge',
            replaceUrl: true,
        })
    }

    /** "2026-10-16" for yesterday (offset -1), in the browser's own day. */
    public dayValue(offset: number): string {
        const date = new Date()
        date.setDate(date.getDate() + offset)
        return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
    }

    public repeatGame(gameId: number): void {
        if (this.recordedPlays().length >= 100) return
        this.additionalPlays.update((plays) => [
            ...plays,
            {
                key: this.nextPlayKey++,
                gameId,
                participantIds: this.getSelectedAttendees().map((attendee) => attendee.user.id),
                results: {},
            },
        ])
    }
    public removePlay(key: number): void {
        this.additionalPlays.update((plays) => plays.filter((play) => play.key !== key))
    }
    public playsFor(gameId: number): PlayChoice[] {
        return this.additionalPlays().filter((play) => play.gameId === gameId)
    }
    public togglePlayPerson(key: number, personId: number): void {
        this.additionalPlays.update((plays) =>
            plays.map((play) =>
                play.key === key
                    ? {
                          ...play,
                          participantIds: play.participantIds.includes(personId)
                              ? play.participantIds.filter((id) => id !== personId)
                              : [...play.participantIds, personId],
                      }
                    : play,
            ),
        )
    }
    public resultFor(gameId: number, personId: number, key?: number) {
        return (
            (key === undefined ? this.primaryResults()[gameId] : this.additionalPlays().find((play) => play.key === key)?.results)?.[
                personId
            ] ?? { isWinner: false, score: null }
        )
    }
    public setResult(gameId: number, personId: number, field: 'isWinner' | 'score', value: boolean | string, key?: number): void {
        const result = {
            ...this.resultFor(gameId, personId, key),
            [field]: field === 'score' ? (value === '' ? null : Number(value)) : value,
        }
        if (key === undefined)
            this.primaryResults.update((results) => ({ ...results, [gameId]: { ...results[gameId], [personId]: result } }))
        else
            this.additionalPlays.update((plays) =>
                plays.map((play) => (play.key === key ? { ...play, results: { ...play.results, [personId]: result } } : play)),
            )
    }
    public recordedPlays(): CreatePlaySessionRequest['games'] {
        const selectedPeople = new Set(this.getSelectedAttendees().map((attendee) => attendee.user.id))
        return this.getSelectedGames().flatMap(({ game }) => {
            const first: PlayChoice = {
                key: 0,
                gameId: game.id,
                participantIds: this.matrix()
                    .filter((cell) => cell.gameId === game.id && cell.selected)
                    .map((cell) => cell.attendeeId),
                outcome: this.primaryOutcomes()[game.id],
                results: this.primaryResults()[game.id] ?? {},
            }
            return [first, ...this.playsFor(game.id)].map((play) => {
                const people = play.participantIds.filter((id) => selectedPeople.has(id))
                const results = people.flatMap((id) => {
                    const result = play.results[id]
                    return result && (result.isWinner || result.score !== null)
                        ? [{ ...(this.usesGroupPeople() && id > 0 ? { groupPersonId: id } : { accountId: Math.abs(id) }), ...result }]
                        : []
                })
                return {
                    gameId: game.id,
                    ...(people.some((id) => !this.usesGroupPeople() || id < 0)
                        ? { participantIds: people.filter((id) => !this.usesGroupPeople() || id < 0).map((id) => Math.abs(id)) }
                        : {}),
                    ...(this.usesGroupPeople() && people.some((id) => id > 0)
                        ? { participantPersonIds: people.filter((id) => id > 0) }
                        : {}),
                    ...(play.outcome ? { outcome: play.outcome } : {}),
                    ...(results.length ? { results } : {}),
                }
            })
        })
    }

    public async loadRecording(): Promise<void> {
        if (!this.editingId) return
        this.loadingRecording.set(true)
        this.recordingError.set('')
        try {
            const recording = await firstValueFrom(this.api.getSessionRecording(this.editingId))
            const user = this.currentUser()
            if (!user) throw new Error('Sign in again')
            const games = await Promise.all(
                [...new Set(recording.games.map((play) => play.gameId))].map((id) => firstValueFrom(this.api.getGameView(user.id, id))),
            )
            this.pendingRecording = recording
            this.recordingRestored = false
            this.extras.set(games.map((game) => game.gameData))
            this.revision = recording.revision
            this.sessionDate.setValue(isoDay(new Date(recording.sessionDate), recording.timezone))
            this.sessionNotes.setValue(recording.notes ?? '')
            const group = this.userGroups().find((group) => group.id === recording.groupId)
            if (group) {
                this.selectedGroup.set(null)
                this.selectGroup(group)
            }
        } catch {
            this.recordingError.set(
                $localize`:Error when a recorded game night could not load for correcting:Could not load this recording. Check your access and connection, then retry.`,
            )
        } finally {
            this.loadingRecording.set(false)
        }
    }

    private restoreRecording(): void {
        const recording = this.pendingRecording
        if (!recording || this.recordingRestored || this.selectedGroup()?.id !== recording.groupId) return
        if (recording.groupPersonIds?.length && !this.usesGroupPeople()) return
        this.recordingRestored = true
        const ids = this.usesGroupPeople()
            ? [...(recording.groupPersonIds ?? []), ...(recording.attendeeIds ?? []).map((id) => -id)]
            : (recording.attendeeIds ?? [])
        this.attendees.update((people) => people.map((person) => ({ ...person, selected: ids.includes(person.user.id) })))
        const games = new Map(this.extras().map((game) => [game.id, game]))
        this.games.set([...games.values()].map((game) => ({ game, selected: recording.games.some((play) => play.gameId === game.id) })))
        // The recording lists its games in the order they were played (#379).
        this.playOrder.set([...new Set(recording.games.map((play) => play.gameId))])
        const primary = new Set<number>()
        const outcomes: Record<number, PlayChoice['outcome']> = {}
        const results: Record<number, PlayChoice['results']> = {}
        const extra: PlayChoice[] = []
        const matrix: MatrixCell[] = []
        for (const play of recording.games) {
            const participantIds = this.usesGroupPeople()
                ? [...(play.participantPersonIds ?? []), ...(play.participantIds ?? []).map((id) => -id)]
                : (play.participantIds ?? [])
            const playResults = Object.fromEntries(
                (play.results ?? []).map((result) => [
                    result.groupPersonId ?? (this.usesGroupPeople() ? -(result.accountId as number) : result.accountId),
                    { isWinner: result.isWinner, score: result.score ?? null },
                ]),
            )
            if (primary.has(play.gameId))
                extra.push({ key: this.nextPlayKey++, gameId: play.gameId, participantIds, outcome: play.outcome, results: playResults })
            else {
                primary.add(play.gameId)
                outcomes[play.gameId] = play.outcome
                results[play.gameId] = playResults
                for (const id of ids) {
                    matrix.push({ gameId: play.gameId, attendeeId: id, selected: participantIds.includes(id) })
                    this.playerChoices.set(`${id}:${play.gameId}`, participantIds.includes(id))
                }
            }
        }
        this.matrix.set(matrix)
        this.primaryOutcomes.set(outcomes)
        this.primaryResults.set(results)
        this.additionalPlays.set(extra)
    }

    private async submitLive(): Promise<void> {
        const group = this.selectedGroup()
        if (!group) return
        this.isLoading.set(true)
        try {
            const ids = this.getSelectedAttendees().map((attendee) => attendee.user.id)
            const people = this.usesGroupPeople() ? { groupPersonIds: ids } : { attendeeIds: ids }
            // A retry resends the first try's start time: the API refuses the key with a different request.
            const { key, request } = this.liveSubmission.prepare({ groupId: group.id, ...people }, () => ({
                groupId: group.id,
                sessionDate: new Date().toISOString(),
                timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                plannedGameIds: [],
                ...people,
            }))
            const session = await firstValueFrom(this.api.startLiveSession(request, key))
            this.liveSubmission.clear()
            this.dataService.refreshUserMeets()
            await this.router.navigate(['/sessions', session.sessionId])
        } catch (error) {
            const maybeStarted = isSaveOutcomeUnknown(error)
            if (maybeStarted) {
                this.liveSubmission.keep()
                this.dataService.refreshUserMeets()
            } else this.liveSubmission.clear()
            this.recordingError.set(
                maybeStarted
                    ? $localize`:Error when Board Vault did not answer in time after starting a game night, so it may or may not have started:We couldn’t confirm the night was started. Your choices are still here: try again without changing them and it won’t be started twice.`
                    : $localize`:Error when a game night could not be started:Could not start the night. Your choices are still here; try again.`,
            )
        } finally {
            this.isLoading.set(false)
        }
    }

    // --------------------------------------------------------------------------
    //        UTILITY METHODS
    // --------------------------------------------------------------------------
    public getStepInfo(): StepInfo {
        const step = this.steps.find((step) => step.key === this.currentStep()) ?? this.steps[0]
        // A night starting now has no day to pick, and the people are the ones here.
        return this.isLive() && step.key === 'who'
            ? {
                  ...step,
                  label: $localize`:First step of the form that starts a game night now:Who is here`,
                  description: $localize`:Under the first step of the form that starts a game night now:Pick the group and who is here.`,
              }
            : step
    }

    public getStepIndex(step: SessionStep): number {
        return STEP_ORDER.indexOf(step)
    }

    /**
     * The signed-in person recording the night is not among who came (#374). Recording for others is fine, but the
     * night then stays out of their own history, which is how a night of 2026-11-28 got lost.
     */
    public recorderLeftOut(): boolean {
        const me = this.currentUserId()
        if (me === undefined || this.peopleLoading() || this.peopleError()) return false
        const selected = this.getSelectedAttendees().map((attendee) => attendee.user.id)
        if (selected.length === 0) return false
        if (!this.usesGroupPeople()) return !selected.includes(me)
        // Group people by id; an account recorded before group people sits negated (see restoreRecording).
        const myPersonIds = new Set(
            this.groupPeople()
                .filter((entry) => entry.person.accountId === me)
                .map((entry) => entry.person.id),
        )
        return !selected.some((id) => id === -me || myPersonIds.has(id))
    }

    public getSelectedAttendees(): AttendeeSelection[] {
        return this.attendees().filter((a) => a.selected)
    }

    public getSelectedAttendeeNames(): string {
        return formatList(this.getSelectedAttendees().map((attendee) => attendee.user.displayName || attendee.user.username))
    }

    public sessionSuggestionLabel(sessionId: number): string {
        const history = [...(this.dataService.userHistory?.() ?? []), ...(this.nightsAround()?.records ?? [])].find(
            (record) => record.meetData.id === sessionId,
        )
        const titles = history?.gamesPlayed.map((play) => this.getGameTitle(play.gameData)) ?? []
        return titles.length > 0
            ? formatList(titles)
            : $localize`:Link to a game night on the same day that has no games recorded yet:View people and games`
    }
    public primaryPlayers(gameId: number): number[] {
        return this.matrix()
            .filter((cell) => cell.gameId === gameId && cell.selected)
            .map((cell) => cell.attendeeId)
    }
    public playerName(id: number): string {
        const attendee = this.attendees().find((attendee) => attendee.user.id === id)
        return attendee?.user.displayName || attendee?.user.username || $localize`:Name shown for a player whose name is not known:Player`
    }
    public playTitle(gameId: number): string {
        const game = this.games().find((selection) => selection.game.id === gameId)?.game
        return game ? this.getGameTitle(game) : $localize`:Title shown for a game whose title is not known:Game`
    }
    /** Account ids sit negated beside group-person ids in this form (see restoreRecording), so look them up the same way. */
    public namesForPlay(play: CreatePlaySessionRequest['games'][number]): string {
        const accounts = (play.participantIds ?? []).map((id) => (this.usesGroupPeople() ? -id : id))
        return formatList([...(play.participantPersonIds ?? []), ...accounts].map((id) => this.playerName(id)))
    }

    public playImage(gameId: number): string {
        return this.games().find((selection) => selection.game.id === gameId)?.game.imageUrl ?? ''
    }

    public getPlayerNames(gameId: number): string {
        return this.getSelectedAttendees()
            .filter((attendee) => this.isMatrixCellSelected(attendee.user.id, gameId))
            .map((attendee) => attendee.user.displayName || attendee.user.username)
            .join(', ')
    }

    /** The chosen games in the order they were played (#379); the plays are saved in this order. */
    public getSelectedGames(): GameSelection[] {
        const place = new Map(this.playOrder().map((id, index) => [id, index]))
        const at = (selection: GameSelection) => place.get(selection.game.id) ?? Number.MAX_SAFE_INTEGER
        return this.games()
            .filter((g) => g.selected)
            .sort((a, b) => at(a) - at(b))
    }

    public getGameTitle(game: GameCompleteType): string {
        return gameTitle(game)
    }

    public get pageTitle(): string {
        if (this.editingId) return $localize`:Title of the form that corrects a recorded game night:Correct this session`
        if (this.isLive()) return $localize`:Title of the form that starts a game night now:Start playing now`
        return $localize`:Title of the form that records a game night that already happened:Record a session`
    }

    /** "Open the recorded night", by status, for a night already on the chosen day. */
    public sameDayLabel(status: string, games: string): string {
        if (status === 'completed') {
            return $localize`:Link to a recorded game night on the same day; the placeholder lists its games:Open the recorded night · ${games}:games:`
        }
        if (status === 'active') {
            return $localize`:Link to a game night going on now on the same day; the placeholder lists its games:Open the live night · ${games}:games:`
        }
        return $localize`:Link to a planned game night on the same day; the placeholder lists its games:Open the planned night · ${games}:games:`
    }

    /** "Search 12 games", for the search field of the games step. */
    public searchPlaceholder(count: number): string {
        return new Intl.PluralRules(intlLocale()).select(count) === 'one'
            ? $localize`:search games placeholder, one|Placeholder of the search field in the games step; the placeholder is how many games there are:Search ${count}:count: game`
            : $localize`:search games placeholder, other|Placeholder of the search field in the games step; the placeholder is how many games there are:Search ${count}:count: games`
    }

    /** "Play 2 of Catan", for the group of buttons of one extra play. */
    public playGroupLabel(number: number, title: string): string {
        return $localize`:Accessible name of the people buttons of one play of a game; the play number, then the game title:Play ${number}:number: of ${title}:title:`
    }

    public getSessionDateLabel(): string {
        const value = this.sessionDate.value
        if (!value) return $localize`:The day of a game night in the form that records it, before one is chosen:Not set`
        return formatDateTime(new Date(`${value}T12:00:00`), { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })
    }

    public retryGroups(): void {
        this.dataService.refreshUserGroups()
    }
}
