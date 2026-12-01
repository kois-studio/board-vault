import { Injectable, signal } from '@angular/core'

/** A button inside a toast, such as "Undo". Clicking it also closes the toast. */
export interface ToastAction {
    label: string
    run: () => void
}

interface Toast {
    id: string
    message: string
    type: 'success' | 'error' | 'info' | 'warning' | 'generic'
    action?: ToastAction
}

/** How long a toast stays. */
export const TOAST_LIFETIME_MS = 5000

/**
 * After Board Vault asks to slow down (a 429), the error toasts of the refused requests stay quiet this long: the
 * `slowDown` toast already says what happened, and a generic "could not save" beside it would only alarm (#384).
 */
export const SLOW_DOWN_QUIET_MS = 2000

/** A wait longer than this (from `Retry-After`) means a daily budget or a ceiling: "try again later", not "wait a little". */
export const LONG_WAIT_SECONDS = 10 * 60

@Injectable({
    providedIn: 'root',
})
export class ToastService {
    readonly toasts = signal<Toast[]>([])
    private quietErrorsUntil = 0
    private slowDownShownUntil = 0

    private _addToast(message: string, type: Toast['type'], action?: ToastAction): void {
        const id = crypto.randomUUID()
        this.toasts.update((toasts) => [...toasts, { id, message, type, action }])

        setTimeout(() => {
            this.removeToast(id)
        }, TOAST_LIFETIME_MS)
    }

    success(message: string, action?: ToastAction): void {
        this._addToast(message, 'success', action)
    }

    /** Says nothing for a few seconds after `slowDown`; see `SLOW_DOWN_QUIET_MS`. */
    error(message: string): void {
        if (Date.now() < this.quietErrorsUntil) return
        this._addToast(message, 'error')
    }

    /**
     * Board Vault turned a request away for coming too fast (429): one calm warning, however many requests were
     * refused, and the refused requests' own error toasts stay quiet (#384). `retryAfterSeconds` comes from the
     * response's `Retry-After`; a long wait gets its own words.
     */
    slowDown(retryAfterSeconds?: number): void {
        const now = Date.now()

        this.quietErrorsUntil = now + SLOW_DOWN_QUIET_MS
        if (now < this.slowDownShownUntil) return
        this.slowDownShownUntil = now + TOAST_LIFETIME_MS
        this._addToast(
            retryAfterSeconds !== undefined && retryAfterSeconds > LONG_WAIT_SECONDS
                ? $localize`:Toast when Board Vault turns a request away because a daily or hourly limit is used up (HTTP 429 with a long wait):You've reached the limit for this for now. Try again later.`
                : $localize`:Toast when Board Vault turns requests away for coming too fast (HTTP 429):That's a lot in a short time. Wait a little, then try again.`,
            'warning',
        )
    }

    info(message: string, action?: ToastAction): void {
        this._addToast(message, 'info', action)
    }

    warning(message: string): void {
        this._addToast(message, 'warning')
    }

    generic(message: string): void {
        this._addToast(message, 'generic')
    }

    removeToast(id: string): void {
        this.toasts.update((toasts) => toasts.filter((toast) => toast.id !== id))
    }
}
