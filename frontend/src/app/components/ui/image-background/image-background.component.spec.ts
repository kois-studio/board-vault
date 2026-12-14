import { Component, input } from '@angular/core'
import { ComponentFixture, TestBed } from '@angular/core/testing'
import { ImageBackgroundComponent, titleInitials } from './image-background.component'

@Component({
    imports: [ImageBackgroundComponent],
    template: '<image-background [src]="src()" [alt]="alt()" [title]="title()" [seed]="seed()" />',
})
class ImageHostComponent {
    readonly src = input('')
    readonly alt = input('Example game cover')
    readonly title = input('')
    readonly seed = input(0)
}

describe('ImageBackgroundComponent', () => {
    let fixture: ComponentFixture<ImageHostComponent>

    beforeEach(async () => {
        await TestBed.configureTestingModule({ imports: [ImageHostComponent] }).compileComponents()
        fixture = TestBed.createComponent(ImageHostComponent)
        fixture.detectChanges()
    })

    it('provides a labelled unavailable state when no artwork URL exists', () => {
        const fallback = fixture.nativeElement.querySelector('[role="img"]') as HTMLElement

        expect(fallback.getAttribute('aria-label')).toBe('Example game cover unavailable')
        // A game without artwork shows a quiet mark, not an error, so a list of them does not look broken.
        expect(fallback.textContent).not.toContain('Artwork unavailable')
        expect(fallback.querySelector('app-icon svg')?.getAttribute('aria-hidden')).toBe('true')
    })

    it('replaces broken artwork with the same accessible fallback', () => {
        fixture.componentRef.setInput('src', 'https://images.example.test/game.webp')
        fixture.detectChanges()

        const image = fixture.nativeElement.querySelector('img') as HTMLImageElement
        image.dispatchEvent(new Event('error'))
        fixture.detectChanges()

        expect(fixture.nativeElement.querySelector('img')).toBeNull()
        expect(fixture.nativeElement.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe('Example game cover unavailable')
        expect(fixture.nativeElement.textContent).toContain('Artwork unavailable')
    })

    it('uses the title tile for failed covers in small game thumbnails', () => {
        fixture.componentRef.setInput('src', 'https://images.example.test/broken.webp')
        fixture.componentRef.setInput('title', 'Root')
        fixture.detectChanges()
        fixture.nativeElement.querySelector('img').dispatchEvent(new Event('error'))
        fixture.detectChanges()
        expect(fixture.nativeElement.querySelector('.artwork-tile-initials')?.textContent).toBe('RO')
        expect(fixture.nativeElement.textContent).not.toContain('Artwork unavailable')
    })

    it('draws the title on a tile when a game has no artwork (#387)', () => {
        fixture.componentRef.setInput('title', 'Ticket to Ride')
        fixture.componentRef.setInput('seed', 4)
        fixture.detectChanges()

        const fallback = fixture.nativeElement.querySelector('[role="img"]') as HTMLElement
        expect(fallback.getAttribute('aria-label')).toBe('Example game cover unavailable')
        expect(fallback.querySelector('.artwork-tile')?.getAttribute('aria-hidden')).toBe('true')
        expect(fallback.querySelector('.artwork-tile-title')?.textContent).toBe('Ticket to Ride')
        expect(fallback.querySelector('.artwork-tile-initials')?.textContent).toBe('TT')
        expect(fallback.querySelector('app-icon')).toBeNull()
    })

    it('gives a game the same tile colour every time, from its id', () => {
        fixture.componentRef.setInput('title', 'Azul')
        const colourOf = (seed: number) => {
            fixture.componentRef.setInput('seed', seed)
            fixture.detectChanges()
            return (fixture.nativeElement.querySelector('[role="img"]') as HTMLElement).className
        }

        expect(colourOf(7)).toBe(colourOf(7))
        expect(colourOf(7)).not.toBe(colourOf(8))
    })

    it('keeps a decorative picture out of the accessibility tree', () => {
        fixture.componentRef.setInput('alt', '')
        fixture.componentRef.setInput('title', 'Azul')
        fixture.detectChanges()

        expect(fixture.nativeElement.querySelector('[role="img"]')).toBeNull()
        expect(fixture.nativeElement.querySelector('image-background > div')?.getAttribute('aria-hidden')).toBe('true')
    })
})

describe('titleInitials', () => {
    it('takes the first letters of the first two words, or two letters of one word', () => {
        expect(titleInitials('Ticket to Ride')).toBe('TT')
        expect(titleInitials('Azul')).toBe('AZ')
        expect(titleInitials('7 Wonders Duel')).toBe('7W')
        expect(titleInitials('¡Toma 6!')).toBe('T6')
        expect(titleInitials('Élan')).toBe('ÉL')
        expect(titleInitials('!!!')).toBe('')
    })
})
