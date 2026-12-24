import { Component, computed, inject, signal } from '@angular/core'
import { RouterLink } from '@angular/router'
import { CardGameComponent } from '../../../components/card-game/card-game.component'
import { PendingProposalsComponent, pendingProposalsFor } from '../../../components/pending-proposals/pending-proposals.component'
import { SkeletonCardGameComponent } from '../../../components/skeletons/skeleton-card-game/skeleton-card-game.component'
import { ButtonComponent } from '../../../components/ui/button/button.component'
import { ContainerWrapperComponent } from '../../../components/ui/container-wrapper/container-wrapper.component'
import { IconComponent } from '../../../components/ui/icon/icon.component'
import { PageHeaderComponent } from '../../../components/ui/page-header/page-header.component'
import { isFirstLoad } from '../../../core/async/resource-state'
import { intlLocale } from '../../../core/i18n/format'
import { GameTitlePipe } from '../../../core/pipes/game-title.pipe'
import { DataService } from '../../../core/services/data.service'
import { gameTitle } from '../../../core/utils/gameTitle'
import { playsWith } from '../../../core/utils/plural'
@Component({
    imports: [
        GameTitlePipe,
        ButtonComponent,
        CardGameComponent,
        PendingProposalsComponent,
        ContainerWrapperComponent,
        RouterLink,
        PageHeaderComponent,
        SkeletonCardGameComponent,
        IconComponent,
    ],
    templateUrl: 'my-games-page.component.html',
})
export class MyGamesPageComponent {
    private readonly dataService = inject(DataService)

    constructor() {
        this.dataService.use(['games', 'proposals'])
    }
    // --------------------------------------------------------------------------
    //        Services signals
    // --------------------------------------------------------------------------
    public readonly isLoadingUserGames = computed(() => isFirstLoad(this.dataService.userGamesState()))
    // dataService
    public readonly currentUser$ = this.dataService.currentUser
    public readonly userGames$ = this.dataService.userGames
    public readonly userGamesError = computed(() => this.dataService.userGamesState().status === 'error')
    /** Games you proposed for your shelf, waiting for review (#385). */
    public readonly pendingOnShelf = computed(() => pendingProposalsFor(this.dataService.userProposals(), 'shelf'))

    // Filter and sort, all client-side: a shelf is small. A short shelf is
    // easier to scan than to filter, so the toolbar appears from TOOLBAR_FROM games.
    public readonly TOOLBAR_FROM = 12
    public readonly PLAYER_OPTIONS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]
    public readonly showToolbar = computed(() => this.userGames$().length >= this.TOOLBAR_FROM)
    public readonly filterText = signal('')
    /** Only games that play with this many people; null for any. */
    public readonly playerCount = signal<number | null>(null)
    public readonly sortBy = signal<'title' | 'duration'>('title')
    public readonly visibleGames = computed(() => {
        const toolbar = this.showToolbar()
        const query = toolbar ? this.filterText().trim().toLowerCase() : ''
        const players = toolbar ? this.playerCount() : null
        const games = this.userGames$().filter(
            (game) =>
                (!query || Object.values(game.titleTranslations).some((title) => title?.toLowerCase().includes(query))) &&
                (players === null || playsWith(game, players)),
        )
        const byTitle = (a: (typeof games)[number], b: (typeof games)[number]) => gameTitle(a).localeCompare(gameTitle(b), intlLocale())
        return [...games].sort((a, b) => {
            if (toolbar && this.sortBy() === 'duration')
                return (a.gameAvgDuration || Infinity) - (b.gameAvgDuration || Infinity) || byTitle(a, b)
            return byTitle(a, b)
        })
    })

    public setSort(value: string) {
        if (value === 'title' || value === 'duration') this.sortBy.set(value)
    }

    public setPlayerCount(value: string) {
        const count = Number(value)
        this.playerCount.set(Number.isInteger(count) && count > 0 ? count : null)
    }

    public clearFilters() {
        this.filterText.set('')
        this.playerCount.set(null)
    }

    public retryGames() {
        this.dataService.refreshUserGames()
    }
}
