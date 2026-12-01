import { Component, computed, effect, input, signal, untracked } from '@angular/core'
import { IconComponent } from '../icon/icon.component'
import { TitleTileComponent } from '../title-tile/title-tile.component'

@Component({
    imports: [IconComponent, TitleTileComponent],
    selector: 'image-background',
    host: { class: 'block' },
    templateUrl: 'image-background.component.html',
})
export class ImageBackgroundComponent {
    readonly src = input.required<string | null | undefined>()
    readonly alt = input($localize`:Description of a game's picture when no other is given:Game artwork`)
    /**
     * The game's title as the page shows it. With it, a game without artwork, or whose artwork does not load,
     * shows its title tile (#387); without it, a quiet mark.
     */
    readonly title = input<string | null | undefined>(null)
    /** Picks the tile's colour: the game's id, so it is the same everywhere. Defaults to the title. */
    readonly seed = input<number | string | null | undefined>(null)

    readonly loading = input<'eager' | 'lazy'>('lazy')

    public readonly hasError = signal(false)
    protected readonly showsImage = computed(() => Boolean(this.src()) && !this.hasError())
    protected readonly tileSeed = computed(() => this.seed() ?? this.title() ?? '')

    public unavailableLabel(): string {
        return $localize`:Name of the placeholder shown when a picture does not load; the placeholder is what the picture shows, such as Game artwork:${this.alt()}:picture: unavailable`
    }

    constructor() {
        // A new image gets a fresh chance to load.
        effect(() => {
            this.src()
            untracked(() => this.hasError.set(false))
        })
    }

    public handleImageError(): void {
        this.hasError.set(true)
    }
}
