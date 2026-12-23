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

const {browsingGauge} = require('../wwwroot/tickets')

function instrument(count) {
    const signal = new AbortController()
    const reel = {scrollLeft:0, clientWidth:400, scrollWidth:400 + 100*(count-1)}
    const rect = {left:20, width:300}
    const gauge = Object.assign(new EventTarget(), {
        style:{setProperty(name,value){ this[name] = value }},
        setAttribute(name,value){ this[name] = value },
        querySelector(selector){
            return selector === '.gauge-thumb' ? {offsetWidth:32} : {getBoundingClientRect:() => ({...rect})}
        },
        setPointerCapture(id){ this.capture = id },
        hasPointerCapture(id){ return this.capture === id },
        releasePointerCapture(){ this.capture = undefined },
        focus(){}
    })
    const browse = browsingGauge(gauge, reel, count, signal.signal)
    function input(type, clientX, key) {
        gauge.dispatchEvent(Object.assign(new Event(type), {clientX,key,pointerId:7,isPrimary:true,button:0}))
    }
    return {browse,signal,reel,rect,gauge,input}
}

test('gauge follows logical units including wide tickets and final pairs', () => {
    const {browse,reel,gauge} = instrument(8)
    browse.open({first:0,last:0})
    assert.equal(gauge.style['--travel'],'0px')
    browse.open({first:3,last:4})
    assert.equal(reel.scrollLeft,350)
    assert.equal(gauge.style['--travel'],'150px')
    browse.open({first:6,last:7})
    assert.equal(reel.scrollLeft,700)
    assert.equal(gauge['aria-valuenow'],8)
    assert.equal(gauge.style['--travel'],'300px')
})

test('drag clamps to channel and abort releases capture', () => {
    const {browse,reel,input,signal,gauge} = instrument(11)
    browse.open({first:0,last:0})
    input('pointerdown',170)
    assert.equal(reel.scrollLeft,500)
    input('pointerup',170)
    input('pointerdown',183)
    assert.equal(reel.scrollLeft,500)
    input('pointermove',213)
    assert.equal(reel.scrollLeft,600)
    input('pointermove',500)
    assert.equal(reel.scrollLeft,1000)
    input('pointermove',-10)
    assert.equal(reel.scrollLeft,0)
    input('pointerup',-10)
    assert.equal(gauge.capture,undefined)
    input('pointerdown',170)
    signal.abort()
    assert.equal(gauge.capture,undefined)
    input('pointermove',320)
    assert.equal(reel.scrollLeft,500)
})

test('scroll, rotation and keyboard browsing leave the reading view untouched', () => {
    const {browse,reel,input,rect,gauge} = instrument(11)
    const reading = Object.freeze({first:2,last:2})
    browse.open(reading)
    reel.scrollLeft = 750
    browse.scroll()
    assert.equal(gauge.style['--travel'],'225px')
    reel.scrollWidth = 900
    reel.scrollLeft = 500
    browse.scroll()
    rect.width = 400
    browse.resize()
    assert.equal(reel.scrollLeft,375)
    assert.equal(gauge.style['--travel'],'300px')
    input('keydown',0,'End')
    assert.equal(reel.scrollLeft,500)
    input('keydown',0,'ArrowLeft')
    assert.equal(reel.scrollLeft,450)
    browse.release()
    browse.open(reading)
    assert.equal(reel.scrollLeft,100)
    assert.equal(gauge['aria-valuenow'],3)
})

test('cover only has a stable disabled gauge', () => {
    const {browse,gauge,reel,input} = instrument(1)
    browse.open({first:0,last:0})
    input('pointerdown',200)
    browse.scroll()
    assert.equal(gauge['aria-disabled'],true)
    assert.equal(gauge['aria-valuenow'],1)
    assert.equal(gauge.style['--travel'],'0px')
    assert.equal(reel.scrollLeft,0)
})
