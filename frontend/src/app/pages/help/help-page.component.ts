import { afterNextRender, Component, computed, DestroyRef, DOCUMENT, effect, Injector, inject, LOCALE_ID } from '@angular/core'
import { toSignal } from '@angular/core/rxjs-interop'
import { ActivatedRoute, RouterLink } from '@angular/router'
import { environment } from '../../../environments/environment'
import { ToastService } from '../../components/toast/toast.service'
import { ButtonComponent } from '../../components/ui/button/button.component'
import { IconComponent } from '../../components/ui/icon/icon.component'
import { CONTACT_EMAIL, CONTACT_SUBJECTS, contactMailto } from '../../core/contact'
import { CurrentViewService } from '../../core/services/usage.service'
import { browserFamily } from '../../core/utils/browserFamily'

/**
 * Help and feedback (#377): how anyone, signed in or not and without a GitHub account, reports a problem or asks a
 * question. Each choice opens an email with its own subject, so the inbox tells them apart; the address can also be
 * copied, for people without a mail app. A problem report already says the page, build, language and browser: the
 * same facts as the automatic problem reports (ADR-0028), written into the email where the person sees and can
 * delete them. Nothing is sent from here.
 *
 * Game images (#386) says who owns the box art and how a rights holder has it removed (ADR-0015), and credits Wikidata
 * (ADR-0030). The public footer links to it as `/help#game-images`, so the page scrolls to a section named in the URL.
 */
@Component({
    imports: [RouterLink, IconComponent, ButtonComponent],
    templateUrl: './help-page.component.html',
})
export class HelpPageComponent {
    private readonly currentView = inject(CurrentViewService)
    private readonly toast = inject(ToastService)
    private readonly locale = inject(LOCALE_ID)
    private readonly document = inject(DOCUMENT)
    private readonly injector = inject(Injector)
    /** A section to open on, `/help#game-images` from the footer. */
    private readonly fragment = toSignal(inject(ActivatedRoute).fragment, { initialValue: null })

    protected readonly contactEmail = CONTACT_EMAIL
    protected readonly questionLink = contactMailto(CONTACT_SUBJECTS.question)
    protected readonly gameImageLink = contactMailto(CONTACT_SUBJECTS.gameImage)
    /** The screen the person came from, as a route template (no ids); none when Help was opened directly. */
    private readonly fromPage = computed(() => {
        const page = this.currentView.previousView()
        return page && page !== '/help' ? page : null
    })
    protected readonly problemLink = computed(() => contactMailto(CONTACT_SUBJECTS.problem, this.problemBody()))

    constructor() {
        // The router does not scroll to fragments: go to the section once it is on screen, and move focus there so
        // keyboard and screen-reader users continue from it (as InPageLinkDirective does). After a link inside the app,
        // AppComponent moves focus to the main content in a task of its own; the section takes it in the next one.
        let pending: ReturnType<typeof setTimeout> | undefined
        // Leaving Help before then must not move focus on the next page.
        inject(DestroyRef).onDestroy(() => clearTimeout(pending))
        effect(() => {
            const fragment = this.fragment()
            if (!fragment) return
            afterNextRender(
                () => {
                    clearTimeout(pending)
                    pending = setTimeout(() => {
                        const target = this.document.getElementById(fragment)
                        if (!target) return
                        target.scrollIntoView({ block: 'start' })
                        if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1')
                        target.focus({ preventScroll: true })
                    })
                },
                { injector: this.injector },
            )
        })
    }

    /** The body of a problem report: two questions to answer, then the facts we filled in. */
    public problemBody(): string {
        const facts = [
            this.fromPage() && `Page: ${this.fromPage()}`,
            environment.release && `Build: ${environment.release.slice(0, 7)}`,
            `Language: ${this.locale.split('-')[0]}`,
            `Browser: ${browserFamily(globalThis.navigator?.userAgent) ?? 'Other'}`,
        ].filter(Boolean)
        return [
            $localize`:First prompt in the email a problem report from the Help page starts:What happened?`,
            '',
            '',
            $localize`:Second prompt in the email a problem report from the Help page starts:What did you expect?`,
            '',
            '',
            `— ${$localize`:Line above the technical details written into a problem report email; the person may delete them:Filled in for us (delete anything you like)`} —`,
            ...facts,
        ].join('\n')
    }

    public async copyAddress(): Promise<void> {
        try {
            await navigator.clipboard.writeText(CONTACT_EMAIL)
            this.toast.success($localize`:Toast after copying the contact email address on the Help page:Address copied`)
        } catch {
            this.toast.error(
                $localize`:Toast when the contact email address could not be copied on the Help page:Couldn’t copy it. Select the address and copy it yourself.`,
            )
        }
    }
}
