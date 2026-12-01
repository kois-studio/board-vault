import { TestBed } from '@angular/core/testing'
import { ActivatedRoute, provideRouter } from '@angular/router'
import { of } from 'rxjs'
import { ToastService } from '../../components/toast/toast.service'
import { CurrentViewService } from '../../core/services/usage.service'
import { HelpPageComponent } from './help-page.component'

const firefoxOnWindows = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0'

async function setup(previousView: string | null, fragment: string | null = null) {
    const toast = { success: vi.fn(), error: vi.fn() }
    await TestBed.configureTestingModule({
        imports: [HelpPageComponent],
        providers: [
            provideRouter([]),
            { provide: ToastService, useValue: toast },
            ...(fragment ? [{ provide: ActivatedRoute, useValue: { fragment: of(fragment) } }] : []),
        ],
    }).compileComponents()
    TestBed.inject(CurrentViewService).previousView.set(previousView)
    const fixture = TestBed.createComponent(HelpPageComponent)
    fixture.detectChanges()
    const element = fixture.nativeElement as HTMLElement
    const href = (testId: string) => element.querySelector(`[data-testid="${testId}"]`)?.getAttribute('href') ?? ''
    return { fixture, element, href, toast }
}

/** The subject and body a `mailto:` link fills in. */
const mail = (href: string) => {
    const query = new URLSearchParams(href.split('?')[1])
    return { to: href.split('?')[0], subject: query.get('subject'), body: query.get('body') }
}

describe('HelpPageComponent (#377)', () => {
    beforeEach(() => vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue(firefoxOnWindows))
    afterEach(() => vi.restoreAllMocks())

    it('starts a problem report with its own subject, two questions, and the page, language and browser it came from', async () => {
        const { href } = await setup('/groups/:id/history')
        const report = mail(href('help-problem'))

        expect(report.to).toBe('mailto:contact@kois.app')
        expect(report.subject).toBe('Board Vault · problem')
        expect(report.body).toContain('What happened?')
        expect(report.body).toContain('What did you expect?')
        expect(report.body).toContain('Page: /groups/:id/history')
        expect(report.body).toContain('Language: en')
        expect(report.body).toContain('Browser: Firefox 133 · Windows')
    })

    it('leaves the page out when Help was opened directly', async () => {
        const { href } = await setup(null)

        expect(mail(href('help-problem')).body).not.toContain('Page:')
    })

    it('starts a question with its own subject and no details', async () => {
        const { href } = await setup('/dashboard')
        const question = mail(href('help-question'))

        expect(question.subject).toBe('Board Vault · question')
        expect(question.body).toBeNull()
    })

    it('shows the address and copies it, saying so when the browser refuses', async () => {
        const { element, toast } = await setup(null)
        const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'))
        Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
        const copy = [...element.querySelectorAll('button')].find((button) => button.textContent?.includes('Copy address'))

        expect(element.querySelector('[data-testid="help-address"]')?.textContent).toBe('contact@kois.app')
        copy?.click()
        await Promise.resolve()
        await Promise.resolve()
        expect(writeText).toHaveBeenCalledWith('contact@kois.app')
        expect(toast.success).toHaveBeenCalledWith('Address copied')

        copy?.click()
        await Promise.resolve()
        await Promise.resolve()
        expect(toast.error).toHaveBeenCalledOnce()
    })
})

// #386: who owns the box art and how to have it removed (ADR-0015), and the Wikidata credit (ADR-0030).
describe('HelpPageComponent game images (#386)', () => {
    const originalScrollIntoView = Element.prototype.scrollIntoView
    afterEach(() => {
        Element.prototype.scrollIntoView = originalScrollIntoView
        vi.restoreAllMocks()
    })

    it('says who owns the box art, how to have it removed, and credits Wikidata', async () => {
        const { element } = await setup(null)
        const section = element.querySelector('section#game-images')
        const text = section?.textContent?.replace(/\s+/g, ' ') ?? ''

        expect(section?.getAttribute('aria-labelledby')).toBe('game-images-heading')
        expect(element.querySelector('#game-images-heading')?.textContent).toBe('Game images')
        expect(text).toContain('Box art belongs to each game’s publisher.')
        expect(text).toContain('write to contact@kois.app with the game’s name. We remove it within two working days, no questions asked.')
        const wikidata = [...(section?.querySelectorAll('a') ?? [])].find((link) => link.textContent === 'Wikidata')
        expect(wikidata?.getAttribute('href')).toBe('https://www.wikidata.org')
        expect(wikidata?.getAttribute('rel')).toBe('noopener')
        expect(text).toContain('free to use under CC0.')
    })

    it('starts the email with its own subject, so the inbox can sort takedown requests', async () => {
        const { href } = await setup(null)
        const request = mail(href('help-game-image-mail'))

        expect(request.to).toBe('mailto:contact@kois.app')
        expect(request.subject).toBe('Board Vault · game image')
        expect(request.body).toBeNull()
    })

    it('opens on the section the address names, and moves focus there', async () => {
        const scrollIntoView = vi.fn()
        Element.prototype.scrollIntoView = scrollIntoView as unknown as Element['scrollIntoView']
        const { fixture, element } = await setup(null, 'game-images')
        await fixture.whenStable()
        // After the task in which AppComponent focuses the main content.
        await new Promise((resolve) => setTimeout(resolve))
        const section = element.querySelector<HTMLElement>('#game-images')

        expect(scrollIntoView).toHaveBeenCalledOnce()
        expect(scrollIntoView.mock.contexts[0]).toBe(section)
        expect(section?.getAttribute('tabindex')).toBe('-1')
        expect(document.activeElement).toBe(section)
    })

    it('stays at the top without a section in the address', async () => {
        const scrollIntoView = vi.fn()
        Element.prototype.scrollIntoView = scrollIntoView as unknown as Element['scrollIntoView']
        const { fixture } = await setup(null)
        await fixture.whenStable()
        await new Promise((resolve) => setTimeout(resolve))

        expect(scrollIntoView).not.toHaveBeenCalled()
    })

    it('stays at the top for a section that is not on the page', async () => {
        const scrollIntoView = vi.fn()
        Element.prototype.scrollIntoView = scrollIntoView as unknown as Element['scrollIntoView']
        const { fixture } = await setup(null, 'no-such-section')
        await fixture.whenStable()
        await new Promise((resolve) => setTimeout(resolve))

        expect(scrollIntoView).not.toHaveBeenCalled()
    })

    it('leaves focus alone when Help closes before it scrolls', async () => {
        const scrollIntoView = vi.fn()
        Element.prototype.scrollIntoView = scrollIntoView as unknown as Element['scrollIntoView']
        const { fixture } = await setup(null, 'game-images')
        await fixture.whenStable()
        fixture.destroy()
        await new Promise((resolve) => setTimeout(resolve))

        expect(scrollIntoView).not.toHaveBeenCalled()
    })
})
