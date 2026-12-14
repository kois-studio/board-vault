import { provideLocationMocks } from '@angular/common/testing'
import { Component } from '@angular/core'
import { TestBed } from '@angular/core/testing'
import { provideRouter, Router } from '@angular/router'
import { AppComponent } from './app.component'

@Component({ template: '' })
class EmptyRouteComponent {}

describe('AppComponent', () => {
    beforeEach(async () => {
        await TestBed.configureTestingModule({
            imports: [AppComponent],
        }).compileComponents()
    })

    it('should create the app', () => {
        const fixture = TestBed.createComponent(AppComponent)
        const app = fixture.componentInstance
        expect(app).toBeTruthy()
    })

    it('publishes indexable metadata and a canonical URL on a public page', () => {
        TestBed.createComponent(AppComponent)

        expect(document.title).toBe('Board Vault — Choose a board game for game night')
        expect(document.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('index, follow')
        expect(document.querySelector('meta[property="og:title"]')?.getAttribute('content')).toBe(
            'Board Vault — Choose a board game for game night',
        )
        expect(document.querySelector('meta[property="og:image"]')?.getAttribute('content')).toContain('/images/game-night-en.png')
        expect(document.querySelector('link[rel="canonical"]')?.getAttribute('href')).toContain(window.location.origin)
    })

    it('provides a keyboard skip link that stays on the current route', async () => {
        TestBed.resetTestingModule()
        await TestBed.configureTestingModule({
            imports: [AppComponent],
            providers: [provideRouter([{ path: 'groups/:groupId', component: EmptyRouteComponent }]), provideLocationMocks()],
        }).compileComponents()
        const fixture = TestBed.createComponent(AppComponent)
        await TestBed.inject(Router).navigateByUrl('/groups/7')
        fixture.detectChanges()

        // A bare "#main-content" would resolve against <base href="/"> and leave the route.
        const skipLink = fixture.nativeElement.querySelector('a[appInPageLink="main-content"]') as HTMLAnchorElement
        expect(skipLink.textContent).toContain('Skip to main content')
        expect(skipLink.getAttribute('href')).toBe('/groups/7#main-content')
    })

    it('names the Help page in the tab and lets search engines find it', async () => {
        TestBed.resetTestingModule()
        await TestBed.configureTestingModule({
            imports: [AppComponent],
            providers: [provideRouter([{ path: 'help', component: EmptyRouteComponent }]), provideLocationMocks()],
        }).compileComponents()
        TestBed.createComponent(AppComponent)
        await TestBed.inject(Router).navigateByUrl('/help')

        // It used to fall through to the not-found entry: "Page not found", and noindex.
        expect(document.title).toBe('Help and feedback — Board Vault')
        expect(document.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('index, follow')
        expect(document.querySelector('meta[name="description"]')?.getAttribute('content')).toContain('Report a problem')
    })

    it('keeps pages that need an account out of search engines', async () => {
        TestBed.resetTestingModule()
        await TestBed.configureTestingModule({
            imports: [AppComponent],
            providers: [provideRouter([{ path: 'groups/:groupId', component: EmptyRouteComponent }]), provideLocationMocks()],
        }).compileComponents()
        TestBed.createComponent(AppComponent)
        await TestBed.inject(Router).navigateByUrl('/groups/7')

        expect(document.querySelector('meta[name="robots"]')?.getAttribute('content')).toBe('noindex, nofollow, noarchive')
    })

    it('titles the 404 page as such, even under an address that starts like a page', async () => {
        TestBed.resetTestingModule()
        await TestBed.configureTestingModule({
            imports: [AppComponent],
            providers: [
                provideRouter([
                    { path: 'games/:gameId', canMatch: [() => false], component: EmptyRouteComponent },
                    { path: '**', component: EmptyRouteComponent },
                ]),
                provideLocationMocks(),
            ],
        }).compileComponents()
        TestBed.createComponent(AppComponent)
        const router = TestBed.inject(Router)

        await router.navigateByUrl('/games/abc')
        expect(document.title).toBe('Page not found — Board Vault')

        await router.navigateByUrl('/collection')
        expect(document.title).toBe('Page not found — Board Vault')
    })

    it('keeps a page’s own title when it matched', async () => {
        TestBed.resetTestingModule()
        await TestBed.configureTestingModule({
            imports: [AppComponent],
            providers: [provideRouter([{ path: 'games/:gameId', component: EmptyRouteComponent }]), provideLocationMocks()],
        }).compileComponents()
        TestBed.createComponent(AppComponent)
        await TestBed.inject(Router).navigateByUrl('/games/4')

        expect(document.title).toBe('Game details — Board Vault')
    })

    // it(`should have the 'frontend' title`, () => {
    //     const fixture = TestBed.createComponent(AppComponent);
    //     const app = fixture.componentInstance;
    //     expect(app.title).toEqual('frontend');
    // });

    // it('should render title', () => {
    //     const fixture = TestBed.createComponent(AppComponent);
    //     fixture.detectChanges();
    //     const compiled = fixture.nativeElement as HTMLElement;
    //     expect(compiled.querySelector('h1')?.textContent).toContain('Hello, frontend');
    // });
})
