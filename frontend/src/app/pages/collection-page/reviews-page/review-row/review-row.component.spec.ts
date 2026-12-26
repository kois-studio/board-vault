import { signal } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { provideRouter } from '@angular/router'
import type { GameCompleteType } from '../../../../api/api.types'
import { DataService } from '../../../../core/services/data.service'
import { ReviewRowComponent } from './review-row.component'

describe('ReviewRowComponent with a long title (#380)', () => {
    const title = 'Clank! Una Aventura de Construcción de Mazos'

    const render = async (players = { minPlayers: 2, maxPlayers: 4 }) => {
        await TestBed.configureTestingModule({
            imports: [ReviewRowComponent],
            providers: [provideRouter([]), { provide: DataService, useValue: { currentUser: signal({ id: 1 }), saveGameReview: vi.fn() } }],
        }).compileComponents()
        const fixture = TestBed.createComponent(ReviewRowComponent)
        fixture.componentRef.setInput('game', {
            id: 150,
            title,
            titleTranslations: { en: title, es: title },
            imageUrl: '',
            gameAvgDuration: 60,
            ...players,
        } as unknown as GameCompleteType)
        fixture.componentRef.setInput('review', 0)
        fixture.detectChanges()
        return fixture.nativeElement as HTMLElement
    }

    it('keeps the whole title, to read and to hover, and leaves the cutting to CSS', async () => {
        const element = await render()
        const heading = element.querySelector('[data-testid="review-row-title"]') as HTMLElement

        // Never cut in code: the link is named by the whole title, which also shows on hover.
        expect(heading.textContent?.trim()).toBe(title)
        expect(heading.title).toBe(title)
        expect(element.querySelector('a')?.textContent).toContain(title)
        expect(element.querySelector('[role="group"]')?.getAttribute('aria-label')).toContain(title)
        expect(heading.classList).toContain('truncate')
    })

    it('shows the players icon only with a number of players next to it (#458)', async () => {
        const facts = (element: HTMLElement) => [...element.querySelectorAll('h3 + div > span')].map((fact) => fact.textContent?.trim())
        expect(facts(await render())).toEqual(['60 min', '2–4 players'])

        TestBed.resetTestingModule()
        expect(facts(await render({ minPlayers: 0, maxPlayers: 0 }))).toEqual(['60 min'])
    })

    // jsdom lays nothing out: e2e/reviews-long-title.spec.ts measures the row in a browser. These are the rules it needs.
    it('lets the title shrink beside the stars, which keep their width', async () => {
        const element = await render()
        const link = element.querySelector('a') as HTMLElement
        const stars = element.querySelector('[data-testid="review-row-stars"]') as HTMLElement

        // Without min-w-0 a flex item is as wide as its longest line, and truncate never cuts.
        expect([...link.classList]).toEqual(expect.arrayContaining(['min-w-0', 'sm:flex-1']))
        expect(link.querySelector('h3')?.parentElement?.classList).toContain('min-w-0')
        expect([...stars.classList]).toEqual(expect.arrayContaining(['sm:shrink-0', 'sm:w-auto']))
    })
})
