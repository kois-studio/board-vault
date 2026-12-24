import { afterNextRender, Component, computed, DestroyRef, ElementRef, effect, Injector, inject, signal, untracked } from '@angular/core'
import { ActivatedRoute, Router, RouterLink } from '@angular/router'
import { firstValueFrom } from 'rxjs'
import { Api } from '../../../api/api'
import type {
    AccountMeetType,
    GroupOverviewType,
    GroupPersonWorkspaceType,
    RecommendationSignalsType,
    RecommendationsType,
    RecommendationType,
    UserType,
} from '../../../api/api.types'
import { ImageProfileComponent } from '../../../components/image-profile/image-profile.component'
import {
    RecommendationCardComponent,
    RecommendationGroupSignal,
} from '../../../components/recommendation-card/recommendation-card.component'
import { ToastService } from '../../../components/toast/toast.service'
import { ButtonComponent } from '../../../components/ui/button/button.component'
import { ContainerWrapperComponent } from '../../../components/ui/container-wrapper/container-wrapper.component'
import { IconComponent } from '../../../components/ui/icon/icon.component'
import { PageHeaderComponent } from '../../../components/ui/page-header/page-header.component'
import { SpinnerComponent } from '../../../components/ui/spinner/spinner.component'
import { isPending } from '../../../core/async/resource-state'
import { formatList, intlLocale } from '../../../core/i18n/format'
import { isTooManyRequests } from '../../../core/interceptors/rate-limit.interceptor'
import { CustomDatePipe } from '../../../core/pipes/customDate.pipe'
import { DataService } from '../../../core/services/data.service'
import { gameTitle } from '../../../core/utils/gameTitle'
import { canTakePart } from '../../../core/utils/groupPeople'
import { sessionDate, upcomingState } from '../../../core/utils/sessionTiming'

type RecommendationDecisionLens = 'balanced' | 'fresh' | 'favorite'

type AttendeeOption = { id: number; name: string; avatar: UserType['avatar'] | null; games: number }

const DURATION_OPTIONS: Array<{ label: string; minutes: number | null }> = [
    { label: $localize`:Time you have to play, a button on What to play:30 min`, minutes: 30 },
    { label: $localize`:Time you have to play, a button on What to play, one hour:1 h`, minutes: 60 },
    { label: $localize`:Time you have to play, a button on What to play, an hour and a half:1½ h`, minutes: 90 },
    { label: $localize`:Time you have to play, a button on What to play, two hours:2 h`, minutes: 120 },
    { label: $localize`:Time you have to play, a button on What to play, three hours:3 h`, minutes: 180 },
    { label: $localize`:Time you have to play, a button on What to play, any length:No limit`, minutes: null },
]
const LENS_OPTIONS: Array<RecommendationDecisionLens> = ['balanced', 'fresh', 'favorite']
const LENS_HINTS: Record<RecommendationDecisionLens, string> = {
    balanced: $localize`:Hint under the mood buttons on What to play, for Balanced:A mix of proven hits and games you have not played much.`,
    fresh: $localize`:Hint under the mood buttons on What to play, for Something new:Favours games this group has not played yet.`,
    favorite: $localize`:Hint under the mood buttons on What to play, for Group favorite:Favours the games this group rates and plays the most.`,
}
/** Wait this long after the last change before asking for suggestions. */
const RELOAD_DELAY_MS = 300

@Component({
    imports: [
        RouterLink,
        ButtonComponent,
        ContainerWrapperComponent,
        IconComponent,
        ImageProfileComponent,
        RecommendationCardComponent,
        PageHeaderComponent,
        SpinnerComponent,
    ],
    templateUrl: 'recommendations-page.component.html',
})
export class RecommendationsPageComponent {
    private readonly api = inject(Api)
    private readonly route = inject(ActivatedRoute)
    private readonly dataService = inject(DataService)
    private readonly toastService = inject(ToastService)
    private readonly router = inject(Router)
    private readonly destroyRef = inject(DestroyRef)
    private readonly injector = inject(Injector)
    private readonly host = inject<ElementRef<HTMLElement>>(ElementRef)

    public readonly userGroups = this.dataService.userGroups
    public readonly userGroupsError = computed(() => this.dataService.userGroupsState().status === 'error')
    public readonly isLoadingGroups = computed(() => isPending(this.dataService.userGroupsState()))
    public readonly selectedGroupId = signal<number | null>(null)
    public readonly selectedAttendeeIds = signal<Array<number>>([])
    public readonly groupPeople = signal<Array<GroupPersonWorkspaceType>>([])
    public readonly groupPeopleLoading = signal(false)
    /** The group's people couldn't be loaded: suggestions wait, rather than leaving out the people without an account. */
    public readonly groupPeopleError = signal(false)
    /** Suggestions go by group person once the group has people who can take part; otherwise by member account. */
    private readonly usesGroupPeople = computed(() => this.groupPeople().some(canTakePart))
    /** Accounts asked for by the link that opened the page, kept so Retry can pick them again. */
    private requestedAttendeeIds: Array<number> | undefined
    /** Bumped on every load of the group's people, so a slow answer for an older choice is ignored. */
    private peopleLoadVersion = 0
    public readonly preferLonger = signal(false)
    public readonly availableMinutes = signal<number | null>(120)
    public readonly decisionLens = signal<RecommendationDecisionLens>('balanced')
    public readonly recommendations = signal<RecommendationsType | null>(null)
    public readonly recommendationSignals = signal<RecommendationSignalsType | null>(null)
    public readonly isLoading = signal(false)
    public readonly errorMessage = signal<string | null>(null)
    public readonly feedbackState = signal<Record<number, 'saving' | 'interested' | 'not_for_us'>>({})
    public readonly feedbackErrors = signal<Record<number, string>>({})
    public readonly selectedGroup = computed(() => this.userGroups().find((group) => group.id === this.selectedGroupId()) ?? null)
    public readonly pageTitle = computed(() => this.getDecisionTitle(this.selectedGroup()))

    /**
     * The group's next planned night that you can add games to (you are coming, or you organize it),
     * so a suggestion goes onto that night instead of starting a new one.
     */
    public readonly nextNight = computed<AccountMeetType | null>(() => {
        const group = this.selectedGroup()
        const userId = this.dataService.currentUser()?.id
        if (!group || userId === undefined) return null
        return (
            this.dataService
                .userMeets()
                .filter((meet) => meet.groupId === group.id && upcomingState(meet) === 'planned')
                .filter(
                    (meet) =>
                        meet.createdBy === userId ||
                        group.createdBy === userId ||
                        meet.myRsvpStatus === 'pending' ||
                        meet.myRsvpStatus === 'accepted',
                )
                .sort((a, b) => new Date(a.meetDate).getTime() - new Date(b.meetDate).getTime())[0] ?? null
        )
    })
    public readonly nextNightLabel = computed(() => {
        const night = this.nextNight()
        if (!night) return ''
        return sessionDate(night, { weekday: 'short', day: 'numeric', month: 'short' })
    })
    public readonly addingToNight = signal<number | null>(null)
    private readonly customDate = new CustomDatePipe()
    public readonly addedToNight = signal<Record<number, boolean>>({})

    /** Puts a suggestion on the next night's shortlist, with your vote. */
    public async addToNextNight(gameId: number): Promise<void> {
        const night = this.nextNight()
        if (!night || this.addingToNight() !== null) return
        this.addingToNight.set(gameId)
        try {
            await firstValueFrom(this.api.proposeSessionGame(night.id, gameId))
            this.addedToNight.update((added) => ({ ...added, [gameId]: true }))
            this.toastService.success(
                $localize`:Toast after putting a suggested game on a planned night; the placeholder is its date, such as Sat 24 Oct:Added to the ${this.nextNightLabel()}:date: shortlist.`,
                {
                    label: $localize`:Toast button that opens the game night:Open`,
                    run: () => void this.router.navigate(['/sessions', night.id]),
                },
            )
        } catch {
            this.toastService.error(
                $localize`:Toast when a suggested game could not be put on a planned night:Could not add the game to that night.`,
            )
        } finally {
            this.addingToNight.set(null)
        }
    }
    public readonly lensHint = computed(() => LENS_HINTS[this.decisionLens()])
    protected readonly filtersHidden = signal(false)
    public readonly fitCount = computed(() => {
        const result = this.recommendations()
        if (!result) return 0
        if (!result.availableMinutes) return result.recommendations.length
        return result.recommendations.filter((game) => game.gameData.gameAvgDuration > 0).length
    })

    public readonly longerOption = computed(() => {
        const limit = this.availableMinutes()
        return limit ? DURATION_OPTIONS.find((option) => option.minutes === null || option.minutes > limit) : undefined
    })

    public readonly durationLabel = computed(() => {
        const minutes = this.availableMinutes()
        if (!minutes) return $localize`:In the line above the suggestions on What to play, when any length is fine:no time limit`
        const label =
            DURATION_OPTIONS.find((option) => option.minutes === minutes)?.label ??
            $localize`:Time you have to play, a button on What to play:${minutes}:minutes: min`
        return $localize`:In the line above the suggestions on What to play; the placeholder is a time such as 2 h:up to ${label}:time:`
    })
    /** The group's active people, or its members when the people list is unavailable. */
    public readonly attendeeOptions = computed((): Array<AttendeeOption> => {
        const group = this.selectedGroup()
        if (!group) return []
        const people = this.groupPeople().filter(canTakePart)
        if (people.length === 0) {
            return group.members.map((member) => ({
                id: member.id,
                name: member.displayName || member.username,
                avatar: member.avatar,
                games: member.gameCount,
            }))
        }
        return people.map((person) => ({
            id: person.person.id,
            name: person.person.displayName,
            // Linked people keep their avatar on the account.
            avatar:
                person.person.avatar ??
                group.members.find((member) => member.id === person.person.accountId)?.avatar ??
                this.initialsAvatar(person.person.displayName),
            games: this.getGroupPersonGameCount(person),
        }))
    })

    protected readonly DURATION_OPTIONS = DURATION_OPTIONS
    protected readonly LENS_OPTIONS = LENS_OPTIONS
    /** Counts requests, so a slow answer for an older choice cannot replace a newer one. */
    private requestId = 0

    constructor() {
        this.dataService.use(['groups', 'meets'])
        effect(() => {
            const groups = this.userGroups()
            if (groups.length > 0 && this.selectedGroupId() === null) {
                const requestedGroupId = Number(this.route.snapshot.queryParamMap.get('groupId'))
                const requestedGroup = groups.find((group) => group.id === requestedGroupId)
                const group = requestedGroup ?? groups[0]
                if (!group) return
                const requestedAttendeeIds = this.readRequestedAttendeeIds(group)
                this.selectGroup(group.id, requestedAttendeeIds)
            }
        })

        // Suggestions follow the choices: reload shortly after the group, people, time, or lens change.
        effect((onCleanup) => {
            const ready =
                this.selectedGroupId() !== null &&
                !this.groupPeopleLoading() &&
                !this.groupPeopleError() &&
                this.selectedAttendeeIds().length > 0
            this.availableMinutes()
            this.preferLonger()
            this.decisionLens()
            if (!ready) return
            const timer = setTimeout(() => untracked(() => void this.loadRecommendations()), RELOAD_DELAY_MS)
            onCleanup(() => clearTimeout(timer))
        })
    }

    public selectGroup(groupId: number, requestedAttendeeIds?: Array<number>): void {
        const group = this.userGroups().find((candidate) => candidate.id === groupId)
        this.selectedGroupId.set(group?.id ?? null)
        this.requestedAttendeeIds = requestedAttendeeIds
        this.groupPeopleError.set(false)
        this.groupPeople.set([])
        this.selectedAttendeeIds.set([])
        // Only listed groups are offered; one that went away during a refresh has no people to load.
        if (group) this.#loadGroupPeople(groupId)
        else this.groupPeopleLoading.set(false)
        this.recommendations.set(null)
        this.recommendationSignals.set(null)
        this.feedbackState.set({})
        this.feedbackErrors.set({})
        this.errorMessage.set(null)
    }

    /** Loads the group's people again after it failed, keeping the message until the answer comes. */
    public retryGroupPeople(): void {
        const groupId = this.selectedGroupId()
        if (groupId === null || this.groupPeopleLoading()) return
        this.#loadGroupPeople(groupId, true)
    }

    #loadGroupPeople(groupId: number, retrying = false): void {
        const group = this.userGroups().find((candidate) => candidate.id === groupId)
        const requestedAttendeeIds = this.requestedAttendeeIds
        const version = ++this.peopleLoadVersion
        const isCurrent = () => this.peopleLoadVersion === version && this.selectedGroupId() === groupId
        this.groupPeopleLoading.set(true)
        this.api.getGroupPeople(groupId).subscribe({
            next: (response) => {
                if (!isCurrent()) return
                this.groupPeople.set(response.people)
                const people = response.people.filter(canTakePart)
                if (people.length === 0) {
                    // A group without people (yet) suggests for its member accounts.
                    const memberIds = new Set(group?.members.map((member) => member.id) ?? [])
                    const attendeeIds = requestedAttendeeIds?.filter((accountId) => memberIds.has(accountId)) ?? [...memberIds]
                    this.selectedAttendeeIds.set([...new Set(attendeeIds)])
                } else {
                    const requestedParticipantIds = this.readRequestedParticipantIds(group, requestedAttendeeIds, people)
                    this.selectedAttendeeIds.set(requestedParticipantIds ?? people.map((person) => person.person.id))
                }
                this.groupPeopleError.set(false)
                this.groupPeopleLoading.set(false)
                if (retrying) this.#focusFirstPerson()
            },
            error: () => {
                if (!isCurrent()) return
                // Suggesting for the member accounts alone would quietly leave out everyone without one.
                this.groupPeople.set([])
                this.selectedAttendeeIds.set([])
                this.groupPeopleError.set(true)
                this.groupPeopleLoading.set(false)
            },
        })
    }

    /** The Retry button goes away once the people load: put focus on the first person instead of losing it. */
    #focusFirstPerson(): void {
        afterNextRender(
            () => {
                if (this.destroyRef.destroyed) return
                const active = document.activeElement
                if (active !== null && active !== document.body) return
                this.host.nativeElement.querySelector<HTMLElement>('[data-testid="people-chips"] button')?.focus()
            },
            { injector: this.injector },
        )
    }

    public toggleAttendee(accountId: number): void {
        this.selectedAttendeeIds.update((ids) => (ids.includes(accountId) ? ids.filter((id) => id !== accountId) : [...ids, accountId]))
        this.errorMessage.set(null)
    }

    public selectAllAttendees(): void {
        const group = this.selectedGroup()
        if (!group) return

        // The same people the options show: those who can take part, or the members without group people.
        const people = (typeof this.groupPeople === 'function' ? this.groupPeople() : []).filter(canTakePart)

        this.selectedAttendeeIds.set(
            people.length > 0 ? people.map((person) => person.person.id) : group.members.map((member) => member.id),
        )
        this.errorMessage.set(null)
    }

    public clearAttendees(): void {
        this.selectedAttendeeIds.set([])
        this.resetRecommendationState()
    }

    public setAvailableMinutes(minutes: number | null): void {
        this.availableMinutes.set(minutes)
        if (minutes === null) this.preferLonger.set(false)
    }

    public setDecisionLens(value: string): void {
        if (value !== 'balanced' && value !== 'fresh' && value !== 'favorite') return

        this.decisionLens.set(value)
        this.errorMessage.set(null)
    }

    public get decisionLensLabel(): string {
        return this.getDecisionLensLabel(this.decisionLens())
    }

    public getDecisionLensLabel(lens: RecommendationsType['decisionLens']): string {
        switch (lens) {
            case 'fresh':
                return $localize`:Mood button on What to play, favouring games the group has not played:Something new`
            case 'favorite':
                return $localize`:Mood button on What to play, favouring the group's best-loved games:Group favorite`
            default:
                return $localize`:Mood button on What to play, mixing favourites and new games:Balanced`
        }
    }

    public isAttendeeSelected(accountId: number): boolean {
        return this.selectedAttendeeIds().includes(accountId)
    }

    public retryGroups(): void {
        this.dataService.refreshUserGroups()
    }

    private resetRecommendationState(): void {
        this.recommendations.set(null)
        this.recommendationSignals.set(null)
        this.feedbackState.set({})
        this.errorMessage.set(null)
    }

    public async loadRecommendations(): Promise<void> {
        const groupId = this.selectedGroupId()
        const attendeeIds = this.selectedAttendeeIds()
        if (this.groupPeopleLoading() || this.groupPeopleError()) return
        if (!groupId || attendeeIds.length === 0) {
            this.errorMessage.set($localize`:Error on What to play when nobody is chosen:Select a group and at least one attendee.`)
            return
        }

        const requestId = ++this.requestId
        this.isLoading.set(true)
        this.errorMessage.set(null)
        try {
            const availableMinutes = this.availableMinutes()
            const result = await firstValueFrom(
                this.usesGroupPeople()
                    ? this.api.getParticipantRecommendations({
                          groupId,
                          groupPersonIds: attendeeIds,
                          ...(availableMinutes ? { availableMinutes } : {}),
                          ...(availableMinutes && this.preferLonger() ? { preferLonger: true } : {}),
                          decisionLens: this.decisionLens(),
                      })
                    : this.api.getRecommendations({
                          groupId,
                          attendeeIds,
                          ...(availableMinutes ? { availableMinutes } : {}),
                          ...(availableMinutes && this.preferLonger() ? { preferLonger: true } : {}),
                          decisionLens: this.decisionLens(),
                      }),
            )
            if (requestId !== this.requestId) return
            this.recommendations.set(result)
            void this.loadRecommendationSignals(groupId)
        } catch (error) {
            if (requestId !== this.requestId) return
            this.recommendations.set(null)
            this.errorMessage.set(
                // Suggestions reload as the choices change, so this is the page most likely to meet the limit (#384).
                isTooManyRequests(error)
                    ? $localize`:Error on What to play when Board Vault asks to wait after many suggestions in a short time (HTTP 429):That's a lot of suggestions in a short time. Wait a little, then try again.`
                    : $localize`:Error on What to play when the suggestions could not load:Suggestions could not be loaded. Check your connection and try again.`,
            )
        } finally {
            if (requestId === this.requestId) this.isLoading.set(false)
        }
    }

    public async loadRecommendationSignals(groupId: number): Promise<void> {
        try {
            const signals = await firstValueFrom(this.api.getRecommendationSignals(groupId))
            // Another group was chosen meanwhile: these are not its votes.
            if (this.selectedGroupId() !== groupId) return
            this.recommendationSignals.set(signals)
            const votes = Object.fromEntries(
                signals.signals
                    .filter((signal) => signal.yourFeedback === 'interested' || signal.yourFeedback === 'not_for_us')
                    .map((signal) => [signal.gameId, signal.yourFeedback]),
            ) as Record<number, 'interested' | 'not_for_us'>
            // A vote on another game may still be saving: it stays so until it answers.
            this.feedbackState.update((state) => ({
                ...votes,
                ...Object.fromEntries(Object.entries(state).filter(([, vote]) => vote === 'saving')),
            }))
        } catch {
            if (this.selectedGroupId() !== groupId) return
            // Group signals enrich the decision surface; they should not hide usable recommendations.
            this.recommendationSignals.set(null)
        }
    }

    public getRecommendationSignal(gameId: number): RecommendationSignalsType['signals'][number] | null {
        return this.recommendationSignals()?.signals.find((signal) => signal.gameId === gameId) ?? null
    }

    /** The group's votes on a suggestion, for the card. */
    public getGroupSignal(gameId: number): RecommendationGroupSignal | null {
        const signal = this.getRecommendationSignal(gameId)
        if (!signal) return null
        return {
            interestedCount: signal.interestedCount,
            interestedNames: this.getInterestedMemberNames(signal),
            notForUsCount: signal.notForUsCount,
        }
    }

    public getInterestedMemberNames(signal: RecommendationSignalsType['signals'][number]): string {
        return formatList(signal.interestedBy.slice(0, 3).map((member) => member.displayName || member.username))
    }

    public getRecommendationHistoryLabel(lastPlayedAt: string | null): string {
        return lastPlayedAt
            ? $localize`:Whether the group has played a suggested game:Last played by this group`
            : $localize`:Recommendation reason:Not played by this group yet`
    }

    /** "Last played 2 October 2026", or "New to this group", on a suggestion's card. */
    public lastPlayedLabel(lastPlayedAt: string | null): string {
        return lastPlayedAt
            ? $localize`:On a suggested game's card; the placeholder is the date the group last played it:Last played ${this.customDate.transform(lastPlayedAt)}:date:`
            : $localize`:On a suggested game's card when the group has never played it:New to this group`
    }

    public getRecommendationParticipantIds(result: RecommendationsType): string {
        return (result.participantIds ?? result.attendeeIds).join(',')
    }

    public getDecisionTitle(group: Pick<GroupOverviewType, 'name'> | null): string {
        return group
            ? $localize`:Title of What to play for a group; the placeholder is the group name:What should ${group.name}:group: play?`
            : $localize`:Title of What to play before a group is chosen:Decide what to play`
    }

    public async saveFeedback(gameId: number, feedback: 'interested' | 'not_for_us'): Promise<void> {
        const groupId = this.selectedGroupId()
        const attendeeIds = this.selectedAttendeeIds()
        if (
            !groupId ||
            attendeeIds.length === 0 ||
            this.feedbackState()[gameId] === 'saving' ||
            this.feedbackState()[gameId] === feedback
        ) {
            return
        }

        this.feedbackState.update((state) => ({ ...state, [gameId]: 'saving' }))
        this.feedbackErrors.update((state) => {
            const nextState = { ...state }
            delete nextState[gameId]
            return nextState
        })
        try {
            await firstValueFrom(
                this.usesGroupPeople()
                    ? this.api.createParticipantRecommendationFeedback({
                          groupId,
                          gameId,
                          participantIds: attendeeIds,
                          feedback,
                      })
                    : this.api.createRecommendationFeedback({
                          groupId,
                          gameId,
                          attendeeIds,
                          feedback,
                      }),
            )
            this.feedbackState.update((state) => ({ ...state, [gameId]: feedback }))
            void this.loadRecommendationSignals(groupId)
        } catch {
            this.feedbackState.update((state) => {
                const nextState = { ...state }
                delete nextState[gameId]
                return nextState
            })
            this.feedbackErrors.update((state) => ({
                ...state,
                [gameId]: $localize`:Under a suggested game when your Interested or Not for us vote could not be saved:Feedback could not be saved. Try again.`,
            }))
        }
    }

    /** A person chip's tooltip: their name and how many games they own. */
    public personTitle(person: AttendeeOption): string {
        return new Intl.PluralRules(intlLocale()).select(person.games) === 'one'
            ? $localize`:person games tooltip, one|Tooltip of a person on What to play; their name and how many games they own, one:${person.name}:name: · ${person.games}:count: game`
            : $localize`:person games tooltip, other|Tooltip of a person on What to play; their name and how many games they own, more than one:${person.name}:name: · ${person.games}:count: games`
    }

    /** The name of a suggestion's two vote buttons for screen readers. */
    public opinionLabel(title: string): string {
        return $localize`:Accessible name of the vote buttons on a suggested game; the placeholder is the game title:Your opinion on ${title}:title:`
    }

    public getGameTitle(recommendation: RecommendationType): string {
        return gameTitle(recommendation.gameData)
    }

    private initialsAvatar(name: string): UserType['avatar'] {
        const initials = name
            .split(/\s+/)
            .filter(Boolean)
            .map((word) => word[0])
            .join('')
            .slice(0, 2)
            .toUpperCase()
        return { type: 'initials', initials, backgroundColor: '#64748b', iconName: null, emoji: null }
    }

    public getMemberName(group: GroupOverviewType, accountId: number): string {
        const person = this.groupPeople().find((candidate) => candidate.person.id === accountId)
        if (person) return person.person.displayName
        const member = group.members.find((candidate) => candidate.id === accountId)
        return member?.displayName || member?.username || $localize`:Stand-in name for a group member whose name is unknown:Member`
    }

    public getGroupPersonGameCount(person: GroupPersonWorkspaceType): number {
        return person.ownership.filter((ownership) => ownership.status === 'asserted').length
    }

    public selectedAttendeeNames(group: GroupOverviewType): string {
        return this.selectedAttendeeIds()
            .map((accountId) => this.getMemberName(group, accountId))
            .join(', ')
    }

    private readRequestedAttendeeIds(group: GroupOverviewType): Array<number> | undefined {
        const rawValue = this.route.snapshot.queryParamMap.get('attendeeIds')
        if (!rawValue) return undefined

        const memberIds = new Set(group.members.map((member) => member.id))
        const requestedIds = rawValue
            .split(',')
            .map((value) => Number(value))
            .filter((accountId) => Number.isInteger(accountId) && memberIds.has(accountId))

        return requestedIds.length > 0 ? [...new Set(requestedIds)] : undefined
    }

    private readRequestedParticipantIds(
        group: GroupOverviewType | undefined,
        requestedAttendeeIds: Array<number> | undefined,
        people: Array<GroupPersonWorkspaceType>,
    ): Array<number> | undefined {
        const rawValue = this.route.snapshot.queryParamMap.get('participantIds')
        if (rawValue) {
            const peopleIds = new Set(people.map((person) => person.person.id))
            const requestedIds = rawValue
                .split(',')
                .map((value) => Number(value))
                .filter((personId) => Number.isInteger(personId) && peopleIds.has(personId))
            if (requestedIds.length > 0) return [...new Set(requestedIds)]
        }

        if (!requestedAttendeeIds || !group) return undefined
        const requestedAccounts = new Set(requestedAttendeeIds)
        const requestedIds = people
            .filter((person) => person.person.accountId !== null && requestedAccounts.has(person.person.accountId))
            .map((person) => person.person.id)
        return requestedIds.length > 0 ? [...new Set(requestedIds)] : undefined
    }
}
