import { Component, inject, signal } from '@angular/core'
import { FormControl, ReactiveFormsModule, Validators } from '@angular/forms'
import { Router, RouterLink } from '@angular/router'
import { firstValueFrom } from 'rxjs'
import { BackLinkComponent } from '../../../components/ui/back-link/back-link.component'
import { ButtonComponent } from '../../../components/ui/button/button.component'
import { DataService } from '../../../core/services/data.service'
import { plainNameValidator } from '../../../core/utils/plainName'
import { trimmed } from '../../../core/utils/trimmed'

@Component({
    imports: [ReactiveFormsModule, BackLinkComponent, ButtonComponent, RouterLink],
    templateUrl: 'group-create.component.html',
})
export class GroupCreateComponent {
    private readonly router = inject(Router)
    private readonly dataService = inject(DataService)

    // --------------------------------------------------------------------------
    //        DATA for this component
    // --------------------------------------------------------------------------
    public groupNameForm = new FormControl(
        '',
        [Validators.required, Validators.minLength(2), Validators.maxLength(40), plainNameValidator].map(trimmed),
    )
    public readonly isLoading = signal(false)
    public readonly createError = signal<string | null>(null)
    public readonly currentUser$ = this.dataService.currentUser

    get groupName() {
        return this.groupNameForm
    }

    get groupNameClass() {
        if (!this.groupNameForm.dirty && !this.groupNameForm.touched) return ''
        return this.groupNameForm.valid ? 'border-bv-success' : 'border-bv-danger'
    }

    get disableCreateButton() {
        if (!this.groupNameForm.value || !this.currentUser$()) {
            return true
        }
        return this.isLoading() || this.groupNameForm.invalid
    }

    public onSubmit(event: SubmitEvent): void {
        event.preventDefault()
        void this.onCreateGroup()
    }

    async onCreateGroup() {
        this.groupNameForm.markAsTouched()
        if (!this.groupNameForm.value || this.groupNameForm.invalid || this.isLoading()) return
        this.isLoading.set(true)
        this.createError.set(null)

        try {
            const createdGroup = await firstValueFrom(this.dataService.createGroup(this.groupNameForm.value.trim()))
            this.groupNameForm.reset()
            // Inviting people is the next step, so start there.
            await this.router.navigate(['/groups', createdGroup.groupId, 'edit'])
        } catch {
            this.createError.set(
                $localize`:Error when a group could not be created:We could not create the group. Check your connection and try again; your group name is still here.`,
            )
        } finally {
            this.isLoading.set(false)
        }
    }
}
