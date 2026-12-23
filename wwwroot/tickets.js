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

// Each logical page occupies one reel unit. Keep a fractional page offset
// independent of the reading bookmark and of the current CSS pixel size.
function browsingGauge(gauge, reel, count, signal) {
    const channel = gauge.querySelector('.gauge-channel')
    const options = {signal}
    const last = count - 1
    let position = 0, extent = 0, bounds, pointer, grab = 0
    gauge.setAttribute('aria-valuemax', count)
    gauge.setAttribute('aria-disabled', !last)
    if (!last) gauge.tabIndex = -1

    function paint(value) {
        position = Math.max(0, Math.min(last, value))
        const ratio = last ? position / last : 0
        gauge.style.setProperty('--travel', ratio * bounds.width + 'px')
        gauge.setAttribute('aria-valuenow', Math.round(position) + 1)
    }
    function seek(value) {
        paint(value)
        reel.scrollLeft = last ? extent * position / last : 0
    }
    function resize() {
        const rect = channel.getBoundingClientRect()
        if (bounds && (bounds.width !== rect.width || bounds.left !== rect.left)) release()
        bounds = rect
        extent = Math.max(0, reel.scrollWidth - reel.clientWidth)
        seek(position)
    }
    function open({first, last:end}) {
        // A final pair signals completion even with two tickets highlighted.
        position = end === last ? last : (first + end) / 2
        resize()
    }
    function scroll() {
        // Native scroll events only paint. Never feed them back into the reel.
        if (!last || !extent || pointer !== undefined) return
        // Resizing can clamp scrollLeft before ResizeObserver runs.
        if (extent !== reel.scrollWidth - reel.clientWidth) return
        if (Math.abs(reel.scrollLeft - position * extent / last) > .51)
            paint(reel.scrollLeft * last / extent)
    }
    function release() {
        if (pointer !== undefined && gauge.hasPointerCapture(pointer))
            gauge.releasePointerCapture(pointer)
        pointer = undefined
    }
    function scrub(e) {
        if (pointer !== undefined && e.pointerId === pointer && bounds.width)
            seek((e.clientX - bounds.left - grab) * last / bounds.width)
    }
    gauge.addEventListener('pointerdown', e => {
        if (!last || !e.isPrimary || e.button !== 0) return
        e.preventDefault()
        gauge.focus({preventScroll:true})
        pointer = e.pointerId
        gauge.setPointerCapture(pointer)
        const offset = e.clientX - bounds.left - position / last * bounds.width
        const grip = gauge.querySelector('.gauge-thumb').offsetWidth / 2
        grab = Math.abs(offset) <= grip ? offset : 0
        scrub(e)
    }, options)
    gauge.addEventListener('pointermove', scrub, options)
    for (const type of ['pointerup','pointercancel','lostpointercapture']) {
        gauge.addEventListener(type, e => {
            if (pointer === e.pointerId) release()
        }, options)
    }
    gauge.addEventListener('keydown', e => {
        const page = Math.round(position)
        const target = {Home:0, End:last, ArrowLeft:page-1, ArrowDown:page-1,
            ArrowRight:page+1, ArrowUp:page+1, PageUp:page+10, PageDown:page-10}[e.key]
        if (!Number.isFinite(target)) return
        e.preventDefault()
        seek(target)
    }, options)
    signal.addEventListener('abort', release, {once:true})
    return {open, resize, scroll, seek, release}
}

function ticketNavigator(dialog, pages, sources, kind, current, navigate, signal) {
    const reel = dialog.querySelector('.ticket-reel')
    const options = {signal}
    const gauge = browsingGauge(dialog.querySelector('.brass-gauge'), reel, pages.length, signal)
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
    function sync() {
        if (!visible() || !current()) return
        for (const source of new Set(pages.slice(current().first, current().last+1).map(p => p.source)))
            populate(source)
        for (const button of reel.querySelectorAll('button')) mark(button)
        schedule()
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
        gauge.open(current())
        sync()
        slide(false)
    }
    function stopWork() {
        gauge.release()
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
    dialog.addEventListener('click', e => {
        if (e.target === dialog && e.clientY < dialog.getBoundingClientRect().top) dismiss()
    }, options)

    let drag, suppress, lastScroll = -Infinity
    reel.addEventListener('scroll', () => {
        if (!visible()) return
        gauge.scroll()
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
        gauge.seek(focusPage)
        schedule()
    }, options)

    const resize = new ResizeObserver(() => {
        if (!visible()) return
        gauge.resize()
        schedule()
    })
    resize.observe(reel)
    resize.observe(dialog)
    signal.addEventListener('abort', () => {
        stopWork()
        animation?.cancel()
        resize.disconnect()
        cache.clear()
        reel.replaceChildren()
    }, {once:true})
    return {open, sync}
}

if (typeof module !== 'undefined') module.exports = {ticketParts, thumbnailCache, browsingGauge}
