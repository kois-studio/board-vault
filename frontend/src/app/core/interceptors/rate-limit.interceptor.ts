import { HttpContext, HttpContextToken, HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http'
import { inject } from '@angular/core'
import { tap } from 'rxjs'
import { ToastService } from '../../components/toast/toast.service'

/** Whether a 429 on this request shows the "slow down" toast. Off for requests the user didn't ask for (page views). */
export const SLOW_DOWN_NOTICE = new HttpContextToken<boolean>(() => true)

/** Context for a background request whose 429 should pass silently; see `SLOW_DOWN_NOTICE`. */
export const withoutSlowDownNotice = (context = new HttpContext()) => context.set(SLOW_DOWN_NOTICE, false)

/** Board Vault turned the request away for coming too fast (#384). */
export const isTooManyRequests = (error: unknown): error is HttpErrorResponse => error instanceof HttpErrorResponse && error.status === 429

/** Seconds from a 429's `Retry-After` header (Board Vault sends whole seconds), or undefined when absent or unreadable. */
export const retryAfterSeconds = (error: HttpErrorResponse): number | undefined => {
    const value = Number(error.headers?.get('Retry-After') ?? Number.NaN)

    return Number.isFinite(value) && value >= 0 ? value : undefined
}

/**
 * A 429 shows one calm "slow down" toast and quiets the refused requests' own error toasts (`ToastService.slowDown`),
 * instead of a generic failure. The error still reaches the caller unchanged, so its page can undo what it showed.
 */
export const rateLimitInterceptor: HttpInterceptorFn = (req, next) => {
    const toasts = inject(ToastService)

    return next(req).pipe(
        tap({
            error: (error: unknown) => {
                if (isTooManyRequests(error) && req.context.get(SLOW_DOWN_NOTICE)) {
                    toasts.slowDown(retryAfterSeconds(error))
                }
            },
        }),
    )
}
