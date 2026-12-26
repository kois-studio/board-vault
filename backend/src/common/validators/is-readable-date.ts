import { isISO8601, registerDecorator, type ValidationOptions } from 'class-validator'

import { parseStoredDate } from '../utils/stored-date.js'

/**
 * An ISO 8601 date the API can also read back. ISO 8601 has forms JavaScript can't parse, such as
 * the week `2027-W05` or the compact `20270105`; stored, they would make their row unreadable.
 */
export function IsReadableDate(validationOptions?: ValidationOptions): PropertyDecorator {
    return (target, propertyName) => {
        registerDecorator({
            name: 'isReadableDate',
            target: target.constructor,
            propertyName: String(propertyName),
            options: { message: '$property must be a date such as 2027-01-31 or 2027-01-31T19:30:00.000Z', ...validationOptions },
            validator: { validate: (value: unknown) => isISO8601(value) && !Number.isNaN(parseStoredDate(value as string)) },
        })
    }
}
