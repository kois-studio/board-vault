/**
 * The browser as a family, its major version and the system, "Chrome 131 · Android", never the whole user agent: what
 * a problem report written from the Help page says (#377). The same reading as the API's `browserFamily` for the
 * automatic problem reports (ADR-0028): keep the two in step.
 */
export function browserFamily(userAgent: string | undefined): string | null {
    if (!userAgent) return null
    const version = (pattern: RegExp) => userAgent.match(pattern)?.[1]
    const browser =
        (version(/Edg(?:e|A|iOS)?\/(\d+)/) && `Edge ${version(/Edg(?:e|A|iOS)?\/(\d+)/)}`) ||
        (version(/(?:OPR|Opera)\/(\d+)/) && `Opera ${version(/(?:OPR|Opera)\/(\d+)/)}`) ||
        (version(/SamsungBrowser\/(\d+)/) && `Samsung Internet ${version(/SamsungBrowser\/(\d+)/)}`) ||
        (version(/(?:Firefox|FxiOS)\/(\d+)/) && `Firefox ${version(/(?:Firefox|FxiOS)\/(\d+)/)}`) ||
        (version(/(?:Chrome|CriOS)\/(\d+)/) && `Chrome ${version(/(?:Chrome|CriOS)\/(\d+)/)}`) ||
        (/Safari\//.test(userAgent) && version(/Version\/(\d+)/) && `Safari ${version(/Version\/(\d+)/)}`) ||
        'Other'
    const system = /iPhone|iPad|iPod/.test(userAgent)
        ? 'iOS'
        : /Android/.test(userAgent)
          ? 'Android'
          : /Windows/.test(userAgent)
            ? 'Windows'
            : /Mac OS X|Macintosh/.test(userAgent)
              ? 'macOS'
              : /CrOS/.test(userAgent)
                ? 'ChromeOS'
                : /Linux/.test(userAgent)
                  ? 'Linux'
                  : null

    return system ? `${browser} · ${system}` : browser
}
