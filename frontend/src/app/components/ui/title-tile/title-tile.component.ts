import { Component, computed, input } from '@angular/core'
import { gameInitials } from '../../../core/utils/gameTitle'

/** Each tile's fill and text, from the Ciruela palette (`--bv-tile-N` in styles.css, checked by `npm run check:contrast`). */
const TILE_COLOURS = [
    'bg-bv-tile-1 text-bv-on-tile-1',
    'bg-bv-tile-2 text-bv-on-tile-2',
    'bg-bv-tile-3 text-bv-on-tile-3',
    'bg-bv-tile-4 text-bv-on-tile-4',
    'bg-bv-tile-5 text-bv-on-tile-5',
    'bg-bv-tile-6 text-bv-on-tile-6',
] as const

/**
 * Which of the six colours a game gets, from its id, so it is the same on every page and every visit.
 * A string of digits is the id itself ("12" is 12, as history keys games); any other string, such as a
 * title when no id is at hand, is hashed.
 */
export function titleTileIndex(seed: number | string): number {
    const text = String(seed).trim()
    let value: number
    if (/^\d+$/.test(text)) value = Number(text)
    else {
        value = 0
        for (const character of text) value = (value * 31 + (character.codePointAt(0) ?? 0)) >>> 0
    }
    return value % TILE_COLOURS.length
}

/**
 * The stand-in for a game's artwork when it has none, or it does not load (#387): the title on a colour
 * picked from the game's id. It fills its box; below 4.5rem wide it shows the initials instead. The text is
 * hidden from screen readers: the frame around it names the game ("Codenames cover unavailable").
 */
@Component({
    selector: 'app-title-tile',
    host: {
        class: 'block h-full w-full overflow-hidden',
        '[class]': 'colours()',
        'aria-hidden': 'true',
        'data-testid': 'title-tile',
    },
    template: `
        <span class="tile-box">
            <span class="tile-title">{{ title() }}</span>
            <span class="tile-initials">{{ initials() }}</span>
        </span>
    `,
    styles: `
        /* Inline size only: a box whose height comes from its parent keeps it. Sizes below are in its width (cqi). */
        :host {
            container-type: inline-size;
        }
        .tile-box {
            display: flex;
            height: 100%;
            align-items: center;
            justify-content: center;
            padding: 8cqi;
            text-align: center;
        }
        .tile-title {
            display: -webkit-box;
            -webkit-box-orient: vertical;
            -webkit-line-clamp: 3;
            line-clamp: 3;
            overflow: hidden;
            overflow-wrap: anywhere;
            font-size: clamp(0.75rem, 10.5cqi, 2.25rem);
            font-weight: 700;
            line-height: 1.1;
            letter-spacing: -0.01em;
        }
        .tile-initials {
            display: none;
            font-size: 36cqi;
            font-weight: 700;
            line-height: 1;
            letter-spacing: 0.02em;
        }
        @container (max-width: 4.5rem) {
            .tile-title {
                display: none;
            }
            .tile-initials {
                display: block;
            }
        }
    `,
})
export class TitleTileComponent {
    /** The title as the page shows it (`gameTitle`). */
    readonly title = input.required<string>()
    /** The game's id; a title when there is no id. */
    readonly seed = input.required<number | string>()

    protected readonly colours = computed(() => TILE_COLOURS[titleTileIndex(this.seed())])
    protected readonly initials = computed(() => gameInitials(this.title()))
}
