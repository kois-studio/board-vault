import { Component, input } from '@angular/core'

/**
 * A group's recent game nights while they load (#260): the History cards of the group page (`app-history-entry`,
 * #390) in their size: the calendar tile, the title and date, who came, and the games with who played them. It holds
 * the most the page shows, three nights and the link to all of them (#394).
 */
@Component({
    selector: 'app-skeleton-recent-sessions',
    host: {
        class: 'block',
        '[class.motion-safe:animate-pulse]': '!nested()',
        'aria-hidden': 'true',
        'data-testid': 'recent-sessions-skeleton',
    },
    template: `
        <ul class="space-y-4">
            @for (card of cards; track card) {
                <li class="@container rounded-lg border border-bv-border bg-bv-surface p-4 shadow-sm sm:p-5">
                    <div class="flex gap-4">
                        <div class="h-14 w-14 shrink-0 self-start rounded-lg bg-bv-surface-2"></div>
                        <div class="min-w-0 flex-1">
                            <div class="flex items-start justify-between gap-3">
                                <div class="min-w-0 flex-1">
                                    <div class="flex h-6 items-center"><div class="h-4 w-40 max-w-full rounded bg-bv-border"></div></div>
                                    <div class="flex h-5 items-center"><div class="h-3 w-28 max-w-full rounded bg-bv-border"></div></div>
                                </div>
                                <div class="flex h-5 items-center"><div class="h-3 w-10 rounded bg-bv-border"></div></div>
                            </div>
                            <div class="mt-3 flex items-center gap-3">
                                <div class="flex shrink-0 -space-x-2">
                                    @for (face of faces; track face) {
                                        <div class="h-7 w-7 rounded-full bg-bv-surface-2 ring-2 ring-bv-surface"></div>
                                    }
                                </div>
                                <div class="h-3 w-32 max-w-full rounded bg-bv-border"></div>
                            </div>
                            <div class="mt-4 grid grid-cols-1 gap-2 @md:grid-cols-2">
                                @for (game of games; track game) {
                                    <div class="flex min-w-0 items-center gap-3 rounded-lg bg-bv-surface-2 p-2">
                                        <div class="h-12 w-12 shrink-0 rounded bg-bv-border"></div>
                                        <div class="min-w-0 flex-1">
                                            <div class="flex h-5 items-center"><div class="h-3.5 w-2/3 rounded bg-bv-border"></div></div>
                                            <div class="mt-1 h-7 w-12 rounded-full bg-bv-border"></div>
                                        </div>
                                    </div>
                                }
                            </div>
                        </div>
                    </div>
                </li>
            }
        </ul>
        <div class="mt-5 flex h-5 items-center"><div class="h-3.5 w-44 max-w-full rounded bg-bv-border"></div></div>
    `,
})
export class SkeletonRecentSessionsComponent {
    /** Inside another skeleton, which pulses for both. */
    readonly nested = input(false)
    protected readonly cards = [1, 2, 3]
    protected readonly faces = [1, 2, 3]
    protected readonly games = [1, 2]
}
