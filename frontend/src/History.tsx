import {useEffect, useState} from 'react'
import {ArrowRight, ChartNoAxesColumn, CopyPlus, Globe, History as HistoryIcon, Lock, RotateCcw} from 'lucide-react'
import {covers, errorMessage, isPending, predicates, request, Run, runTitle, Session, sizeLabel, sizes, Spec, stamp, visibility} from './model'

export type ViewProps={session:Session;load:(s:Spec)=>void;notice:(text:string)=>void}
const status={QUEUED:'대기',RUNNING:'실험 중',COMPLETED:'완료',CANCELLED:'취소',FAILED:'실패'}
export function description(s:Spec){
  return [sizeLabel(s.size),s.distribution==='uniform'?'균등 분포':'편중 분포',s.operation,
    ...(s.operation==='SELECT'?[predicates[s.predicate],...(s.projection?['상품 번호 최댓값 포함']:[]),s.sort==='NONE'?'정렬 없음':s.sort]:['1,000건씩 롤백']),s.repetitions+'회'].join(' · ')
}
export function identical(a:Spec,b:Spec){
  return a.size===b.size && a.operation===b.operation && a.distribution===b.distribution && a.repetitions===b.repetitions &&
    (a.operation!=='SELECT'||(a.predicate===b.predicate&&a.value===b.value&&a.sort===b.sort&&a.projection===b.projection)) && JSON.stringify(a.indexes)===JSON.stringify(b.indexes)
}
export default function History({session,load,notice}:ViewProps){
  const [runs,set]=useState<Run[]>()
  const [error,fail]=useState('')
  const [size,setSize]=useState('')
  const [sql,setSql]=useState('')
  const [index,setIndex]=useState('')
  const [selected,select]=useState<string[]>([])
  const [refresh,reload]=useState(0)
  const [busy,setBusy]=useState(false)
  useEffect(()=>{
    let alive=true,timer:number
    const get=()=>request<Run[]>('api/runs').then(r=>{
      if(!alive)return
      set(r);fail('')
      if(r.some(isPending))timer=window.setTimeout(get,2500)
    }).catch(e=>{if(alive)fail(errorMessage(e))})
    get()
    return()=>{alive=false;clearTimeout(timer)}
  },[session,refresh])
  async function publish(run:Run){
    setBusy(true)
    try{
      await request('api/runs/'+run.id+'/visibility',session,{published:!run.published},'PUT')
      notice(run.published?'비공개로 전환했어요.':'공개 링크로 결과를 볼 수 있어요.')
      reload(n=>n+1)
    }catch(e){notice(errorMessage(e))}finally{setBusy(false)}
  }
  const filtered=runs?.filter(({spec:s})=>(!size||s.size===Number(size))&&(!sql||sql===s.operation)&&
    (!index||(index==='none'?!s.indexes.length:index==='single'?s.indexes.some(c=>c.length===1):index==='cover'?s.indexes.some(c=>covers(s,c)):s.indexes.some(c=>c.length>1))))
  const reset=()=>{setSize('');setSql('');setIndex('');select([])}
  return <section className="panel records">
    {!session.admin&&<p className="records-scope">공개 결과와 이 브라우저 세션의 방문자 실험을 볼 수 있어요. 비공개 방문자 결과는 측정 완료 후 24시간까지 표시돼요.</p>}
    <div className="filters">
      <select aria-label="데이터 규모 필터" value={size} onChange={e=>setSize(e.target.value)}><option value="">전체 규모</option>{sizes.map(s=><option key={s} value={s}>{sizeLabel(s)}</option>)}</select>
      <select aria-label="SQL 유형 필터" value={sql} onChange={e=>setSql(e.target.value)}><option value="">전체 SQL</option>{['SELECT','INSERT','UPDATE'].map(s=><option key={s}>{s}</option>)}</select>
      <select aria-label="인덱스 구성 필터" value={index} onChange={e=>setIndex(e.target.value)}><option value="">전체 인덱스</option><option value="none">보조 인덱스 없음</option><option value="single">단일 인덱스 포함</option><option value="multi">복합 인덱스 포함</option><option value="cover">커버링 구성 포함</option></select>
      <button className="reset" onClick={reset}><RotateCcw/>초기화</button>
      <button className="primary compare" disabled={selected.length!==2} onClick={()=>location.hash='/results/'+selected.join('/')}><ChartNoAxesColumn/>선택 비교 ({selected.length}/2)</button>
    </div>
    {error?<div className="empty">{error}<button onClick={()=>reload(n=>n+1)}>새로고침</button></div>:
      !filtered?<div className="empty">기록을 불러오는 중…</div>:!filtered.length?
      <div className="empty"><HistoryIcon/><h2>{runs?.length?'조건에 맞는 실험이 없어요.':'아직 실험 기록이 없어요.'}</h2>
        {runs?.length?<button onClick={reset} className="outline">필터 초기화</button>:<a href="#/lab" className="text-action">실험실 열기 <ArrowRight/></a>}</div>:
      <><div className="record-summary"><b>{filtered.length}개 실험</b> 완료된 기록 두 개를 선택해 비교하세요.</div>
      {filtered.map(r=><article key={r.id} className="record">
        <input type="checkbox" aria-label={stamp(r.createdAt)+' 비교 선택'} checked={selected.includes(r.id)}
          disabled={r.status!=='COMPLETED'||(selected.length>=2&&!selected.includes(r.id))}
          onChange={e=>select(e.target.checked?[...selected,r.id]:selected.filter(id=>id!==r.id))}/>
        <a className="record-link" href={'#/results/'+r.id}>
          <small className="record-meta"><span className="visibility">{visibility(r)}</span>{stamp(r.createdAt)}<span className={'state '+r.status}>{status[r.status]} {isPending(r)&&r.progress+'%'}</span></small>
          <h3>{runTitle(r.spec)}</h3>
          <p>{description(r.spec)}</p>
          <div className="chips">{!r.spec.indexes.length&&<code>보조 인덱스 없음</code>}{r.spec.indexes.map((c,i)=><code key={i}>{i?'B':'A'} · {c.join(', ')}</code>)}</div>
        </a>
        <div className="record-actions">
          {session.admin&&r.status==='COMPLETED'&&<button className="outline" disabled={busy} onClick={()=>publish(r)}>{r.published?<><Lock/>비공개로 전환</>:<><Globe/>공개하기</>}</button>}
          <button className="outline" onClick={()=>load(r.spec)}><CopyPlus/>조건 불러오기</button>
          <a className="text-action" href={'#/results/'+r.id}>상세 보기 <ArrowRight/></a>
        </div>
      </article>)}</>}
  </section>
}
