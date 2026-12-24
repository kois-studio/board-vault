import { signal } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { provideRouter } from '@angular/router'
import type { ResourceStatus } from '../../../core/async/resource-state'
import { withStates } from '../../../core/async/resource-state.testing'
import { DataService } from '../../../core/services/data.service'
import { MyGamesPageComponent } from './my-games-page.component'

describe('MyGamesPageComponent private collection boundary', () => {
    const setup = async (status: ResourceStatus = 'ready') => {
        const dataService = {
            currentUser: signal(null),
            userGames: signal<Array<Record<string, unknown>>>([]),
            userWishlist: signal([]),
            userProposals: signal<Array<Record<string, unknown>>>([]),
        }

        await TestBed.configureTestingModule({
            imports: [MyGamesPageComponent],
            providers: [{ provide: DataService, useValue: withStates(dataService, { userGames: status }) }, provideRouter([])],
        }).compileComponents()

        const fixture = TestBed.createComponent(MyGamesPageComponent)
        fixture.detectChanges()
        return { fixture, dataService }
    }

    it('turns an empty collection into clear next actions', async () => {
        const { fixture } = await setup()

        expect(fixture.nativeElement.textContent).toContain('Your groups see the games you own')
        expect(fixture.nativeElement.textContent).toContain('Add your first game')
        expect(fixture.nativeElement.textContent).toContain('Go to groups')
    })

    const game = (id: number, minPlayers: number, maxPlayers: number) => ({
        id,
        imageUrl: '',
        gameAvgDuration: 30,
        minPlayers,
        maxPlayers,
        titleTranslations: { en: `Game ${String(id).padStart(2, '0')}`, es: '' },
    })

    it('hides the filters for a short shelf', async () => {
        const { fixture, dataService } = await setup()
        dataService.userGames.set([game(1, 2, 4), game(2, 1, 1)])
        fixture.detectChanges()

        expect(fixture.nativeElement.querySelector('input[type="search"]')).toBeNull()
        expect(fixture.nativeElement.textContent).toContain('2 games')
    })

    it('keeps a game without a maximum when filtering by more people', async () => {
        const { fixture, dataService } = await setup()
        dataService.userGames.set([game(1, 2, 0), ...Array.from({ length: 11 }, (_, index) => game(index + 2, 2, 4))])
        fixture.componentInstance.setPlayerCount('6')
        fixture.detectChanges()

        expect(fixture.componentInstance.visibleGames().map((visible) => visible.id)).toEqual([1])
        expect(fixture.nativeElement.textContent).toContain('2+ players')
    })

    it('filters a long shelf by player count', async () => {
        const { fixture, dataService } = await setup()
        // Twelve games: one solo game and eleven for 2–4 players.
        dataService.userGames.set([game(1, 1, 1), ...Array.from({ length: 11 }, (_, index) => game(index + 2, 2, 4))])
        fixture.detectChanges()

        fixture.componentInstance.setPlayerCount('1')
        fixture.detectChanges()

        expect(fixture.componentInstance.visibleGames().map((visible) => visible.id)).toEqual([1])
        expect(fixture.nativeElement.textContent).toContain('1 of 12 games')
    })

    // #256: the shelf stays on screen while it reloads; the empty shelf only once it has loaded empty.
    it('keeps your games on screen while they reload', async () => {
        const { fixture, dataService } = await setup('refreshing')
        dataService.userGames.set([game(1, 2, 4), game(2, 1, 1)])
        fixture.detectChanges()

        expect(fixture.nativeElement.textContent).toContain('2 games')
    })

    it('does not offer to add a first game while your games load', async () => {
        const { fixture } = await setup('loading')

        expect(fixture.nativeElement.textContent).not.toContain('Add your first game')
    })

    // #385: a game you proposed for your shelf is on it at once, as the proposal, until it is reviewed.
    describe('games you proposed', () => {
        const proposal = (id: number, title: string, addTo: string | null, status = 'pending') => ({
            id,
            title,
            addTo,
            status,
            imageUrl: 'https://example.com/unreviewed.png',
            gameAvgDuration: null,
            minPlayers: null,
            maxPlayers: null,
            submittedAt: `2026-12-0${id}T10:00:00.000Z`,
        })

        it('shows the ones waiting for review for your shelf, newest first, with a chip and a link to your proposals', async () => {
            const { fixture, dataService } = await setup()
            dataService.userGames.set([game(1, 2, 4)])
            dataService.userProposals.set([
                proposal(1, 'Older Quest', 'shelf'),
                proposal(2, 'Wished Quest', 'wishlist'),
                proposal(3, 'Catalogue Quest', null),
                proposal(4, 'Approved Quest', 'shelf', 'approved'),
                proposal(5, 'Rejected Quest', 'shelf', 'rejected'),
                proposal(6, 'Newer Quest', 'shelf'),
            ])
            fixture.detectChanges()

            const element = fixture.nativeElement as HTMLElement
            const section = element.querySelector('section[aria-labelledby="pending-proposals-heading"]') as HTMLElement
            const titles = [...section.querySelectorAll('h3')].map((heading) => heading.textContent?.trim())

            expect(titles).toEqual(['Newer Quest', 'Older Quest'])
            expect(section.querySelectorAll('a[href="/submissions"]')).toHaveLength(2)
            expect(section.textContent).toContain('Waiting for review')
            // An unreviewed image is never shown: the card has the placeholder cover.
            expect(section.querySelector('img[src*="unreviewed"]')).toBeNull()
            // They are not counted as games of yours yet.
            expect(element.textContent).toContain('1 game')
        })

        it('shows them instead of the empty shelf', async () => {
            const { fixture, dataService } = await setup()
            dataService.userProposals.set([proposal(1, 'Lonely Quest', 'shelf')])
            fixture.detectChanges()

            const element = fixture.nativeElement as HTMLElement
            expect(element.textContent).toContain('Lonely Quest')
            expect(element.textContent).not.toContain('Add your first game')
        })

        it('shows nothing for them once none waits', async () => {
            const { fixture, dataService } = await setup()
            dataService.userGames.set([game(1, 2, 4)])
            dataService.userProposals.set([proposal(1, 'Done Quest', 'shelf', 'duplicate')])
            fixture.detectChanges()

            expect(fixture.nativeElement.querySelector('app-pending-proposals')).toBeNull()
        })
    })
})
