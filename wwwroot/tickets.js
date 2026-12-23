// One unit per logical page, even before the source has been classified.
// A two-unit slot can resolve to two tickets or one spread without moving neighbors.
function ticketParts(pages, source) {
    const first = source.first
    if (source.kind === 'DoublePageSpread')
        return [{first, last:first+1, source, left:0, width:source.width}]
    return (source.kind === 'TwoPages' ? [first, first+1] : [first])
        .map(i => ({first:i, last:i, ...pages[i]}))
}

function thumbnailCache(limit) {
    const entries = new Map()
    function remove(key) {
        const canvas = entries.get(key)
        canvas.remove()
        canvas.width = canvas.height = 0
        entries.delete(key)
    }
    return {
        get(key) {
            const item = entries.get(key)
            if (item) {
                entries.delete(key)
                entries.set(key, item)
            }
            return item
        },
        add(key, canvas) {
            entries.set(key, canvas)
            if (entries.size > limit) remove(entries.keys().next().value)
        },
        clear() { for (const key of entries.keys()) remove(key) }
    }
}

function ticketNavigator(dialog, pages, sources, kind, current, navigate, signal) {
    const reel = dialog.querySelector('.ticket-reel')
    const options = {signal}
    const cache = thumbnailCache(64)
    const slots = []
    let frame, busy, closing, animation, decoding, focusPage
    const visible = () => dialog.open && !closing && !signal.aborted
    const unit = () => slots[0].getBoundingClientRect().width
    const selected = part => part.first <= current().last && part.last >= current().first

    function mark(button) {
        if (selected(button.partInfo)) button.setAttribute('aria-current', 'page')
        else button.removeAttribute('aria-current')
    }

    function populate(source) {
        const slot = slots[source.index]
        if (slot.childElementCount) return
        for (const part of ticketParts(pages, source)) {
            const button = document.createElement('button')
            button.partInfo = part
            button.tabIndex = -1
            button.setAttribute('aria-label', pageLabel(part, pages.length))
            const stub = document.createElement('span')
            stub.textContent = part.first === part.last ? part.first+1 : (part.first+1) + '–' + (part.last+1)
            button.append(stub)
            slot.append(button)
            mark(button)
        }
    }

    async function thumbnail(button) {
        const part = button.partInfo
        const image = decoding = new Image()
        try {
            image.src = part.source.url
            await image.decode()
            if (!visible() || decoding !== image) return
            const canvas = document.createElement('canvas')
            const scale = Math.min(1, 288 / part.source.height, 216 * (part.last-part.first+1) / part.width)
            canvas.width = Math.max(1, Math.round(part.width * scale))
            canvas.height = Math.max(1, Math.round(part.source.height * scale))
            canvas.getContext('2d').drawImage(image, part.left, 0, part.width, part.source.height,
                0, 0, canvas.width, canvas.height)
            cache.add(part.first, canvas)
            button.prepend(canvas)
        } catch {
            if (decoding === image) button.failed = true
        } finally {
            image.removeAttribute('src')
            if (decoding === image) decoding = null
        }
    }

    // Recompute priorities after every decode. Never queue a book's worth of work.
    async function pump() {
        frame = 0
        if (!visible() || busy) return
        const width = unit()
        if (!width) return
        const middle = reel.scrollLeft / width + .5
        const radius = reel.clientWidth / (2 * width)
        const start = Math.max(0, Math.floor(middle - radius) - 2)
        const end = Math.min(pages.length, Math.ceil(middle + radius) + 2)
        const nearby = pages.slice(start, end).map((p,i) => start+i)
        const priority = i => (selected({first:i,last:i}) ? -100 : 0) + Math.abs(i+.5-middle)
        nearby.sort((a,b) => priority(a)-priority(b))
        for (const i of nearby.slice(0,64)) {
            const source = pages[i].source
            const slot = slots[source.index]
            busy = true
            try {
                if (!source.kind) {
                    await kind(source)
                    if (!visible()) return
                }
                populate(source)
                const button = slot.children[source.kind === 'TwoPages' ? i-source.first : 0]
                if (focusPage === i) {
                    button.focus({preventScroll:true})
                    focusPage = undefined
                }
                if (button.failed || cache.get(button.partInfo.first)) continue
                await thumbnail(button)
                schedule()
                return
            } catch (error) {
                if (!signal.aborted) throw error
            } finally { busy = false }
        }
    }

    function schedule() {
        if (!frame && visible()) frame = requestAnimationFrame(pump)
    }
    function center(first, last) {
        reel.scrollLeft = (first + last) / 2 * unit()
        schedule()
    }
    function sync() {
        if (!visible() || !current()) return
        for (const source of new Set(pages.slice(current().first, current().last+1).map(p => p.source)))
            populate(source)
        for (const button of reel.querySelectorAll('button')) mark(button)
        center(current().first, current().last)
    }
    function slide(out) {
        animation?.cancel()
        if (reducedMotion.matches) return
        animation = dialog.animate([{transform:'translateY(100%)'}, {transform:'translateY(0)'}],
            {duration:220, easing:'ease-in-out', direction:out ? 'reverse' : 'normal'})
        return animation
    }
    function open() {
        if (dialog.open || !current()) return
        if (!slots.length) {
            for (const source of sources) {
                const slot = document.createElement('div')
                if (source.kind !== 'SinglePage') slot.className = 'double'
                slots.push(slot)
                reel.append(slot)
            }
        }
        suppress = false
        drag = null
        dialog.showModal()
        sync()
        slide(false)
    }
    function stopWork() {
        cancelAnimationFrame(frame)
        frame = 0
        focusPage = undefined
        const image = decoding
        decoding = null
        image?.removeAttribute('src')
    }
    function dismiss() {
        if (!visible()) return
        closing = true
        stopWork()
        function finish() {
            dialog.close()
            closing = false
        }
        const exit = slide(true)
        if (exit) exit.onfinish = finish
        else finish()
    }

    dialog.addEventListener('cancel', e => { e.preventDefault(); dismiss() }, options)
    dialog.querySelector('.dismiss').addEventListener('click', dismiss, options)
    dialog.addEventListener('click', e => {
        if (e.target === dialog && e.clientY < dialog.getBoundingClientRect().top) dismiss()
    }, options)

    let drag, suppress, lastScroll = -Infinity
    reel.addEventListener('scroll', () => {
        lastScroll = performance.now()
        schedule()
    }, options)
    reel.addEventListener('pointerdown', e => {
        if (e.button !== 0) return
        suppress = !e.isPrimary || (e.pointerType === 'touch' && performance.now()-lastScroll < 90)
        drag = {x:e.clientX, y:e.clientY, left:reel.scrollLeft, id:e.pointerId}
    }, options)
    reel.addEventListener('pointermove', e => {
        if (drag?.id !== e.pointerId) return
        const dx = e.clientX - drag.x
        if (Math.hypot(dx, e.clientY-drag.y) > 6) suppress = true
        if (suppress && e.pointerType === 'mouse') {
            reel.setPointerCapture(e.pointerId)
            reel.scrollLeft = drag.left - dx
        }
    }, options)
    reel.addEventListener('pointercancel', () => { suppress = true; drag = null }, options)
    reel.addEventListener('pointerup', () => { drag = null }, options)
    reel.addEventListener('click', e => {
        const button = e.target.closest('button')
        if (!button || !visible() || (e.detail && suppress)) return
        navigate(button.partInfo.first)
        dismiss()
    }, options)
    reel.addEventListener('wheel', e => {
        if (e.ctrlKey || Math.abs(e.deltaX) >= Math.abs(e.deltaY)) return
        e.preventDefault()
        reel.scrollLeft += e.deltaY * (e.deltaMode ? 32 : 1)
    }, {...options, passive:false})
    reel.addEventListener('keydown', e => {
        const from = e.target.partInfo ?? current()
        if (e.target === reel && (e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault()
            dismiss()
            return
        }
        const next = {ArrowRight:from.last+1, ArrowLeft:from.first-1, Home:0, End:pages.length-1}[e.key]
        if (next === undefined) return
        e.preventDefault()
        focusPage = Math.max(0, Math.min(next, pages.length-1))
        center(focusPage, focusPage)
    }, options)

    const resize = new ResizeObserver(sync)
    resize.observe(reel)
    signal.addEventListener('abort', () => {
        stopWork()
        animation?.cancel()
        resize.disconnect()
        cache.clear()
        reel.replaceChildren()
    }, {once:true})
    return {open, sync}
}

if (typeof module !== 'undefined') module.exports = {ticketParts, thumbnailCache}
