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

const pageSizes = new Map()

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
    cancelClockFinish() { this.clockFinish?.cancel() },
    async finishClock() {
        const rotor = document.querySelector('.fetching .turning')
        if (!rotor) return
        const turn = rotor.getAnimations().find(a => a.animationName === 'clock-turn')
        const progress = turn?.effect.getComputedTiming().progress
        rotor.style.animation = 'none'
        if (reducedMotion.matches || !progress || progress >= 1 ||
            !Number(getComputedStyle(rotor.closest('.station')).opacity)) return

        // Matching rotateY functions interpolate the angle directly, even
        // when the shortest path to the front would run backwards.
        const finish = rotor.animate([
            {transform:'rotateY(' + progress + 'turn)'},
            {transform:'rotateY(1turn)'}
        ], {
            duration:1500 * (1 - progress),
            // Initial slope 1/8 preserves the 12-second cruise speed.
            easing:'cubic-bezier(.32,.04,.58,1)'
        })
        const cancel = () => finish.cancel()
        this.clockFinish = finish
        reducedMotion.addEventListener('change', cancel)
        try { await finish.finished }
        catch (error) { if (error.name !== 'AbortError') throw error }
        finally {
            reducedMotion.removeEventListener('change', cancel)
            this.clockFinish = null
        }
    },
    async revealReader() {
        const welcome = document.querySelector(".welcome")
        const cover = welcome?.querySelector(".cover-reveal")
        const image = document.querySelector("#viewport img")
        if (!cover || !image || reducedMotion.matches) return
        await image.decode().catch(() => {})
        if (!image.naturalWidth || !Number(getComputedStyle(cover.closest(".station")).opacity)) return

        const start = cover.getBoundingClientRect()
        const target = image.closest('.reading-sheet')?.getBoundingClientRect()
        if (!target) return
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
    async image(bytes, isCover) {
        const url = URL.createObjectURL(new Blob([bytes], {type: 'image/jpeg'}))
        if (isCover) {
            for (const img of document.querySelectorAll('.cover-reveal img')) img.src = url
        }
        let size = jpegSize(bytes)
        if (!size) {
            const img = new Image()
            img.src = url
            await img.decode().catch(() => {})
            size = {width:img.naturalWidth || 1, height:img.naturalHeight || 1}
            img.removeAttribute('src')
        }
        pageSizes.set(url, size)
        return url
    },
    release(urls) {
        this.stop()
        for (const url of urls) {
            pageSizes.delete(url)
            URL.revokeObjectURL(url)
        }
    },
    get(key) {
        try { return localStorage.getItem(key) } catch { return null }
    },
    set(key, value) {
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
    start(urls, key, debug) {
        this.stop()
        const dialog = document.querySelector('#reader dialog')
        const view = document.querySelector('#viewport')
        this.readerController = new AbortController()
        const options = {signal: this.readerController.signal}
        const sources = urls.map(url => ({url, ...pageSizes.get(url)}))
        const gestures = readerGestures(view, dialog, options, key => book.navigate(key), () => book.open())
        const book = mountReader(view, sources, key, debug, options.signal, gestures.reset)
        document.addEventListener('keydown', e => {
            if (document.querySelector(".opening") || dialog.open || e.ctrlKey || e.metaKey || e.altKey || e.target.matches('input')) return
            if (e.key === 'Tab') {
                e.preventDefault()
                book.open()
            }
            if (e.key === 'f') rack.full()
            if (['ArrowLeft','ArrowRight','Home','End','p','w'].includes(e.key)) {
                if (e.cancelable) e.preventDefault()
                gestures.send(e.key)
            }
        }, options)
        return book.ready
    }
}

function readerGestures(view, dialog, options, navigate, open) {
    let zoom = 1, x = 0, y = 0
    let gesture, pending
    const clamp = (value, low, high) => Math.max(low, Math.min(value, high))
    const point = touch => ({x: touch.clientX, y: touch.clientY})
    const distance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y)
    const midpoint = (a, b) => ({x: (a.x + b.x) / 2, y: (a.y + b.y) / 2})

    function clearTap() {
        clearTimeout(pending?.timer)
        pending = null
    }

    function cancel() {
        clearTap()
        gesture = null
    }

    function reset() {
        cancel()
        zoom = 1
        x = y = 0
        view.classList.remove('zoomed')
        view.firstElementChild?.style.removeProperty('transform')
    }

    function send(key) {
        reset()
        navigate(key)
    }

    dialog.addEventListener('close', cancel, options)
    options.signal.addEventListener('abort', reset, {once:true})
    window.addEventListener('blur', cancel, options)
    view.addEventListener('touchcancel', cancel, options)

    // Cache the untransformed sheet origin once per gesture, including
    // letterboxing and any scroll offset in fit-width mode.
    function measure() {
        const image = view.firstElementChild
        if (!image) return null
        const rect = image.getBoundingClientRect()
        return {image, width:view.clientWidth, height:view.clientHeight,
            artWidth:rect.width / zoom, artHeight:rect.height / zoom,
            originX:rect.left - x, originY:rect.top - y + view.scrollTop}
    }

    function begin(touches) {
        const a = point(touches[0])
        const b = touches.length > 1 ? point(touches[1]) : null
        return {start: b ? midpoint(a, b) : a, span: b ? Math.max(1, distance(a, b)) : 0,
            time: performance.now(), zoom, x, y: y - view.scrollTop, layout: measure()}
    }

    function bound(offset, art, viewport, scale) {
        const remaining = viewport - art * scale
        return remaining >= 0 ? remaining / 2 : clamp(offset, remaining, 0)
    }

    function transform(base, focus, scale) {
        if (!base.layout) return
        const {image, width, height, originX, originY, artWidth, artHeight} = base.layout
        const ratio = scale / base.zoom
        const left = focus.x - (base.start.x - originX - base.x) * ratio
        const top = focus.y - (base.start.y - originY - base.y) * ratio
        if (scale === 1) {
            if (zoom !== 1) {
                view.classList.remove('zoomed')
                image.style.removeProperty('transform')
                view.scrollTop = clamp(-top, 0, Math.max(0, artHeight - height))
            }
            zoom = 1
            x = y = 0
            return
        }
        if (zoom === 1) {
            view.scrollTop = 0
            view.classList.add('zoomed')
        }
        zoom = scale
        x = bound(left, artWidth, width, zoom) - originX
        y = bound(top, artHeight, height, zoom) - originY
        image.style.transform = 'translate(' + x + 'px,' + y + 'px) scale(' + zoom + ')'
    }

    function activate(p) {
        if (dialog.open) return
        const {left, width} = view.getBoundingClientRect()
        const column = Math.floor(3 * (p.x - left) / width)
        if (column === 1) open()
        else if (zoom === 1 && (column === 0 || column === 2))
            send(column === 0 ? 'ArrowLeft' : 'ArrowRight')
    }

    view.addEventListener('click', e => {
        if (e.button === 0 && !e.sourceCapabilities?.firesTouchEvents) activate(point(e))
    }, options)

    const active = {...options, passive:false}
    view.addEventListener('touchstart', e => {
        if (dialog.open) return
        if (e.touches.length > 1 || zoom > 1 || !view.classList.contains('wide')) {
            if (e.cancelable) e.preventDefault()
        }
        if (e.touches.length > 1) clearTap()
        gesture = begin(e.touches)
        if (pending) {
            gesture.second = distance(pending, gesture.start) <= 36
            clearTap()
        }
    }, active)

    view.addEventListener('touchmove', e => {
        const g = gesture
        if (!g || dialog.open) return
        const a = point(e.touches[0])
        if (distance(a, g.start) >= 10) g.drag = true
        if (!g.span && zoom === 1) return
        if (e.cancelable) e.preventDefault()
        if (g.span && e.touches.length >= 2) {
            const b = point(e.touches[1])
            transform(g, midpoint(a, b), clamp(g.zoom * distance(a, b) / g.span, 1, 5))
        } else if (g.drag || g.continuation) transform(g, a, g.zoom)
    }, active)

    view.addEventListener('touchend', e => {
        if (e.cancelable) e.preventDefault()
        const g = gesture
        gesture = null
        if (!g || dialog.open) return
        // Rebase on the remaining fingers without starting a new tap or swipe.
        if (e.touches.length) {
            gesture = begin(e.touches)
            gesture.continuation = true
            return
        }
        if (g.span || g.continuation || window.visualViewport?.scale > 1) return
        const end = point(e.changedTouches[0])
        const dx = end.x - g.start.x, dy = end.y - g.start.y
        if (zoom === 1 && Math.abs(dx) > Math.max(55, Math.abs(dy) * 1.6)) {
            send(dx < 0 ? 'ArrowRight' : 'ArrowLeft')
        } else if (!g.drag && distance(end, g.start) < 10 && performance.now() - g.time < 450) {
            if (g.second) transform(g, g.start, zoom === 1 ? 2 : 1)
            else pending = {...end, timer: setTimeout(() => {
                pending = null
                activate(end)
            }, 250)}
        }
    }, active)
    return {send, reset}
}
