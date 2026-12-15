import {useEffect, useMemo, useState} from 'react'
import {ArrowLeft, ArrowRight, BookOpen, Check, CheckCircle2, ChevronRight, CircleHelp, FlaskConical, Lightbulb, Lock, RotateCcw, Search} from 'lucide-react'
import {CourseMap, lessonNumber} from './CourseMap'
import {lessons, type Lesson} from './lessons'
import {attemptFor, completed, followUps, legacyTopics, lessonReference, progressKey, rememberAttempt, savePrediction, type FollowUp} from './learning'
import {Detail, errorMessage, initial, isPending, preset, Preview, request, Session, Spec, stamp} from './model'
import {format, metrics, value, variantLabel} from './metrics'
import {ConceptDemo} from './ConceptDemo'
import {Mission} from './Mission'
import {explainComparison, lessonObservation, pathLabel} from './explain'
import {Traversal} from './Traversal'
import {CodePanel} from './Experiment'

type Props={id?:string;section?:string;session:Session;load:(s:Spec,f?:FollowUp)=>void;notice:(s:string)=>void}
const steps=[['concept','개념 이해'],['trace','탐색 과정'],['practice','예측과 실험'],['quiz','확인 퀴즈']]
const topics=lessons.map(l=>l.slug)
function readProgress(){return completed(topics,key=>localStorage.getItem(key))}
function jump(n:number,step=0){return '#/learn/'+topics[n]+'/'+steps[step][0]}
const diagrams=['plan','cache','metrics','clustering','statistics']
const emphasis:Record<string,string[]>={
  sql:['rows','wallMs'],blocks:['rows','bufferGets'],full:['rows','bufferGets'],index:['rows','indexBytes'],
  btree:['blevel','leafBlocks','bufferGets'],rowid:['rows','bufferGets','wallMs'],
  cache:['bufferGets','diskReads','readBytes'],metrics:['medianMs','p95Ms','wallMs','cpuMs','bufferGets'],
  selectivity:['rows','selectivity','bufferGets'],clustering:['clusteringFactor','rows','bufferGets'],
  skew:['rows','selectivity','bufferGets'],statistics:['rows','selectivity','bufferGets'],
  optimizer:['cost','bufferGets','wallMs'],write:['rows','redoBytes','indexBytes','wallMs']
}

function Choices({options,pick,change,answer}:{options:string[];pick?:number;change:(i:number)=>void;answer?:number}){
  return <div className="practice-options">{options.map((o,i)=>
    <button key={i} aria-pressed={i===pick} className={i===pick&&answer!=null?(i===answer?'correct':'retry'):''} onClick={()=>change(i)}>
      <span>{i===pick&&i===answer?<Check/>:String.fromCharCode(65+i)}</span>{o}
    </button>)}</div>
}

function Quiz({index,complete,done}:{index:number;complete:()=>void;done:boolean}){
  const lesson=lessons[index]
  const [pick,setPick]=useState<number>()
  const correct=pick===lesson.correct
  return <section className="panel learning-sheet">
    <h2><CircleHelp/> {lesson.quiz}</h2>
    <Choices options={lesson.choices} pick={pick} change={i=>{setPick(i);if(i===lesson.correct)complete()}} answer={lesson.correct}/>
    {pick!==undefined&&<div className={'study-feedback '+(correct?'positive':'')} role="status">
      <strong>{correct?'정답이에요. 이 수업을 완료했어요.':'다시 생각해 볼까요?'}</strong>
      <p>{lesson.feedback}</p></div>}
    {done&&pick===undefined&&<p className="muted">이미 완료한 수업입니다. 다시 풀어 볼 수 있어요.</p>}
    <div className="study-actions">
      <a className="outline" href={jump(index)}><RotateCcw/>개념 복습</a>
      <a className={correct||done?'primary':'text-action'} href={index+1===lessons.length?'#/learn':jump(index+1)}>
        {index+1===lessons.length?'학습 과정으로':'다음 수업 · '+lessons[index+1].title} <ArrowRight/>
      </a>
    </div>
  </section>
}

function Report({detail,lesson,load}:{detail:Detail;lesson:Lesson;load:Props['load']}){
  const variants=detail.result!.variants
  const last=variants.length-1
  const index=lessons.indexOf(lesson)
  const compare=explainComparison(detail,last,lessonReference(index,last))
  const fields=emphasis[lesson.slug]??['rows','bufferGets','indexBytes','wallMs']
  const rowsLabel=detail.spec.operation!=='SELECT'?'변경 건수':detail.spec.sort!=='NONE'?'반환 건수':'일치 주문'
  const next=followUps(detail.spec)[0]
  return <div className="study-report">
    <h3>Oracle 측정 결과</h3><small>{stamp(detail.createdAt)} · 각 설계 {detail.spec.repetitions}회 측정</small>
    <div className="table-wrap"><table><thead><tr><th>설계</th><th>접근 경로</th>
      {fields.map(k=><th key={k}>{k==='rows'?rowsLabel:k==='wallMs'?'평균 시간':metrics[k][0]}</th>)}</tr></thead>
      <tbody>{variants.map((v,i)=><tr key={i}><th>{variantLabel(i)}</th><td>{pathLabel(v)}</td>
        {fields.map(k=><td key={k}>{format(k,value(k,v.metrics[k]))}</td>)}</tr>)}</tbody></table></div>
    <div className="study-feedback"><strong>이번 실험에서 확인한 것</strong><p>{lessonObservation(detail,index)}</p></div>
    {last>0&&<><p>{compare.tradeoff}</p>
    <p>{compare.headline} {compare.certainty}</p></>}
    <div className="study-actions">
      <a className="primary" href={'#/results/'+detail.id+'?lesson='+(index+1)}>실제 결과 자세히 보기 <ArrowRight/></a>
      {next&&<button className="outline" onClick={()=>load(next.target,{...next,from:detail.id})}>{next.label} <ChevronRight/></button>}
    </div>
  </div>
}

function Practice({index,spec,lesson,session,load}:{index:number;spec:Spec;lesson:Lesson;session:Session;load:Props['load']}){
  const [attempt,setAttempt]=useState(()=>attemptFor(index))
  const [pick,select]=useState<number|undefined>(attempt?.pick)
  const [reveal,show]=useState(!!attempt)
  const [preview,setPreview]=useState<Preview>()
  const [detail,setDetail]=useState<Detail>()
  const [waiting,wait]=useState(false)
  const [error,fail]=useState('')
  const [previewError,setPreviewError]=useState('')
  const [remaining,setRemaining]=useState(session.guestRemaining)
  const guest=!session.admin
  const locked=guest&&spec.operation!=='SELECT'
  useEffect(()=>{
    let live=true
    setPreview(undefined)
    setPreviewError('')
    request<Preview>(guest&&!locked?'api/preview?guest=true':'api/preview',session,spec)
      .then(data=>{if(live)setPreview(data)}).catch(e=>{if(live)setPreviewError(errorMessage(e))})
    return ()=>{live=false}
  },[guest,locked,spec,session])
  useEffect(()=>setRemaining(session.guestRemaining),[session])
  useEffect(()=>{
    if(!attempt)return
    let live=true,timer=0
    async function poll(){
      try{
        const job=await request<Detail>('api/runs/'+attempt!.id)
        if(!live)return
        setDetail(job)
        if(isPending(job))timer=window.setTimeout(poll,1500)
      }catch(e){if(live){fail(errorMessage(e)+' 같은 조건으로 다시 요청할 수 있어요.');setAttempt(undefined)}}
    }
    poll()
    return ()=>{live=false;clearTimeout(timer)}
  },[attempt])
  async function run(){
    if(pick===undefined||locked||waiting)return
    wait(true);fail('');show(true)
    try{
      const current=await request<Session>('api/session')
      if(current.admin!==session.admin)throw Error('로그인 상태가 바뀌었어요. 새로고침 후 다시 시도해 주세요.')
      const job=await request<{id:string;reused?:boolean}>(guest?'api/guest-runs':'api/runs',current,spec)
      const info={id:job.id,reused:!!job.reused,pick}
      rememberAttempt(index,info)
      savePrediction(job.id,{lesson:index,pick:lesson.options[pick],prompt:lesson.predict,hint:lesson.why})
      setRemaining(Math.max(0,current.guestRemaining-(info.reused?0:1)))
      setDetail(undefined);setAttempt(info)
    }catch(e){fail(errorMessage(e))}
    finally{wait(false)}
  }
  const running=waiting||!!attempt&&(!detail||isPending(detail))
  const ready=detail?.status==='COMPLETED'&&detail.result
  return <section className="panel learning-sheet">
    <h2><FlaskConical/> {lesson.predict}</h2>
    <p className="muted">주문 10만 건 · {spec.distribution==='uniform'?'균등 분포':'편중 분포'} · {spec.operation} · 설계당 5회</p>
    <div className="study-designs">{[[],...spec.indexes].map((cols,i)=><div key={i}><b>{variantLabel(i)}</b> <code>{cols.join(' → ')||'보조 인덱스 없음'}</code></div>)}</div>
    <details className="lesson-sql"><summary>실행할 SQL과 인덱스 보기</summary>
      <CodePanel preview={preview} error={previewError}/></details>
    {reveal&&pick!==undefined?<div className="study-feedback"><strong>내 예상 · {lesson.options[pick]}</strong>
      <p>실험 전 가설은 ‘{lesson.options[lesson.answer]}’입니다. {lesson.why}</p>
      {!running&&<button className="text-action" onClick={()=>{rememberAttempt(index);show(false);setDetail(undefined);setAttempt(undefined);select(undefined);fail('')}}>다시 예측하기</button>}
    </div>:<Choices pick={pick} change={select} options={lesson.options}/>}
    {running?<div className="study-feedback" role="status"><p>{detail?.message||'Oracle에 측정을 요청하고 있어요.'}</p>
      <progress max={100} value={detail?.progress??0}/>
      {attempt&&<a className="text-action" href={'#/results/'+attempt.id+'?lesson='+(index+1)}>진행 상황 보기</a>}</div>:
      ready?<>{attempt?.reused&&<p className="muted">24시간 이내 같은 조건으로 측정한 결과예요. 실행 횟수는 그대로예요.</p>}
        <Report detail={detail} lesson={lesson} load={load}/></>:<>
      {detail&&<p className="note warning">{detail.message}</p>}
      {locked?<p className="note"><Lock/>쓰기 실험은 관리자만 실행할 수 있어요. SQL과 탐색 예시를 보고 예측 해설과 퀴즈를 진행하세요.</p>:
        <p className="muted">{guest?'새 실험 '+remaining+'회 남음 · 같은 조건의 24시간 이내 결과는 횟수 차감 없이 열립니다.':'관리자 실습 데이터가 이 수업의 규모와 분포로 변경될 수 있어요.'}</p>}
      {previewError&&<p className="note warning">{previewError}</p>}
      {error&&<p className="note warning" role="alert">{error}</p>}
      <div className="study-actions">
        {!locked&&<button className="primary" disabled={pick===undefined||!session.csrf||!preview} onClick={run}><FlaskConical/>Oracle 실험 실행</button>}
        {!reveal&&<button className="outline" disabled={pick===undefined} onClick={()=>show(true)}>예측 해설만 보기</button>}
        <button className="text-action" onClick={()=>load(spec)}>자유 실험에서 조건 바꾸기 <ChevronRight/></button>
      </div>
      </>}
    <div className="study-actions next-action"><a href={jump(index,3)} className="text-action">확인 퀴즈로 이동 <ArrowRight/></a></div>
  </section>
}

function Topic({index,section,session,load,done,complete,id}:{index:number;done:number[];complete:()=>void}&Props){
  const step=Math.max(0,steps.findIndex(([s])=>s===section))
  const lesson=lessons[index]
  const mission=lesson.slug==='mission'
  const legacy=legacyTopics[Number(id)-1]
  const spec=useMemo(()=>({...preset(lesson.scenario,initial),...lesson.settings,size:100000,repetitions:5}),[lesson])
  return <div className="course study">
    <div className="study-nav">
      <a href="#/learn"><ArrowLeft/>학습 과정</a>
      <select aria-label="수업 선택" value={index} onChange={e=>location.hash=jump(+e.target.value)}>
        {lessons.map((l,i)=><option key={i} value={i}>{lessonNumber(i)} · {l.title}{done.includes(i)?' ✓':''}</option>)}</select>
      <span>{done.length} / {lessons.length} 완료</span>
    </div>
    <div className="study-title">
      {legacy&&<a className="legacy-link" href={'#/learn/'+legacy+'/'+steps[step][0]}>개편 전 {id}강을 찾고 계신가요? {lessons[topics.indexOf(legacy)].title}로 이동 <ChevronRight/></a>}
      <span className="course-label">{lessonNumber(index)} · {lesson.title}</span>
      <h1>{lesson.question}</h1>
    </div>
    <div className="study-tabs">{steps.map(([,s],i)=><a href={jump(index,i)} key={s} aria-current={i===step?'step':undefined}>
      <span>{i===3&&done.includes(index)?<CheckCircle2/>:i+1}</span>{mission?['미션 안내','탐색 과정','설계와 실험','확인 퀴즈'][i]:s}
    </a>)}</div>
    {step===0?<section className="panel learning-sheet">
      <h2><BookOpen/>{mission?'쇼핑몰 주문 조회 개선':'오늘의 원리'}</h2><p className="study-concept">{lesson.concept}</p>
      {mission&&<div className="study-feedback"><strong>서비스 요구사항</strong><p>주문 100만 건에서 특정 고객의 최신 주문 100건을 보여 주세요. 새 주문도 계속 들어오고 저장 공간에 한계가 있어요. 인덱스를 직접 정하고, 어떤 비용을 감수할지 설명해 보세요.</p>
        <p>관리자는 100만 건에서 조회와 삽입을 측정할 수 있어요. 방문자는 10만 건에서 조회를 실험하고 쓰기 비용은 설계로 검토해요.</p>
        <a href={jump(index,2)} className="text-action">바로 설계하기 <ArrowRight/></a></div>}
      <dl className="study-terms">{lesson.terms.map(([key,def])=><div key={key}><dt>{key}</dt><dd>{def}</dd></div>)}</dl>
      <div className="study-feedback"><strong><Lightbulb/>관찰 포인트</strong><p>{lesson.watch}</p></div>
      <div className="study-actions"><a className="primary" href={jump(index,1)}>그림으로 따라가기 <ArrowRight/></a>
        <button className="text-action" onClick={()=>load(spec)}>자유 실험에서 열기 <ChevronRight/></button></div>
    </section>:step===1?<>
      {diagrams.includes(lesson.slug)?<ConceptDemo slug={lesson.slug}/>:<Traversal spec={spec} lesson={lesson.slug} focus={spec.indexes.length} reference={lessonReference(index,spec.indexes.length)}/>}
      <div className="study-actions"><span className="muted"><Search/> {lesson.watch}</span>
        <a href={jump(index,2)} className="primary">{mission?'직접 설계하기':'결과 예측하기'} <ArrowRight/></a></div>
    </>:step===2?(mission?<Mission key={String(session.admin)} session={session} index={index} spec={spec}/>:<Practice index={index} lesson={lesson} spec={spec} session={session} load={load}/>):<Quiz index={index} done={done.includes(index)} complete={complete}/>}
  </div>
}

export default function Learn(props:Props){
  const [done,setDone]=useState(readProgress)
  const index=props.id&&topics.includes(props.id)?topics.indexOf(props.id):Number(props.id)-1
  if(!Number.isInteger(index)||!lessons[index])return <CourseMap done={done}/>
  const complete=()=>{
    const next=Array.from(new Set([...readProgress(),...done,index]))
    setDone(next)
    try{localStorage.setItem(progressKey,JSON.stringify(next.map(i=>topics[i])))}catch{props.notice('이 브라우저에서는 진도를 영구 저장할 수 없어요.')}
  }
  return <Topic key={index} {...props} index={index} done={done} complete={complete}/>
}
