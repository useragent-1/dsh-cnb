import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { createAssistant } from '../lib/assistant.js'
const home=mkdtempSync(join(tmpdir(),'dsh-legacy-cleanup-'))
const originalFetch=globalThis.fetch
const owner='acc-aabbccdd', org='team'
let yaml, number=0
const turns=[]
const api={
  myGroups:async()=>[{path:org}],createRepo:async()=>{},
  repo:async()=>({visibility_level:'Private'}),
  fileAt:async(r,path)=>({text:path==='DSH-MEMORY.md'?'memory fixture':yaml}),
  workspaces:async({slug})=>({items:[{slug,branch:'main',status:'running',business_id:'demo',sn:'old-env'}]}),
  workspaceDetail:async()=>({}),
}
const host={home,web:'https://cnb.cool',owner:async()=>owner,context:async()=>({owner,api}),
  write:async({files})=>{yaml=files[0].content;return{sn:'config',status:'success'}}}
try{
  globalThis.fetch=async(url,options)=>{
    const u=new URL(url)
    if(u.origin==='https://demo-8088.cnb.run'){
      if(u.pathname==='/api/auth/login')return Response.json({access_token:'fake'})
      if(u.pathname==='/api/agents')return Response.json([{owner_username:'dsh',user_id:2,agent_id:'don'}])
      if(u.pathname.endsWith('/threads'))return Response.json({thread_id:'thread-'+(++number)})
      if(u.pathname.endsWith('/history'))return Response.json({thread_id:u.pathname.split('/').at(-2),last_turn:{id:'old',status:'done'},turn_active:false,messages:[]})
      assert.fail('unexpected route')
    }
    if(u.pathname.endsWith('/credentials'))return Response.json({username:'mock',password:'mock'})
    if(u.pathname.endsWith('/poll'))return Response.json({phase:'ready'})
    if(u.pathname.endsWith('/turn')){turns.push(JSON.parse(options.body));return Response.json({status:'succeeded',reply:'historical reply'})}
    assert.fail('unexpected route')
  }
  let assistant=createAssistant(host)
  const op=(name,args={})=>assistant.operations['assistant.'+name]({owner,org,...args})
  const {defaults}=await op('state')
  await op('configure',{...defaults,keepAlive:false})
  for(let i=0;i<100;i++){await setImmediate();if(!(await op('state')).space.busy)break}
  await assistant.pollOctop()
  const first=await op('send',{text:'historical question',channel:'cloud'})
  const id=first.space.threads[0].id
  const file=join(home,'dsh-cnb','assistant',owner+'.json')
  const data=JSON.parse(readFileSync(file,'utf8'))
  const seeded=data.spaces[0]
  seeded.workRules={preset:'default',text:'DORMANT-PRIVATE-PREFERENCE'}
  seeded.workRuleBackups=[{text:'DORMANT-BACKUP',preset:'default'}]
  seeded.workRuleDeliveries={cloud:{state:'accepted'}}
  seeded.threads[0].turns[0].rulesRevision='prior-rule'
  writeFileSync(file,JSON.stringify(data))
  assistant=createAssistant(host)
  assert.equal(assistant.operations['assistant.workRules'],undefined)
  assert.equal(assistant.operations['assistant.workRulesRollback'],undefined)
  const state=(await op('state')).space
  for(const field of ['workRules','workRuleBackups','workRuleDeliveries'])assert.ok(!Object.hasOwn(state,field))
  assert.equal(state.memory,'memory fixture')
  assert.equal(state.threads[0].turns[0].text,'historical question')
  assert.equal(state.threads[0].turns[0].reply,'historical reply')
  await assistant.pollOctop()
  const next=await op('send',{thread:id,text:'next question',channel:'cloud'})
  assert.notEqual(turns[0].remote,turns[1].remote)
  assert.match(turns[1].text,/historical question/)
  assert.match(turns[1].text,/historical reply/)
  assert.doesNotMatch(turns[1].text,/DORMANT-|用户工作偏好/)
  assert.equal(next.space.threads[0].id,id)
  assert.equal(next.space.threads[0].turns.length,2)
  const disk=JSON.parse(readFileSync(file,'utf8')).spaces[0]
  assert.equal(disk.workRuleBackups[0].text,'DORMANT-BACKUP')
  console.log('assistant legacy cleanup OK · dormant data private, old transcript retained, no rule injection or remote context reuse')
}finally{globalThis.fetch=originalFetch;rmSync(home,{recursive:true,force:true})}
