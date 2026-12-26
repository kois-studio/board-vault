import { TestBed } from '@angular/core/testing'
import { GameFactsComponent } from './game-facts.component'

describe('GameFactsComponent (#458)', () => {
    it.each([
        ['both', 30, 2, 4, '30 min · 2–4 players'],
        ['no maximum', 30, 2, 0, '30 min · 2+ players'],
        ['only a maximum', 30, 0, 4, '30 min · Up to 4 players'],
        ['only the length', 30, 0, 0, '30 min'],
        ['only the players', 0, 2, 4, '2–4 players'],
        ['neither', 0, 0, 0, ''],
    ])('shows what the game says, with a separator only between two facts: %s', (_, gameAvgDuration, minPlayers, maxPlayers, text) => {
        const fixture = TestBed.createComponent(GameFactsComponent)
        fixture.componentRef.setInput('game', { gameAvgDuration, minPlayers, maxPlayers })
        fixture.detectChanges()

        expect((fixture.nativeElement as HTMLElement).textContent?.trim()).toBe(text)
    })
})
