import {lazy, Suspense, useCallback, useEffect, useRef, useState} from 'react'
import {createRoot} from 'react-dom/client'
import {ArrowRight, BookOpen, ChartNoAxesColumn, FlaskConical, Github, History as HistoryIcon, LogOut, X} from 'lucide-react'
import {base, errorMessage, guestSpec, initial, LabMode, request, Session, Spec} from './model'
import Experiment from './Experiment'
import type {FollowUp} from './learning'
import Learn from './Learn'
import 'pretendard/dist/web/variable/pretendardvariable.css'
import './style.css'
import './learning.css'
import './mission.css'
const Results = lazy(()=>import('./Results'))
const History = lazy(()=>import('./History'))

const anonymous:Session={admin:false,loginEnabled:false,csrf:'',csrfHeader:'',guestLimit:3,guestRemaining:3}
const pages=[
  {id:'learn',label:'학습하기',icon:BookOpen,title:'인덱스 학습',subtitle:''},
  {id:'lab', label:'자유 실험',icon:FlaskConical,title:'인덱스 실험실',subtitle:'조회 조건과 인덱스 구성을 바꿔가며 Oracle의 성능 차이를 확인하세요.'},
  {id:'results',label:'결과 비교',icon:ChartNoAxesColumn,title:'결과 비교',subtitle:'같은 SQL을 서로 다른 인덱스로 실행한 결과를 비교하세요.'},
  {id:'history',label:'실험 기록',icon:HistoryIcon,title:'실험 기록',subtitle:'이전 실험을 찾아 비교하거나 실험실에서 조건을 다시 불러오세요.'}
]
function Dialog({kind,close,session,visit}:{kind:'guide'|'login';close:()=>void;session:Session;visit:()=>void}){
  const ref=useRef<HTMLDialogElement>(null)
  useEffect(()=>{ref.current?.showModal();return ()=>ref.current?.close()},[])
  return <dialog ref={ref} onCancel={close} onClick={e=>{if(e.target===ref.current)close()}} aria-labelledby="dialog-title">
    <div className="modal-body">
      <button className="close" aria-label="닫기" onClick={close}><X/></button>
      {kind==='guide'?<>
        <h2 id="dialog-title"><BookOpen/>실험 가이드</h2>
        <ol className="guide-list">
          <li><b>시나리오를 고르세요.</b><p>{session.admin?'처음이라면 고객별 주문 조회로 시작하세요. 주문 수와 분포를 바꾸면 조건에 해당하는 행 수도 달라집니다.':'방문자 실험에서는 로그인 없이 주문 10만 건을 SELECT로 5회 측정합니다. 전체 SQL 미리보기에서는 대용량 데이터와 쓰기 작업도 설계할 수 있어요.'}</p></li>
          <li><b>인덱스 A와 B를 편집하세요.</b><p>왼쪽의 컬럼 이름을 눌러 추가하거나 순서를 바꿀 수 있어요. 기준은 기본키만 있는 테이블입니다. 보조 인덱스는 하나씩 따로 적용합니다.</p></li>
          <li><b>SQL과 탐색 경로를 살펴보세요.</b><p>작은 예시 데이터에서 한 단계씩 재생해 원본 테이블을 다시 읽는지 확인하세요. 실제 Oracle이 선택한 연산은 결과의 실행 계획에서 확인하세요.</p></li>
          <li><b>실제 측정값을 비교하세요.</b><p>준비 실행 2회를 제외한 실행 시간과 논리적 읽기, 인덱스 크기를 확인하세요. {!session.admin&&'방문자 측정은 IP당 최근 1시간에 '+session.guestLimit+'회까지 가능하고, 같은 조건의 기존 결과를 열면 횟수를 쓰지 않아요.'}</p></li>
        </ol>
        <a className="primary" href="#/learn" onClick={close}>20단계 학습하기 <ArrowRight/></a>
        {!session.admin&&<button className="text-action" onClick={visit}>방문자 실험 열기 <ArrowRight/></button>}
        <a className={session.admin?'primary':'text-action'} href="#/history" onClick={close}>실험 기록 보기 <ArrowRight/></a>
      </>:<>
        <h2 id="dialog-title"><Github/>관리자 로그인</h2>
        <p>GitHub 로그인은 대용량·쓰기 실험과 결과 공개를 관리하는 용도예요. 방문자는 로그인 없이 10만 건의 주문으로 인덱스를 직접 비교할 수 있어요.</p>
        {session.loginEnabled?<a className="primary" href={base+'oauth2/authorization/github'}>GitHub로 계속하기 <ArrowRight/></a>:<p className="note">이 환경에서는 관리자 로그인이 설정되지 않았어요.</p>}
        <button onClick={visit} className="text-action">로그인 없이 방문자 실험 열기 <ArrowRight/></button>
      </>}
    </div>
  </dialog>
}

function App(){
  const [route,routeTo]=useState(location.hash)
  const [path,query]=route.split('?')
  const [,name,id,other]=path.split('/')
  const lessonNumber=Number(new URLSearchParams(query).get('lesson'))
  const page=pages.find(p=>p.id===name)||pages[0]
  const [session,setSession]=useState(anonymous)
  const [spec,setSpec]=useState<Spec>(initial)
  const [visitorSpec,setVisitorSpec]=useState<Spec>(()=>guestSpec(initial))
  const [visitorMode,setVisitorMode]=useState<'preview'|'guest'>('guest')
  const [follow,setFollow]=useState<FollowUp>()
  const [reusedId,setReusedId]=useState<string>()
  const mode:LabMode=session.admin?'admin':visitorMode
  const [modal,open]=useState<'guide'|'login'|null>(null)
  const [message,setMessage]=useState('')
  const [offline,setOffline]=useState(false)
  const notice=useCallback((message:string)=>setMessage(message),[])
  const refresh=useCallback(()=>request<Session>('api/session').then(s=>{setSession(s);setOffline(false)}).catch(()=>setOffline(true)),[])
  useEffect(()=>{
    refresh()
    if(new URLSearchParams(location.search).get('login')==='denied'){
      notice('로그인하지 못했어요. 등록된 GitHub 관리자 계정을 확인하세요.')
      history.replaceState(null,'',location.pathname+location.hash)
    }
    const nav=()=>{
      routeTo(location.hash);window.scrollTo(0,0);open(null)
      if(!location.hash||location.hash==='#/lab'||location.hash.startsWith('#/learn/'))refresh()
    }
    window.addEventListener('hashchange',nav)
    return ()=>window.removeEventListener('hashchange',nav)
  },[notice,refresh])
  useEffect(()=>{document.title=page.title+' · Index Lab'},[page])
  useEffect(()=>{if(message){const t=setTimeout(()=>notice(''),4800);return ()=>clearTimeout(t)}},[message,notice])
  const visit=()=>{setVisitorMode('guest');location.hash='/lab';open(null)}
  const load=(design:Spec,followUp?:FollowUp)=>{
    setFollow(followUp)
    if(session.admin)setSpec(design)
    else if(design.operation==='SELECT'&&design.size===100000&&design.repetitions===5){
      setVisitorSpec(guestSpec(design));setVisitorMode('guest')
    }else{
      setSpec(design);setVisitorMode('preview')
    }
    location.hash='/lab';notice('실험 조건을 불러왔어요.')
  }
  const submitResult=(id:string,reused:boolean,compare?:string)=>{
    setReusedId(reused?id:undefined)
    setFollow(undefined)
    location.hash='/results/'+id+(compare&&compare!==id?'/'+compare:'')
  }
  async function logout(){
    try{await request('logout',session);setSession(anonymous);setReusedId(undefined);setFollow(undefined);visit();await refresh();notice('로그아웃했어요.')}
    catch(e){notice(errorMessage(e));refresh()}
  }
  return <>
    <header><div className="shell top">
      <a href="#/learn" className="brand"><img src={base+'mark.svg'} alt=""/>Index Lab</a>
      <nav>{pages.map(p=><a key={p.id} href={'#/'+p.id} aria-current={page.id===p.id?'page':undefined}><p.icon/>{p.label}</a>)}</nav>
      <button className="login" onClick={()=>session.admin?logout():open('login')}>{session.admin?<LogOut/>:<Github/>}{session.admin?'로그아웃':'관리자 로그인'}</button>
    </div></header>
    <main className="shell">
      {offline&&<div className="note warning">서버에 연결할 수 없어요. <button onClick={refresh}>다시 연결</button></div>}
      {page.id!=='learn'&&<div className="title-row"><div><h1>{page.title}</h1><p>{page.subtitle}</p></div>
        <button className="outline guide" onClick={()=>open('guide')}><BookOpen/>실험 가이드</button>
      </div>}
      <Suspense fallback={<div className="empty">화면을 불러오는 중…</div>}>
        {page.id==='learn'?<Learn id={id} section={other} session={session} load={load} notice={notice}/>:
        page.id==='lab'?<Experiment follow={follow} clearFollow={()=>setFollow(undefined)} spec={mode==='guest'?visitorSpec:spec} update={mode==='guest'?setVisitorSpec:setSpec}
          session={session} mode={mode} changeMode={setVisitorMode} usePreview={()=>{setVisitorSpec(guestSpec(spec));visit()}}
          onSubmit={submitResult} notice={notice}/>:
        page.id==='history'?<History session={session} load={load} notice={notice}/>:
        <Results key={route+session.admin} id={id} other={other} lessonIndex={lessonNumber>0?lessonNumber-1:undefined} reusedId={reusedId} session={session} load={load} notice={notice}/>}
      </Suspense>
    </main>
    {modal&&<Dialog kind={modal} close={()=>open(null)} session={session} visit={visit}/>}
    {message&&<div className="toast" role="status">{message}<button onClick={()=>notice('')} aria-label="알림 닫기"><X/></button></div>}
  </>
}
createRoot(document.getElementById('root')!).render(<App/>)
