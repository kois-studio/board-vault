import { CommonModule } from '@angular/common'
import { Component, computed, DestroyRef, effect, inject, signal, untracked } from '@angular/core'
import { takeUntilDestroyed } from '@angular/core/rxjs-interop'
import { AbstractControl, FormControl, FormGroup, FormsModule, ReactiveFormsModule, ValidationErrors, Validators } from '@angular/forms'
import { ActivatedRoute, RouterLink } from '@angular/router'
import { finalize, type Subscription } from 'rxjs'
import { Api } from '../../../api/api'
import type { GameViewType, UpdateGameOwnedType } from '../../../api/api.types'
import { CardGameComponent } from '../../../components/card-game/card-game.component'
import { ImageProfileComponent } from '../../../components/image-profile/image-profile.component'
import { SkeletonGamePageComponent } from '../../../components/skeletons/skeleton-game-page/skeleton-game-page.component'
import { TagsComponent } from '../../../components/tags/tags.component'
import { ToastService } from '../../../components/toast/toast.service'
import { ASYNC } from '../../../components/ui/async/async.component'
import { ButtonComponent } from '../../../components/ui/button/button.component'
import { ContainerWrapperComponent } from '../../../components/ui/container-wrapper/container-wrapper.component'
import { IconComponent } from '../../../components/ui/icon/icon.component'
import { ImageBackgroundComponent } from '../../../components/ui/image-background/image-background.component'
import { WishlistToggleComponent } from '../../../components/wishlist-toggle/wishlist-toggle.component'
import { mapState } from '../../../core/async/resource-state'
import { formatList, formatNumber, pageLocale } from '../../../core/i18n/format'
import { languageEndonym, languageName } from '../../../core/i18n/language-names'
import { CustomDatePipe } from '../../../core/pipes/customDate.pipe'
import { CoverAltPipe, GameTitlePipe } from '../../../core/pipes/game-title.pipe'
import { ConnectivityService } from '../../../core/services/connectivity.service'
import { DataService } from '../../../core/services/data.service'
import { ShelfEditionService } from '../../../core/services/shelf-edition.service'
import { gameTitle, gameTitleLanguage, otherGameTitles } from '../../../core/utils/gameTitle'
import { HistoryPager } from '../../../core/utils/historyPager'
import { mergeHistoryParticipants } from '../../../core/utils/historyParticipants'
import { isNotFound } from '../../../core/utils/notFound'
import { playerRange } from '../../../core/utils/plural'

/** Nights listed at first on the game page; each "Show more plays" reads PLAYS_MORE older ones (#252). */
const PLAYS_SHOWN = 6
const PLAYS_MORE = 20

/** The most a copy can have cost, in euros; the API refuses more. */
const PURCHASE_PRICE_MAX = 10_000

@Component({
    imports: [
        ASYNC,
        CoverAltPipe,
        GameTitlePipe,
        CommonModule,
        FormsModule,
        RouterLink,
        ContainerWrapperComponent,
        ImageBackgroundComponent,
        IconComponent,
        TagsComponent,
        ButtonComponent,
        CardGameComponent,
        SkeletonGamePageComponent,
        ReactiveFormsModule,
        ImageProfileComponent,
        CustomDatePipe,
        WishlistToggleComponent,
    ],
    templateUrl: './game-view.component.html',
})
export class GameViewPageComponent {
    private readonly api = inject(Api)
    private readonly route = inject(ActivatedRoute)
    private readonly dataService = inject(DataService)
    private readonly toastService = inject(ToastService)
    private readonly connectivity = inject(ConnectivityService)
    private readonly shelfEditions = inject(ShelfEditionService)

    // Custom validator for positive number (including 0)
    private positiveNumberValidator(control: AbstractControl): ValidationErrors | null {
        const value = control.value
        if (value === null || value === '') {
            return null // Allow null/empty values
        }

        const numValue = Number(value)
        if (Number.isNaN(numValue) || numValue < 0) {
            return { positiveNumber: true }
        }
        // The API takes at most this much (#350): a typo of extra zeros, not a price.
        if (numValue > PURCHASE_PRICE_MAX) {
            return { tooExpensive: true }
        }

        return null
    }

    // --------------------------------------------------------------------------
    //        Services signals
    // --------------------------------------------------------------------------
    // dataService
    public readonly currentUser$ = this.dataService.currentUser
    public readonly userGroups$ = this.dataService.userGroups

    // --------------------------------------------------------------------------
    //        Component singals
    // --------------------------------------------------------------------------
    public readonly gameView$ = signal<GameViewType | null>(null)
    public readonly gameUserReviewComputed = computed(() => this.gameView$()?.ratingData?.userRating ?? 0)
    public readonly isWishlistedComputed = computed(() => !!this.gameView$()?.wishlistedGameData)
    /** The nights you played the game in view, read from the server a page at a time, newest first (#252). */
    public readonly plays = new HistoryPager(
        (options) => this.api.getUserGamesHistory(this.currentUser$()?.id ?? 0, options),
        PLAYS_SHOWN,
        PLAYS_MORE,
    )
    /** The game in view: a review or a heart changes the game, not which one, so the plays stay as they are. */
    private readonly gameIdInView = computed(() => this.gameView$()?.gameData.id)
    /** Only the id, so editing your profile does not read your plays again. */
    private readonly userId = computed(() => this.currentUser$()?.id)
    /** How many nights you played it in all; null until the server counts them. */
    public readonly playsCount = signal<number | null>(null)
    /** The nights shown so far, each with everyone who played the game once. */
    public readonly userHistoryFilteredComputed = computed(() => {
        const gameId = this.gameView$()?.gameData.id

        return this.plays.entries().flatMap((history) => {
            const gamePlayed = history.gamesPlayed.find((game) => game.gameData.id === gameId)

            // Accounts and group people, so nights recorded by the session wizard show their players too.
            return gamePlayed ? [{ ...history, players: mergeHistoryParticipants(gamePlayed.playedBy, gamePlayed.playedByPeople) }] : []
        })
    })
    /** The heading count: every night once known, else the nights shown. */
    public readonly playedCount = computed(() => this.playsCount() ?? this.userHistoryFilteredComputed().length)
    protected readonly titleLanguage = gameTitleLanguage
    protected readonly otherTitles = otherGameTitles
    protected readonly languageName = languageName
    protected readonly languageEndonym = languageEndonym
    /** While your copy's language saves: the chip that was tapped (#412). */
    public readonly copyLanguageSaving = signal<{ chip: number | null } | null>(null)
    /** Saving your copy's language failed; said under the chips until the next try. */
    public readonly copyLanguageFailed = signal(false)
    /** The shown title's language when it is neither the reader's nor English, which most box titles are. */
    protected unfamiliarTitleLanguage(game: GameViewType['gameData']): string | null {
        const language = gameTitleLanguage(game)
        return language && language !== 'en' && language !== pageLocale() ? language : null
    }
    private playsCountRequest: Subscription | null = null
    private refreshRequest: Subscription | null = null

    // --------------------------------------------------------------------------
    //        Component props
    // --------------------------------------------------------------------------
    private lastLoadedGameKey: string | null = null
    // A signal, not a field: the load can start inside an effect, where a plain field change is never rendered.
    public readonly isLoadingGameData = signal(true)
    public readonly gameLoadError = signal(false)
    /** Board Vault has no such game (404): Retry would not help, so the page says so and offers Browse. */
    public readonly gameNotFound = signal(false)
    // ownership form
    public ownershipFormGroup = new FormGroup({
        purchaseDate: new FormControl<string | null>(null, []),
        purchasePrice: new FormControl<number | null>(null, [this.positiveNumberValidator.bind(this)]),
        purchaseNotes: new FormControl<string | null>(null, [Validators.maxLength(255)]),
    })

    // to prevent spamming actions, basically isLoading flags
    public readonly PREVENT_SPAM = {
        isLoadingReview: false,
        isLoadingUpdateOwnership: false,
        isLoadingAddToCollection: false,
        isLoadingRemoveFromCollection: false,
    }

    constructor() {
        // Who owns this game in each of your groups reads their shelves (#262).
        this.dataService.loadUserGroupsWithShelves(inject(DestroyRef))
        this.route.paramMap.pipe(takeUntilDestroyed()).subscribe((params) => {
            const gameId = Number.parseInt(params.get('gameId') || '', 10)
            this._loadGameData(this.currentUser$()?.id, gameId)
        })

        effect(() => {
            const currentUser = this.currentUser$()
            const gameId = Number.parseInt(this.route.snapshot.paramMap.get('gameId') || '', 10)

            if (currentUser?.id && !Number.isNaN(gameId)) {
                this._loadGameData(currentUser.id, gameId)
            }
        })

        // Your plays of this game: read again for another game, another user, or when your history changes.
        effect(() => {
            const userId = this.userId()
            const gameId = this.gameIdInView()
            this.dataService.userHistoryRevision()
            untracked(() => this.loadPlays(userId, gameId))
        })
        inject(DestroyRef).onDestroy(() => {
            this.plays.destroy()
            this.playsCountRequest?.unsubscribe()
            this.refreshRequest?.unsubscribe()
        })

        // Once Board Vault answers again, or on Try again in the banner, a game that could not load loads (#241).
        this.connectivity.refreshes.pipe(takeUntilDestroyed()).subscribe(() => {
            if (this.gameLoadError()) this.retryGameLoad()
        })
    }

    private _loadGameData(userId: undefined | number, gameId: number, force = false) {
        if (Number.isNaN(gameId) || !userId) {
            return
        }

        const loadKey = `${userId}:${gameId}`
        if (!force && this.lastLoadedGameKey === loadKey) {
            return
        }
        this.lastLoadedGameKey = loadKey

        // scroll to the top of the page
        window.scrollTo(0, 0)
        this.isLoadingGameData.set(true)
        this.gameLoadError.set(false)
        this.gameNotFound.set(false)

        this.api.getGameView(userId, gameId).subscribe({
            next: (game) => {
                this.gameView$.set(game)
                this.isLoadingGameData.set(false)
                this.fillOwnershipForm(game.ownedGameData)
            },
            error: (error: unknown) => {
                this.isLoadingGameData.set(false)
                if (isNotFound(error)) {
                    this.gameNotFound.set(true)
                    return
                }
                this.gameLoadError.set(true)
                // The page says it failed; while Board Vault cannot be reached the banner says why, so no toast (#241).
                if (!this.connectivity.isDegraded())
                    this.toastService.error($localize`:Toast when a game page could not load:Error loading game data`)
            },
        })
    }

    /**
     * After a change failed, reads the game again without the skeleton, since what the page shows may be old: the
     * game was added or removed in another tab. A failure is silent (a toast already told of the change), and an
     * answer that comes after another change here, or after a newer read started, is ignored.
     */
    private refreshGameData(userId: number, gameId: number): void {
        const shown = this.gameView$()
        this.refreshRequest?.unsubscribe()
        this.refreshRequest = this.api.getGameView(userId, gameId).subscribe({
            next: (game) => {
                if (this.gameView$() !== shown) return
                this.gameView$.set(game)
                if (game.ownedGameData && shown?.ownedGameData) {
                    this.updateOwnershipForm(game.ownedGameData, shown.ownedGameData)
                    return
                }
                if (!game.ownedGameData && !shown?.ownedGameData) return
                this.fillOwnershipForm(game.ownedGameData)
                this.copyLanguageFailed.set(false)
                this.dataService.refreshUserGames()
                this.dataService.refreshUserWishlist()
            },
            error: () => {},
        })
    }

    /** The purchase details of the copy in view; empty without one, so they never carry over to the next copy. */
    private fillOwnershipForm(owned: GameViewType['ownedGameData']): void {
        this.ownershipFormGroup.reset({
            purchaseDate: owned?.purchaseDate ?? null,
            purchasePrice: owned?.purchasePrice ?? null,
            purchaseNotes: owned?.purchaseNotes ?? null,
        })
    }

    /**
     * Your copy as read again, which can be another one: removed and added again in another tab. What you typed and
     * have not saved stays; every other field takes the stored value.
     */
    private updateOwnershipForm(owned: OwnedCopy, shown: OwnedCopy): void {
        const form = this.ownershipFormGroup.getRawValue()
        const typed = (field: keyof typeof form) => (form[field] || null) !== (shown[field] || null)
        this.ownershipFormGroup.patchValue({
            ...(typed('purchaseDate') ? {} : { purchaseDate: owned.purchaseDate }),
            ...(typed('purchasePrice') ? {} : { purchasePrice: owned.purchasePrice }),
            ...(typed('purchaseNotes') ? {} : { purchaseNotes: owned.purchaseNotes }),
        })
    }

    private loadPlays(userId: number | undefined, gameId: number | undefined): void {
        this.playsCountRequest?.unsubscribe()
        this.playsCount.set(null)
        if (!userId || !gameId) {
            this.plays.destroy()
            this.plays.entries.set([])
            return
        }
        this.plays.reset({ gameId })
        // Without the count the heading says how many nights are shown, so a failure here needs no message of its own.
        this.playsCountRequest = this.api.getUserHistorySummary(userId, { gameId }).subscribe({
            next: (summary) => this.playsCount.set(summary.nights),
            error: () => this.playsCount.set(null),
        })
    }

    public retryGameLoad(): void {
        const currentUser = this.currentUser$()
        const gameId = Number.parseInt(this.route.snapshot.paramMap.get('gameId') || '', 10)
        this._loadGameData(currentUser?.id, gameId, true)
    }

    // #region Wishlist

    /** Keeps this page's copy in step with the heart on the cover. */
    public onWishlistChanged(isWishlisted: boolean): void {
        this.gameView$.update((game) =>
            game ? { ...game, wishlistedGameData: isWishlisted ? { dateAdded: new Date().toISOString(), notes: '' } : null } : null,
        )
    }

    // #region Review

    public saveGameReview(reviewValue: number): void {
        const currentUser = this.currentUser$()
        const gameId = this.gameView$()?.gameData?.id

        if (!currentUser?.id || !gameId || this.PREVENT_SPAM.isLoadingReview) {
            return
        }

        this.PREVENT_SPAM.isLoadingReview = true

        this.api
            .saveGameReview(currentUser.id, gameId, reviewValue)
            .pipe(
                finalize(() => {
                    this.PREVENT_SPAM.isLoadingReview = false
                }),
            )
            .subscribe({
                next: () => {
                    this.gameView$.update((game) => {
                        if (!game) {
                            return null
                        }

                        return {
                            ...game,
                            ratingData: {
                                ...game.ratingData,
                                userRating: reviewValue,
                            },
                        }
                    })
                    this.toastService.success($localize`:Toast after rating a game:Review saved`)
                },
                error: () => {
                    this.toastService.error($localize`:Toast when rating a game failed:Error saving review`)
                    this.refreshGameData(currentUser.id, gameId)
                },
                complete: () => {
                    this.dataService.refreshGameReviews()
                },
            })
    }

    // #region Ownership
    public addToCollection() {
        const currentUser = this.currentUser$()
        const gameView = this.gameView$()
        const gameId = gameView?.gameData?.id

        if (!currentUser?.id || !gameView || !gameId || this.PREVENT_SPAM.isLoadingAddToCollection) {
            return
        }

        this.PREVENT_SPAM.isLoadingAddToCollection = true

        // A game with several editions asks which one you own (ADR-0025); the game page already knows them.
        this.shelfEditions
            .addToShelf(currentUser.id, gameView.gameData, gameTitle(gameView.gameData), gameView.editions)
            .then((added) => {
                if (!added) return

                this.toastService.success($localize`:Toast after adding a game to My Games from its page:Game added to collection`)

                // Check if the game was in the wishlist before adding to collection
                const wasInWishlist = this.isWishlistedComputed()

                // The language just chosen shows as your copy's at once.
                this.gameView$.update((game) => {
                    if (!game) {
                        return null
                    }

                    return {
                        ...game,
                        ownedGameData: {
                            purchaseDate: null,
                            purchasePrice: null,
                            purchaseNotes: null,
                            ...copyEdition(game, added.editionId),
                        },
                        // Automatically remove from wishlist when added to collection
                        wishlistedGameData: null,
                    }
                })

                // Show notification if the game was automatically removed from wishlist
                if (wasInWishlist) {
                    this.toastService.info(
                        $localize`:Toast after adding a game you had on your wishlist to My Games:Game automatically removed from wishlist`,
                    )
                }

                // Refresh the wishlist to ensure consistency with server state
                this.dataService.refreshUserWishlist()
                this.dataService.refreshUserGames()
            })
            .catch(() => {
                this.toastService.error(
                    $localize`:Toast when adding a game to My Games from its page failed:Error adding game to collection`,
                )
                this.refreshGameData(currentUser.id, gameId)
            })
            .finally(() => {
                this.PREVENT_SPAM.isLoadingAddToCollection = false
            })
    }

    /**
     * One tap on a language says your copy is in it and saves it at once (#412); tapping the chosen one again clears
     * it. The toast offers Undo, and a failure is said under the chips.
     */
    public chooseCopyLanguage(editionId: number): void {
        const owned = this.gameView$()?.ownedGameData
        if (!owned) return
        this.saveCopyLanguage(owned.editionId === editionId ? null : editionId, editionId)
    }

    /**
     * Saves which edition your copy is (null: not said), showing the stored one until the server has it. `forGameId`
     * is the game an Undo belongs to: it never applies to another game, even if this page came to show one.
     */
    private saveCopyLanguage(editionId: number | null, chip: number | null, forGameId?: number): void {
        const userId = this.currentUser$()?.id
        const view = this.gameView$()
        const previous = view?.ownedGameData?.editionId

        if (!userId || !view || (forGameId !== undefined && forGameId !== view.gameData.id)) return
        if (previous === undefined || previous === editionId || this.copyLanguageSaving()) return

        const gameId = view.gameData.id
        const edition = view.editions.find((candidate) => candidate.id === editionId)
        this.copyLanguageSaving.set({ chip })
        this.copyLanguageFailed.set(false)
        this.api
            .setOwnedEdition(userId, gameId, editionId)
            .pipe(finalize(() => this.copyLanguageSaving.set(null)))
            .subscribe({
                next: () => {
                    this.gameView$.update((game) =>
                        game?.ownedGameData && game.gameData.id === gameId
                            ? {
                                  ...game,
                                  ownedGameData: {
                                      ...game.ownedGameData,
                                      ...copyEdition(game, editionId),
                                  },
                              }
                            : game,
                    )
                    this.dataService.refreshUserGames()
                    const language = edition ? languageName(edition.languageCode) : null
                    this.toastService.success(
                        language
                            ? $localize`:Toast after saying which language your copy of a game is in, on its page; the placeholder is a language name in the reader's language, such as Spanish:Your copy is in ${language}:language:.`
                            : $localize`:Toast after clearing which language your copy of a game is in, on its page:Your copy’s language is no longer set.`,
                        {
                            label: $localize`:Button on a toast that reverts what you just did:Undo`,
                            run: () => this.saveCopyLanguage(previous, previous ?? editionId, gameId),
                        },
                    )
                },
                error: () => {
                    this.copyLanguageFailed.set(true)
                    this.refreshGameData(userId, gameId)
                },
            })
    }

    public removeFromCollection() {
        const currentUser = this.currentUser$()
        const gameId = this.gameView$()?.gameData?.id

        if (!currentUser?.id || !gameId || this.PREVENT_SPAM.isLoadingRemoveFromCollection) {
            return
        }

        this.PREVENT_SPAM.isLoadingRemoveFromCollection = true

        this.api
            .removeGameFromUserCollection(currentUser.id, gameId)
            .pipe(
                finalize(() => {
                    this.PREVENT_SPAM.isLoadingRemoveFromCollection = false
                }),
            )
            .subscribe({
                next: () => {
                    this.toastService.success($localize`:Toast after taking a game off My Games:Game removed from collection`)
                    this.gameView$.update((game) => {
                        if (!game) {
                            return null
                        }

                        return { ...game, ownedGameData: null }
                    })
                    this.fillOwnershipForm(null)
                    this.copyLanguageFailed.set(false)
                    this.dataService.refreshUserGames()
                },
                error: () => {
                    this.toastService.error($localize`:Toast when taking a game off My Games failed:Error removing game from collection`)
                    this.refreshGameData(currentUser.id, gameId)
                },
            })
    }

    /** For each of your groups, who owns this game there (members and people without an account). */
    public readonly groupOwnershipComputed = computed(() => {
        const gameId = this.gameView$()?.gameData.id
        if (!gameId) return []

        return this.dataService
            .userGroupsWithShelves()
            .map((group) => ({
                group,
                owners: [
                    ...group.members
                        .filter((member) => member.games.some((game) => game.id === gameId))
                        .map((member) => member.displayName || member.username),
                    ...(group.placeholders ?? []).filter((person) => person.gameIds.includes(gameId)).map((person) => person.displayName),
                ],
            }))
            .filter((entry) => entry.owners.length > 0)
    })

    /** Who owns it in your groups, as the state of your groups: it is only "nobody" once they have loaded. */
    public readonly ownersState = computed(() =>
        mapState(this.dataService.userGroupsWithShelvesState(), () => this.groupOwnershipComputed()),
    )

    public retryGroups(): void {
        this.dataService.refreshUserGroups()
    }

    /** "2 players", "2–4 players", or null when unknown. */
    public readonly playersLabelComputed = computed(() => {
        const game = this.gameView$()?.gameData
        if (!game?.minPlayers && !game?.maxPlayers) return null
        const min = game.minPlayers ?? game.maxPlayers
        const max = game.maxPlayers ?? game.minPlayers
        return playerRange(min, max)
    })

    /** Names joined the way the page's language lists them: "Ana, Luis and Marta". */
    public readonly formatList = formatList

    /** Averages are stored out of 10 and shown out of 5. */
    public outOfFive(review: number | undefined): string {
        return review ? formatNumber(review / 2, { minimumFractionDigits: 1, maximumFractionDigits: 1 }) : '–'
    }

    /** The name of a rating star for screen readers: "Rate 3 out of 5 stars". */
    public rateLabel(stars: number): string {
        return $localize`:Accessible name of a rating star on a game page; the placeholder is a number from 1 to 5:Rate ${formatNumber(stars)}:stars: out of 5 stars`
    }

    public getGroupName(groupId: number): string {
        return (
            this.userGroups$().find((group) => group.id === groupId)?.name ??
            $localize`:Stands for the name of a group you are no longer in; the placeholder is its number:Group ${groupId}:id:`
        )
    }

    public saveOwnedGameDetails() {
        const currentUser = this.currentUser$()
        const gameId = this.gameView$()?.gameData?.id

        if (this.ownershipFormGroup.invalid || !currentUser?.id || !gameId || this.PREVENT_SPAM.isLoadingUpdateOwnership) {
            return
        }

        const formValue = this.ownershipFormGroup.value
        const updatedOwnedGameData: UpdateGameOwnedType = {
            purchaseDate: formValue.purchaseDate || null,
            purchasePrice: formValue.purchasePrice ? Number(formValue.purchasePrice) : null,
            purchaseNotes: formValue.purchaseNotes || null,
        }

        this.PREVENT_SPAM.isLoadingUpdateOwnership = true

        this.api
            .patchGameOwnership(currentUser.id, gameId, updatedOwnedGameData)
            .pipe(
                finalize(() => {
                    this.PREVENT_SPAM.isLoadingUpdateOwnership = false
                }),
            )
            .subscribe({
                next: (res) => {
                    this.gameView$.update((game) => {
                        if (!game) {
                            return null
                        }

                        return {
                            ...game,
                            ownedGameData: game.ownedGameData
                                ? {
                                      ...game.ownedGameData,
                                      purchaseDate: res.purchaseDate,
                                      purchasePrice: res.purchasePrice,
                                      purchaseNotes: res.purchaseNotes,
                                  }
                                : game.ownedGameData,
                        }
                    })
                    this.toastService.success($localize`:Toast after saving the details of your copy of a game:Purchase details updated`)
                },
                error: () => {
                    this.toastService.error(
                        $localize`:Toast when saving the details of your copy of a game failed:Error updating purchase details`,
                    )
                    this.refreshGameData(currentUser.id, gameId)
                },
            })
    }
}

type OwnedCopy = NonNullable<GameViewType['ownedGameData']>

/** Which edition your copy is, with its title: the edition's, else the one the page shows (ADR-0025 rule 1). */
function copyEdition(game: GameViewType, editionId: number | null) {
    const edition = game.editions.find((candidate) => candidate.id === editionId)
    return {
        editionId,
        title: edition?.title ?? game.gameData.title ?? '',
        titleLanguage: edition?.languageCode ?? game.gameData.titleLanguage ?? 'en',
    }
}
