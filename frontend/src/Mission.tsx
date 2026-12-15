import {useEffect, useMemo, useState} from 'react'
import {ArrowRight, Check, ChevronRight, FlaskConical, Info, PencilLine, Target} from 'lucide-react'
import {columns, Detail, errorMessage, isPending, Preview, request, Session, sizeLabel, Spec, stamp} from './model'
import {variantLabel} from './metrics'
import {savePrediction} from './learning'
import {CodePanel, IndexEditor} from './Experiment'
import {Traversal} from './Traversal'
import {MissionReport} from './MissionReport'
import {designAdvice, designError, Draft, editDesign, Goal, goals, missionSpec, restoreMission, sameConditions, saveMission, Submission} from './missionDesign'
import './mission.css'

function useJob(job:Submission|undefined,spec:Spec|undefined){
  const [result,set]=useState<{job:Submission;data?:Detail;error?:string}>()
  const [rev,refresh]=useState(0)
  useEffect(()=>{
    if(!job||!spec)return
    let live=true,timer=0
    const poll=async()=>{
      try{
        const data=await request<Detail>('api/runs/'+job.id)
        if(!live)return
        if(!sameConditions(data.spec,spec))throw Error('저장된 실험의 조건이 현재 설계와 다릅니다.')
        set({job,data})
        if(isPending(data))timer=window.setTimeout(poll,1600)
      }catch(e){if(live)set({job,error:errorMessage(e)})}
    }
    poll()
    return ()=>{live=false;clearTimeout(timer)}
  },[job,spec,rev])
  const {data,error}=job&&result?.job===job?result:{data:undefined,error:undefined}
  const ready=data?.status==='COMPLETED'&&data.result?data:undefined
  const pending=!!job&&!error&&(!data||isPending(data))
  const status=job&&!ready&&<div className="study-feedback" role="status">
    {error||data?.message||'실험 상태를 확인하고 있어요.'}
    {pending&&<progress value={data?.progress||0} max={100}/>}
    {error?<button className="text-action" onClick={()=>refresh(n=>n+1)}>결과 다시 확인</button>:
      <a className="text-action" href={'#/results/'+job.id}>실험 기록 열기 <ChevronRight/></a>}
  </div>
  return {pending,ready,status}
}

export function Mission({session,spec,index}:{session:Session;spec:Spec;index:number}){
  const admin=session.admin
  const [d,update]=useState(()=>restoreMission(admin,columns))
  const [local,stored]=useState(true)
  const [oracleError,fail]=useState('')
  const [busy,wait]=useState(false)
  const [preview,show]=useState<{spec:Spec;value?:Preview;error?:string}>()
  const [hint,showHint]=useState(false)
  const [remaining,limit]=useState(session.guestRemaining)
  const query=useMemo(()=>missionSpec(spec,admin,d.indexes),[spec,admin,d.indexes])
  const insert=useMemo(()=>admin?missionSpec(spec,true,d.indexes,true):undefined,[spec,admin,d.indexes])
  const invalid=designError(d.indexes)
  const read=useJob(d.read,query),write=useJob(d.write,insert)
  const waiting=busy||read.pending||write.pending
  const proposed=d.pick?d.indexes[d.pick-1]:[]
  const prompt=goals[d.aim]+' 기준으로 어떤 구성을 선택하겠어요?'
  const label=variantLabel(d.pick)+' · '+goals[d.aim]+' 우선'
  function patch(fields:Partial<Draft>){update(prev=>({...prev,...fields}))}
  useEffect(()=>{stored(saveMission(d,admin))},[d,admin])
  useEffect(()=>limit(session.guestRemaining),[session])
  useEffect(()=>{
    if(invalid||!session.csrf||d.read)return
    let live=true
    const timer=setTimeout(()=>{
      request<Preview>('api/preview'+(admin?'':'?guest=true'),session,query)
        .then(value=>{if(live)show({spec:query,value})})
        .catch(e=>{if(live)show({spec:query,error:errorMessage(e)})})
    },110)
    return ()=>{live=false;clearTimeout(timer)}
  },[query,admin,session,invalid,d.read])
  function revise(){
    patch({read:undefined,write:undefined,chosen:undefined,review:''});fail('');showHint(false)
  }
  async function run(writing=false){
    const target=writing?insert:query
    if(!target||waiting||invalid||(writing?(!read.ready||!!write.ready):!!d.read))return
    wait(true);fail('')
    try{
      const current=await request<Session>('api/session')
      if(current.admin!==admin)throw Error('로그인 상태가 변경되었어요. 화면을 새로고침해 주세요.')
      const job=await request<Submission>(admin?'api/runs':'api/guest-runs',current,target)
      if(writing)patch({write:job})
      else{
        savePrediction(job.id,{lesson:index,pick:label,prompt})
        patch({read:job})
        limit(Math.max(0,current.guestRemaining-(job.reused?0:1)))
      }
    }catch(e){fail(errorMessage(e))}
    finally{wait(false)}
  }
  return <div className="mission">
    <section className="panel learning-sheet">
      <div className="panel-head"><h2><Target/>최근 주문 100건</h2><span className="mission-tag">{admin?'관리자':'방문자'} · {sizeLabel(query.size)} · {query.repetitions}회</span></div>
      <p className="muted">42번 고객에게 주문이 몰려 있어요. 최신순으로 날짜와 금액을 돌려주면서 저장 공간과 새 주문을 넣는 비용도 고려하세요.</p>
      {d.read?<div className="mission-saved">
        <strong>내 설계 가설 · {label}</strong>
        <p>{d.reason||'비교 결과를 보고 선택을 다시 검토해 보세요.'}</p>
        {d.indexes.map((cols,i)=><code key={i}>{variantLabel(i+1)} · {cols.join(' → ')}</code>)}
        <div className="study-actions">
          {!waiting&&<button className="outline" onClick={revise}><PencilLine/>설계 다시 편집</button>}
          {read.ready&&<a className="text-action" href={'#/results/'+read.ready.id+'?lesson='+(index+1)}>조회 실행 계획과 지표 <ArrowRight/></a>}
        </div>
      </div>:<>
        <div className="mission-layout">
          <div>
            <h3>1. 비교할 인덱스 설계</h3>
            <p className="muted">A와 B를 눌러 컬럼을 고르고 순서를 바꿔 보세요. 두 설계는 각각 별도로 적용됩니다.</p>
            <fieldset disabled={busy}><IndexEditor spec={query} change={indexes=>{
              update(editDesign(d,indexes));fail('');showHint(false)
            }}/></fieldset>
            {invalid&&<p className="note warning">{invalid}</p>}
          </div>
          <div>
            <h3>2. 우선순위와 예상</h3>
            <p className="muted">가장 중요한 항목 하나와 예상 설계를 고르세요.</p>
            <div className="mission-picks" aria-label="평가 기준" role="group">{Object.entries(goals).map(([k,v])=>
              <button key={k} disabled={busy} aria-pressed={d.aim===k} onClick={()=>patch({aim:k as Goal})}>{v}</button>)}</div>
            <h4>{prompt}</h4>
            <div className="mission-picks" aria-label="예상 설계" role="group">{[[],...d.indexes].map((_,i)=>
              <button key={i} disabled={busy} aria-pressed={d.pick===i} onClick={()=>patch({pick:i})}>{variantLabel(i)}</button>)}</div>
            <label>선택한 이유 <small>선택 사항 · 이 탭에만 저장</small>
              <textarea maxLength={500} disabled={busy} value={d.reason} onChange={e=>patch({reason:e.target.value})}
                placeholder="어떤 작업을 줄일 수 있을까요? 어떤 비용이 늘어날까요?"/></label>
          </div>
        </div>
        {!invalid&&<>
          <details className="lesson-sql"><summary>실행할 SQL과 인덱스 확인</summary>
            <CodePanel preview={preview?.spec===query?preview.value:undefined} error={preview?.error}/></details>
          <details className="mission-model"><summary>내 설계로 최신 2건 찾기 · 학습용 예시</summary>
            <Traversal spec={query} focus={d.pick} reference={d.pick===0?1:0} lesson="mission"/></details>
          <p className="muted">{admin?'실습용 주문 데이터를 편중 분포 100만 건으로 준비해요. 기존 실습 데이터셋이 바뀔 수 있어요.':
            '방문자용 축소 실험 · 새 실험 '+remaining+'회 남음 · 24시간 이내 동일한 결과는 그대로 열려요.'}</p>
          {preview?.spec===query&&preview.error&&<p className="note warning">{preview.error}</p>}
          <div className="study-actions">
            <button className="primary" disabled={busy||!session.csrf||preview?.spec!==query||!preview.value} onClick={()=>run()}><FlaskConical/>{busy?'요청 중':'Oracle 조회 실험'}</button>
            <button className="outline" onClick={()=>showHint(!hint)}><Info/>{hint?'설계 해설 닫기':'실행 없이 설계 검토'}</button>
          </div>
          {hint&&<div className="study-feedback"><strong>설계 검토 · {variantLabel(d.pick)} · 실측 전 가설</strong>
            <p>{designAdvice(proposed)}</p><p>주문을 추가할 때는 보조 인덱스마다 새 키도 반영해야 해요. 실제 시간과 저장 용량은 측정 후 확인하세요.</p></div>}
        </>}
      </>}
      {read.status}
      {!read.ready&&oracleError&&<p className="note warning" role="alert">{oracleError}</p>}
      {read.ready&&<small className="muted">{d.read?.reused?'24시간 이내 같은 조건의 결과를 다시 사용했어요. ':''}{stamp(read.ready.createdAt)}</small>}
    </section>
    {read.ready&&<>
      <MissionReport detail={read.ready} write={write.ready} pick={d.pick} aim={d.aim} chosen={d.chosen} onSelect={chosen=>patch({chosen})}/>
      {admin&&<section className="panel learning-sheet">
        <h2><FlaskConical/>같은 설계로 삽입 비용 측정</h2>
        <p className="muted">같은 분포와 인덱스별로 1,000건씩 INSERT를 10회 측정하고 매회 롤백합니다. 삽입 후 변화량은 위 보고서에 표시됩니다.</p>
        {write.status}
        {oracleError&&<p className="note warning" role="alert">{oracleError}</p>}
        <div className="study-actions">{write.ready?<a className="outline" href={'#/results/'+write.ready.id}>삽입 측정 결과 <ArrowRight/></a>:
          <button className="outline" disabled={waiting} onClick={()=>run(true)}>INSERT 추가 실험</button>}</div>
      </section>}
      <section className="panel learning-sheet">
        <h2><Check/>나의 최종 제안</h2>
        <label>측정 근거와 감수할 비용을 한 문장으로 정리해 보세요.
          <textarea value={d.review} onChange={e=>patch({review:e.target.value})} maxLength={700}
            placeholder="어떤 설계를 추천하나요? 정렬, 읽기, 저장 공간 중 결정에 영향을 준 근거를 적어 보세요."/></label>
        <p className="muted">이 메모는 현재 브라우저 탭에만 보관됩니다. 조회와 쓰기 결과를 구분해 설명해 보세요.</p>
      </section>
    </>}
    {!local&&<p className="note warning">저장이 차단된 브라우저입니다. 페이지를 떠나면 설계와 메모가 사라질 수 있어요.</p>}
    <div className="study-actions next-action"><a href="#/learn/mission/quiz" className="primary">종합 확인 퀴즈 <ArrowRight/></a></div>
  </div>
}
