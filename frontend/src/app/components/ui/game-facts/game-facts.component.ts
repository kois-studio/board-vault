import { Component, input } from '@angular/core'
import { PlayersPipe } from '../../../core/pipes/count.pipe'

/**
 * How long a game lasts and how many can play, on one line: "30 min · 2–4 players". What the game does not say is
 * left out, and so is the separator next to it (#458).
 */
@Component({
    selector: 'app-game-facts',
    imports: [PlayersPipe],
    template: `@let minutes = game().gameAvgDuration;
        @let players = game() | players;
        @if (minutes > 0) {<ng-container i18n="How long a game lasts, in minutes">{{ minutes }} min</ng-container>}@if (minutes > 0 && players) { · }{{ players }}`,
})
export class GameFactsComponent {
    readonly game = input.required<{ gameAvgDuration: number; minPlayers: number; maxPlayers: number }>()
}
