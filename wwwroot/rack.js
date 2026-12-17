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
    full() {
        const root = document.querySelector('#reader')
        if (document.fullscreenElement) document.exitFullscreen()
        else if (root.requestFullscreen) root.requestFullscreen().catch(() => root.classList.toggle('quiet'))
        else root.classList.toggle('quiet')
    },
    start(reader) {
        const root = document.querySelector('#reader')
        const view = document.querySelector('#viewport')
        const controller = new AbortController()
        const options = {signal: controller.signal}
        let timer, touch
        const wake = () => {
            root.classList.remove('quiet')
            clearTimeout(timer)
            timer = setTimeout(() => root.classList.add('quiet'), 3200)
        }
        wake()
        root.addEventListener('pointermove', wake, options)
        root.addEventListener('pointerdown', wake, options)
        const send = key => reader.invokeMethodAsync('Key', key)
        document.addEventListener('keydown', e => {
            if (e.ctrlKey || e.metaKey || e.altKey || e.target.matches('input')) return
            wake()
            if (e.key === 'f') rack.full()
            if (['ArrowLeft','ArrowRight','Home','End','p','w'].includes(e.key)) {
                e.preventDefault()
                send(e.key)
            }
        }, options)
        view.addEventListener('touchstart', e => {
            touch = e.touches.length === 1 ? e.touches[0] : null
        }, options)
        view.addEventListener('touchend', e => {
            if (!touch || window.visualViewport?.scale > 1) return
            const end = e.changedTouches[0]
            const dx = end.clientX - touch.clientX
            if (Math.abs(dx) > Math.max(55, Math.abs(end.clientY - touch.clientY)*1.6))
                send(dx < 0 ? 'ArrowRight' : 'ArrowLeft')
            touch = null
        }, options)
        this.stop = () => {
            controller.abort()
            clearTimeout(timer)
        }
    }
}
