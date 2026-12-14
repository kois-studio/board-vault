import { Component, input, signal } from '@angular/core'
import { ButtonComponent } from '../button/button.component'

@Component({
    selector: 'app-copy-text',
    imports: [ButtonComponent],
    template: `
        <button appButton variant="secondary" size="small" type="button" (click)="copy()"><ng-content /></button>
        <span role="status" class="text-sm text-bv-text-muted">
            @if (copied() === text()) {
                <ng-container i18n="After copying text to the clipboard">Copied</ng-container>
            } @else if (failed()) {
                <span class="block select-text wrap-anywhere">{{ text() }}</span>
            }
        </span>
    `,
})
export class CopyTextComponent {
    readonly text = input.required<string>()
    protected readonly copied = signal<string | null>(null)
    protected readonly failed = signal(false)

    protected async copy(): Promise<void> {
        const value = this.text()
        this.copied.set(null)
        this.failed.set(false)
        try {
            await navigator.clipboard.writeText(value)
            this.copied.set(value)
        } catch {
            this.failed.set(true)
        }
    }
}
