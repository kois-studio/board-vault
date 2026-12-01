import { provideHttpClient, withInterceptors, withXhr } from '@angular/common/http'
import { ApplicationConfig, ErrorHandler, inject, provideAppInitializer, provideZoneChangeDetection } from '@angular/core'
import {
    provideRouter,
    RouteReuseStrategy,
    Router,
    withInMemoryScrolling,
    withNavigationErrorHandler,
    withPreloading,
} from '@angular/router'
import { routes } from './app.routes'
import { listenForProblems, ProblemErrorHandler } from './core/errors/problem-error-handler'
import { authInterceptor } from './core/interceptors/auth.interceptor'
import { rateLimitInterceptor } from './core/interceptors/rate-limit.interceptor'
import { resilienceInterceptor } from './core/interceptors/resilience.interceptor'
import { reloadOnChunkFailure } from './core/routing/chunk-recovery'
import { RemountOnParamChangeStrategy } from './core/routing/remount-on-param-change'
import { SectionPreloadingStrategy } from './core/routing/section-preloading'
import { afterFirstPagePaint, ClerkService } from './core/services/clerk.service'
import { ProblemReportService } from './core/services/problem-report.service'
import { usageViewInterceptor } from './core/services/usage.service'

export const appConfig: ApplicationConfig = {
    providers: [
        provideZoneChangeDetection({ eventCoalescing: true }),
        // The sections' pages load ahead once you are signed in and the browser is idle (#264). A page whose code a
        // deploy removed loads in full, bringing the new build (#354).
        // anchorScrolling: a link with a fragment (/help#game-images, /privacy#privacy-rights) lands on that section.
        provideRouter(
            routes,
            withPreloading(SectionPreloadingStrategy),
            withNavigationErrorHandler(reloadOnChunkFailure),
            withInMemoryScrolling({ anchorScrolling: 'enabled' }),
        ),
        { provide: RouteReuseStrategy, useClass: RemountOnParamChangeStrategy },
        // resilienceInterceptor first: its time limit covers fetching the token, and its one retry goes through the others again.
        // rateLimitInterceptor turns a 429 into one calm "slow down" toast (#384).
        provideHttpClient(
            withXhr(),
            withInterceptors([resilienceInterceptor, rateLimitInterceptor, authInterceptor, usageViewInterceptor]),
        ),
        // Clerk is about 500 KB, and public pages don't need it to render: it loads after the first page paints.
        // Guards and API tokens that need it sooner start it themselves (ClerkService.whenLoaded).
        provideAppInitializer(() => {
            inject(ClerkService).initialize(afterFirstPagePaint(inject(Router)))
        }),
        // Problems the app runs into are reported to Board Vault, scrubbed and with nobody named (#247, ADR-0028).
        { provide: ErrorHandler, useClass: ProblemErrorHandler },
        provideAppInitializer(() => {
            if (typeof window !== 'undefined') listenForProblems(window, inject(ProblemReportService))
        }),
    ],
}
