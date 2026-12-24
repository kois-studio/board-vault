import { Transform } from 'class-transformer'

/**
 * Takes the spaces around a text off before it is validated and stored, so `@IsNotEmpty()` also refuses one of only
 * spaces. Anything but a string is left to `@IsString()`.
 */
export function Trim(): PropertyDecorator {
    return Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
}
