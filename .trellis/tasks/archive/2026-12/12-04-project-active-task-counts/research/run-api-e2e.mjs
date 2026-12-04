import fs from 'node:fs'
import path from 'node:path'
import readline from 'node:readline'
import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
const { createTeamRuntime } = await import(pathToFileURL(path.resolve('packages/server/team/http.js')))
const { createUser } = await import(pathToFileURL(path.resolve('packages/server/team/auth.js')))
const { createTaskSnapshotService } = await import(pathToFileURL(path.resolve('packages/server/team/task-snapshot-service.js')))
const root = 'C:/projects/_trellis-board-e2e/project-active-task-counts'
const dataDir = path.join(root, `server-${Date.now()}`)
fs.mkdirSync(dataDir, {recursive:true})
const origin = 'http://127.0.0.1:4399'
const events = []
const logger = Object.fromEntries(['info','warn','error'].map(level => [level, (...args) => {
  fs.appendFileSync(path.join(dataDir,'server.log'), JSON.stringify({level,args})+'\n')
}]))
const runtime = await createTeamRuntime({config:{mode:'team', bindHost:'127.0.0.1',port:4399,
  publicUrl:new URL(origin),publicOrigin:origin,sessionTtlMs:43200000,agentStaleMs:60000,
  cookieSecure:false, trustProxy:false,allowLocalGitRemotes:false},
  databaseFile:path.join(dataDir,'board.sqlite'), dataDir,logger,requireAdmin:false,enablePolling:false})
const db=runtime.db, now=new Date().toISOString()
db.prepare("INSERT INTO team(id,name,slug,status,created_at,updated_at) VALUES('qa-team','验收团队','qa-team','active',?,?)").run(now,now)
const user=await createUser(db,{username:'badge-qa',displayName:'徽标验收',password:'BadgeQA123!',systemAdmin:true,mustChangePassword:false})
await createUser(db,{username:'badge-outsider',displayName:'无权限账号',password:'BadgeQA123!',systemAdmin:false,mustChangePassword:false})
db.prepare("INSERT INTO team_member(team_id,user_id,role,created_at,updated_at) VALUES('qa-team',?,'member',?,?)").run(user.id,now,now)
db.prepare(`INSERT INTO agent_device(id,user_id,device_name,platform,agent_version,protocol_version,credential_hash,status,last_seen_at,created_at)
 VALUES('qa-agent',?,'验收设备','win32','0.5.29',3,'fixture-credential','active',?,?)`).run(user.id,now,now)
db.prepare('INSERT INTO sync_active_agent(user_id,agent_id,updated_at) VALUES(?,?,?)').run(user.id,'qa-agent',now)
const spaces = runtime.services.taskSpaces
const attach=(repo,branch,key)=>spaces.attach(user.id,'qa-agent',{remoteUrl:`https://example.com/qa/${repo}.git`,branchName:branch,displayName:repo,
 teamId:'qa-team',developerId:'badge-qa',localRepoKey:key.repeat(64)})
const main=attach('mdp-backend-service-with-long-project-name','main','a')
const feature=attach('mdp-backend-service-with-long-project-name','fix/B72611-redundant-null-validation-and-workflowTaskParamMapper-regression-check','b')
const empty=attach('mdp-backend-service-with-long-project-name','feature/no-active-tasks','c')
const second=attach('empty-project','main','d')
let tick=Date.now()
const snapshots=createTaskSnapshotService({db,taskSpaces:spaces,now:()=>new Date(tick+=1100)})
const put=(space,id,seq,fields={})=>snapshots.applyChanges({id:'qa-agent',userId:user.id},space.id,{batchId:`batch-${space.id}-${seq}`,clientSequence:seq,
 files:[{path:`.trellis/tasks/12-04-${id}/task.json`,baseSha256:null,content:JSON.stringify({id,title:`验收任务 ${id}`,description:'项目与分支徽标',status:'planning',assignee:'badge-qa',creator:'badge-qa',priority:'P2',branch:space.branchName,...fields})},
 {path:`.trellis/tasks/12-04-${id}/prd.md`,baseSha256:null,content:'# 验收任务\n\n## Requirements\n- 验证数字\n\n## Acceptance Criteria\n- [ ] 完成\n'}]})
for(let i=0;i<105;i++) put(main.taskSpace,`main-${i}`,i+1,{status:['planning','in_progress','completed'][i%3]})
for(let i=0;i<3;i++) put(feature.taskSpace,`feature-${i}`,i+1)
await runtime.services.taskSpaceIndex.materializeNow(main.taskSpace.id)
await runtime.services.taskSpaceIndex.materializeNow(feature.taskSpace.id)
runtime.server.on('request',(req,res)=>res.on('finish',()=>{
 const event={method:req.method,url:req.url,status:res.statusCode,requestId:res.getHeader('x-request-id')}
 events.push(event);fs.appendFileSync(path.join(dataDir,'http.log'),JSON.stringify(event)+'\n')
}))
await runtime.start()
async function login(username){const r=await fetch(origin+'/api/auth/login',{method:'POST',headers:{'content-type':'application/json',origin},body:JSON.stringify({username,password:'BadgeQA123!'})});assert.equal(r.status,200);return r.headers.get('set-cookie').split(';')[0]}
const cookie=await login('badge-qa')
async function get(url,headers={}){const r=await fetch(origin+url,{headers:{cookie,...headers}});return {status:r.status,etag:r.headers.get('etag'),body:r.status===304?null:await r.json(),requestId:r.headers.get('x-request-id')}}
const before=await get('/api/team/status')
const project=before.body.projects.find(p=>p.id===main.project.id)
assert.equal(project.activeTaskCount,108)
assert.equal(project.taskSpaces.find(s=>s.id===feature.taskSpace.id).boardActiveTaskCount,3)
assert.equal(project.taskSpaces.find(s=>s.id===empty.taskSpace.id).boardActiveTaskCount,0)
assert.equal(before.body.projects.find(p=>p.id===second.project.id).activeTaskCount,0)
const page=await get(`/api/tasks/query?projectIds=${main.project.id}&limit=100`)
assert.equal(page.body.total,108);assert.equal(page.body.tasks.length,100)
assert.equal((await get('/api/team/status',{'if-none-match':before.etag})).status,304)
const noAccess=await fetch(origin+'/api/team/status',{headers:{cookie:await login('badge-outsider')}})
assert.deepEqual((await noAccess.json()).projects,[])
const filtered=await get('/api/tasks/query?q=no-matches&scope=mine');assert.equal(filtered.body.total,0)
assert.equal((await get('/api/team/status')).body.projects.find(p=>p.id===main.project.id).activeTaskCount,108)
const emit=()=>{runtime.services.taskSpaceIndex.incrementQueryRevision();runtime.services.boardEvents.publish({revision:runtime.services.taskSpaceIndex.queryRevision()})}
db.prepare('UPDATE sync_task_index SET archived=1 WHERE task_space_id=?').run(feature.taskSpace.id);emit()
const after=await get('/api/team/status',{'if-none-match':before.etag});assert.equal(after.status,200)
assert.equal(after.body.projects.find(p=>p.id===main.project.id).activeTaskCount,105)
assert.equal(after.body.projects.find(p=>p.id===main.project.id).taskSpaces.find(s=>s.id===feature.taskSpace.id).boardActiveTaskCount,0)
db.prepare('UPDATE sync_task_index SET archived=0 WHERE task_space_id=?').run(feature.taskSpace.id);emit()
const topology={pid:process.pid,startedAt:now,origin,dataDir,main,feature,empty,second}
fs.writeFileSync(path.join(root,'topology.json'),JSON.stringify(topology,null,2))
fs.writeFileSync(new URL('./api-e2e-results.json',import.meta.url),JSON.stringify({topology,passed:true,checks:['project=108','main=105','branch=3','empty=0','page=100,total=108','ETag304','no permission: empty','filters independent','archived branch=0,project=105','ETag changes'],requests:events},null,2))
console.log('READY '+JSON.stringify({origin,dataDir,pid:process.pid,projectId:main.project.id,branchId:feature.taskSpace.id}))
readline.createInterface({input:process.stdin}).on('line',async line=>{
 if(line==='quit'){await runtime.stop();process.exit(0)}
 if(line==='archive'||line==='restore') {db.prepare('UPDATE sync_task_index SET archived=? WHERE task_space_id=?').run(line==='archive'?1:0,feature.taskSpace.id);emit();console.log('UPDATED '+line)}
})
