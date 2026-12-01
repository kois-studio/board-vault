import { Component, computed, effect, input, signal, untracked } from '@angular/core'
import { IconComponent } from '../icon/icon.component'

/**
 * Colour pairs of the title tile, already contrast-checked in every theme. Not Sunglow, which means a favourite or a
 * winner, and not the player colours, which mean a player.
 */
const TILE_COLOURS = [
    'bg-bv-primary-soft text-bv-on-primary-soft',
    'bg-bv-primary text-bv-on-primary',
    'bg-bv-surface-2 text-bv-text',
] as const

/** Up to two initials, like the history list: "Ticket to Ride" → "TT", "Azul" → "AZ". */
export function titleInitials(title: string): string {
    const words = title
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .split(/\s+/)
        .filter(Boolean)
    const [first, second] = words
    if (!first) return ''
    const letters = second ? [[...first][0], [...second][0]] : [...first].slice(0, 2)
    return letters.join('').toLocaleUpperCase()
}

@Component({
    imports: [IconComponent],
    selector: 'image-background',
    host: { class: 'block' },
    templateUrl: 'image-background.component.html',
    styles: `
        /* Small thumbnails show initials; from about a card's width, the title. */
        .artwork-tile-initials {
            font-size: clamp(0.75rem, 34cqw, 2.5rem);
        }
        .artwork-tile-title {
            display: none;
            font-size: clamp(0.8rem, 11cqw, 1.75rem);
        }
        @container (min-width: 7rem) {
            .artwork-tile-initials {
                display: none;
            }
            .artwork-tile-title {
                display: -webkit-box;
            }
        }
    `,
})
export class ImageBackgroundComponent {
    readonly src = input.required<string>()
    readonly alt = input($localize`:Description of a game's picture when no other is given:Game artwork`)

    readonly loading = input<'eager' | 'lazy'>('lazy')

    /** The game's title: with no artwork, it is drawn on a tile instead of a blank mark (#387). */
    readonly title = input<string>('')
    /** The title's language, when it is not the page's. */
    readonly titleLang = input<string | null>(null)
    /** Picks the tile's colour, so a game keeps the same one everywhere: its id. */
    readonly seed = input<number>(0)

    public readonly hasError = signal(false)

    public readonly showsImage = computed(() => !!this.src() && !this.hasError())
    public readonly initials = computed(() => titleInitials(this.title()))
    public readonly tileColours = computed(() =>
        !this.showsImage() && !this.src() && this.title()
            ? TILE_COLOURS[Math.abs(Math.trunc(this.seed())) % TILE_COLOURS.length]
            : 'bg-bv-surface-2',
    )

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
