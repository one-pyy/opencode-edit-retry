import { mkdirSync, readFileSync, writeFileSync, lstatSync } from 'node:fs'
import { homedir } from 'node:os'
import { resolve, relative, join } from 'node:path'
import { randomBytes } from 'node:crypto'

function checked(path, directory) {
  const st = lstatSync(path)
  if (directory ? !st.isDirectory() : !st.isFile() || st.nlink !== 1 || st.size > 8*1024*1024) throw Error('缓存路径无效')
  return path
}

export function failureStore(project, root = join(homedir(), '.local/state/opencode/edit-retry')) {
  function folder(session, create) {
    if (!/^[a-zA-Z0-9_-]+$/.test(session) || typeof session !== 'string') throw Error('会话无效')
    const path = join(root,session)
    for (const dir of [root,path]) {
      if (create) mkdirSync(dir,{recursive:true,mode:0o700})
      checked(dir,true)
    }
    return path
  }
  function save({name,args,session}) {
    const patch = name === 'apply_patch'
    const paths = patch ? [...args.patchText.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map(m=>m[1]) : [args.filePath]
    const label = paths.length>1 ? `multi-${paths.length}` : paths.length ? relative(project,resolve(project,paths[0])) : 'patch'
    const safe = [...label.replace(/[^\p{L}\p{N}_.-]/gu,'_')].slice(-48).join('') || 'file'
    const time = new Date().toISOString().replace(/[-:.]/g,'')
    const id = `${time}_${safe}_${randomBytes(12).toString('hex')}.${patch?'patch':'edit'}`
    const path = join(folder(session,true),id)
    const write = (dest,text)=>writeFileSync(dest,text,{flag:'wx',mode:0o600})
    if (patch) write(path,args.patchText)
    else {
      mkdirSync(path,{mode:0o700})
      write(join(path,'oldString.txt'),args.oldString)
      write(join(path,'newString.txt'),args.newString)
      write(join(path,'params.json'),JSON.stringify({filePath:args.filePath,replaceAll:args.replaceAll},null,2))
    }
    return {id,path}
  }
  function load(session,id) {
    if (!/^[0-9]{8}T[0-9]{9}Z_[\p{L}\p{N}_.-]+_[0-9a-f]{24}\.(patch|edit)$/u.test(id)) throw Error('失败编号无效')
    try {
      const path = join(folder(session,false),id)
      const read = file=>readFileSync(checked(file,false),'utf8')
      if (id.endsWith('.patch')) return {session,name:'apply_patch',args:{patchText:read(path)}}
      checked(path,true)
      const {filePath,replaceAll} = JSON.parse(read(join(path,'params.json')))
      if (typeof filePath!=='string' || typeof replaceAll!=='boolean') throw Error('缓存参数无效')
      return {session,name:'edit',args:{filePath,replaceAll,oldString:read(join(path,'oldString.txt')),newString:read(join(path,'newString.txt'))}}
    } catch (err) {
      if (err.code==='ENOENT') throw Error('本会话中未找到失败记录')
      throw err
    }
  }
  return {save,load}
}
