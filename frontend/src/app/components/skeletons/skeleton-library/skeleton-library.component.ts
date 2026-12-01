import { Component, input } from '@angular/core'

/**
 * A group's library while the group loads (#260): the compact game cards of the group page (#392) in their grid and
 * size, a cover, the title and rating, length and players, the counts and the owners' faces (#394).
 */
@Component({
    selector: 'app-skeleton-library',
    host: { class: 'block', '[class.motion-safe:animate-pulse]': '!nested()', 'aria-hidden': 'true', 'data-testid': 'library-skeleton' },
    template: `
        <div class="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            @for (card of cards; track card) {
                <div class="flex min-w-0 gap-3 rounded-2xl border border-bv-border bg-bv-surface p-2.5">
                    <div class="h-20 w-20 shrink-0 rounded-xl bg-bv-surface-2"></div>
                    <div class="flex min-w-0 flex-1 flex-col">
                        <div class="flex h-6 items-center justify-between gap-3">
                            <div class="h-4 w-2/3 rounded bg-bv-border"></div>
                            <div class="h-3.5 w-9 shrink-0 rounded bg-bv-border"></div>
                        </div>
                        <div class="mt-1 flex h-5 items-center"><div class="h-3 w-1/3 rounded bg-bv-border"></div></div>
                        <div class="mt-auto flex items-end justify-between gap-2 pt-2">
                            <div class="flex gap-1.5">
                                <div class="h-6 w-16 rounded-full bg-bv-surface-2"></div>
                                <div class="h-6 w-16 rounded-full bg-bv-surface-2"></div>
                            </div>
                            <div class="flex shrink-0 -space-x-2">
                                <div class="h-7 w-7 rounded-full bg-bv-surface-2 ring-2 ring-bv-surface"></div>
                                <div class="h-7 w-7 rounded-full bg-bv-surface-2 ring-2 ring-bv-surface"></div>
                            </div>
                        </div>
                    </div>
                </div>
            }
        </div>
    `,
})
export class SkeletonLibraryComponent {
    /** Inside another skeleton, which pulses for both. */
    readonly nested = input(false)
    /** Two rows of the widest grid. */
    protected readonly cards = [1, 2, 3, 4, 5, 6]
}
