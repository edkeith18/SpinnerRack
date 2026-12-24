// Runs in the same isolated, offline Chromium page as the production scripts.
async function inspectImage({cover, supported}) {
    const bytes = window.imageBytes
    delete window.imageBytes
    const image = new Image()
    const canvas = document.createElement('canvas')
    const url = URL.createObjectURL(new Blob([bytes], {type:'image/jpeg'}))
    try {
        image.src = url
        try { await image.decode() } catch { return {decoded:false} }
        const size = jpegSize(bytes) ?? {width:image.naturalWidth, height:image.naturalHeight}
        if (!supported) return {...size, decoded:true}

        // For a non-cover the production layout needs only a preceding cover.
        const sources = cover ? [size] : [{width:1,height:1}, size]
        const count = logicalPages(sources).length - (sources.length - 1)
        const result = {width:size.width, height:size.height, decoded:true, count}
        if (size.kind) return {...result, kind:size.kind, reason:cover ? 'cover' : 'width <= height'}
        canvas.width = seamSettings.width
        canvas.height = seamSettings.height
        const ctx = canvas.getContext('2d')
        ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
        return {...result, ...classifyLandscape(ctx.getImageData(0, 0, canvas.width, canvas.height).data)}
    } finally {
        image.removeAttribute('src')
        URL.revokeObjectURL(url)
        canvas.width = canvas.height = 0
    }
}
