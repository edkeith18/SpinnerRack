window.rack = {
    yield: () => window.scheduler?.yield?.() ?? new Promise(resolve => setTimeout(resolve, 0)),
    async revealReader() {
        const welcome = document.querySelector(".welcome")
        const image = document.querySelector("#viewport img")
        if (image) await image.decode().catch(() => {})
        if (!welcome || matchMedia("(prefers-reduced-motion: reduce)").matches) return
        const clock = welcome.querySelector(".station")
        if (!clock || !Number(getComputedStyle(clock).opacity)) return
        await welcome.animate([{opacity: 1}, {opacity: 0}], {
            duration: 280, easing: "ease-in", fill: "forwards"
        }).finished.catch(() => {})
    },
    image: bytes => URL.createObjectURL(new Blob([bytes], {type: 'image/jpeg'})),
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
    start(reader) {
        const dialog = document.querySelector('#reader dialog')
        const view = document.querySelector('#viewport')
        const controller = new AbortController()
        const options = {signal: controller.signal}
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
        this.stop = () => controller.abort()
    }
}
