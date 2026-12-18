function createStationClock(svg, total) {
    const motion = matchMedia('(prefers-reduced-motion: reduce)')
    let actual = 0, displayed = 0, interval = 0, velocity = 0
    let lastUpdate = performance.now(), lastFrame = 0, frame = 0

    function paint(value) {
        displayed = value
        svg.style.setProperty('--progress', value)
    }

    function tick(now) {
        frame = 0
        if (!svg.isConnected) return
        // Don't replay an entire blocked read as one large jump.
        const elapsed = Math.min(actual === 1 ? Infinity : 40, Math.max(0, now - lastFrame))
        lastFrame = Math.max(lastFrame, now)
        paint(motion.matches ? actual : Math.min(actual, displayed + velocity * elapsed))
        if (displayed < actual) frame = requestAnimationFrame(tick)
    }

    return processed => {
        const next = Math.min(processed / total, 1)
        if (next <= actual) return
        const now = performance.now()
        const sample = (now - lastUpdate) / ((next - actual) * total)
        lastUpdate = now
        actual = next
        const finishedBeforeReveal = actual === 1 && !Number(getComputedStyle(svg.closest('.station')).opacity)
        if (motion.matches || finishedBeforeReveal) {
            cancelAnimationFrame(frame)
            frame = 0
            paint(actual)
            return
        }

        // Smooth the download cadence. Keep a small buffer so early arrivals and
        // late frames don't restart the hand at each network chunk.
        interval = interval ? .8 * interval + .2 * sample : sample
        const remaining = actual - displayed
        const rate = 1 / (total * Math.max(1, interval))
        velocity = Math.max(remaining / 180, rate * Math.min(1.15, .65 + .2 * remaining * total))
        // Finish within the clock fade, without delaying it.
        if (actual === 1) velocity = Math.max(velocity, remaining / 140)
        if (!frame) {
            lastFrame = now
            frame = requestAnimationFrame(tick)
        }
    }
}

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)')

window.rack = {
    // Keep opaque depths in browser history, never filenames or download URLs.
    driveStart(component) {
        this.driveStop()
        this.driveSession = crypto.randomUUID()
        this.onDrivePop = e => component.invokeMethodAsync("NavigateBack",
            e.state?.driveSession === this.driveSession ? e.state.depth : 0)
        window.addEventListener("popstate", this.onDrivePop)
        this.drivePush(1)
    },
    drivePush(depth) {
        history.pushState({ ...history.state, driveSession: this.driveSession, depth }, "")
    },
    driveStop() {
        window.removeEventListener("popstate", this.onDrivePop)
        this.onDrivePop = null
    },
    driveScroll: list => list.scrollTop,
    driveRestore(list, crumbs, top) {
        list.scrollTop = top
        crumbs.scrollLeft = crumbs.scrollWidth
    },
    // Boosted scheduler.yield continuations can starve painting between reads.
    yield: () => window.scheduler?.postTask?.(() => {}, {priority:'background'})
        ?? new Promise(resolve => setTimeout(resolve, 0)),
    clockProgress(svg, processed, total) {
        svg.updateClock ??= createStationClock(svg, total)
        svg.updateClock(processed)
    },
    async revealReader() {
        const welcome = document.querySelector(".welcome")
        const cover = welcome?.querySelector(".cover-reveal")
        const image = document.querySelector("#viewport img")
        if (!cover || !image || reducedMotion.matches) return
        await image.decode().catch(() => {})
        if (!image.naturalWidth || !Number(getComputedStyle(cover.closest(".station")).opacity)) return

        const start = cover.getBoundingClientRect()
        const target = image.getBoundingClientRect()
        if (start.height) {
            const scale = Math.min(target.width / image.naturalWidth, target.height / image.naturalHeight)
            const zoom = scale * image.naturalHeight / start.height
            const dy = target.top + target.height / 2 - start.top - start.height / 2
            cover.animate([{ transform: 'translateY(calc(-50% + ' + dy + 'px)) scale(' + zoom + ')' }],
                { duration: 360, easing: 'ease-in-out', fill: 'forwards' })
        }
        await welcome.animate([{ opacity: 1, offset: .55 }, { opacity: 0 }],
            { duration: 360, fill: 'forwards' }).finished.catch(() => {})
    },
    image(bytes, isCover) {
        const url = URL.createObjectURL(new Blob([bytes], {type: 'image/jpeg'}))
        if (isCover) {
            for (const img of document.querySelectorAll('.cover-reveal img')) img.src = url
        }
        return url
    },
    release: urls => urls.forEach(url => URL.revokeObjectURL(url)),
    get(key) {
        try { return localStorage.getItem(key) } catch { return null }
    },
    set(key, value) {
        document.querySelector('#viewport').scrollTop = 0
        document.activeElement?.blur()
        try { localStorage.setItem(key, value) } catch {}
    },
    full() {
        const root = document.querySelector('#reader')
        if (document.fullscreenElement) document.exitFullscreen()
        else root.requestFullscreen?.().catch(() => {})
    },
    // Blazor caches JS function references. Keep the method stable across books.
    stop() {
        this.readerController?.abort()
        this.readerController = null
    },
    start(reader) {
        this.stop()
        const dialog = document.querySelector('#reader dialog')
        const view = document.querySelector('#viewport')
        this.readerController = new AbortController()
        const options = {signal: this.readerController.signal}
        const send = key => reader.invokeMethodAsync('Key', key)
        document.addEventListener('keydown', e => {
            if (document.querySelector(".opening") || dialog.open || e.ctrlKey || e.metaKey || e.altKey || e.target.matches('input')) return
            if (e.key === 'Tab') {
                e.preventDefault()
                dialog.showModal()
            }
            if (e.key === 'f') rack.full()
            if (['ArrowLeft','ArrowRight','Home','End','p','w'].includes(e.key)) {
                if (e.cancelable) e.preventDefault()
                send(e.key)
            }
        }, options)
        // Use the entire viewport, including the margins around the artwork.
        const activate = (x, y) => {
            if (dialog.open) return
            const bounds = view.getBoundingClientRect()
            const column = Math.floor(3 * (x - bounds.left) / bounds.width)
            const row = Math.floor(3 * (y - bounds.top) / bounds.height)
            if (column === 0) send('ArrowLeft')
            else if (column === 2) send('ArrowRight')
            else if (column === 1 && row === 1) dialog.showModal()
        }
        view.addEventListener('click', e => {
            if (e.button === 0) activate(e.clientX, e.clientY)
        }, options)

        let touch
        view.addEventListener('touchstart', e => {
            touch = e.touches.length === 1 ? e.touches[0] : null
        }, options)
        view.addEventListener('touchcancel', () => { touch = null }, options)
        view.addEventListener('touchend', e => {
            const start = touch
            touch = null
            if (dialog.open || !start || e.touches.length || window.visualViewport?.scale > 1) return
            const end = e.changedTouches[0]
            const dx = end.clientX - start.clientX
            const dy = end.clientY - start.clientY
            if (Math.abs(dx) > Math.max(55, Math.abs(dy) * 1.6)) {
                // Scrolling gestures are already non-cancelable and produce no click.
                if (e.cancelable) e.preventDefault()
                send(dx < 0 ? 'ArrowRight' : 'ArrowLeft')
            } else if (e.cancelable && Math.hypot(dx, dy) < 10) {
                // Handle the tap immediately and suppress the compatibility click.
                e.preventDefault()
                activate(end.clientX, end.clientY)
            }
        }, {...options, passive: false})
    }
}
