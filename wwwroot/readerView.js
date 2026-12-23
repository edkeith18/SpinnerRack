// JS owns only the empty viewport and position label inside the Blazor shell.
function mountReader(view, sources, key, debug, signal, reset) {
    const pages = logicalPages(sources)
    const bookmark = key + ':logical'
    let anchor = readingPosition({logical:rack.get(bookmark), legacy:rack.get(key)}, sources, pages.length)
    const label = document.getElementById('book-position')
    async function classify(source) {
        if (signal.aborted) return
        const result = await detectSource(source, signal)
        if (signal.aborted) return
        if (debug) console.debug('Page detection', {
            source:source.index + 1, width:source.width, height:source.height, ...result
        })
        return result.kind
    }
    // The reel and page turns can request the same classification concurrently.
    function kind(source) {
        if (source.kind) return source.kind
        return source.analysis ??= classify(source).then(result => source.kind = result)
    }
    const groupFor = pagination(pages, kind)
    let current, sheet, aspect, horizontal
    let wide = rack.get('SpinnerRack:width') === 'true'

    function size() {
        if (!sheet) return
        const width = wide ? view.clientWidth : Math.min(view.clientWidth, view.clientHeight * aspect)
        sheet.style.width = width + 'px'
        sheet.style.height = width / aspect + 'px'
    }

    function display(group) {
        reset()
        view.scrollTop = 0
        const parts = regions(pages, group)
        aspect = parts.reduce((sum, p) => sum + p.width / p.source.height, 0)
        sheet = document.createElement('div')
        sheet.className = 'reading-sheet'
        for (const [i, part] of parts.entries()) {
            const frame = document.createElement('div')
            frame.style.width = 100 * part.width / part.source.height / aspect + '%'
            const image = new Image()
            image.alt = 'Page ' + (group.first + i + 1)
            image.draggable = false
            image.style.width = 100 * part.source.width / part.width + '%'
            image.style.marginLeft = -100 * part.left / part.width + '%'
            image.onerror = () => { frame.textContent = 'Unable to display ' + image.alt.toLowerCase() }
            image.src = part.source.url
            frame.append(image)
            sheet.append(frame)
        }
        size()
        view.replaceChildren(sheet)
        current = group
        label.textContent = pageLabel(group, pages.length)
        tickets.sync()
    }

    // Serialize inputs so rapid turns cannot race a pending classification.
    // Recheck orientation after awaiting a group, before touching the DOM.
    async function update(key) {
        if (signal.aborted) return
        if (key === 'w' || key === 'p') {
            view.scrollTop = 0
            wide = key === 'w'
            view.classList.toggle('wide', wide)
            rack.set('SpinnerRack:width', wide)
            size()
            return
        }
        const target = navigationTarget(key, current, anchor, pages.length)
        const moved = target !== anchor
        while (!signal.aborted) {
            const mode = horizontal
            const group = await groupFor(target, mode, () => mode !== horizontal || signal.aborted)
            if (signal.aborted) return
            if (!group || mode !== horizontal) continue
            if (moved) {
                anchor = readingAnchor(key, target, group)
                rack.set(bookmark, anchor + 1)
            }
            if (group.first !== current?.first || group.last !== current?.last) display(group)
            return
        }
    }

    view.classList.toggle('wide', wide)
    horizontal = isLandscape(view.clientWidth, view.clientHeight)
    function handleError(error) {
        if (!signal.aborted) throw error
    }
    const tickets = ticketNavigator(view.parentElement.querySelector('dialog'), pages, sources, kind,
        () => current, navigate, signal)
    let queue = update().catch(handleError)
    function navigate(key) {
        queue = queue.then(() => update(key)).catch(handleError)
    }
    const observer = new ResizeObserver(() => {
        reset()
        size()
        const mode = isLandscape(view.clientWidth, view.clientHeight)
        if (mode !== horizontal) {
            horizontal = mode
            navigate()
        }
    })
    observer.observe(view)
    signal.addEventListener('abort', () => observer.disconnect(), {once:true})
    return {navigate, ready:queue, open:tickets.open}
}
