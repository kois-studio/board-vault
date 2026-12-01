import { Component, signal } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { TitleTileComponent, titleTileIndex } from './title-tile.component'

/** As history places it: under the artwork, filling the frame. */
@Component({
    imports: [TitleTileComponent],
    template: '<app-title-tile class="absolute inset-0" title="Azul" [seed]="seed()" />',
})
class PlacedTileHostComponent {
    readonly seed = signal(3)
}

function render(title: string, seed: number | string) {
    const fixture = TestBed.createComponent(TitleTileComponent)
    fixture.componentRef.setInput('title', title)
    fixture.componentRef.setInput('seed', seed)
    fixture.detectChanges()
    return { fixture, host: fixture.nativeElement as HTMLElement }
}

describe('titleTileIndex (#387)', () => {
    it('picks the colour from the game id, so a game keeps it everywhere', () => {
        expect(titleTileIndex(1)).toBe(1)
        expect(titleTileIndex(6)).toBe(0)
        expect(titleTileIndex(12)).toBe(titleTileIndex(18))
    })

    it('reads a string of digits as the id, as history keys its games', () => {
        expect(titleTileIndex('12')).toBe(titleTileIndex(12))
        expect(titleTileIndex(' 7 ')).toBe(titleTileIndex(7))
    })

    it('hashes any other seed to one of the six colours, the same every time', () => {
        for (const seed of ['Catan', 'Código Secreto', '', '🎲', '-3', '1.5']) {
            const index = titleTileIndex(seed)
            expect(index).toBeGreaterThanOrEqual(0)
            expect(index).toBeLessThan(6)
            expect(titleTileIndex(seed)).toBe(index)
        }
    })

    it('spreads consecutive ids over every colour', () => {
        expect(new Set([1, 2, 3, 4, 5, 6].map(titleTileIndex)).size).toBe(6)
    })
})

describe('TitleTileComponent (#387)', () => {
    it('shows the title and its initials on the colour its id picks, hidden from screen readers', () => {
        const { host } = render('Love Letter', 4)

        expect(host.classList).toContain('bg-bv-tile-5')
        expect(host.classList).toContain('text-bv-on-tile-5')
        expect(host.getAttribute('aria-hidden')).toBe('true')
        expect(host.querySelector('.tile-title')?.textContent).toBe('Love Letter')
        expect(host.querySelector('.tile-initials')?.textContent).toBe('LL')
    })

    it('keeps the classes a page gives it next to its colour, and changes colour with the game', () => {
        const fixture = TestBed.createComponent(PlacedTileHostComponent)
        fixture.detectChanges()
        const tile = (fixture.nativeElement as HTMLElement).querySelector('app-title-tile') as HTMLElement
        expect(tile.classList).toContain('absolute')
        expect(tile.classList).toContain('bg-bv-tile-4')

        fixture.componentInstance.seed.set(4)
        fixture.detectChanges()

        expect(tile.classList).toContain('absolute')
        expect(tile.classList).toContain('inset-0')
        expect(tile.classList).toContain('bg-bv-tile-5')
        expect(tile.classList).not.toContain('bg-bv-tile-4')
    })
})
