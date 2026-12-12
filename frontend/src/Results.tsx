import {useEffect, useState} from 'react'
import {ArrowRight, ChartNoAxesColumn, CircleAlert, Clock3, CopyPlus, Cpu, Database, GitFork, Globe, HardDrive, Lightbulb, Link2, Lock, RotateCcw, Square} from 'lucide-react'
import {Detail, errorMessage, isPending, request, Run, runTitle, stamp, Step, Variant, visibility} from './model'
import {description, identical, ViewProps} from './History'
import {Bars, CPU} from './Charts'
import {CodePanel} from './Experiment'
import {delta, format, groups, metrics, number, value, variantLabel} from './metrics'

const icons=[Clock3,Cpu,Database,HardDrive]
const keys=Object.keys(metrics).slice(0,4)
const estimated=(v:Variant)=>v.planText?.startsWith('[EXPLAIN PLAN]')||false
function evidence(detail:Detail,v:Variant){
  const m=v.metrics
  const notes=v.insights.filter(line=>!line.startsWith('실제 실행 계획을 확인할 수 없어'))
  if(detail.spec.operation==='SELECT'&&m.selectivity!=null){
    notes.unshift('전체 '+number(detail.spec.size)+'건 중 '+number(m.selectivity*detail.spec.size/100,0)+'건이 조건과 일치했습니다 ('+format('selectivity',m.selectivity)+').')
  }
  if(estimated(v)){
    const idx=v.plan.find(s=>s.objectName===(detail.guest?'LAB_GUEST_IDX':'LAB_TRIAL_IDX'))
    const table=v.plan.find(s=>s.operation.includes('TABLE ACCESS'))
    if(idx)notes.push('예상 계획은 '+idx.operation+'으로 인덱스를 읽고 '+(table?'ROWID를 따라 주문 테이블을 다시 읽는 경로입니다.':'테이블 접근을 생략하는 경로입니다.'))
    else if(table?.operation.includes('FULL'))notes.push('예상 계획은 주문 테이블 전체 스캔입니다.'+(v.columns.length?' 선택도와 선두 컬럼이 조회 조건에 맞는지 살펴보세요.':''))
  }
  if(v.columns.length&&m.indexBytes!=null&&m.createMs!=null)
    notes.push('이 인덱스는 '+format('indexBytes',value('indexBytes',m.indexBytes))+'를 차지하고 생성에 '+format('createMs',m.createMs)+'가 걸렸습니다.')
  return notes.length?notes:['관측된 지표가 부족해 접근 방식을 판단할 수 없어요.']
}
function Plan({v,reference,title}:{v:Variant;reference?:Variant;title:string}){
  const before=reference?.plan||[]
  const compare=reference&&estimated(reference)===estimated(v)&&before.length>0&&v.plan.length>0
  const same=(a:Step,b:Step)=>a.operation===b.operation&&a.objectName===b.objectName
  function branch(step:Step){
    const children=v.plan.filter(x=>x.parentId===step.id&&x.id!==step.id)
    return <li key={step.id}>
      <div className={compare&&!before.some(b=>same(b,step))?'changed':''}>
        <b>{step.operation}</b>{step.objectName&&<code>{step.objectName}</code>}
        <small>예상 {number(step.estimatedRows)} · 실제 {number(step.actualRows)} · 비용 {number(step.cost)}</small>
      </div>
      {!!children.length&&<ul>{children.map(branch)}</ul>}
    </li>
  }
  const removed=compare?before.filter(b=>!v.plan.some(s=>same(b,s))):[]
  return <div className="plan">
    <h3>{title}<span>{!v.plan.length?'측정 불가':estimated(v)?'예상 계획 · EXPLAIN PLAN':'실제 실행 계획'}</span></h3>
    <code>{v.columns.join(' → ')||'보조 인덱스 없음'}</code>
    {v.plan.length?<ul className="plan-list">{v.plan.filter(s=>!v.plan.some(x=>x.id!==s.id&&x.id===s.parentId)).map(branch)}</ul>:<p className="unavailable">실행 계획 측정 불가</p>}
    {!!removed.length&&<p className="muted">기준에서 사라진 연산 · {removed.map(s=>s.operation).join(', ')}</p>}
    {v.planText&&<details><summary>{estimated(v)?'예상 계획 원문':'DBMS_XPLAN 원문'}</summary><pre>{v.planText}</pre></details>}
  </div>
}
function Analysis({detail,admin}:{detail:Detail;admin:boolean}){
  const result=detail.result!
  const [which,pick]=useState(Math.min(result.variants.length-1,1))
  const variants=result.variants
  const v=variants[which]
  return <>
    <div className="split-analysis">
      <section className="panel analysis">
        <div className="panel-head"><h2><GitFork/>실행 계획 비교</h2>
          {variants.length>2&&<div className="mini-tabs">{variants.slice(1).map((_,i)=>
            <button key={i} aria-pressed={which===i+1} onClick={()=>pick(i+1)}>{variantLabel(i+1)}</button>)}</div>}
        </div>
        <p className="muted">변경된 연산을 보라색으로 표시합니다. 예상·실제는 각 단계가 처리한 행 수입니다.</p>
        <div className="plans">
          <Plan v={variants[0]} title="기준"/>
          {which>0&&<Plan v={v} reference={variants[0]} title={variantLabel(which)}/>}
        </div>
      </section>
      <CPU detail={detail} admin={admin}/>
    </div>
    <section className="panel analysis insights">
      <h2><Lightbulb/>성능 변화 해설</h2>
      <p className="muted">실험 전 예상 · {result.preview.expectation}</p>
      {variants.map((item,i)=><div key={i}><strong>{variantLabel(i)}</strong>
        <ul>{evidence(detail,item).map((line,j)=><li key={j}>{line}</li>)}</ul></div>)}
      {!!result.warnings.length&&<div className="note warning"><CircleAlert/><div>{result.warnings.map((w,i)=><p key={i}>{w}</p>)}</div></div>}
    </section>
    <CodePanel preview={result.preview}/>
  </>
}
function Comparison({details,admin}:{details:Detail[];admin:boolean}){
  const [metric,setMetric]=useState('wallMs')
  const [group,setGroup]=useState('실행 성능')
  const [tab,setTab]=useState(0)
  const [focus,setFocus]=useState(1)
  const multi=details.length>1
  const items=details.flatMap((d,j)=>d.result!.variants.map((v,i)=>({v,label:(multi?(j?'② ':'① '):'')+variantLabel(i),base:d.result!.variants[0]})))
  const item=items[Math.min(focus,items.length-1)]
  const [label,unit,help]=metrics[metric]
  return <>
    <section className="panel analysis breakdown">
      <div className="panel-head"><h2><ChartNoAxesColumn/>주요 지표</h2>
      <select aria-label="주요 지표의 비교 대상" value={Math.min(focus,items.length-1)} onChange={e=>setFocus(Number(e.target.value))}>
        {items.map((x,i)=><option key={i} value={i}>{x.label} · {x.v.columns.join(', ')||'보조 인덱스 없음'}</option>)}</select></div>
      <div className="kpis">{keys.map((k,i)=>{
        const Icon=icons[i],n=value(k,item.v.metrics[k]),ref=value(k,item.base.metrics[k])
        return <button aria-pressed={metric===k} key={k} onClick={()=>setMetric(k)}>
          <span><Icon/>{metrics[k][0]}</span>
          <b>{format(k,n)}</b>
          <small className={n!=null&&ref!=null&&n<ref?'better':''}>{n==null?'권한 또는 수집 상태 확인':item.v===item.base?'비교 기준':ref==null?'기준 측정 불가':'기준 대비 '+delta(k,ref,n)}</small>
        </button>
      })}</div>
      <div className="panel-head chart-title"><h3>{label}{unit&&' ('+unit+')'}</h3>
        <select aria-label="비교할 지표" value={metric} onChange={e=>setMetric(e.target.value)}>{Object.entries(metrics).map(([k,[name]])=><option key={k} value={k}>{name}</option>)}</select></div>
      <p className="muted">{help}</p>
      {metric!=='planHash'&&items.some(x=>x.v.metrics[metric]!=null)?
        <Bars values={items.map(x=>value(metric,x.v.metrics[metric]))} labels={items.map(x=>x.label)} format={n=>format(metric,n)}/>:
        <div className="legend">{items.map((x,i)=><span key={i}>{x.label} · {format(metric,x.v.metrics[metric])}</span>)}</div>}
      <div className="legend">{items.map(({v,label},i)=><span key={i}><b>{label}</b> {v.columns.join(' → ')||'보조 인덱스 없음'}</span>)}</div>
    </section>
    <section className="panel analysis detailed">
      <h2>상세 분석</h2>
      <div className="group-tabs">{[...Object.keys(groups),'회차별 시간'].map(k=><button key={k} aria-pressed={group===k} onClick={()=>setGroup(k)}>{k}</button>)}</div>
      <div className="table-wrap"><table><thead><tr><th>{group==='회차별 시간'?'실행 순서':'지표'}</th>{items.map((x,i)=><th key={i}>{x.label}</th>)}</tr></thead>
      <tbody>{groups[group]?groups[group].map(k=><tr key={k} className={metric===k?'current':''}>
        <th><button onClick={()=>{setMetric(k);document.querySelector('.chart-title')?.scrollIntoView({block:'center',behavior:'smooth'})}}>{metrics[k][0]} <ArrowRight/></button>
          <small>{metrics[k][2]}</small></th>
        {items.map(({v},i)=><td key={i}>{format(k,value(k,v.metrics[k]))}</td>)}
      </tr>):Array.from({length:Math.max(...items.map(x=>x.v.samples.length))},(_,i)=><tr key={i}>
        <th>{i+1}회</th>{items.map(({v},j)=><td key={j}>{i<v.samples.length?format('wallMs',v.samples[i]):'—'}</td>)}
      </tr>)}</tbody></table></div>
    </section>
    {multi&&<div className="mini-tabs switch-run">{details.map((d,i)=><button key={i} aria-pressed={i===tab} onClick={()=>setTab(i)}>{i?'②':'①'} {runTitle(d.spec)} 분석</button>)}</div>}
    <Analysis key={details[tab].id} detail={details[tab]} admin={admin}/>
  </>
}

export default function Results({id,other,reusedId,session,load,notice}:ViewProps&{id?:string;other?:string;reusedId?:string}){
  const [list,setList]=useState<Run[]>([])
  const [details,setDetails]=useState<Detail[]>()
  const [error,fail]=useState('')
  const [busy,setBusy]=useState(false)
  const [manual,showLink]=useState(false)
  const [rev,refresh]=useState(0)
  useEffect(()=>{
    let live=true,timer:number
    const start=async()=>{
      try{
        const all=await request<Run[]>('api/runs')
        if(!live)return
        setList(all)
        const first=id||all.find(r=>r.status==='COMPLETED'||isPending(r))?.id
        const ids=[first,other].filter((k):k is string=>!!k)
        if(ids.some(k=>!/^[a-f0-9-]{36}$/.test(k)))throw Error('실험 주소를 확인해 주세요.')
        const data=await Promise.all(ids.map(k=>request<Detail>('api/runs/'+k)))
        if(!live)return
        fail('');setDetails(data)
        const interval=data.some(isPending)?1800:data.some(d=>d.status==='COMPLETED'&&d.cpuStatus?.includes('대기'))?45000:0
        if(interval)timer=window.setTimeout(start,interval)
      }catch(e){if(live)fail(errorMessage(e))}
    }
    start()
    return ()=>{live=false;clearTimeout(timer)}
  },[id,other,rev])
  if(error)return <div className="panel empty">{error}<button className="outline" onClick={()=>{fail('');refresh(n=>n+1)}}>다시 시도</button><a href="#/history">기록으로 이동</a></div>
  if(!details)return <div className="panel empty">결과를 불러오는 중…</div>
  if(!details.length)return <div className="panel empty"><ChartNoAxesColumn/><h2>비교할 실험이 아직 없어요.</h2><a href="#/lab" className="text-action">실험 설계하기 <ArrowRight/></a></div>
  const d=details[0], otherOptions=list.filter(x=>x.id!==d.id&&x.status==='COMPLETED')
  const link=location.origin+location.pathname+'#/results/'+details.map(x=>x.id).join('/')
  const complete=details.every(x=>x.status==='COMPLETED'&&x.result)
  async function repeat(job:Detail){
    setBusy(true)
    try{
      const next=await request<{id:string}>('api/runs',session,job.spec)
      location.hash='/results/'+next.id
    }catch(e){notice(errorMessage(e))}finally{setBusy(false)}
  }
  async function save(action:'cancel'|'visibility',job:Detail){
    setBusy(true)
    try{
      if(action==='cancel')await request('api/runs/'+job.id+'/cancel',session)
      else await request('api/runs/'+job.id+'/visibility',session,{published:!job.published},'PUT')
      notice(action==='cancel'?'취소를 요청했어요.':job.published?'비공개로 전환했어요.':'결과를 공개했어요.')
      refresh(n=>n+1)
    }catch(e){notice(errorMessage(e))}finally{setBusy(false)}
  }
  return <div className="results">
    {reusedId&&details.some(r=>r.id===reusedId)&&<p className="notice-reused" role="status"><RotateCcw/>같은 조건의 기존 측정 결과를 열었어요. 새 실험 횟수는 차감되지 않았어요.</p>}
    <section className="panel analysis summary">
      {details.map((r,i)=><div className="summary-line" key={i}>
        <div><small className="record-meta"><span className="visibility">{visibility(r)}</span>{stamp(r.createdAt)}</small><h2>{details.length>1?(i?'② ':'① '):''}{runTitle(r.spec)}</h2><p>{description(r.spec)}</p></div>
        <div className="actions">
          <button className="outline" onClick={()=>load(r.spec)}><CopyPlus/>조건 불러오기</button>
          {session.admin&&!isPending(r)&&<button className="outline" disabled={busy} onClick={()=>repeat(r)}><RotateCcw/>다시 실행</button>}
          {session.admin&&r.status==='COMPLETED'&&<button className="outline" disabled={busy} onClick={()=>save('visibility',r)}>{r.published?<><Lock/>비공개로 전환</>:<><Globe/>공개하기</>}</button>}
        </div>
      </div>)}
      {complete&&<div className="actions">
        <select aria-label="실험 선택" value={d.id} onChange={e=>location.hash='/results/'+e.target.value}>
          {list.filter(r=>r.status==='COMPLETED').map(x=><option key={x.id} value={x.id}>{runTitle(x.spec)} · {stamp(x.createdAt)}</option>)}
        </select>
        {otherOptions.length>0&&<select aria-label="비교할 과거 실험" value={other||''} onChange={e=>location.hash='/results/'+d.id+(e.target.value?'/'+e.target.value:'')}>
          <option value="">다른 실험과 비교</option>
          {otherOptions.map(x=><option key={x.id} value={x.id}>{identical(x.spec,d.spec)?'[동일 조건] ':''}{runTitle(x.spec)} · {stamp(x.createdAt)}</option>)}
        </select>}
        {details.every(x=>x.published)&&<button className="text-action" onClick={async()=>{try{await navigator.clipboard.writeText(link);notice('공유 링크를 복사했어요.')}catch{showLink(true)}}}><Link2/>링크 복사</button>}
        {manual&&details.every(x=>x.published)&&<input value={link} readOnly autoFocus onFocus={e=>e.target.select()}/>}
      </div>}
      {!session.admin&&details.some(x=>x.guest&&!x.published)&&<p className="muted">이 세션에서는 측정 완료 후 24시간까지 방문자 결과를 볼 수 있어요. 관리자가 공개한 결과는 링크로 공유할 수 있어요.</p>}
      {other&&<p className="note">{identical(d.spec,details[1].spec)?'두 실험은 데이터, SQL, 반복 횟수와 인덱스 구성이 같습니다.':'실험 조건이 다릅니다. 각 실험의 기준 대비 변화율과 SQL을 함께 확인하세요.'}</p>}
    </section>
    {complete?<Comparison details={details} admin={session.admin}/>:details.filter(x=>x.status!=='COMPLETED').map(r=>
      <section key={r.id} className="panel empty"><h2>{isPending(r)?'실험 진행 중 · '+r.progress+'%':r.status==='FAILED'?'실험 실패':'실험 취소'}</h2>
        {isPending(r)&&<progress max={100} value={r.progress}/>}<p>{r.message}</p>
        {isPending(r)&&session.admin?<button className="outline" disabled={busy} onClick={()=>save('cancel',r)}><Square/>실험 취소</button>:<button className="outline" onClick={()=>load(r.spec)}>조건 다시 열기</button>}
      </section>)}
  </div>
}
