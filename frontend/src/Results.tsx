import {useEffect, useState} from 'react'
import './insight.css'
import {lessonReference, predictionFor} from './learning'
import {lessons} from './lessons'
import {ArrowRight, ChartNoAxesColumn, CircleAlert, Clock3, CopyPlus, Cpu, CircleHelp, GitFork, Globe, HardDrive, Lightbulb, Link2, Lock, RotateCcw, Square} from 'lucide-react'
import {Detail, errorMessage, isPending, request, Run, runTitle, stamp, Step, Variant, visibility} from './model'
import {description, identical, ViewProps} from './History'
import {AcrossRuns, Insight, Walkthrough, NextExperiments, LoadExperiment, Pair} from './Insight'
import {Bars, CPU} from './Charts'
import {CodePanel} from './Experiment'
import {delta, format, groups, metrics, number, value, variantLabel} from './metrics'

const icons=[Clock3,GitFork,CopyPlus,HardDrive]
const levels:Record<string,string[]>={
  초급:['wallMs','bufferGets','rows','indexBytes'],
  중급:['cpuMs','dbMs','selectivity','diskReads','readBytes','medianMs','p95Ms','cost'],
  고급:['blevel','leafBlocks','clusteringFactor','distinctKeys','planHash','createMs','redoBytes']
}
const gloss:Record<string,string>={
  wallMs:'실행 시간은 DB 작업과 통신 대기까지 포함해요. 같은 SQL에서 평균과 중앙값이 엇갈리면 회차별 시간도 확인하세요.',
  bufferGets:'한 블록에 주문 여러 건이 들어갈 수 있어요. 같은 블록을 두 번 요청하면 2회로 셉니다. 디스크에서 두 번 읽었다는 뜻은 아니에요.',
  rows:'일치하는 주문 수와 검사한 주문 수는 달라요. 10만 건을 모두 훑어도 조건에 맞는 주문이 다섯 건이면 집계 전 일치 건수는 5입니다.',
  indexBytes:'조회 작업을 줄이는 대신 인덱스 데이터를 저장할 공간이 필요해요. 단일·복합 인덱스의 추가 공간과 읽기 비용을 함께 보세요.',
  cpuMs:'CPU가 계산에 쓴 시간이 줄어도 통신이나 대기 때문에 전체 실행 시간은 거의 같을 수 있어요.',
  selectivity:'10만 건 중 5건이 맞으면 0.005%예요. 일치하는 주문이 많으면 테이블을 한 번에 읽는 경로가 선택될 수도 있습니다.',
  cost:'서로 다른 SQL의 비용 숫자로 속도를 비교하지 마세요. 같은 쿼리에서 실제 읽기와 응답 시간도 함께 보세요.',
  p95Ms:'5번만 측정하면 P95는 다섯 번 중 가장 오래 걸린 값입니다. 표본이 작으면 한 번의 지연에도 크게 바뀝니다.',
  diskReads:'같은 SQL을 반복하면 이미 메모리에 블록이 있어 0이 될 수 있어요. 이때도 논리적 읽기는 발생합니다.',
  planHash:'실행 계획의 구조를 대조하는 번호예요. 숫자의 크기로 성능을 판단할 수는 없어요.',
  dbMs:'DB가 작업하는 동안에는 CPU를 쓰는 시간과 기다리는 시간이 함께 쌓여요. 요청을 보낸 쪽에서 잰 시간과 비교해 보세요.',
  medianMs:'다섯 번 걸린 시간이 1, 2, 2, 3, 12ms라면 중앙값은 2ms이고 평균은 4ms예요. 유난히 느린 한 번의 영향을 확인해 보세요.',
  readBytes:'읽은 양을 비교할 때는 반복 실행으로 이미 메모리에 올라와 있던 데이터도 고려해요. 0 KiB여도 DB는 일을 했을 수 있어요.',
  blevel:'루트에서 가지를 한 번 거쳐 리프에 도착하면 2단계예요. 리프에 도착한 뒤 읽을 범위와 원본 행 접근도 살펴보세요.',
  leafBlocks:'같은 주문을 담아도 인덱스에 금액까지 넣으면 키가 커져 더 많은 리프 블록이 필요할 수 있어요.',
  distinctKeys:'고객 한 명이 여러 금액을 결제했다면 고객 번호는 하나여도 고객 번호와 금액의 조합은 여러 개가 됩니다.',
  createMs:'한 번 만드는 데 걸리는 시간이에요. 같은 조회를 몇 번 반복할지, 이후 주문을 추가할 때의 부담도 함께 생각해 보세요.',
  redoBytes:'주문이 바뀌면 복구용 기록을 남겨요. 같은 1,000건을 바꿀 때 인덱스 항목까지 바뀌면 기록량이 늘 수 있습니다.',
  clusteringFactor:'인접한 인덱스 항목이 서로 먼 테이블 블록을 가리키면, 범위 조회에서 테이블 블록을 자주 바꿔 읽을 수 있어요.'
}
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
    if(idx)notes.push('예상 계획은 '+idx.operation+'으로 인덱스를 읽고 '+(!table?'테이블 접근을 생략하는 경로입니다.':table.operation.includes('BY INDEX ROWID')?'ROWID를 따라 주문 테이블을 다시 읽는 경로입니다.':'주문 테이블에도 접근하는 경로입니다.'))
    else if(table?.operation.includes('FULL'))notes.push('예상 계획은 주문 테이블 전체 스캔입니다.'+(v.columns.length?' 선택도와 선두 컬럼이 조회 조건에 맞는지 살펴보세요.':''))
  }
  if(v.columns.length&&m.indexBytes!=null&&m.createMs!=null)
    notes.push('이 인덱스는 '+format('indexBytes',value('indexBytes',m.indexBytes))+'를 차지하고 생성에 '+format('createMs',m.createMs)+'가 걸렸습니다.')
  return notes.length?notes:['관측된 지표가 부족해 접근 방식을 판단할 수 없어요.']
}
function Plan({v,reference,title,show}:{v:Variant;reference?:Variant;title:string;show:(id:number)=>void}){
  const before=reference?.plan||[]
  const compare=reference&&estimated(reference)===estimated(v)&&before.length>0&&v.plan.length>0
  const same=(a:Step,b:Step)=>a.operation===b.operation&&a.objectName===b.objectName
  function branch(step:Step){
    const children=v.plan.filter(x=>x.parentId===step.id&&x.id!==step.id)
    return <li key={step.id}>
      <div className={compare&&!before.some(b=>same(b,step))?'changed':''}>
        <button className="plan-jump" onClick={()=>show(step.id)}><b>{step.operation}</b><ArrowRight/></button>
        {step.objectName&&<code>{step.objectName}</code>}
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
    {!!removed.length&&<p className="muted">비교 전에는 있었던 연산 · {removed.map(s=>s.operation).join(', ')}</p>}
    {v.planText&&<details><summary>{estimated(v)?'예상 계획 원문':'DBMS_XPLAN 원문'}</summary><pre>{v.planText}</pre></details>}
  </div>
}
function Analysis({pair,admin}:{pair:Pair;admin:boolean}){
  const {detail,focus,reference}=pair
  const result=detail.result!
  const variants=result.variants
  const v=variants[focus]
  const show=(index:number)=>(id:number)=>{
    if(index!==focus)pair.choose(index,focus)
    pair.setStep(id)
    requestAnimationFrame(()=>document.querySelector<HTMLButtonElement>('.walk-steps button[aria-pressed=true]')?.focus())
  }
  return <>
    <div className="split-analysis">
      <section className="panel analysis">
        <div className="panel-head"><h2><GitFork/>실행 계획 비교</h2>
          <small>선택한 두 설계의 원본 트리</small>
        </div>
        <p className="muted">변경된 연산은 보라색이에요. 연산 이름을 누르면 해설과 탐색 예시로 이동합니다. 예상·실제는 각 단계의 출력 행 수예요.</p>
        <div className="plans">
          <Plan v={variants[reference]} title={variantLabel(reference)} show={show(reference)}/>
          {focus!==reference&&<Plan v={v} reference={variants[reference]} title={variantLabel(focus)} show={show(focus)}/>}
        </div>
      </section>
      <CPU detail={detail} admin={admin}/>
    </div>
    <section className="panel analysis insights">
      <details className="evidence-fold"><summary>설계별 관측 근거 더 보기</summary>
      <h2><Lightbulb/>성능 변화 해설</h2>
      <p className="muted">실험 전 예상 · {result.preview.expectation}</p>
      {variants.map((item,i)=><div key={i}><strong>{variantLabel(i)}</strong>
        <ul>{evidence(detail,item).map((line,j)=><li key={j}>{line}</li>)}</ul></div>)}
      </details>
      {!!result.warnings.length&&<div className="note warning"><CircleAlert/><div>{result.warnings.map((w,i)=><p key={i}>{w}</p>)}</div></div>}
    </section>
    <CodePanel preview={result.preview}/>
  </>
}
function Comparison({details,admin,load,lessonIndex}:{details:Detail[];admin:boolean;load:LoadExperiment;lessonIndex?:number}){
  const firstMetric:Record<string,string>={blocks:'bufferGets',full:'bufferGets',btree:'blevel',rowid:'bufferGets',cache:'diskReads',
    metrics:'medianMs',selectivity:'selectivity',clustering:'clusteringFactor',composite:'bufferGets',covering:'bufferGets',
    skew:'selectivity',optimizer:'cost',write:'redoBytes',mission:'medianMs'}
  const initial=firstMetric[lessons[lessonIndex??-1]?.slug]||'wallMs'
  const [metric,setMetric]=useState(initial)
  const [group,setGroup]=useState('실행 성능')
  const [tab,setTab]=useState(0)
  const [focus,setFocus]=useState(details[0].result!.variants.length-1)
  const [reference,setReference]=useState(()=>lessonReference(lessonIndex??-1,focus))
  const [level,setLevel]=useState(()=>Object.keys(levels).find(l=>levels[l].includes(initial))||'초급')
  const detail=details[tab]
  const [stepId,setStep]=useState<number>()
  const choose=(index:number,base:number)=>{if(index!==focus)setStep(undefined);setFocus(index);setReference(base)}
  const pair={detail,focus,reference,choose,stepId,setStep,theory:predictionFor(detail.id,tab===0?lessonIndex:undefined)}
  const switchTab=(j:number,i=details[j].result!.variants.length-1)=>{
    setTab(j);setStep(undefined);choose(i,i===0&&details[j].result!.variants.length>1?1:0)
  }
  const selectMetric=(k:string)=>{
    setMetric(k)
    setLevel(Object.keys(levels).find(label=>levels[label].includes(k))||'전체')
    setGroup(Object.keys(groups).find(key=>groups[key].includes(k))||'실행 성능')
  }
  const multi=details.length>1
  const items=details.flatMap((d,j)=>d.result!.variants.map((v,i)=>({v,j,i,label:(multi?(j?'② ':'① '):'')+variantLabel(i),base:d.result!.variants[0]})))
  const selected=items.findIndex(x=>x.i===focus&&x.j===tab)
  const item=items[selected]
  const keys=level==='전체'?['wallMs','cpuMs','bufferGets','indexBytes']:levels[level].slice(0,4)
  const shown=level==='전체'?Object.keys(metrics):levels[level]
  const [label,unit,help]=metrics[metric]
  return <>
    {multi&&<><AcrossRuns details={details}/>
      <div className="mini-tabs switch-run">{details.map((d,i)=><button key={i} aria-pressed={i===tab} onClick={()=>switchTab(i)}>{i?'②':'①'} {runTitle(d.spec)} 분석</button>)}</div></>}
    <Insight {...pair}/>
    <Walkthrough key={'walk-'+detail.id} {...pair}/>
    <section className="panel analysis breakdown">
      <div className="panel-head"><h2><ChartNoAxesColumn/>주요 지표</h2>
      <select aria-label="주요 지표의 비교 대상" value={selected} onChange={e=>{const x=items[+e.target.value];if(x.j===tab)choose(x.i,x.i===reference?focus:reference);else switchTab(x.j,x.i)}}>
        {items.map((x,i)=><option key={i} value={i}>{x.label} · {x.v.columns.join(', ')||'보조 인덱스 없음'}</option>)}</select></div>
      <div className="group-tabs metric-tabs">{[...Object.keys(levels),'전체'].map(l=>
        <button key={l} aria-pressed={level===l} onClick={()=>{setLevel(l);setMetric(levels[l]?.[0]||'wallMs')}}>{l}</button>)}</div>
      <div className="kpis">{keys.map((k,i)=>{
        const Icon=k==='cpuMs'?Cpu:icons[i],n=value(k,item.v.metrics[k]),ref=value(k,detail.result!.variants[reference].metrics[k])
        return <button aria-pressed={metric===k} key={k} onClick={()=>setMetric(k)}>
          <span><Icon/>{metrics[k][0]}</span>
          <b>{format(k,n)}</b>
          <small className={['wallMs','cpuMs','dbMs','diskReads','bufferGets','readBytes','medianMs','p95Ms','redoBytes'].includes(k)&&n!=null&&ref!=null&&n<ref?'better':''}>{n==null?'권한 또는 수집 상태 확인':focus===reference?'비교 기준':ref==null?'비교 측정 불가':k==='planHash'?(ref===n?'같은 계획 해시':'다른 계획 해시'):variantLabel(reference)+' 대비 '+delta(k,ref,n)}</small>
        </button>
      })}</div>
      <div className="panel-head chart-title"><h3>{label}{unit&&' ('+unit+')'}</h3>
        <select aria-label="비교할 지표" value={metric} onChange={e=>setMetric(e.target.value)}>{shown.map(k=><option key={k} value={k}>{metrics[k][0]}</option>)}</select></div>
      <p className="muted">{help}</p>
      {gloss[metric]&&<details className="metric-tip" key={metric}><summary><CircleHelp/>{label} 쉽게 이해하기</summary><p>{gloss[metric]}</p></details>}
      {metric!=='planHash'&&items.some(x=>x.v.metrics[metric]!=null)?
        <Bars values={items.map(x=>value(metric,x.v.metrics[metric]))} labels={items.map(x=>x.label)} format={n=>format(metric,n)}/>:
        <div className="legend">{items.map((x,i)=><span key={i}>{x.label} · {format(metric,x.v.metrics[metric])}</span>)}</div>}
      <div className="legend">{items.map(({v,label},i)=><span key={i}><b>{label}</b> {v.columns.join(' → ')||'보조 인덱스 없음'}</span>)}</div>
    </section>
    <section className="panel analysis detailed">
      <h2>{level==='전체'?'상세 분석':level+' 지표 해설'}</h2>
      <div className="group-tabs">{[...(level==='전체'?Object.keys(groups):[level+' 지표']),'회차별 시간'].map(k=><button key={k} aria-pressed={group===k||level!=='전체'&&group!=='회차별 시간'&&k!=='회차별 시간'} onClick={()=>setGroup(k===level+' 지표'?'실행 성능':k)}>{k}</button>)}</div>
      <div className="table-wrap"><table><thead><tr><th>{group==='회차별 시간'?'실행 순서':'지표'}</th>{items.map((x,i)=><th key={i}>{x.label}</th>)}</tr></thead>
      <tbody>{group!=='회차별 시간'?(level==='전체'?groups[group]:shown).map(k=><tr key={k} className={metric===k?'current':''}>
        <th><button onClick={()=>{if(level==='전체')setMetric(k);else selectMetric(k);document.querySelector('.chart-title')?.scrollIntoView({block:'center',behavior:'smooth'})}}>{metrics[k][0]} <ArrowRight/></button>
          <small>{metrics[k][2]}</small></th>
        {items.map(({v},i)=><td key={i}>{format(k,value(k,v.metrics[k]))}</td>)}
      </tr>):Array.from({length:Math.max(...items.map(x=>x.v.samples.length))},(_,i)=><tr key={i}>
        <th>{i+1}회</th>{items.map(({v},j)=><td key={j}>{i<v.samples.length?format('wallMs',v.samples[i]):'—'}</td>)}
      </tr>)}</tbody></table></div>
    </section>
    <NextExperiments detail={detail} load={load} theory={pair.theory}/>
    <Analysis key={detail.id} pair={pair} admin={admin}/>
  </>
}

export default function Results({id,other,reusedId,session,load,notice,lessonIndex}:ViewProps&{id?:string;other?:string;reusedId?:string;lessonIndex?:number}){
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
        if(first&&other===first)ids.pop()
        if(ids.some(k=>!/^[a-f0-9-]{36}$/.test(k)))throw Error('실험 주소를 확인해 주세요.')
        const data:Detail[]=[]
        if(first)data.push(await request<Detail>('api/runs/'+first))
        if(ids.length===2){
          // A saved visitor comparison can outlive the older session grant.
          const prior=await request<Detail>('api/runs/'+ids[1]).catch(()=>undefined)
          if(prior?.status==='COMPLETED')data.push(prior)
        }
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
    {other&&other!==d.id&&details.length===1&&<p className="note warning">비교할 이전 기록을 불러오지 못했어요. 현재 실험 결과만 표시합니다.</p>}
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
      {details.length>1&&<p className="note">{identical(d.spec,details[1].spec)?'두 실험은 데이터, SQL, 반복 횟수와 인덱스 구성이 같습니다.':'실험 조건이 다릅니다. 각 실험의 기준 대비 변화율과 SQL을 함께 확인하세요.'}</p>}
    </section>
    {complete?<Comparison key={details.map(x=>x.id).join('/')} details={details} admin={session.admin} load={load} lessonIndex={lessonIndex}/>:details.filter(x=>x.status!=='COMPLETED').map(r=>
      <section key={r.id} className="panel empty"><h2>{isPending(r)?'실험 진행 중 · '+r.progress+'%':r.status==='FAILED'?'실험 실패':'실험 취소'}</h2>
        {isPending(r)&&<progress max={100} value={r.progress}/>}<p>{r.message}</p>
        {isPending(r)&&session.admin?<button className="outline" disabled={busy} onClick={()=>save('cancel',r)}><Square/>실험 취소</button>:<button className="outline" onClick={()=>load(r.spec)}>조건 다시 열기</button>}
      </section>)}
  </div>
}
