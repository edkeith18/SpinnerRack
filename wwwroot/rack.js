window.rack = {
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
    hideControls() {
        document.querySelector('#reader').classList.remove('controls-visible')
    },
    full() {
        const root = document.querySelector('#reader')
        if (document.fullscreenElement) document.exitFullscreen()
        else if (root.requestFullscreen) root.requestFullscreen().catch(() => root.classList.remove('controls-visible'))
        else root.classList.remove('controls-visible')
    },
    start(reader) {
        const root = document.querySelector('#reader')
        const view = document.querySelector('#viewport')
        const controller = new AbortController()
        const options = {signal: controller.signal}
        const send = key => reader.invokeMethodAsync('Key', key)
        document.addEventListener('keydown', e => {
            if (e.ctrlKey || e.metaKey || e.altKey || e.target.matches('input')) return
            if (e.key === 'Tab') root.classList.add('controls-visible')
            if (e.key === 'f') rack.full()
            if (['ArrowLeft','ArrowRight','Home','End','p','w'].includes(e.key)) {
                if (e.cancelable) e.preventDefault()
                send(e.key)
            }
        }, options)
        // The toolbar and navigation are siblings of the view.
        const activate = x => {
            const bounds = view.getBoundingClientRect()
            const fraction = (x - bounds.left) / bounds.width
            if (fraction < 1 / 3) send('ArrowLeft')
            else if (fraction >= 2 / 3) send('ArrowRight')
            else root.classList.toggle('controls-visible')
        }
        view.addEventListener('click', e => {
            if (e.button === 0) activate(e.clientX)
        }, options)

        let touch
        view.addEventListener('touchstart', e => {
            touch = e.touches.length === 1 ? e.touches[0] : null
        }, options)
        view.addEventListener('touchcancel', () => { touch = null }, options)
        view.addEventListener('touchend', e => {
            const start = touch
            touch = null
            if (!start || e.touches.length || window.visualViewport?.scale > 1) return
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
                activate(end.clientX)
            }
        }, {...options, passive: false})
        this.stop = () => controller.abort()
    }
}
