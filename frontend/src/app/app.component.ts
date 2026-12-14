import { Component, DestroyRef, DOCUMENT, inject } from '@angular/core'
import { takeUntilDestroyed } from '@angular/core/rxjs-interop'
import { Meta, Title } from '@angular/platform-browser'
import { NavigationEnd, Router, RouterOutlet } from '@angular/router'
import { filter } from 'rxjs'
import { EditionChoiceDialogComponent } from './components/edition-choice-dialog/edition-choice-dialog.component'
import { ToastComponent } from './components/toast/toast.component'
import { InPageLinkDirective } from './components/ui/in-page-link/in-page-link.directive'
import { pageLocale } from './core/i18n/format'
import { OFFERED_LOCALES, SOURCE_LOCALE } from './core/i18n/locales'
import { AccountPendingService } from './core/services/account-pending.service'
import { ThemeService } from './core/services/theme.service'
import { UsageService } from './core/services/usage.service'
import { BootFrameComponent } from './layout/boot-frame/boot-frame.component'
import { NavigationProgressComponent } from './layout/navigation-progress/navigation-progress.component'

/** Paths search engines may index (#157): the public pages a visitor can open without an account. */
const INDEXABLE_PATHS = new Set(['/', '/privacy', '/help', '/login', '/register'])
@Component({
    selector: 'app-root',
    imports: [
        RouterOutlet,
        ToastComponent,
        EditionChoiceDialogComponent,
        InPageLinkDirective,
        BootFrameComponent,
        NavigationProgressComponent,
    ],
    templateUrl: './app.component.html',
})
export class AppComponent {
    private readonly router = inject(Router)
    private readonly destroyRef = inject(DestroyRef)
    private readonly document = inject(DOCUMENT)
    private readonly title = inject(Title)
    private readonly meta = inject(Meta)

    public readonly bootFrame = inject(AccountPendingService).bootFrame

    constructor() {
        // Created at startup so a System theme follows OS changes on every page.
        inject(ThemeService)
        inject(UsageService).start(this.destroyRef)
        this.updateDocumentMetadata(this.router.url)

        this.router.events
            .pipe(
                filter((event): event is NavigationEnd => event instanceof NavigationEnd),
                takeUntilDestroyed(this.destroyRef),
            )
            .subscribe((event) => {
                this.updateDocumentMetadata(event.urlAfterRedirects)
                // Move focus to the new page on in-app navigation only. On the first load the
                // browser starts at the top, so the skip link stays the first Tab stop.
                if (event.id === 1) return
                setTimeout(() => document.getElementById('main-content')?.focus({ preventScroll: true }))
            })
    }

    private updateDocumentMetadata(url: string): void {
        const path = url.split(/[?#]/)[0] || '/'
        const metadata = this.getPageMetadata(path, this.showsPageNotFound())
        // Under the language's prefix (`<base href="/es/">`): `/login` is `/es/login`.
        const canonicalUrl = `${this.getPublicSiteOrigin()}${this.getBasePath()}${path.slice(1)}`

        this.title.setTitle(metadata.title)
        this.meta.updateTag({ name: 'description', content: metadata.description })
        // Only the public pages are for search engines; everything else needs an account.
        this.meta.updateTag({ name: 'robots', content: INDEXABLE_PATHS.has(path) ? 'index, follow' : 'noindex, nofollow, noarchive' })
        this.meta.updateTag({ property: 'og:title', content: metadata.title })
        this.meta.updateTag({ property: 'og:description', content: metadata.description })
        this.meta.updateTag({ property: 'og:url', content: canonicalUrl })
        this.meta.updateTag({ property: 'og:type', content: 'website' })
        const shareImage = `${this.getPublicSiteOrigin()}/images/game-night-${pageLocale()}.png`
        this.meta.updateTag({ property: 'og:image', content: shareImage })
        this.meta.updateTag({ name: 'twitter:image', content: shareImage })
        this.meta.updateTag({ name: 'twitter:card', content: 'summary_large_image' })
        this.meta.updateTag({ name: 'twitter:title', content: metadata.title })
        this.meta.updateTag({ name: 'twitter:description', content: metadata.description })

        let canonical = this.document.head.querySelector<HTMLLinkElement>('link[rel="canonical"]')
        if (!canonical) {
            canonical = this.document.createElement('link')
            canonical.rel = 'canonical'
            this.document.head.appendChild(canonical)
        }
        canonical.href = canonicalUrl
        this.updateLanguageAlternates(path)
    }

    /**
     * The landing's addresses in the other offered languages, for search engines (ADR-0024), with
     * `x-default` on English. Only the landing has them: the app's pages are behind sign-in.
     */
    private updateLanguageAlternates(path: string): void {
        for (const link of this.document.head.querySelectorAll('link[rel="alternate"][hreflang]')) link.remove()
        if (path !== '/') return

        const origin = this.getPublicSiteOrigin()
        const alternates = [
            ...OFFERED_LOCALES.map((locale) => ({ hreflang: locale, locale })),
            { hreflang: 'x-default', locale: SOURCE_LOCALE },
        ]
        for (const { hreflang, locale } of alternates) {
            const link = this.document.createElement('link')
            link.rel = 'alternate'
            link.hreflang = hreflang
            link.href = `${origin}/${locale}/`
            this.document.head.appendChild(link)
        }
    }

    private getBasePath(): string {
        const base = this.document.querySelector('base')?.getAttribute('href') ?? '/'
        return base.endsWith('/') ? base : `${base}/`
    }

    private getPublicSiteOrigin(): string {
        const origin = this.document.location?.origin
        return origin && origin !== 'null' ? origin : 'https://board-vault.com'
    }

    /**
     * Whether the address matched no page, so the 404 page shows: `/games/abc`, or an address
     * under a page's own, such as `/games/1/x`. It is titled as the 404 page, not as the page its start looks like.
     */
    private showsPageNotFound(): boolean {
        let route = this.router.routerState.snapshot.root
        while (route.firstChild) route = route.firstChild
        return route.routeConfig?.path === '**'
    }

    private getPageMetadata(path: string, notFound: boolean): { title: string; description: string } {
        const page = notFound
            ? undefined
            : [
                  {
                      match: /^\/$/,
                      title: $localize`:Browser tab title of the landing page:Board Vault — Choose a board game for game night`,
                      description: $localize`:Search and link preview description of the landing page:Find games your group owns, vote on what to play and decide who brings each game.`,
                  },
                  {
                      match: /^\/login$/,
                      title: $localize`:Browser tab title of the Sign in page:Sign in — Board Vault`,
                      description: $localize`:Search and link preview description of the Sign in page:Securely sign in to your private Board Vault group workspace.`,
                  },
                  {
                      match: /^\/register$/,
                      title: $localize`:Browser tab title of the sign-up page:Create your account — Board Vault`,
                      description: $localize`:Search and link preview description of the sign-up page:Create your free Board Vault account and put your games on one tidy shelf.`,
                  },
                  {
                      match: /^\/privacy$/,
                      title: $localize`:Browser tab title of the privacy page:Privacy — Board Vault`,
                      description: $localize`:Search and link preview description of the privacy page:What Board Vault keeps about you, why, who helps run it, and how to ask about it.`,
                  },
                  {
                      match: /^\/help$/,
                      title: $localize`:Browser tab title of the Help page:Help and feedback — Board Vault`,
                      description: $localize`:Search and link preview description of the Help page:Report a problem, ask a question or share an idea, and see where the game images come from.`,
                  },
                  {
                      match: /^\/dashboard$/,
                      title: $localize`:Browser tab title of the Home page:Home — Board Vault`,
                      description: $localize`:Search and link preview description of the Home page:See what your group should do next, from one focused workspace.`,
                  },
                  {
                      match: /^\/submissions$/,
                      title: $localize`:Browser tab title of the My submissions page:My submissions — Board Vault`,
                      description: $localize`:Search and link preview description of the My submissions page:Propose games for the shared catalogue and follow their review.`,
                  },
                  {
                      match: /^\/create-group$/,
                      title: $localize`:Browser tab title of the Create a group page:Create a group — Board Vault`,
                      description: $localize`:Search and link preview description of the Create a group page:Start a private board-game group and invite the people you play with.`,
                  },
                  {
                      match: /^\/groups(?:\/|$)/,
                      title: $localize`:Browser tab title of the Groups page:Groups — Board Vault`,
                      description: $localize`:Search and link preview description of the Groups page:Move between your private board-game groups and their shared history.`,
                  },
                  {
                      match: /^\/collection(?:\/|$)/,
                      title: $localize`:Browser tab title of the Collection page:Collection — Board Vault`,
                      description: $localize`:Search and link preview description of the Collection page:Keep your private shelf, wishlist, reviews, and group game context together.`,
                  },
                  {
                      match: /^\/games\//,
                      title: $localize`:Browser tab title of the Game details page:Game details — Board Vault`,
                      description: $localize`:Search and link preview description of the Game details page:Review a game in the context of your private collection and group history.`,
                  },
                  {
                      match: /^\/play(?:\/|$)/,
                      title: $localize`:Browser tab title of the Play page:Play — Board Vault`,
                      description: $localize`:Search and link preview description of the Play page:Choose, plan, and remember the games your group plays together.`,
                  },
                  {
                      match: /^\/sessions\//,
                      title: $localize`:Browser tab title of the Session page:Session — Board Vault`,
                      description: $localize`:Search and link preview description of the Session page:Review a private group session, attendance, games, and memories.`,
                  },
                  {
                      match: /^\/you$/,
                      title: $localize`:Browser tab title of your own page:Your page — Board Vault`,
                      description: $localize`:Search and link preview description of your own page:Your game nights, wins and favourite games across all your groups. Only you see it.`,
                  },
                  {
                      match: /^\/settings(?:\/|$)/,
                      title: $localize`:Browser tab title of the Settings page:Settings — Board Vault`,
                      description: $localize`:Search and link preview description of the Settings page:Manage your Board Vault account and security settings.`,
                  },
                  {
                      // Administration stays English (ADR-0024).
                      match: /^\/admin(?:\/|$)/,
                      title: 'Admin — Board Vault',
                      description: 'Operator tools for maintaining the Board Vault workspace.',
                  },
              ].find((candidate) => candidate.match.test(path))

        return (
            page ?? {
                title: $localize`:Browser tab title of the page shown for an address that does not exist:Page not found — Board Vault`,
                description: $localize`:Search and link preview description of the page shown for an address that does not exist:That Board Vault page could not be found.`,
            }
        )
    }
}
