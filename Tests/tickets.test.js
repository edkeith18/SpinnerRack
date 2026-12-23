const test = require('node:test')
const assert = require('node:assert/strict')
const {ticketParts, thumbnailCache} = require('../wwwroot/tickets')
const {logicalPages, pagination, navigationTarget, readingAnchor} = require('../wwwroot/readingLayout')

function comic() {
    const sources = ['cover','SinglePage','SinglePage','TwoPages','DoublePageSpread','SinglePage']
        .map(kind => ({kind, width:kind === 'SinglePage' ? 80 : 151, height:100}))
    const pages = logicalPages(sources)
    return {pages, group:pagination(pages), tickets:sources.flatMap(s => ticketParts(pages,s))}
}

test('intact cover, odd independent halves, unsplit wide spread and final page', () => {
    const {tickets} = comic()
    assert.deepEqual(tickets.map(t => [t.first+1,t.last+1,t.left,t.width]), [
        [1,1,0,151],[2,2,0,80],[3,3,0,80],[4,4,0,75],[5,5,75,76],[6,7,0,151],[8,8,0,80]
    ])
})

test('ticket jumps retain either anchor and yield deterministic next and previous views', async () => {
    const {pages, group, tickets} = comic()
    for (const i of [4,0,6,2,5,3,1]) {
        const key = tickets[i].first
        const target = navigationTarget(key, {first:0,last:0}, 0, pages.length)
        const view = await group(target,true)
        const anchor = readingAnchor(key,target,view)
        assert.equal(anchor,key)
        assert.deepEqual(await group(anchor,false),{first:key,last:tickets[i].last})
        if (key === 3 || key === 4) assert.deepEqual(view,{first:3,last:4})
        for (const direction of ['ArrowLeft','ArrowRight']) {
            const next = navigationTarget(direction,view,anchor,pages.length)
            if (next === anchor) {
                assert.equal(direction === 'ArrowLeft' ? view.first : view.last, direction === 'ArrowLeft' ? 0 : pages.length-1)
                continue
            }
            const adjacent = await group(next,true)
            assert.equal(direction === 'ArrowLeft' ? adjacent.last+1 : adjacent.first-1,
                direction === 'ArrowLeft' ? view.first : view.last)
        }
    }
})

test('thumbnail eviction, disposal and isolation between books', () => {
    const canvas = () => ({width:160,height:240,remove(){this.detached=true}})
    const cache = thumbnailCache(2)
    const a = canvas(), b = canvas(), c = canvas()
    cache.add(0,a)
    cache.add(1,b)
    assert.equal(cache.get(0),a)
    cache.add(2,c)
    assert.equal(cache.get(1),undefined)
    assert.equal(b.width,0)
    assert.equal(a.width,160)
    const other = thumbnailCache(2)
    other.add(0,canvas())
    cache.clear()
    for (const item of [a,b,c]) assert.deepEqual([item.detached,item.width,item.height],[true,0,0])
    assert.equal(other.get(0).height,240)
    other.clear()
})
