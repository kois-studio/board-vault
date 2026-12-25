import { FormControl, Validators } from '@angular/forms'
import { trimmed } from './trimmed'

describe('trimmed', () => {
    const errorsOf = (value: string | null) =>
        Object.keys(
            new FormControl(value, [Validators.required, Validators.minLength(2), Validators.maxLength(4)].map(trimmed)).errors ?? {},
        )

    it('reads a name of only spaces as empty', () => {
        expect(errorsOf('   ')).toEqual(['required'])
        expect(errorsOf('')).toEqual(['required'])
        expect(errorsOf(null)).toEqual(['required'])
    })

    it('does not count the spaces around a name', () => {
        expect(errorsOf(' a ')).toEqual(['minlength'])
        expect(errorsOf('  Anna  ')).toEqual([])
        expect(errorsOf('A na B')).toEqual(['maxlength'])
    })
})
