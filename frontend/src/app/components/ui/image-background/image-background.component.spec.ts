import { Component, input } from '@angular/core'
import { ComponentFixture, TestBed } from '@angular/core/testing'
import { ImageBackgroundComponent } from './image-background.component'

@Component({
    imports: [ImageBackgroundComponent],
    template: '<image-background [src]="src()" [alt]="alt()" [title]="title()" [seed]="seed()" />',
})
class ImageHostComponent {
    readonly src = input<string | null>('')
    readonly alt = input('Example game cover')
    readonly title = input<string | null>(null)
    readonly seed = input<number | string | null>(null)
}

describe('ImageBackgroundComponent', () => {
    let fixture: ComponentFixture<ImageHostComponent>
    const element = () => fixture.nativeElement as HTMLElement
    const breakImage = () => {
        element().querySelector('img')?.dispatchEvent(new Event('error'))
        fixture.detectChanges()
    }

    beforeEach(async () => {
        await TestBed.configureTestingModule({ imports: [ImageHostComponent] }).compileComponents()
        fixture = TestBed.createComponent(ImageHostComponent)
        fixture.detectChanges()
    })

    it('provides a labelled unavailable state when no artwork URL exists', () => {
        const fallback = element().querySelector('[role="img"]') as HTMLElement

        expect(fallback.getAttribute('aria-label')).toBe('Example game cover unavailable')
        // Without a title to show, a quiet mark, not an error, so a list of them does not look broken.
        expect(fallback.textContent).not.toContain('Artwork unavailable')
        expect(fallback.querySelector('app-icon svg')?.getAttribute('aria-hidden')).toBe('true')
    })

    it('replaces broken artwork with the same accessible fallback', () => {
        fixture.componentRef.setInput('src', 'https://images.example.test/game.webp')
        fixture.detectChanges()
        breakImage()

        expect(element().querySelector('img')).toBeNull()
        expect(element().querySelector('[role="img"]')?.getAttribute('aria-label')).toBe('Example game cover unavailable')
        expect(element().textContent).toContain('Artwork unavailable')
    })

    describe('with the game title (#387)', () => {
        beforeEach(() => {
            fixture.componentRef.setInput('title', 'Codenames')
            fixture.componentRef.setInput('seed', 7)
            fixture.detectChanges()
        })

        it('shows the title tile for a game without artwork, named for screen readers by the frame', () => {
            const frame = element().querySelector('[role="img"]') as HTMLElement
            const tile = frame.querySelector('app-title-tile') as HTMLElement

            expect(frame.getAttribute('aria-label')).toBe('Example game cover unavailable')
            expect(tile.getAttribute('aria-hidden')).toBe('true')
            expect(tile.textContent).toContain('Codenames')
            expect(tile.classList).toContain('bg-bv-tile-2')
            expect(frame.querySelector('app-icon')).toBeNull()
        })

        it('shows the tile, not "Artwork unavailable", when the artwork does not load', () => {
            fixture.componentRef.setInput('src', 'https://images.example.test/game.webp')
            fixture.detectChanges()
            expect(element().querySelector('app-title-tile')).toBeNull()

            breakImage()

            expect(element().querySelector('app-title-tile')?.textContent).toContain('Codenames')
            expect(element().textContent).not.toContain('Artwork unavailable')
        })

        it('gives a new address a fresh chance to load', () => {
            fixture.componentRef.setInput('src', 'https://images.example.test/broken.webp')
            fixture.detectChanges()
            breakImage()
            fixture.componentRef.setInput('src', 'https://images.example.test/game.webp')
            fixture.detectChanges()

            expect(element().querySelector('img')?.getAttribute('src')).toBe('https://images.example.test/game.webp')
            expect(element().querySelector('app-title-tile')).toBeNull()
        })

        it('picks the colour from the title when there is no id', () => {
            fixture.componentRef.setInput('seed', null)
            fixture.detectChanges()

            expect(element().querySelector('app-title-tile')?.className).toMatch(/bg-bv-tile-[1-6]/)
        })

        it('hides the tile from screen readers when the picture is decorative (an empty alt)', () => {
            fixture.componentRef.setInput('alt', '')
            fixture.detectChanges()
            const frame = element().querySelector('image-background > div') as HTMLElement

            expect(frame.getAttribute('role')).toBeNull()
            expect(frame.getAttribute('aria-label')).toBeNull()
            expect(frame.getAttribute('aria-hidden')).toBe('true')
        })

        it('leaves a decorative picture that loads to its own empty alt, without hiding its frame', () => {
            fixture.componentRef.setInput('alt', '')
            fixture.componentRef.setInput('src', 'https://images.example.test/game.webp')
            fixture.detectChanges()
            const frame = element().querySelector('image-background > div') as HTMLElement

            expect(frame.getAttribute('aria-hidden')).toBeNull()
            expect(frame.querySelector('img')?.getAttribute('alt')).toBe('')
        })

        it('shows the quiet mark, not an empty tile, when the title is empty', () => {
            fixture.componentRef.setInput('title', '')
            fixture.detectChanges()

            expect(element().querySelector('app-title-tile')).toBeNull()
            expect(element().querySelector('app-icon')).not.toBeNull()
        })
    })
})
