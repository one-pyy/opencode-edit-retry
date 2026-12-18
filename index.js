import { resolve, relative, isAbsolute } from 'node:path'
import { realpathSync, readFileSync, statSync } from 'node:fs'
import { failureStore } from './failure-store.js'
import { diagnose } from './diagnose.js'

const nativeFields = {apply_patch:['patchText'], edit:['filePath','oldString','newString','replaceAll']}
const present = value => value !== undefined && value !== null

function retryHint(name) {
  return `重试会复用上次失败的${name==='apply_patch'?'完整补丁':'完整编辑参数'}，只需修正错误部分，无需重新生成其余内容。`
}

function extendDefinition(name,out) {
  const fields = nativeFields[name]
  const schema = out.jsonSchema ?? {}
  const properties = {...schema.properties}
  for (const key of fields) properties[key] ??= {type:key==='replaceAll'?'boolean':'string'}
  properties.retryId = {type:'string',description:'本会话同一工具的失败文件编号。重试时省略普通编辑参数。'}
  properties.edits = {type:'array',description:'按顺序精确修正缓存参数，省略时原样重试。',items:{
    type:'object',additionalProperties:false,required:['old','new'],properties:{
      field:{type:'string',enum:fields.filter(k=>k!=='replaceAll'),description:`默认 ${name==='edit'?'oldString':'patchText'}`},
      old:{type:'string',minLength:1,description:'必须唯一匹配的缓存文本'},new:{type:'string',description:'替换文本，可为空'}
    }
  }}
  out.jsonSchema = {...schema,type:'object',properties,required:(schema.required??[]).filter(k=>!fields.includes(k))}
  out.description += `\n普通编辑须提供 ${fields.filter(k=>k!=='replaceAll').join('、')}。校验失败可直接传 retryId 和可选 edits 重试。两种参数互斥。${retryHint(name)}`
}

function expand(failures,session,name,a) {
  if (!present(a.retryId)) {
    if (present(a.edits)) throw Error('edits 需要 retryId')
    delete a.retryId; delete a.edits
    if (name==='edit' && a.replaceAll===null) delete a.replaceAll
    return
  }
  if (typeof a.retryId!=='string' || nativeFields[name].some(k=>present(a[k]))) throw Error('重试只传 retryId 和可选 edits')
  const entry=failures.load(session,a.retryId)
  if (entry.name!==name) throw Error('请用原工具重试')
  const args={...entry.args}
  const edits=a.edits??[]
  if (!Array.isArray(edits)) throw Error('edits 必须是数组')
  for (const change of edits) {
    if (!change || typeof change.old!=='string' || !change.old || typeof change.new!=='string' ||
        Object.keys(change).some(k=>!['old','new','field'].includes(k))) throw Error('修正需提供非空 old 和字符串 new，可选 field')
    const key=change.field??(name==='edit'?'oldString':'patchText')
    if (!nativeFields[name].includes(key) || typeof args[key]!=='string') throw Error('修正字段与原工具不符')
    const text=args[key], i=text.indexOf(change.old)
    if (i<0 || text.indexOf(change.old,i+1)>=0) throw Error('缓存原文必须唯一匹配。\n'+diagnose(text,change.old))
    args[key]=text.slice(0,i)+change.new+text.slice(i+change.old.length)
  }
  if (name==='edit' && (!args.oldString || !args.filePath)) throw Error('原文和路径不能为空')
  if (Buffer.byteLength(JSON.stringify(args))>8*1024*1024) throw Error('参数超过重试容量')
  delete a.retryId; delete a.edits
  Object.assign(a,args)
}

const validFailure = (name,error) => name === 'apply_patch'
  ? /^(?:Error: )?apply_patch verification failed:/.test(error)
  : name === 'edit' && /^(?:Error: )?(?:Could not find oldString in the file\.|Found multiple matches for oldString\.|Refusing replacement because the matched span)/.test(error)

function target(entry) {
  if (entry.name==='edit') return [entry.args.filePath,entry.args.oldString]
  const lines = /Failed to find expected lines in (.+?):\r?\n([\s\S]+)/.exec(entry.error)
  if (lines) return [lines[1],lines[2]]
  const context = /Failed to find context '(.+)' in ([^\n]+)/.exec(entry.error)
  if (context) return [context[2],context[1]]
}

// Only diagnose files already read through a native, authorized read in this session.
// A change to the file invalidates that read grant for diagnostic purposes.
function stamp(path) {
  const s = statSync(path,{bigint:true})
  return s.isFile() && s.size<=2000000n ? `${s.dev}:${s.ino}:${s.ctimeNs}:${s.size}` : null
}
export default async function EditRetry(ctx, options = {}) {
  const pending = new Map(), seen = new Map(), reads = new Map()
  const failures = failureStore(ctx.directory, options?.retryDirectory)
  function put(map,key,value,n=512) {
    map.set(key,value)
    if (map.size>n) map.delete(map.keys().next().value)
  }
  function detail(entry) {
    const pair = target(entry)
    if (!pair || !pair[1]) return ''
    try {
      const path = realpathSync(resolve(ctx.directory,pair[0]))
      const rel = relative(realpathSync(ctx.directory),path)
      if (rel.startsWith('..') || isAbsolute(rel)) return ''
      const grant = reads.get(JSON.stringify([entry.session,path]))
      if (!grant || grant!==stamp(path)) return ''
      const text = readFileSync(path,'utf8')
      return grant===stamp(path) ? diagnose(text,pair[1]) : ''
    } catch {return '无法读取当前原文，请核对路径。'}
  }
  return {
    'tool.definition':async ({toolID},out)=>{
      if (Object.hasOwn(nativeFields,toolID)) extendDefinition(toolID,out)
    },
    'tool.execute.before':async ({tool:name,sessionID:session,callID},out)=>{
      if (!['edit','apply_patch'].includes(name)) return
      const key=JSON.stringify([session,callID]), a=out.args
      expand(failures,session,name,a)
      const args=name==='edit'?{filePath:a.filePath,oldString:a.oldString,newString:a.newString,replaceAll:a.replaceAll??false}:{patchText:a.patchText}
      if (Object.values(args).some(v=>typeof v!=='string' && typeof v!=='boolean')) return
      if (Buffer.byteLength(JSON.stringify(args))<=8*1024*1024) put(pending,key,{name,session,args},16)
    },
    'tool.execute.after':async ({tool:name,sessionID:session,callID,args},result)=>{
      if (name==='read' && args?.filePath && args.offset===undefined && args.limit===undefined) {
        try {
          const path=realpathSync(resolve(ctx.directory,args.filePath))
          if (typeof result.output==='string' && result.output.includes('(End of file')) put(reads,JSON.stringify([session,path]),stamp(path))
        } catch { /* A vanished file cannot be used for diagnostics. */ }
      }
      const key=JSON.stringify([session,callID])
      pending.delete(key)
    },
    'experimental.chat.messages.transform':async (_,out)=>{
      for (const message of out.messages) {
        if (message.info.role!=='assistant') continue
        for (const [index,part] of message.parts.entries()) {
          if (part.type!=='tool' || part.state.status!=='error' || !['edit','apply_patch'].includes(part.tool)) continue
          const key=JSON.stringify([message.info.sessionID,part.callID]), error=part.state.error
          const e=pending.get(key)
          pending.delete(key)
          if (e && e.name===part.tool && validFailure(e.name,error) && !part.state.metadata?.interrupted) {
            try {
              const file=failures.save(e)
              put(seen,key,file)
            } catch (err) {
              put(seen,key,{failure:err.code??'保存失败'})
            }
          }
          const saved=seen.get(key)
          if (!saved || error.includes('编辑重试：')) continue
          // A later authorized read can make diagnostics available without changing the saved attempt.
          let extra=''
          if (!saved.failure) {
            try {
              const attempt=failures.load(message.info.sessionID,saved.id)
              extra=detail({...attempt,error})
            } catch (err) {
              if (err.message==='本会话中未找到失败记录') {seen.delete(key);continue}
              extra='无法读取失败记录，请核对缓存文件。'
            }
          }
          const note=saved.failure ? `无法保存本次参数（${saved.failure}）` :
            `直接调用 ${part.tool}，传 retryId=${saved.id} 和可选 edits 即可重试。${retryHint(part.tool)}${extra?'\n'+extra:''}\n可选：仅在不确定上次 ${part.tool} 调用传了哪些参数时查看缓存：${saved.path}`
          message.parts[index]={...part,state:{...part.state,error:`${error}\n编辑重试：${note}`}}
        }
      }
    }
  }
}
