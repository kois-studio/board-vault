import { signal } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { provideRouter } from '@angular/router'
import { ToastService } from '../../../components/toast/toast.service'
import { withStates } from '../../../core/async/resource-state.testing'
import { DataService } from '../../../core/services/data.service'
import { ShelfEditionService } from '../../../core/services/shelf-edition.service'
import { WishlistPageComponent } from './wishlist-page.component'

// #385: a game you proposed for your wishlist is on it at once, as the proposal, until it is reviewed.
describe('WishlistPageComponent games you proposed', () => {
    const setup = async () => {
        const dataService = {
            currentUser: signal({ id: 2 }),
            userWishlist: signal<Array<Record<string, unknown>>>([]),
            userProposals: signal<Array<Record<string, unknown>>>([]),
        }

        await TestBed.configureTestingModule({
            imports: [WishlistPageComponent],
            providers: [
                { provide: DataService, useValue: withStates(dataService) },
                { provide: ShelfEditionService, useValue: { addToShelf: vi.fn() } },
                { provide: ToastService, useValue: { success: vi.fn(), error: vi.fn() } },
                provideRouter([]),
            ],
        }).compileComponents()

        const fixture = TestBed.createComponent(WishlistPageComponent)
        fixture.detectChanges()
        return { fixture, dataService }
    }

    const proposal = (id: number, title: string, addTo: string | null, status = 'pending') => ({
        id,
        title,
        addTo,
        status,
        imageUrl: null,
        gameAvgDuration: 45,
        minPlayers: 2,
        maxPlayers: 4,
        submittedAt: `2026-12-0${id}T10:00:00.000Z`,
    })

    it('shows the ones waiting for review for your wishlist instead of the empty wishlist', async () => {
        const { fixture, dataService } = await setup()
        dataService.userProposals.set([proposal(1, 'Wished Quest', 'wishlist'), proposal(2, 'Shelf Quest', 'shelf')])
        fixture.detectChanges()

        const element = fixture.nativeElement as HTMLElement
        expect(element.textContent).toContain('Wished Quest')
        expect(element.textContent).toContain('Waiting for review')
        expect(element.textContent).not.toContain('Shelf Quest')
        expect(element.textContent).not.toContain('Nothing on your wishlist yet')
        // No "I bought it": there is no game to move to My Games until it is reviewed.
        expect(element.textContent).not.toContain('I bought it')
    })

    it('shows the empty wishlist when nothing waits', async () => {
        const { fixture, dataService } = await setup()
        dataService.userProposals.set([proposal(1, 'Approved Quest', 'wishlist', 'approved')])
        fixture.detectChanges()

        expect((fixture.nativeElement as HTMLElement).textContent).toContain('Nothing on your wishlist yet')
    })
})
