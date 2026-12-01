import { HttpClient, HttpErrorResponse, HttpHeaders, provideHttpClient, withInterceptors } from '@angular/common/http'
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing'
import { TestBed } from '@angular/core/testing'
import { SLOW_DOWN_QUIET_MS, TOAST_LIFETIME_MS, ToastService } from '../../components/toast/toast.service'
import { isTooManyRequests, rateLimitInterceptor, retryAfterSeconds, withoutSlowDownNotice } from './rate-limit.interceptor'
import { resilienceInterceptor } from './resilience.interceptor'

describe('rateLimitInterceptor (#384)', () => {
    let http: HttpClient
    let backend: HttpTestingController
    let toasts: ToastService

    beforeEach(() => {
        vi.useFakeTimers()
        TestBed.configureTestingModule({
            // As in app.config.ts: after resilienceInterceptor, which passes a 4xx through untouched.
            providers: [provideHttpClient(withInterceptors([resilienceInterceptor, rateLimitInterceptor])), provideHttpClientTesting()],
        })
        http = TestBed.inject(HttpClient)
        backend = TestBed.inject(HttpTestingController)
        toasts = TestBed.inject(ToastService)
    })

    afterEach(() => {
        backend.verify()
        vi.useRealTimers()
    })

    const refuse = (url: string, status = 429) =>
        backend.expectOne(url).flush({ statusCode: status, code: 'TOO_MANY_REQUESTS' }, { status, statusText: 'Too Many Requests' })

    /** What a page does with a failed save: its own error toast. */
    const save = (url: string, options: Parameters<HttpClient['post']>[2] = {}) => {
        const errors: Array<unknown> = []
        http.post(url, {}, options).subscribe({
            error: (error: unknown) => {
                errors.push(error)
                toasts.error('Could not save.')
            },
        })
        return errors
    }

    it('shows one calm warning instead of the page’s error toast, and hands the 429 on unchanged', () => {
        const errors = save('/groups')
        refuse('/groups')

        expect(toasts.toasts().map((toast) => toast.type)).toEqual(['warning'])
        expect(toasts.toasts()[0]?.message).toContain('Wait a little')
        expect(errors).toHaveLength(1)
        expect(isTooManyRequests(errors[0])).toBe(true)
        expect((errors[0] as HttpErrorResponse).status).toBe(429)
    })

    it('shows the warning once however many requests are refused together', () => {
        save('/sessions/1/rsvp')
        save('/sessions/1/votes/2')
        save('/sessions/1/votes/3')
        refuse('/sessions/1/rsvp')
        refuse('/sessions/1/votes/2')
        refuse('/sessions/1/votes/3')

        expect(toasts.toasts()).toHaveLength(1)
    })

    it('lets other errors through again once the quiet spell is over, and warns again later', () => {
        save('/groups')
        refuse('/groups')
        vi.advanceTimersByTime(Math.max(SLOW_DOWN_QUIET_MS, TOAST_LIFETIME_MS))

        expect(toasts.toasts()).toEqual([])

        save('/groups')
        refuse('/groups', 500)
        expect(toasts.toasts().map((toast) => toast.type)).toEqual(['error'])

        save('/groups')
        refuse('/groups')
        expect(toasts.toasts().map((toast) => toast.type)).toEqual(['error', 'warning'])
    })

    it('stays silent for background requests marked withoutSlowDownNotice', () => {
        http.post('/navigation', {}, { context: withoutSlowDownNotice() }).subscribe({ error: () => undefined })
        refuse('/navigation')

        expect(toasts.toasts()).toEqual([])
    })

    it('leaves other failures to the page', () => {
        save('/groups')
        refuse('/groups', 403)

        expect(toasts.toasts().map((toast) => toast.type)).toEqual(['error'])
        expect(isTooManyRequests(new HttpErrorResponse({ status: 403 }))).toBe(false)
        expect(isTooManyRequests(new Error('429'))).toBe(false)
    })

    it('says try again later when Retry-After is long, as for a used-up daily budget', () => {
        save('/groups')
        backend
            .expectOne('/groups')
            .flush(
                { statusCode: 429, code: 'TOO_MANY_REQUESTS' },
                { status: 429, statusText: 'Too Many Requests', headers: { 'Retry-After': '7200' } },
            )

        expect(toasts.toasts().map((toast) => toast.message)).toEqual([expect.stringContaining('Try again later')])
    })

    it('keeps the short message for a short Retry-After', () => {
        save('/groups')
        backend.expectOne('/groups').flush({}, { status: 429, statusText: 'Too Many Requests', headers: { 'Retry-After': '45' } })

        expect(toasts.toasts()[0]?.message).toContain('Wait a little')
    })

    it('reads Retry-After as whole seconds, and ignores a missing or odd value', () => {
        const refused = (headers: Record<string, string> = {}) => new HttpErrorResponse({ status: 429, headers: new HttpHeaders(headers) })

        expect(retryAfterSeconds(refused({ 'Retry-After': '3600' }))).toBe(3600)
        expect(retryAfterSeconds(refused())).toBeUndefined()
        expect(retryAfterSeconds(refused({ 'Retry-After': 'Wed, 21 Oct 2026 07:28:00 GMT' }))).toBeUndefined()
    })
})
