import { type AbstractControl, FormControl, type ValidatorFn } from '@angular/forms'

/** The validator, reading the text without the spaces around it, as it is saved: only spaces is empty, " a" is one letter. */
export function trimmed(validator: ValidatorFn): ValidatorFn {
    return (control: AbstractControl<string | null>) => validator(new FormControl(control.value?.trim() ?? ''))
}
