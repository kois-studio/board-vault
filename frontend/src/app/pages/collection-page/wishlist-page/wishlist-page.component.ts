import { Component, computed, inject, signal } from '@angular/core'
import { RouterLink } from '@angular/router'
import type { GameCompleteType } from '../../../api/api.types'
import { CardGameComponent } from '../../../components/card-game/card-game.component'
import { PendingProposalsComponent, pendingProposalsFor } from '../../../components/pending-proposals/pending-proposals.component'
import { SkeletonCardGameComponent } from '../../../components/skeletons/skeleton-card-game/skeleton-card-game.component'
import { ToastService } from '../../../components/toast/toast.service'
import { ButtonComponent } from '../../../components/ui/button/button.component'
import { ContainerWrapperComponent } from '../../../components/ui/container-wrapper/container-wrapper.component'
import { IconComponent } from '../../../components/ui/icon/icon.component'
import { PageHeaderComponent } from '../../../components/ui/page-header/page-header.component'
import { WishlistToggleComponent } from '../../../components/wishlist-toggle/wishlist-toggle.component'
import { isFirstLoad } from '../../../core/async/resource-state'
import { GameTitlePipe } from '../../../core/pipes/game-title.pipe'
import { DataService } from '../../../core/services/data.service'
import { ShelfEditionService } from '../../../core/services/shelf-edition.service'
import { gameTitle } from '../../../core/utils/gameTitle'
@Component({
    imports: [
        GameTitlePipe,
        CardGameComponent,
        PendingProposalsComponent,
        ContainerWrapperComponent,
        RouterLink,
        PageHeaderComponent,
        ButtonComponent,
        IconComponent,
        SkeletonCardGameComponent,
        WishlistToggleComponent,
    ],
    templateUrl: 'wishlist-page.component.html',
})
export class WishlistPageComponent {
    private readonly dataService = inject(DataService)
    private readonly shelfEditions = inject(ShelfEditionService)
    private readonly toastService = inject(ToastService)

    constructor() {
        this.dataService.use(['wishlist', 'proposals'])
    }

    // --------------------------------------------------------------------------
    //        Services signals
    // --------------------------------------------------------------------------
    // dataService
    public readonly currentUser$ = this.dataService.currentUser
    public readonly userWishlist$ = this.dataService.userWishlist
    public readonly wishlistError = computed(() => this.dataService.userWishlistState().status === 'error')
    public readonly isLoadingWishlist = computed(() => isFirstLoad(this.dataService.userWishlistState()))
    /** Games you proposed for your wishlist, waiting for review (#385). */
    public readonly pendingOnWishlist = computed(() => pendingProposalsFor(this.dataService.userProposals(), 'wishlist'))

    // --------------------------------------------------------------------------
    //        Component props
    // --------------------------------------------------------------------------
    public readonly buyingGameId = signal<number | null>(null)

    /** The bought button's name for screen readers, with the game's title. */
    public boughtLabel(game: GameCompleteType): string {
        return $localize`:Accessible name of the I bought it button on the Wishlist page; the placeholder is the game title:I bought ${gameTitle(game)}:title:: move it to My Games`
    }

    /** Adds the game to My Games; the server takes it off the wishlist. */
    public markAsBought(game: GameCompleteType): void {
        const userId = this.currentUser$()?.id
        if (!userId || this.buyingGameId() !== null) return

        this.buyingGameId.set(game.id)
        // A game with several editions asks which one is on the shelf (ADR-0025).
        this.shelfEditions
            .addToShelf(userId, game, gameTitle(game))
            .then(
                (added) => {
                    if (!added) return
                    this.userWishlist$.update((wishlist) => wishlist.filter((item) => item.id !== game.id))
                    this.dataService.refreshUserGames()
                    this.toastService.success(
                        $localize`:Toast after marking a wishlist game as bought; the placeholder is the game title:${gameTitle(game)}:title: moved to My Games`,
                    )
                },
                () =>
                    this.toastService.error(
                        $localize`:Toast when marking a wishlist game as bought failed:Could not add this game to My Games. Try again.`,
                    ),
            )
            .finally(() => this.buyingGameId.set(null))
    }

    public retryWishlist(): void {
        this.dataService.refreshUserWishlist()
    }
}
