import { Component, input } from '@angular/core'
import { CoverAltPipe } from '../../core/pipes/game-title.pipe'
import { playerRange } from '../../core/utils/plural'
import { IconComponent } from '../ui/icon/icon.component'
import { ImageBackgroundComponent } from '../ui/image-background/image-background.component'
import { ReviewDisplayComponent } from '../ui/review-display/review-display.component'

@Component({
    imports: [CoverAltPipe, ReviewDisplayComponent, ImageBackgroundComponent, IconComponent],
    selector: 'app-card-game',
    templateUrl: 'card-game.component.html',
})
export class CardGameComponent {
    readonly title = input.required<string>()
    /** Picks the colour of the title tile shown when the game has no artwork (#387). */
    readonly gameId = input<number | null>(null)
    readonly imageUrl = input.required<string>()
    readonly gameAvgDuration = input.required<number>()
    readonly minPlayers = input.required<number>()
    readonly maxPlayers = input.required<number>()
    readonly review = input<null | number>(null)

    /** "2 players" or "2–4 players". */
    get playersLabel(): string {
        const min = this.minPlayers() || this.maxPlayers()
        const max = this.maxPlayers() || this.minPlayers()
        if (!min) return ''
        return playerRange(min, max)
    }
}
