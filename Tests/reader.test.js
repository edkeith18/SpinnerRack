const test = require('node:test')
const assert = require('node:assert/strict')
const {jpegSize, classifyLandscape, seamSettings} = require('../wwwroot/pageDetection')
const {logicalPages, isLandscape, pagination, navigationTarget, regions, pageLabel, readingPosition} = require('../wwwroot/readingLayout')

// C is a landscape cover, P portrait, Q square, T two independent pages, S spread.
function book(types) {
    const sources = [...types].map(type => ({width:type === 'P' ? 80 : type === 'Q' ? 100 : 151, height:100}))
    const pages = logicalPages(sources)
    const seen = new Set()
    const group = pagination(pages, async source => {
        assert.ok(!seen.has(source), 'classify once')
        seen.add(source)
        return types[source.index] === 'S' ? 'DoublePageSpread' : 'TwoPages'
    })
    return {sources, pages, group}
}

for (const [types, expected] of [
    ['C','1'], ['PPPP','1 23 4'], ['PPPPP','1 23 45'], ['CQQ','1 23'],
    ['CTT','1 23 45'], ['CTPPSTP','1 23 45 67 89 10'],
    ['CPPPST','1 23 4 56 78'], ['CPSS','1 2 34 56'], ['CSS','1 23 45'],
    ['CPTPS','1 23 45 67']
]) {
    test('landscape forward and reverse ' + types, async () => {
        for (const reverse of [false, true]) {
            const {pages, group} = book(types)
            let index = reverse ? pages.length - 1 : 0
            const views = []
            while (index >= 0 && index < pages.length) {
                const {first, last} = await group(index, true)
                views.push(first === last ? String(first + 1) : '' + (first + 1) + (last + 1))
                index = reverse ? first - 1 : last + 1
            }
            assert.equal((reverse ? views.reverse() : views).join(' '), expected)
        }
    })
}

test('rotation keeps spreads intact from either anchor and preserves ordinary pages', async () => {
    const {pages, group} = book('CPPST')
    assert.equal(isLandscape(600,600), false)
    assert.equal(isLandscape(601,600), true)
    for (let anchor = 1; anchor < pages.length; anchor++) {
        const portrait = await group(anchor, false)
        const intact = anchor === 3 || anchor === 4
        assert.deepEqual(portrait, intact ? {first:3, last:4} : {first:anchor, last:anchor})
        const [part] = regions(pages, portrait)
        if (intact) assert.deepEqual([part.left, part.width], [0,151])
        if (anchor === 5) assert.deepEqual([part.left, part.width], [0,75])
        if (anchor === 6) assert.deepEqual([part.left, part.width], [75,76])
        const pair = await group(anchor, true)
        assert.equal(pair.first, anchor % 2 ? anchor : anchor - 1)
        const retained = navigationTarget(undefined, pair, anchor, pages.length)
        assert.deepEqual(await group(retained, false), portrait)
        assert.equal(regions(pages, pair).length, anchor <= 2 ? 2 : 1)
    }
    assert.equal(pageLabel(await group(4,true), pages.length), 'Pages 4–5 of 7')
    assert.equal(pageLabel(await group(4,false), pages.length), 'Pages 4–5 of 7')
})

test('portrait turns skip intact spreads in both directions but visit both independent pages', async () => {
    const {pages, group} = book('CPPSTSS')
    const expected = ['1','2','3','4–5','6','7','8–9','10–11']
    for (const reverse of [false, true]) {
        let anchor = reverse ? pages.length - 1 : 0
        const key = reverse ? 'ArrowLeft' : 'ArrowRight'
        for (const label of reverse ? [...expected].reverse() : expected) {
            const view = await group(anchor, false)
            assert.equal(pageLabel(view, pages.length), (view.first === view.last ? 'Page ' : 'Pages ') + label + ' of 11')
            anchor = navigationTarget(key, view, view.first, pages.length)
        }
    }
})

test('jumps stop at an intact spread and navigation uses complete groups', async () => {
    const {pages} = book('CTSSPP')
    const analyzed = []
    const group = pagination(pages, async source => {
        analyzed.push(source.index)
        return 'DoublePageSpread'
    })
    const end = navigationTarget('End', {first:0,last:0}, 0, pages.length)
    const last = await group(end, true)
    assert.deepEqual(analyzed, [3])
    const previous = await group(navigationTarget('ArrowLeft', last, last.first, pages.length), true)
    assert.deepEqual(previous, {first:5, last:6})
    assert.equal(navigationTarget('ArrowRight', previous, previous.first, pages.length), last.first)
    assert.equal(navigationTarget('Home', previous, previous.first, pages.length), 0)
})

test('odd crops are exhaustive, source-linked and independent of partners', async () => {
    const {pages, group, sources} = book('CPTPS')
    for (const i of [2,5]) {
        assert.equal(pages[i].source, pages[i+1].source)
        assert.deepEqual(pages.slice(i,i+2).map(p => [p.left,p.width]), [[0,75],[75,76]])
    }
    assert.equal(regions(pages, await group(2,true))[1].width, 75)
    assert.equal(regions(pages, await group(3,true))[0].left, 75)
    assert.equal(regions(pages, await group(6,true))[0].width, 151)
    assert.equal(readingPosition({legacy:'4'}, sources, 7), 4)
    assert.equal(readingPosition({logical:'4'}, sources, 7), 3)
})

test('EXIF quarter-turn swaps JPEG dimensions before pagination', () => {
    const bytes = Buffer.from('ffd8ffe1002245786966000049492a0008000000010012010300010000000600000000000000ffc00008080438057903','hex')
    assert.deepEqual(jpegSize(bytes), {width:1080,height:1401})
})

test('JPEG header, progressive scan and damaged input', () => {
    for (const marker of [192,194]) {
        const bytes = Buffer.from([255,216,255,224,0,3,0,255,marker,0,8,8,4,56,5,121,3])
        assert.deepEqual(jpegSize(bytes), {width:1401,height:1080})
        assert.equal(jpegSize(bytes.subarray(0,12)), undefined)
    }
})

function analyze(color) {
    const {width,height} = seamSettings
    const pixels = new Uint8ClampedArray(width * height * 4)
    for (let y=0; y<height; y++) for (let x=0; x<width; x++)
        pixels.set([...color(x-width/2,y),255], 4*(y*width+x))
    return classifyLandscape(pixels).kind
}
const art = (x,y) => [110+90*Math.sin(y*.4+x*.12), 70+(y%7)*20, 150+80*Math.sin(x*.3)]
test('continuous artwork, ambiguous blank and single bridging panel', () => {
    assert.equal(analyze(art), 'DoublePageSpread')
    assert.equal(analyze(() => [0,0,0]), 'DoublePageSpread')
    assert.equal(analyze((x,y) => Math.abs(x)<5 && (y<60 || y>110) ? [230,230,218] : art(x,y)), 'DoublePageSpread')
})
test('off-center gutters, binding shadows and abrupt full-bleed cut', () => {
    for (const paper of [[250,250,250],[12,10,10],[222,203,164]]) {
        assert.equal(analyze((x,y) => x>=4 && x<9 ? paper.map(v=>v+y%4) : art(x,y)), 'TwoPages')
    }
    assert.equal(analyze((x,y) => x<0 ? [200,y%60,20] : [20,y%100,180]), 'TwoPages')
})
