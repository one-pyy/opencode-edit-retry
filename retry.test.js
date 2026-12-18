import {afterAll,test,expect} from 'bun:test'
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs'
import plugin from './index.js'
import {diagnose} from './diagnose.js'
const retryDirectory=mkdtempSync('/tmp/retry-store-')
afterAll(()=>rmSync(retryDirectory,{recursive:true}))
const sessionID='test', ctx={sessionID}
async function fixture(tool='edit',directory='/tmp') {
  const h=await plugin({directory},{retryDirectory}), args=tool==='edit'?{filePath:'file',oldString:'aa X',newString:'b'.repeat(5000),replaceAll:true}:{patchText:'*** Begin Patch\n*** Update File: file\n@@\n-aa X\n+new\n*** End Patch'}
  const before=(a,callID='c')=>h['tool.execute.before']({tool,sessionID,callID},{args:a})
  async function fail(callID='c',error=tool==='edit'?'Could not find oldString in the file.':'apply_patch verification failed: Failed to find expected lines in file:\naa X') {
    const m={info:{role:'assistant',sessionID},parts:[{type:'tool',tool,callID,state:{status:'error',error}}]}
    await h['experimental.chat.messages.transform']({},{messages:[m]})
    return m.parts[0].state.error
  }
  return {args,before,fail,h}
}
for (const tool of ['edit','apply_patch']) test(tool+' 原生单次重试、持久化和隔离',async()=>{
  const f=await fixture(tool), fresh=await fixture(tool)
  const def={description:'native',jsonSchema:{type:'object',properties:{},required:Object.keys(f.args)}}
  await f.h['tool.definition']({toolID:tool},def)
  expect(def.jsonSchema.required).toEqual([])
  for (const k of [...Object.keys(f.args),'retryId','edits']) expect(def.jsonSchema.properties[k]).toBeDefined()
  const initial={...f.args};await f.before(initial);expect(initial).toEqual(f.args)
  const error=await f.fail();expect(error).toContain('只需修正错误部分');expect(error).toContain('直接调用 '+tool)
  const retryId=error.match(/retryId=([^， ]+)/)[1]
  const request={retryId,edits:[{old:'aa X',new:'correct'}]}
  await expect(f.h['tool.execute.before']({sessionID:'other',tool,callID:'x'},{args:{retryId}})).rejects.toThrow()
  const other=await fixture(tool==='edit'?'apply_patch':'edit')
  await expect(other.before({retryId})).rejects.toThrow()
  for (const bad of [{...f.args,retryId},{edits:[]},{retryId:'../'+retryId},{retryId,edits:[{old:'a',new:''}]},{retryId,edits:[{old:'aa X',new:'correct'},{old:'missing',new:'bad'}]},{retryId,edits:[{old:'aa X',new:'x',lines:'1'}]}]) {
    const copy=structuredClone(bad);await expect(f.before(bad)).rejects.toThrow();expect(bad).toEqual(copy)
  }
  const replay={retryId};await fresh.before(replay,'raw');expect(replay).toEqual(f.args)
  await fresh.before(request,'d')
  const expected={...f.args}
  if(tool==='edit') expected.oldString='correct'
  else expected.patchText='*** Begin Patch\n*** Update File: file\n@@\n-correct\n+new\n*** End Patch'
  expect(request).toEqual(expected)
  const next=(await fresh.fail('d')).match(/retryId=([^， ]+)/)[1];expect(next).not.toBe(retryId)
  const again={retryId:next};await fresh.before(again,'e');expect(again).toEqual(expected)
  await fresh.h['tool.execute.after']({tool,sessionID,callID:'e',args:again},{})
})

test('reject unknown, denied or interrupted failures',async()=>{
  const f=await fixture()
  for (const error of ['Permission denied','Tool execution aborted','ENOSPC']) {
    await f.before(f.args);expect(await f.fail('c',error)).toBe(error)
  }
})
test('diagnose repeated exact matches only after an authorized read',async()=>{
  const directory=mkdtempSync('/tmp/edit-retry-')
  try {
    writeFileSync(directory+'/file','aa X\naa X\naa X\naa X')
    const f=await fixture('edit',directory);await f.before(f.args)
    const initial=await f.fail()
    expect(initial).not.toContain('4 处')
    expect(initial).not.toContain('请先')
    expect(initial).toContain('复用上次失败的完整编辑参数')
    await f.h['tool.execute.after']({tool:'read',sessionID,callID:'r',args:{filePath:'file'}},{output:'(End of file'})
    const refreshed=await f.fail()
    expect(refreshed).toContain('4 处')
    expect(refreshed).toContain(initial.match(/retryId=([^， ]+)/)[1])
    writeFileSync(directory+'/file','different')
    expect(await f.fail()).not.toContain('4 处')
  } finally {rmSync(directory,{recursive:true})}
})
test('threshold, close scores, limited context and ties',()=>{
  const a='a'.repeat(20), b='b'+a.slice(1), c='cc'+a.slice(2)
  expect(diagnose(c,a)).toBe('')
  const output=diagnose([c,b,c,b].join('\n'),a)
  expect(output).toContain('其他相似位置');expect(output).not.toContain('%')
  expect(output.match(/列起/g)).toHaveLength(3)
  expect(output.indexOf('第 1 行')).toBeLessThan(output.indexOf('第 2 行'))
  expect(diagnose('x'.repeat(2000)+a+'z'.repeat(2000),a).length).toBeLessThan(1100)
})
