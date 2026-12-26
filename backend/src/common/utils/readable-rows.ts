import type { Logger } from '@nestjs/common'
import type { z } from 'zod'

/**
 * ## Readable rows
 * Reads each stored row on its own: one that does not fit its schema is left out and logged, and
 * the rest are returned. Validating the list as a whole would let one row empty it for everybody.
 */
export function readableRows<Schema extends z.ZodType>(
    schema: Schema,
    rows: ReadonlyArray<unknown>,
    logger: Logger,
): Array<z.output<Schema>> {
    const readable = rows.flatMap(row => {
        const result = schema.safeParse(row)

        return result.success ? [result.data] : []
    })

    if (readable.length < rows.length) logger.error('Left out database rows that could not be read; the others are returned')

    return readable
}
