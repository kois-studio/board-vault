import { Component } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { provideRouter } from '@angular/router'
import { RouterTestingHarness } from '@angular/router/testing'
import { routes } from '../../app.routes'
import { idsInAddress, isAddressId } from './ids-in-address'

@Component({ template: 'page' })
class PageComponent {}

@Component({ template: 'not found' })
class NotFoundComponent {}

describe('isAddressId', () => {
    it('takes a whole number from 1, as an address writes it', () => {
        for (const id of ['1', '4', '59', '9007199254740991']) expect(isAddressId(id)).toBe(true)
    })

    it('takes nothing else', () => {
        for (const id of ['', 'abc', '0', '-1', '+4', '04', '4abc', '4.5', '1e3', ' 4', '9007199254740993'])
            expect(isAddressId(id)).toBe(false)
    })
})

describe('idsInAddress', () => {
    let harness: RouterTestingHarness

    beforeEach(async () => {
        TestBed.configureTestingModule({
            providers: [
                provideRouter([
                    {
                        path: '',
                        children: [
                            { path: 'games/:gameId', canMatch: [idsInAddress], component: PageComponent },
                            { path: 'groups/:groupId/people/choose', canMatch: [idsInAddress], component: PageComponent },
                            { path: 'groups/:groupId/people/:personId', canMatch: [idsInAddress], component: PageComponent },
                        ],
                    },
                    { path: '**', component: NotFoundComponent },
                ]),
            ],
        })
        harness = await RouterTestingHarness.create()
    })

    it('opens the page when each id in the address is one', async () => {
        await harness.navigateByUrl('/games/4', PageComponent)
        await harness.navigateByUrl('/groups/1/people/choose', PageComponent)
        await harness.navigateByUrl('/groups/1/people/12', PageComponent)
    })

    it('shows the 404 page for an address whose id is not one, instead of a page that waits forever', async () => {
        for (const url of [
            '/games/abc',
            '/games/0',
            '/games/4abc',
            '/groups/abc/people/choose',
            '/groups/1/people/x',
            '/groups/x/people/12',
        ]) {
            await harness.navigateByUrl(url, NotFoundComponent)
        }
    })
})

describe('the app’s routes with ids in their address', () => {
    const all = routes.flatMap((route) => [route, ...(route.children ?? [])])

    it('each match only real ids, so none of their pages opens for /games/abc', () => {
        // A redirect cannot have one (Angular redirects before it asks): the page it leads to has it.
        const withIds = all.filter((route) => route.path?.includes(':') && route.redirectTo === undefined)

        expect(withIds.map((route) => route.path)).toContain('games/:gameId')
        expect(withIds.map((route) => route.path)).toContain('sessions/:sessionId')
        for (const route of withIds)
            expect({ path: route.path, canMatch: route.canMatch }).toEqual({ path: route.path, canMatch: [idsInAddress] })
    })

    it('lead /games/abc and /meets/abc, through its redirect, to the 404 page', async () => {
        TestBed.configureTestingModule({ providers: [provideRouter(routes)] })
        const harness = await RouterTestingHarness.create()

        for (const url of ['/games/abc', '/meets/abc', '/groups/abc/meets/new']) {
            await harness.navigateByUrl(url)
            expect(harness.routeNativeElement?.textContent).toContain('Page not found')
        }
    })
})
