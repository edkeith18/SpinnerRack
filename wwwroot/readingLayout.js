// The source object is shared by both regions. Classification never changes
// their logical numbers or crop coordinates.
function logicalPages(sources) {
    const pages = []
    for (const [index, source] of sources.entries()) {
        const {width, height} = source
        source.index = index
        source.first = pages.length
        if (!index || width <= height) {
            source.kind = 'SinglePage'
            pages.push({source, left:0, width})
        } else {
            const split = Math.floor(width / 2)
            pages.push({source, left:0, width:split}, {source, left:split, width:width-split})
        }
    }
    return pages
}

function isLandscape(width, height) {
    return width > height
}

// Work back to a known boundary when jumping or rotating mid-book.
// A spread always starts a fresh pair. Ordinary pages pair by parity
// from the preceding boundary, regardless of navigation direction.
function pagination(pages, classify) {
    const landscape = [{first:0, last:0}]
    async function spread(index) {
        const source = pages[index].source
        if (!source.kind) source.kind = await classify(source)
        return source.kind === 'DoublePageSpread'
    }
    function remember(first, last) {
        const group = {first, last}
        landscape[first] = landscape[last] = group
        return group
    }
    return async (anchor, horizontal, obsolete = () => false) => {
        if (horizontal && landscape[anchor]) return landscape[anchor]
        if (await spread(anchor)) {
            const first = pages[anchor].source.first
            return remember(first, first + 1)
        }

        // Only ordinary pages change grouping with orientation.
        if (!horizontal) return {first:anchor, last:anchor}

        let start = anchor
        while (!landscape[start - 1] && !await spread(start - 1)) {
            if (obsolete()) return
            start--
        }
        // No spreads between start and anchor. Only the final partner
        // might start a new spread and leave the anchor on its own.
        while (start < anchor) {
            remember(start, start + 1)
            start += 2
        }
        if (start === anchor) {
            const pair = start + 1 < pages.length && !await spread(start + 1)
            remember(start, pair ? start + 1 : start)
        }
        return landscape[anchor]
    }
}

// Resizing never changes the bookmark. Only an explicit turn to a new
// group chooses its first page, even when moving backwards or using End.
function navigationTarget(key, current, anchor, count) {
    if (Number.isInteger(key) && key >= 0 && key < count) return key
    if (key === 'ArrowRight' && current.last + 1 < count) return current.last + 1
    if (key === 'ArrowLeft' && current.first > 0) return current.first - 1
    if (key === 'Home') return 0
    if (key === 'End') return count - 1
    return anchor
}

// A direct ticket selection remembers the exact page within a landscape pair.
function readingAnchor(key, target, group) {
    return Number.isInteger(key) ? target : group.first
}

function regions(pages, {first, last}) {
    const a = pages[first], b = pages[last]
    if (first === last) return [a]
    // Also avoid a hairline between ordinary halves when paired together.
    if (a.source === b.source) return [{source:a.source, left:0, width:a.source.width}]
    return [a, b]
}

function pageLabel({first, last}, count) {
    return (first === last ? 'Page ' + (first + 1) :
        'Pages ' + (first + 1) + '–' + (last + 1)) + ' of ' + count
}

function readingPosition(saved, sources, count) {
    // Legacy bookmarks counted archive entries. Keep the original key intact.
    const logical = Number(saved.logical)
    if (Number.isInteger(logical) && logical >= 1 && logical <= count) return logical - 1
    return sources[Number(saved.legacy) - 1]?.first ?? 0
}

if (typeof module !== 'undefined')
    module.exports = {logicalPages, isLandscape, pagination, navigationTarget, readingAnchor, regions, pageLabel, readingPosition}
