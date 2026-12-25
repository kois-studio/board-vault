import { NgTemplateOutlet } from '@angular/common'
import { Component, computed, DestroyRef, effect, inject, linkedSignal, signal, untracked } from '@angular/core'
import { toSignal } from '@angular/core/rxjs-interop'
import { ActivatedRoute, Router, RouterLink } from '@angular/router'
import type { Subscription } from 'rxjs'
import { Api } from '../../../api/api'
import type { GameCompleteType, HistoryRecordType, HistorySummaryType } from '../../../api/api.types'
import { HistoryEntryComponent, type HistoryEntryView } from '../../../components/history-entry/history-entry.component'
import { SkeletonHistoryComponent } from '../../../components/skeletons/skeleton-history/skeleton-history.component'
import { ButtonComponent } from '../../../components/ui/button/button.component'
import { ContainerWrapperComponent } from '../../../components/ui/container-wrapper/container-wrapper.component'
import { IconComponent } from '../../../components/ui/icon/icon.component'
import { PageHeaderComponent } from '../../../components/ui/page-header/page-header.component'
import { isPending } from '../../../core/async/resource-state'
import { formatDateTime, intlLocale } from '../../../core/i18n/format'
import { DataService } from '../../../core/services/data.service'
import { attendeeNames, formatAttendeeSummary } from '../../../core/utils/formatAttendeeSummary'
import { gameTitle } from '../../../core/utils/gameTitle'
import { toHistoryEntryView } from '../../../core/utils/historyEntryView'
import { HistoryPager } from '../../../core/utils/historyPager'
import {
    formatWinners,
    type HistoryParticipant,
    historyWinnerNames,
    mergeHistoryParticipants,
} from '../../../core/utils/historyParticipants'
import { sessionDateParts } from '../../../core/utils/sessionTiming'

/** Sessions read at first, and by each "Show older sessions" (#252). */
const PAGE_SIZE = 20

@Component({
    imports: [
        NgTemplateOutlet,
        RouterLink,
        ContainerWrapperComponent,
        IconComponent,
        SkeletonHistoryComponent,
        HistoryEntryComponent,
        PageHeaderComponent,
        ButtonComponent,
    ],
    templateUrl: 'history-page.component.html',
})
export class HistoryPageComponent {
    private readonly api = inject(Api)
    private readonly dataService = inject(DataService)
    private readonly route = inject(ActivatedRoute)
    private readonly router = inject(Router)

    // --------------------------------------------------------------------------
    //        Services signals
    // --------------------------------------------------------------------------
    // dataService
    public readonly currentUser$ = this.dataService.currentUser
    public readonly userGroups$ = this.dataService.userGroups
    public readonly groupsError = computed(() => this.dataService.userGroupsState().status === 'error')
    /** Your history, or one group's part of it, read from the server a page at a time, newest first (#252). */
    public readonly history = new HistoryPager((options) => this.api.getUserGamesHistory(this.currentUser$()?.id ?? 0, options), PAGE_SIZE)
    public readonly historyError = this.history.failed
    /** Totals over every night of the filter, not only the ones shown; null until they load. */
    public readonly summary = signal<HistorySummaryType | null>(null)
    /** The totals are on their way: the numbers keep their place with a bar each, so the nights do not move when they come. */
    public readonly summaryLoading = signal(false)
    public readonly isLoadingHistory = computed(() => !this.currentUser$() || this.history.loading())
    /** The address holds the filters, so Back, Forward and a link to History all show what they say. */
    private readonly queryParams = toSignal(this.route.queryParamMap, { requireSync: true })
    public readonly groupIdFilter = computed(() => this.readIdFilter('groupId'))
    /** Only the nights that played this game (#392); the group page's library links here. */
    public readonly gameIdFilter = computed(() => this.readIdFilter('gameId'))
    /** The games you played, for the Game filter; empty until they load, and if they cannot. */
    private readonly playedGames = signal<Array<GameCompleteType>>([])
    /** The games you played are on their way: the Game filter keeps its place, disabled, as most histories have more than one game. */
    public readonly playedGamesLoading = signal(true)
    /** The chosen game as a night shown names it; kept when another group has no night with it. */
    private readonly chosenGame = linkedSignal<{ id: number | null; found?: GameCompleteType }, GameCompleteType | null>({
        source: () => {
            const id = this.gameIdFilter()
            const found = this.history
                .entries()
                .flatMap((record) => record.gamesPlayed)
                .find((played) => played.gameData.id === id)?.gameData
            return { id, found: found as GameCompleteType | undefined }
        },
        computation: ({ id, found }, previous) => found ?? (previous?.value?.id === id ? previous.value : null),
    })
    /** The Game filter's choices by title, with the chosen game even when you never played it (a group's night without you). */
    public readonly gameOptions = computed(() => {
        const titles = new Map(this.playedGames().map((game) => [game.id, gameTitle(game)]))
        const chosen = this.gameIdFilter()
        const chosenGame = this.chosenGame()
        if (chosen !== null && !titles.has(chosen)) {
            // Without its option, the filter would read "All games" while it is on.
            const unknown = $localize`:Stands for the title of a game that is not loaded, in the game filter on History:Selected game`
            titles.set(chosen, chosenGame ? gameTitle(chosenGame) : unknown)
        }
        const collator = new Intl.Collator(intlLocale())
        return [...titles].map(([id, title]) => ({ id, title })).sort((a, b) => collator.compare(a.title, b.title))
    })
    /** Only the id, so editing your profile keeps the older sessions already shown. */
    private readonly userId = computed(() => this.currentUser$()?.id)
    public readonly historyGroupName = computed(() => {
        const groupId = this.groupIdFilter()
        return groupId ? this.getGroupName(groupId) : null
    })
    public readonly isLoadingGroups = computed(() => isPending(this.dataService.userGroupsState()))
    /** Your groups are loading for the first time: the Group filter keeps its place, disabled (a refresh keeps the list). */
    public readonly groupsFirstLoad = computed(() => this.dataService.userGroupsState().status === 'loading')
    public readonly isUnknownGroupFilter = computed(() => {
        const groupId = this.groupIdFilter()
        return Boolean(
            groupId && !this.isLoadingGroups() && !this.groupsError() && !this.userGroups$().some((group) => group.id === groupId),
        )
    })
    public readonly historyTitle = computed(() => {
        const group = this.historyGroupName()
        return group
            ? $localize`:Title of the History page filtered to one group; the placeholder is the group name:${group}:group: history`
            : $localize`:Title of the History page:History`
    })

    // --------------------------------------------------------------------------
    //        Computed
    // --------------------------------------------------------------------------
    public readonly hasFilteredHistory = computed(() => this.history.entries().length > 0)
    /** Older sessions not shown yet, once the totals say how many; null while that is unknown. */
    public readonly hiddenCount = computed(() => {
        const nights = this.summary()?.nights
        return nights === undefined ? null : Math.max(0, nights - this.history.entries().length)
    })
    /** The sessions shown, grouped by the month they were played in. */
    public readonly visibleMonths = computed(() => {
        const months: Array<{ key: string; label: string; records: Array<HistoryRecordType> }> = []
        for (const record of this.history.entries()) {
            const date = new Date(record.meetData.meetDate)
            const key = `${date.getFullYear()}-${date.getMonth() + 1}`
            const month = months.at(-1)
            if (month?.key === key) month.records.push(record)
            else months.push({ key, label: formatDateTime(date, { month: 'long', year: 'numeric' }), records: [record] })
        }
        return months
    })
    public readonly dateParts = sessionDateParts
    /** The numbers at the top, counted by the server over every night of the filter; null until they load. */
    public readonly historySummary = computed(() => {
        const summary = this.summary()
        if (!summary) return null
        return {
            sessions: summary.nights,
            gamesPlayed: summary.gamesPlayed,
            uniqueGames: summary.uniqueGames,
            people: summary.people,
            mostPlayed: summary.mostPlayed ? { title: gameTitle(summary.mostPlayed.game), count: summary.mostPlayed.nights } : null,
        }
    })
    public readonly mostPlayedSummary = computed(() => {
        const mostPlayed = this.historySummary()?.mostPlayed
        if (!mostPlayed) return null
        const { title, count } = mostPlayed
        return new Intl.PluralRules(intlLocale()).select(count) === 'one'
            ? $localize`:most played sessions, one|After Most played on History; a game title, then in how many game nights it was played, one:${title}:title: · ${count}:count: session`
            : $localize`:most played sessions, other|After Most played on History; a game title, then in how many game nights it was played, more than one:${title}:title: · ${count}:count: sessions`
    })

    private summaryRequest: Subscription | null = null

    constructor() {
        this.dataService.use(['groups'])
        // The first page and the totals of the filter: again for another user, another group, or a changed history.
        effect(() => {
            const userId = this.userId()
            const groupId = this.groupIdFilter() ?? undefined
            const gameId = this.gameIdFilter() ?? undefined
            this.dataService.userHistoryRevision()
            untracked(() => this.load(userId, groupId, gameId))
        })
        // The Game filter's choices: once per user; without them the filter still works from a link.
        effect((onCleanup) => {
            const userId = this.userId()
            // Never another account's games, even for a moment.
            this.playedGames.set([])
            this.playedGamesLoading.set(true)
            if (!userId) return
            const request = this.api.getUserPlayedGames(userId).subscribe({
                next: (games) => {
                    this.playedGames.set(games)
                    this.playedGamesLoading.set(false)
                },
                error: () => {
                    this.playedGames.set([])
                    this.playedGamesLoading.set(false)
                },
            })
            onCleanup(() => request.unsubscribe())
        })
        inject(DestroyRef).onDestroy(() => {
            this.history.destroy()
            this.summaryRequest?.unsubscribe()
        })
    }

    /** The view of one recorded night for `<app-history-entry>`. */
    public toHistoryEntry(record: HistoryRecordType): HistoryEntryView {
        return toHistoryEntryView(record, { groupName: this.getGroupName(record.meetData.groupId), currentUserId: this.currentUser$()?.id })
    }

    public getGroupName(groupId: number): string {
        return (
            this.userGroups$().find((group) => group.id === groupId)?.name ??
            $localize`:Stands for the name of a group that is not loaded, on History:Selected group`
        )
    }

    /** Attendees recorded as accounts, group people, or both, each listed once. */
    public getAttendees(record: HistoryRecordType): Array<HistoryParticipant> {
        return mergeHistoryParticipants(record.attendedBy, record.attendedByPeople)
    }

    /** Players of one game, recorded as accounts, group people, or both, each listed once. */
    public getWinners(game: HistoryRecordType['gamesPlayed'][number]): string {
        return formatWinners(historyWinnerNames(game))
    }

    public getPlayers(game: HistoryRecordType['gamesPlayed'][number]): Array<HistoryParticipant> {
        return mergeHistoryParticipants(game.playedBy, game.playedByPeople)
    }

    /** True when the viewer neither came nor played: a group's history lists those nights too (#373). */
    public wasAbsent(record: HistoryRecordType, attendees: Array<HistoryParticipant>): boolean {
        const userId = this.currentUser$()?.id
        if (userId === undefined) return false
        const players = record.gamesPlayed.flatMap((game) => this.getPlayers(game))
        return ![...attendees, ...players].some((person) => person.accountId === userId)
    }

    /** People without an avatar (no account) show their initials. */
    public avatarFor(person: HistoryParticipant): HistoryParticipant['avatar'] {
        return (
            person.avatar ?? {
                type: 'initials',
                initials: this.getGameInitials(person.displayName),
                backgroundColor: '#64748b',
                iconName: null,
                emoji: null,
            }
        )
    }

    /** True when every attendee played the game, so the card can say "Everyone played". */
    public playedEveryone(players: Array<HistoryParticipant>, attendees: Array<HistoryParticipant>): boolean {
        if (attendees.length < 2) return false
        const playerKeys = new Set(players.map((player) => player.key))
        return attendees.every((attendee) => playerKeys.has(attendee.key))
    }

    /** Reads the sessions before the last one shown. */
    public showMore(): void {
        this.history.loadMore()
    }

    public getAttendeeSummary(attendees: Array<{ displayName: string; username: string }>): string {
        return formatAttendeeSummary(attendees)
    }

    public getPlayedBySummary(players: Array<{ displayName: string; username: string }>): string {
        return attendeeNames(players)
    }

    /** Tries again what failed: the first page with its totals, or the older page. */
    public retryHistory(): void {
        if (this.history.failed()) this.load(this.currentUser$()?.id, this.groupIdFilter() ?? undefined, this.gameIdFilter() ?? undefined)
        else this.history.retry()
    }

    public setGroupFilter(event: Event): void {
        const value = (event.target as HTMLSelectElement).value
        const groupId = Number(value)
        const nextGroupId = Number.isInteger(groupId) && groupId > 0 ? groupId : null
        void this.router.navigate([], {
            relativeTo: this.route,
            queryParams: { groupId: nextGroupId },
            queryParamsHandling: 'merge',
        })
    }

    public setGameFilter(event: Event): void {
        const gameId = Number((event.target as HTMLSelectElement).value)
        const nextGameId = Number.isInteger(gameId) && gameId > 0 ? gameId : null
        void this.router.navigate([], {
            relativeTo: this.route,
            queryParams: { gameId: nextGameId },
            queryParamsHandling: 'merge',
        })
    }

    public getGameTitle(game: Parameters<typeof gameTitle>[0]): string {
        return gameTitle(game)
    }

    /** First letters of the first two words: "Love Letter" is "LL". */
    public getGameInitials(title: string): string {
        return title
            .split(/\s+/)
            .filter(Boolean)
            .map((word) => word[0])
            .join('')
            .slice(0, 2)
            .toUpperCase()
    }

    /** The first page and the totals of the filter. The totals only add numbers, so if they fail the list still shows. */
    private load(userId: number | undefined, groupId: number | undefined, gameId?: number): void {
        this.summaryRequest?.unsubscribe()
        this.summary.set(null)
        this.summaryLoading.set(false)
        if (!userId) return
        this.history.reset({ groupId, gameId })
        this.summaryLoading.set(true)
        this.summaryRequest = this.api.getUserHistorySummary(userId, { groupId, gameId }).subscribe({
            next: (summary) => {
                this.summary.set(summary)
                this.summaryLoading.set(false)
            },
            error: () => {
                this.summary.set(null)
                this.summaryLoading.set(false)
            },
        })
    }

    private readIdFilter(name: 'groupId' | 'gameId'): number | null {
        const id = Number(this.queryParams().get(name))
        return Number.isInteger(id) && id > 0 ? id : null
    }
}
