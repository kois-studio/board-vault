import { TestBed } from '@angular/core/testing'
import { provideRouter } from '@angular/router'
import { ToastService } from '../../components/toast/toast.service'
import { CurrentViewService } from '../../core/services/usage.service'
import { HelpPageComponent } from './help-page.component'

const firefoxOnWindows = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0'

async function setup(previousView: string | null) {
    const toast = { success: vi.fn(), error: vi.fn() }
    await TestBed.configureTestingModule({
        imports: [HelpPageComponent],
        providers: [provideRouter([]), { provide: ToastService, useValue: toast }],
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

    it('tells rights holders how to have a game image removed, and credits Wikidata (#386)', async () => {
        const { element } = await setup(null)
        const section = element.querySelector('section#game-images') as HTMLElement

        expect(section.querySelector('h2')?.textContent).toBe('Game images')
        expect(section.querySelector('a[href="mailto:contact@kois.app"]')?.textContent).toBe('contact@kois.app')
        expect(section.textContent).toContain('within two working days')
        expect(section.querySelector('a[href="https://www.wikidata.org"]')?.textContent).toBe('Wikidata')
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
