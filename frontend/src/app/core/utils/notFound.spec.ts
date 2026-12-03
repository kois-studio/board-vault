import { HttpErrorResponse } from '@angular/common/http'
import { ApiUnavailableError } from './apiUnavailable'
import { isNotFound } from './notFound'

describe('isNotFound', () => {
    it('is a 404 from Board Vault', () => {
        expect(isNotFound(new HttpErrorResponse({ status: 404, url: '/sessions/999' }))).toBe(true)
    })

    it('is not any other answer, nor no answer at all', () => {
        for (const status of [0, 400, 401, 403, 500, 503]) expect(isNotFound(new HttpErrorResponse({ status }))).toBe(false)
        expect(isNotFound(new ApiUnavailableError({ kind: 'network', outcomeUnknown: false, url: '/sessions/999' }))).toBe(false)
        expect(isNotFound(new Error('No session'))).toBe(false)
        expect(isNotFound(undefined)).toBe(false)
    })
})
