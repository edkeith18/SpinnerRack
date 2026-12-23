// JPEG frame headers are available while the archive bytes are already in memory.
// Let the browser measure unsupported or malformed headers.
function jpegSize(bytes) {
    const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    if (data.byteLength < 4 || data.getUint16(0) !== 0xffd8) return
    let p = 2, rotated = false
    while (p + 4 <= data.byteLength && bytes[p++] === 0xff) {
        while (bytes[p] === 0xff) p++
        const marker = bytes[p++]
        if (p + 2 > data.byteLength || marker === 0xda || marker === 0xd9) return
        const length = data.getUint16(p)
        if (length < 2 || p + length > data.byteLength) return
        if (marker === 0xe1 && length >= 16 && data.getUint32(p + 2) === 0x45786966) {
            // Read only the orientation tag from the primary EXIF directory.
            const tiff = p + 8
            const little = data.getUint16(tiff) === 0x4949
            const directory = tiff + data.getUint32(tiff + 4, little)
            if (directory + 2 > p + length) return
            const count = data.getUint16(directory, little)
            for (let n = 0; n < count; n++) {
                const tag = directory + 2 + n * 12
                if (tag + 12 > p + length) return
                if (data.getUint16(tag, little) === 0x112) {
                    const orientation = data.getUint16(tag + 8, little)
                    rotated = orientation >= 5 && orientation <= 8
                    break
                }
            }
        }
        if ([0xc0, 0xc1, 0xc2].includes(marker) && length >= 8) {
            const height = data.getUint16(p + 3), width = data.getUint16(p + 5)
            if (width && height) return rotated ? {width:height, height:width} : {width, height}
            return
        }
        p += length
    }
}

// All distances are mean absolute RGB differences (0–255) on a fixed thumbnail.
// Prefer preserving artwork unless there is persistent evidence of separation.
const seamSettings = {
    width: 320, height: 240, searchRadius: 9, bands: 12,
    quiet: 9, edge: 24, contrast: 32, strongEdge: 58,
    quietFraction: .92, seamFraction: .64, crossingRows: 3,
    sideActivity: .10, contrastRatio: 1.6, crossingPenalty: .7
}

function classifyLandscape(pixels) {
    const s = seamSettings, stride = 4 * s.width
    const diff = (a, b) => (Math.abs(pixels[a] - pixels[b]) +
        Math.abs(pixels[a+1] - pixels[b+1]) + Math.abs(pixels[a+2] - pixels[b+2])) / 3
    let best = 0, reason = 'no persistent seam'
    const center = s.width / 2
    for (let x = center - s.searchRadius; x <= center + s.searchRadius; x++) {
        let quiet = 0, border = 0, crossings = 0, activeSides = 0
        const rows = s.height / s.bands
        // Ignore outer margins. Compare each candidate with the nearby artwork.
        for (let band = 1; band < s.bands - 1; band++) {
            let aligned = 0
            for (let y = band * rows; y < (band + 1) * rows; y++) {
                const i = y * stride + x * 4
                const vertical = k => diff(i + k * 4, i + k * 4 - stride)
                const across = k => diff(i + k * 4, i + k * 4 - 4)
                const jump = across(0)
                const side = (across(-4) + across(-2) + across(2) + across(4)) / 4
                if (Math.max(vertical(-1), vertical(0), jump) < s.quiet) quiet++
                if (Math.max(vertical(-14), vertical(14), across(-14), across(14)) > s.edge) activeSides++
                if (jump > s.contrast && jump > side * s.contrastRatio ||
                    jump > s.strongEdge && jump > side) border++
                // A run of matching strokes can signal one panel bridging an
                // otherwise divided spread. Check both sides and the seam itself.
                if (vertical(-2) > s.edge && vertical(1) > s.edge &&
                    vertical(0) > s.edge && jump < s.edge) aligned++
            }
            if (aligned >= s.crossingRows) crossings++
        }
        const count = rows * (s.bands - 2)
        const gutter = activeSides > count * s.sideActivity ? quiet / count / s.quietFraction : 0
        const cut = border / count / s.seamFraction
        const score = Math.max(gutter, cut) * (crossings ? s.crossingPenalty : 1)
        if (score > best) {
            best = score
            reason = gutter > cut ? 'uniform gutter' : 'abrupt vertical boundary'
        }
    }
    return {kind: best >= 1 ? 'TwoPages' : 'DoublePageSpread',
        seamScore: +best.toFixed(3), reason: best >= 1 ? reason : 'weak or interrupted seam'}
}

async function detectSource(source, signal) {
    const image = new Image()
    const canvas = document.createElement('canvas')
    const release = () => image.removeAttribute('src')
    signal.addEventListener('abort', release, {once:true})
    try {
        image.src = source.url
        await image.decode()
        if (signal.aborted) return
        canvas.width = seamSettings.width
        canvas.height = seamSettings.height
        const context = canvas.getContext('2d')
        context.drawImage(image, 0, 0, canvas.width, canvas.height)
        return classifyLandscape(context.getImageData(0, 0, canvas.width, canvas.height).data)
    } catch (error) {
        if (signal.aborted) throw error
        return {kind:'DoublePageSpread', reason:'analysis unavailable'}
    } finally {
        signal.removeEventListener('abort', release)
        release()
        canvas.width = canvas.height = 0
    }
}

if (typeof module !== 'undefined') module.exports = {jpegSize, classifyLandscape, seamSettings}
