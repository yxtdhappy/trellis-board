import { createRoot } from 'react-dom/client'
import { useState } from 'react'
import '@/index.css'
import { AppProviders } from '@/app/providers'
import { ProjectEntry, type ProjectEntryProps } from '@/components/layout/project-rail/ProjectEntry'
import { PreferencesDialog } from '@/features/settings/PreferencesDialog'
const branch='fix/B72611-redundant-null-validation-and-workflowTaskParamMapper-regression-check'
const project={id:'qa',name:'mdp-backend-service-with-long-project-name',activeTaskCount:1024,taskSpaces:[{id:'space',projectId:'qa',branchName:branch,status:'active',revision:1,indexedRevision:1,canManage:true,listenerState:'online' as const,onlineListenerCount:8,approvedBindingCount:8,boardActiveTaskCount:1024},{id:'empty',projectId:'qa',branchName:'feature/zero',status:'active',revision:1,indexedRevision:1,boardActiveTaskCount:0}]}
function QA(){
 const [open,setOpen]=useState(false),[events,setEvents]=useState<string[]>([])
 const log=(name:string)=>()=>setEvents(list=>[...list,name])
 const props:ProjectEntryProps={project,current:'qa',currentTaskSpace:'space',worktreeStatuses:new Map(),
  associations:new Map([['space',{projectId:'qa',taskSpaceId:'space',repoPath:'C:/qa',displayName:'QA',branchName:branch,teamId:null,status:'approved',readOnly:false,lastErrorCode:null,lastError:null,liveSyncStatus:'ready',liveSyncError:null,deferredCount:2,deferredTaskDirs:['a','b'],ownershipPausedCount:0,ownershipPausedTaskDirs:[],ownershipPendingCount:0,ownershipPendingTaskDirs:[],pendingUploadCount:0,pendingUploadTaskDirs:[],pendingUploadRetrying:false,pendingRejectedCount:0,pendingRejectedTaskDirs:[],conflictPendingCount:0,conflictPendingTaskDirs:[],detachPending:false,initialReviewPending:false}]]),
  inspectingProject:false,ownershipInboxOpen:false,detachingTaskSpace:null,syncingDeferredTaskSpace:null,invoke:async()=>({}),
  onStartOnboarding:log('onboarding'),onRebindBranch:log('rebind'),onSelect:log('project'),onSelectTaskSpace:log('branch'),onSelectOwnershipInbox:log('inbox'),onOpenConflicts:log('conflicts'),onOpenInitialReview:log('review'),onSyncDeferred:log('upload'),onDetach:log('detach'),onListener:log('listener'),onOwnership:log('ownership'),onQuickAgent:log('agent'),onOpenCompanySpec:log('spec')}
 return <><button onClick={()=>setOpen(true)}>偏好设置</button><aside className="w-58 border-r border-border bg-sidebar px-2.5 py-3.5"><ProjectEntry {...props}/></aside><output>{events.join(',')}</output><PreferencesDialog open={open} onOpenChange={setOpen}/></>
}
createRoot(document.getElementById('root')!).render(<AppProviders><QA/></AppProviders>)
