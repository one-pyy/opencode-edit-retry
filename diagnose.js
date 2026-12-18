// Compare aligned characters after trimming common ends. Band the edit distance
// so a large failed patch cannot start an unbounded quadratic search.
function score(a, b, budget) {
  const scale = Math.max(a.length, b.length)
  const limit = Math.floor(scale / 10)
  if (Math.abs(a.length - b.length) > limit) return 0
  let start = 0, x = a.length, y = b.length
  while (start < x && start < y && a[start] === b[start]) start++
  while (x > start && y > start && a[x-1] === b[y-1]) { x--; y-- }
  x -= start; y -= start
  if (!x || !y) return 1 - (x+y)/scale
  budget.left -= x * Math.min(y, 2*limit+1)
  if (budget.left < 0) return 0
  let prev = Array.from({length:y+1}, (_,i)=>i), next = new Array(y+1)
  for (let i=1; i<=x; i++) {
    const lo = Math.max(1,i-limit), hi = Math.min(y,i+limit)
    next[lo-1] = lo === 1 ? i : Infinity
    for (let j=lo; j<=hi; j++) next[j] = Math.min(prev[j]+1, next[j-1]+1,
      prev[j-1]+Number(a[start+i-1] !== b[start+j-1]))
    next[hi+1] = Infinity
    ;[prev,next] = [next,prev]
  }
  return 1 - prev[y]/scale
}

function excerpt(text, start, end, expected) {
  const begin = text.lastIndexOf('\n',start-1)+1
  const line = text.slice(0,start).split('\n').length
  const before = text.slice(Math.max(0,start-501),start).split('\n').slice(-6).join('\n').slice(-500)
  const after = text.slice(end,end+501).split('\n').slice(0,6).join('\n').slice(0,500)
  let body = text.slice(start,end)
  if (body.length > 1800) {
    let i = 0
    while (i<body.length && body[i] === expected[i]) i++
    const from = Math.max(0,Math.min(i-600,body.length-1500))
    body = (from ? '…（前文省略）' : '') + body.slice(from,from+1500) + (from+1500<body.length?'…（后文省略）':'')
  }
  return `第 ${line} 行，第 ${start-begin+1} 列起：\n${start>before.length?'…':''}${before}${body}${after}${end+after.length<text.length?'…':''}`
}

export function diagnose(text, expected) {
  text = text.replaceAll('\r\n','\n'); expected = expected.replaceAll('\r\n','\n')
  if (!expected) return ''
  const exact = []
  let count = 0
  for (let i=text.indexOf(expected); i>=0; i=text.indexOf(expected,i+1)) {
    count++
    if (exact.length<3) exact.push(excerpt(text,i,i+expected.length,expected))
  }
  if (count) return `原文完全匹配 ${count} 处${count>3?'，仅展示三处':''}。\n`+exact.join('\n\n')
  const lines = text.split('\n'), height = expected.split('\n').length
  const offsets = [0], hits = [], budget = {left:3000000}
  for (const line of lines) offsets.push(offsets.at(-1)+line.length+1)
  let remaining = 8000000
  for (let i=0; i+height<=lines.length; i++) {
    const start = offsets[i], end = offsets[i+height]-1
    remaining -= end-start+1
    if (remaining<0 || budget.left<0 || hits.length>=4096) return '相似搜索超出预算，请缩小范围后读取原文。'
    const value = score(expected,text.slice(start,end),budget)
    if (value>=0.9) hits.push({start,end,value})
  }
  if (budget.left<0) return '相似搜索超出预算，请读取原文。'
  hits.sort((a,b)=>b.value-a.value)
  if (!hits.length || hits[0].value<0.95) return ''
  const selected = []
  for (const h of hits) {
    if (hits[0].value-h.value>0.050000000001 || selected.length===4) break
    if (!selected.some(k=>h.start<k.end && h.end>k.start)) selected.push(h)
  }
  return `以下位置有相似内容，请核对目标${selected.length>3?'，还有其他相似位置':''}：\n`+
    selected.slice(0,3).sort((a,b)=>a.start-b.start).map(h=>excerpt(text,h.start,h.end,expected)).join('\n\n')
}
