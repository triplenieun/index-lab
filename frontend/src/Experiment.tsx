import {useEffect, useState} from 'react'
import {ArrowDown, ArrowRight, ArrowUp, Check, ChevronDown, CircleAlert, CodeXml, Copy, Database, FlaskConical, Info, Layers3, Lightbulb, Play, Plus, RotateCcw, Settings2, X} from 'lucide-react'
import {choices, columns, covers, errorMessage, guestScenarios, guestSpec, initial, LabMode, predicates, preset, Preview, Probe, request, scenarios, Session, sizes, sizeLabel, Spec} from './model'
import {Traversal} from './Traversal'
import {savePrediction, type FollowUp} from './learning'
import {variantLabel} from './metrics'

type EditorProps={
  spec:Spec; update:(value:Spec)=>void; session:Session; mode:LabMode
  changeMode:(mode:'guest'|'preview')=>void; usePreview:()=>void
  follow?:FollowUp; clearFollow:()=>void
  onSubmit:(id:string,reused:boolean,compare?:string)=>void; notice:(s:string)=>void
}
function Select({label,value,items,onChange}:{label:string;value:string;items:Record<string,string>;onChange:(v:string)=>void}){
  return <label className="field"><span>{label}</span>
    <span className="select"><select value={value} onChange={e=>onChange(e.target.value)}>
      {Object.entries(items).map(([k,v])=><option value={k} key={k}>{v}</option>)}
    </select><ChevronDown/></span>
  </label>
}
function Options({label,value,items,onChange}:{label:string;value:string;items:Record<string,string>;onChange:(v:string)=>void}){
  return <div className="field"><span>{label}</span><div className="options" role="group" aria-label={label}>
    {Object.entries(items).map(([k,v])=><button key={k} aria-pressed={k===value} onClick={()=>onChange(k)}>{v}</button>)}
  </div></div>
}
export function IndexEditor({spec,change}:{spec:Spec;change:(cols:string[][])=>void}){
  const indexes=spec.indexes
  const [edit,setEdit]=useState<number|null>(null)
  const move=(index:number,pos:number,delta:number)=>{
    const cols=[...indexes[index]]
    cols.splice(pos+delta,0,...cols.splice(pos,1))
    change(indexes.map((row,i)=>i===index?cols:row))
  }
  function toggle(index:number,col:string){
    const row=indexes[index]
    const next=row.includes(col)?row.filter(c=>c!==col):[...row,col]
    change(indexes.map((r,i)=>index===i?next:r))
  }
  return <div className="indexes">
    <div className="index-title"><h3><Layers3/>비교 인덱스</h3>
      <button className="text-action" disabled={indexes.length>=2} onClick={()=>{
        const firstFree=columns.find(c=>!indexes.some(row=>row.length===1&&row[0]===c))!
        setEdit(indexes.length)
        change([...indexes,[firstFree]])
      }}><Plus/>인덱스 추가</button></div>
    <div className="index-row baseline"><span>기준</span>보조 인덱스 없음</div>
    {indexes.map((list,i)=>{
      const label='인덱스 '+(i===0?'A':'B')
      const open=edit===i
      return <div key={i} className={open?'index-item expanded':'index-item'}>
        <div className="index-row">
          <button className="index-summary" aria-expanded={open} aria-label={label+' 컬럼 편집'} onClick={()=>setEdit(open?null:i)}>
            <span className="index-key">{i===0?'A':'B'}</span>
            <span className="chips">{list.map(k=><code key={k}>{k}</code>)}{covers(spec,list)&&<small className="cover">커버링</small>}</span>
            <ChevronDown/>
          </button>
          <button aria-label={label+' 삭제'} onClick={()=>{change(indexes.filter((_,j)=>i!==j));setEdit(null)}}><X/></button>
        </div>
        {open&&<div className="column-editor">
          <small>컬럼을 1~4개 고르고 순서를 조정하세요.</small>
          <div className="chip-select">{columns.map(c=><button key={c} aria-pressed={list.includes(c)}
            disabled={list.includes(c)?list.length===1:list.length===4} onClick={()=>toggle(i,c)}>{c}</button>)}</div>
          {list.length>1&&list.map((c,k)=><div key={c} className="move">
            <code>{k+1}. {c}</code><button disabled={!k} onClick={()=>move(i,k,-1)} aria-label={c+' 앞으로'}><ArrowUp/></button>
            <button disabled={k===list.length-1} onClick={()=>move(i,k,1)} aria-label={c+' 뒤로'}><ArrowDown/></button>
          </div>)}
          <button className="text-action" onClick={()=>setEdit(null)}><Check/>완료</button>
        </div>}
      </div>
    })}
  </div>
}

export function CodePanel({preview,error}:{preview?:Preview;error?:string}){
  const [ddl,showDdl]=useState(false)
  const code=preview?(ddl?preview.ddl.map((s,i)=>'-- 인덱스 '+(i?'B':'A')+'\n'+s.replace(' ON LAB_','\n  ON LAB_')+';').join('\n\n')||'-- 보조 인덱스 없음':preview.sql+';'):''
  const [copied,setCopied]=useState(false)
  const [manual,setManual]=useState(false)
  useEffect(()=>{setCopied(false);setManual(false)},[code])
  async function copy(){
    try {await navigator.clipboard.writeText(code);setCopied(true);setTimeout(()=>setCopied(false),1800)}
    catch {setManual(true)}
  }
  return <section className="sql">
    <div className="sql-tabs">
      <CodeXml/>
      <button aria-pressed={!ddl} onClick={()=>showDdl(false)}>SQL 미리보기</button>
      <button aria-pressed={ddl} onClick={()=>showDdl(true)}>인덱스 DDL</button>
      <button className="copy" onClick={copy} disabled={!code}>{copied?<Check/>:<Copy/>}{copied?'복사됨':'복사'}</button>
    </div>
    {manual&&<textarea readOnly aria-label="SQL 직접 복사" value={code} onFocus={e=>e.target.select()} autoFocus/>}
    <pre>{(code||error||'SQL을 준비하고 있습니다.').split('\n').map((line,i)=>
      <span className="sql-line" key={i}><i>{i+1}</i><code>{line.split(/(--.*|'[^']*'|\b[A-Z_]+\b|\b\d+\b)/g).map((token,j)=>
        <span key={j} className={token.startsWith('--')?'comment':token.startsWith('LAB_')?'table-name':/^[A-Z]/.test(token)?'keyword':/^[\d']/.test(token)?'literal':''}>{token}</span>)}</code></span>
    )}</pre>
  </section>
}

export default function Experiment({spec,update,session,mode,changeMode,usePreview,onSubmit,notice,follow,clearFollow}:EditorProps){
  const [guess,setGuess]=useState<number>()
  const matches=follow&&JSON.stringify(spec)===JSON.stringify(follow.target)
  const prompt='평균 실행 시간이 가장 짧을 것 같은 설계는 무엇인가요?'
  const guesses=['기준',...spec.indexes.map((_,i)=>variantLabel(i+1)),'비슷할 것 같아요']
  const [preview,setPreview]=useState<Preview>()
  const [error,setError]=useState('')
  const [runError,setRunError]=useState('')
  const [busy,setBusy]=useState(false)
  const [remaining,setRemaining]=useState(session.guestRemaining)
  useEffect(()=>setRemaining(session.guestRemaining),[session])
  const [probe,setProbe]=useState<Probe>()
  const [pendingProbe,setPendingProbe]=useState(false)
  const change=(next:Partial<Spec>)=>{
    const design={...spec,...next}
    if(design.predicate!=='amount'||design.operation!=='SELECT'||design.sort!=='NONE')delete design.projection
    update(design)
  }
  const select=spec.operation==='SELECT'
  const guest=mode==='guest'
  const values=choices[spec.predicate]
  useEffect(()=>{
    let active=true
    setError('')
    setRunError('')
    setPreview(undefined)
    const timer=setTimeout(()=>request<Preview>(guest?'api/preview?guest=true':'api/preview',session,spec)
      .then(data=>{if(active)setPreview(data)})
      .catch(e=>{if(active)setError(errorMessage(e))}),110)
    return ()=>{clearTimeout(timer);active=false}
  },[spec,session,guest])
  useEffect(()=>setGuess(undefined),[spec,mode])
  async function run(){
    if(mode==='preview')return
    setBusy(true)
    setRunError('')
    try {
      // A design may have stayed open longer than the guest session.
      const current=guest?await request<Session>('api/session'):session
      if(guest)setRemaining(current.guestRemaining)
      const job=await request<{id:string;reused?:boolean}>(guest?'api/guest-runs':'api/runs',current,spec)
      savePrediction(job.id,guess===undefined?undefined:{prompt,pick:guesses[guess],fastest:guess>spec.indexes.length?-1:guess})
      onSubmit(job.id,job.reused===true,matches?follow.from:undefined)
    } catch(e){ setRunError(errorMessage(e)) }
    finally { setBusy(false) }
  }
  async function test(){
    setPendingProbe(true)
    try{setProbe(await request<Probe>('api/probe'))}catch(e){notice(errorMessage(e))}
    finally{setPendingProbe(false)}
  }
  return <>
    {!session.admin&&<div className="mode-bar">
      <div className="mode-tabs mini-tabs" role="group" aria-label="실험실 모드">
        <button aria-pressed={guest} onClick={()=>changeMode('guest')}><FlaskConical/>방문자 실험</button>
        <button aria-pressed={!guest} onClick={()=>changeMode('preview')}><CodeXml/>전체 SQL 미리보기</button>
      </div>
      <p>{guest?'로그인 없이 Oracle에서 인덱스 성능을 직접 측정하세요.':'최대 1천만 건과 쓰기 작업까지 SQL과 인덱스를 설계해 보세요.'}</p>
    </div>}
    {follow&&<div className="lab-compare note"><Info/><div><strong>{follow.label}</strong>
      <p>{matches?'변경할 조건 하나를 적용했어요. 실행하면 바로 앞 실험과 나란히 비교합니다.':'설정이 달라졌어요. 새 결과만 열립니다.'}</p></div>
      <button className="text-action" onClick={clearFollow}>비교 해제</button></div>}
    <div className="workspace">
    <section className="panel settings">
      <div className="panel-head"><h2><Settings2/>실험 설정</h2>
        <button className="reset" onClick={()=>{update(guest?guestSpec(initial):{...initial});notice('기본 설정으로 초기화했어요.')}}><RotateCcw/>초기화</button>
      </div>
      <div className="form-grid">
        {guest&&<dl className="guest-facts" aria-label="방문자 실험 고정 조건">
          <div><dt>데이터 규모</dt><dd>{sizeLabel(spec.size)}</dd></div>
          <div><dt>SQL 유형</dt><dd>{spec.operation}</dd></div>
          <div><dt>반복 횟수</dt><dd>{spec.repetitions}회</dd></div>
        </dl>}
        <Select label="실습 시나리오" value={spec.scenario} items={guest?guestScenarios:scenarios} onChange={name=>update(preset(name,spec))}/>
        {!guest&&<Options label="데이터 규모" items={Object.fromEntries(sizes.map(n=>[n,sizeLabel(n)]))} value={String(spec.size)} onChange={v=>change({size:Number(v)})}/>}
        {spec.size===10000000&&<div className="note"><Info/>DB 여유 공간 검사 후에 데이터를 생성합니다. 준비에 시간이 걸릴 수 있어요.</div>}
        <div className="pair">
          <Select label="데이터 분포" value={spec.distribution} items={{uniform:'균등 분포',skewed:'편중 분포'}} onChange={v=>change({distribution:v})}/>
          {!guest&&<Select label="반복 횟수" value={String(spec.repetitions)} items={{5:'5회',10:'10회',30:'30회'}} onChange={v=>change({repetitions:Number(v)})}/>}
        </div>
        {!guest&&<Options label="SQL 유형" items={{SELECT:'SELECT',INSERT:'INSERT',UPDATE:'UPDATE'}} value={spec.operation} onChange={operation=>{
          if(operation==='SELECT'&&spec.scenario==='write')update(preset('customer',spec))
          else change({operation,scenario:operation==='SELECT'?spec.scenario:'write',sort:'NONE'})
        }}/>}
        {select?<div className="pair conditions">
          <Select label="조회 조건" value={spec.predicate} items={predicates} onChange={predicate=>{
            const related:Record<string,string>={customer:'customer',status:'selectivity',customer_date:'composite',date:'function',date_function:'function',region:'skew',amount:'selectivity'}
            change({predicate,value:'common',scenario:related[predicate]})
          }}/>
          {values&&<Select label={spec.predicate==='amount'?'금액 하한':'조건값'} value={spec.value} items={{common:values[0],rare:values[1]}} onChange={v=>change({value:v})}/>}
          <Select label="정렬" value={spec.sort} items={{NONE:'없음',ASC:'오름차순',DESC:'내림차순'}} onChange={sort=>change({sort})}/>
          {spec.predicate==='amount'&&spec.sort==='NONE'&&<label className="aggregate-extra">
            <input type="checkbox" checked={!!spec.projection} onChange={e=>change({projection:e.target.checked?'product':undefined})}/>
            상품 번호 최댓값도 조회 (MAX)</label>}
        </div>:<div className="note"><Info/>동일한 1,000건을 {spec.operation==='INSERT'?'삽입':'수정'}하고 매 실행 후 롤백합니다.</div>}
      </div>
      <IndexEditor key={spec.scenario} spec={spec} change={indexes=>change({indexes})}/>
    </section>
    <div className="right-column">
      <Traversal spec={spec}/>
      <CodePanel preview={preview} error={error}/>
      <aside className="lesson"><Lightbulb/><div><strong>관찰 포인트</strong><p>{preview?.expectation||error||'실험 조건을 분석하고 있어요.'}</p></div></aside>
    </div>
    <div className="lab-launch">
      <div className="visit-launch">
        {mode!=='preview'&&spec.indexes.length>0&&<div className="quick-predict">
          <strong>실험 전 예측 <small>선택 사항</small></strong>
          <p>{prompt}</p><div>{guesses.map((g,i)=><button key={g} aria-pressed={guess===i} onClick={()=>setGuess(guess===i?undefined:i)}>{g}</button>)}</div>
        </div>}
        {guest&&<p className="run-policy"><strong>새 실험 {session.csrf?remaining:'–'}회 남음</strong> · IP당 최근 1시간에 {session.guestLimit}회까지<br/>
          같은 조건으로 24시간 안에 측정한 방문자 결과가 있으면 횟수 차감 없이 보여드려요. DB에서는 한 번에 한 실험만 실행해요.</p>}
        {mode==='preview'&&<p className="run-policy">{select?'현재 조회 조건과 인덱스를 방문자 실험으로 옮겨 10만 건에서 5회 측정할 수 있어요.':'쓰기 작업은 관리자만 실행할 수 있어요. 방문자 실험에서는 고객별 주문 조회부터 시작할 수 있어요.'}</p>}
        <div className="launch">
          <span><FlaskConical/> {spec.indexes.length+1}개 조건 <b>×</b> {spec.repetitions}회 {mode==='preview'?'설계':'측정'}</span>
          {mode==='preview'?<button className="outline" onClick={usePreview}>방문자 실험으로 전환 <ArrowRight/></button>:
            <button className="primary" onClick={run} disabled={busy||!preview||!session.csrf}>
              <Play fill="currentColor"/>{busy?'등록 중':guest?'방문자 실험 실행':'실험 실행'}
            </button>}
        </div>
        {runError&&<div className="note warning" role="alert"><CircleAlert/>{runError}</div>}
      </div>
      {session.admin&&<div className="panel probe">
        <button className="text-action" onClick={test} disabled={pendingProbe}><Database/>{pendingProbe?'연결 확인 중':'Oracle 연결 및 권한 확인'}</button>
        {probe&&<><p>{probe.message}</p>{Object.entries(probe.capabilities).map(([key,val])=><small key={key}>{key} · {val?'가능':'측정 불가'} </small>)}</>}
      </div>}
    </div>
  </div></>
}
