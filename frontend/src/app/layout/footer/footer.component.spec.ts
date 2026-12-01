import { signal } from '@angular/core'
import { ComponentFixture, TestBed } from '@angular/core/testing'
import { provideRouter } from '@angular/router'
import { AccountPendingService } from '../../core/services/account-pending.service'
import { LayoutFooterComponent } from './footer.component'

describe('LayoutFooterComponent', () => {
    let fixture: ComponentFixture<LayoutFooterComponent>
    const showsAppFrame = signal(false)

    const element = () => fixture.nativeElement as HTMLElement
    const linkTexts = () => Array.from(element().querySelectorAll('footer a')).map((link) => link.textContent?.trim())

    beforeEach(async () => {
        showsAppFrame.set(false)
        await TestBed.configureTestingModule({
            imports: [LayoutFooterComponent],
            providers: [provideRouter([]), { provide: AccountPendingService, useValue: { showsAppFrame } }],
        }).compileComponents()

        fixture = TestBed.createComponent(LayoutFooterComponent)
        fixture.detectChanges()
    })

    it('shows signed-out visitors the landing sections, sign-in, privacy, help, and the theme switch', () => {
        expect(linkTexts()).toEqual([
            'Features',
            'How it works',
            'FAQ',
            'Source code on GitHub',
            'Sign in',
            'Create an account',
            'Privacy',
            'Game images',
            'Help and feedback',
        ])
        // Publishers find a site through its public pages: who owns the box art, next to Privacy (#386).
        expect(element().querySelector('a[href="/help#game-images"]')?.textContent?.trim()).toBe('Game images')
        // Help is a page now (#377); the address stays in the text for anyone who wants it.
        expect(element().querySelector('a[href="/help"]')).not.toBeNull()
        expect(element().textContent).toContain('contact@kois.app')
        expect(element().querySelector('app-theme-switch')).not.toBeNull()
    })

    it('shows signed-in people one line on desktop and nothing on phones', () => {
        showsAppFrame.set(true)
        fixture.detectChanges()

        const footer = element().querySelector('footer')
        expect(footer?.classList).toContain('hidden')
        expect(footer?.classList).toContain('lg:block')
        expect(linkTexts()).toEqual(['Privacy', 'Help and feedback', 'Source code on GitHub'])
        // The theme switch lives in the avatar menu.
        expect(element().querySelector('app-theme-switch')).toBeNull()
    })
})
