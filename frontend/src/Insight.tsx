import {ArrowRight, ChevronRight, GitFork, Lightbulb, Repeat2, Target} from 'lucide-react'
import {choices, Detail, predicates, sizeLabel, Spec, Variant} from './model'
import {format, number, value, variantLabel} from './metrics'
import {explainComparison, explainStep, lessonObservation, observed, orderedPlan, pathLabel} from './explain'
import {FollowUp, followUps, Prediction} from './learning'
import {Traversal} from './Traversal'
import {lessons} from './lessons'

export interface Pair{
  detail:Detail
  theory?:Prediction
  stepId?:number
  setStep:(id?:number)=>void
  focus:number
  reference:number
  choose:(focus:number,reference:number)=>void
}

function observedTiming(variants:Variant[]){
  const sorted=variants.map((v,i)=>({i,time:v.metrics.wallMs})).filter(x=>x.time!=null)
    .sort((a,b)=>a.time!-b.time!)
  if(sorted.length<2)return '평균 시간을 비교하기 위한 측정값이 부족해요.'
  const best=sorted[0].time!
  const tie=sorted.filter(x=>format('wallMs',x.time)===format('wallMs',best))
  const difference=sorted[1].time!-best
  return tie.length>1?tie.map(x=>variantLabel(x.i)).join(' · ')+'의 평균 실행 시간이 표시 정밀도 내에서 같아요.':
    '이번 측정에서는 '+variantLabel(sorted[0].i)+'의 평균이 '+format('wallMs',best)+'로 가장 짧았어요. 다음 설계와 차이는 '+format('wallMs',difference)+'예요.'
}

export function Insight({detail,focus,reference,choose,theory}:Pair){
  const variants=detail.result!.variants
  const story=explainComparison(detail,focus,reference)
  const indexes=variants.map((_,i)=>i)
  const select=detail.spec.operation==='SELECT'
  const primary=select?'bufferGets':'redoBytes'
  return <section className="panel analysis findings">
    <div className="panel-head">
      <h2><Lightbulb/>무엇이 달라졌나요?</h2>
      {variants.length>1&&<div className="pair-choice">
        <select aria-label="해설의 비교 기준" value={reference} onChange={e=>choose(+e.target.value===focus?reference:focus,+e.target.value)}>
          {indexes.map(i=><option key={i} value={i}>{variantLabel(i)}</option>)}
        </select>
        <button title="비교 방향 바꾸기" aria-label="비교 방향 바꾸기" onClick={()=>choose(reference,focus)}><Repeat2/></button>
        <select aria-label="해설의 비교 대상" value={focus} onChange={e=>choose(+e.target.value,+e.target.value===reference?focus:reference)}>
          {indexes.map(i=><option key={i} value={i}>{variantLabel(i)}</option>)}
        </select>
      </div>}
    </div>
    {theory&&<aside className="prediction-note">
      <strong><Target/>내 예상 · {theory.pick}</strong>
      <span>{theory.lesson!=null?lessonObservation(detail,theory.lesson):observedTiming(variants)}</span>
      {theory.lesson!==undefined&&lessons[theory.lesson]&&<a href={'#/learn/'+lessons[theory.lesson].slug+'/practice'}>수업으로 돌아가기 <ArrowRight/></a>}
    </aside>}
    <div className="findings-grid">
      <div aria-live="polite"><strong>{story.headline}</strong><p>{story.reason}</p>
        {story.tradeoff&&<p>{story.tradeoff}</p>}
      </div>
      <div className="paths">
        <div className="path-label"><span>설계와 접근 경로</span><span>{select?'논리적 읽기':'리두 로그'}</span></div>
        {variants.map((v,i)=><button key={i} aria-pressed={focus===i}
          onClick={()=>choose(i,i===reference?focus:reference)}>
          <span><b>{variantLabel(i)}</b> <code>{v.columns.join(' → ')||'보조 인덱스 없음'}</code><small>{pathLabel(v)}</small></span>
          <strong>{format(primary,value(primary,v.metrics[primary]))}</strong>
        </button>)}
      </div>
    </div>
    {story.certainty&&<p className="muted certainty">{story.certainty} 아래 실행 시간 카드는 평균을 표시합니다.</p>}
  </section>
}

export function Walkthrough({detail,focus,reference,choose,stepId,setStep}:Pair){
  const variant=detail.result!.variants[focus]
  const base=detail.result!.variants[reference]
  const operations=(v:Variant)=>observed(v)?v.plan.map(s=>s.operation):undefined
  const steps=orderedPlan(variant.plan)
  const current=steps.find(s=>s.id===stepId)
  return <section className="panel analysis walkthrough">
    <div className="panel-head">
      <h2><GitFork/>실행 계획 쉽게 읽기</h2>
      <div className="mini-tabs">{detail.result!.variants.map((_,i)=><button key={i} aria-pressed={focus===i}
        onClick={()=>choose(i,i===reference?focus:reference)}>{variantLabel(i)}</button>)}</div>
    </div>
    {!steps.length?<p className="muted">이 설계의 실행 계획은 수집되지 않았어요.</p>:<>
      <p className="muted">{observed(variant)?'실제 실행 계획':'예상 계획 · 실제 경로와 다를 수 있어요.'} · 데이터가 하위 연산에서 상위 연산으로 전달되는 순서예요. 연산을 눌러 그림으로 확인하세요.</p>
      <ol className="walk-steps">{steps.map((s,i)=><li key={s.id}><button aria-pressed={s.id===current?.id}
          onClick={()=>setStep(s.id===current?.id?undefined:s.id)}>
        <span>{i+1}</span><code>{s.operation}</code><span>{explainStep(s,detail.spec,variant)}</span><ChevronRight/>
      </button></li>)}</ol>
      {current&&<Traversal spec={detail.spec} operation={current.operation} focus={focus} reference={reference}
         focusOperations={operations(variant)} referenceOperations={operations(base)}
         onFocus={i=>choose(i,i===reference?focus:reference)}
         onReference={i=>choose(i===focus?reference:focus,i)}/>}
    </>}
  </section>
}

export type LoadExperiment=(s:Spec,f?:FollowUp)=>void
export function NextExperiments({detail,load,theory}:{detail:Detail;load:LoadExperiment;theory?:Prediction}){
  const list=followUps(detail.spec)
  const byScenario:Record<string,string>={customer:'rowid',composite:'composite',sort:'sort',covering:'covering',function:'function',skew:'skew',write:'write',selectivity:'selectivity'}
  const lesson=theory?.lesson===undefined?lessons.find(l=>l.slug===byScenario[detail.spec.scenario]):lessons[theory.lesson]
  return <section className="panel analysis next-tests">
    <div className="panel-head"><h2>조건 하나만 바꿔 보기</h2>
      {lesson&&<a href={'#/learn/'+lesson.slug+(theory?.lesson!=null?'/quiz':'')} className="text-action">
        {lesson.title} {theory?.lesson!=null?'퀴즈 풀기':'학습하기'} <ArrowRight/></a>}
    </div>
    <p className="muted">카드를 고르면 자유 실험에서 변경된 설정을 확인할 수 있어요. 실행 후 이번 기록과 나란히 비교합니다.</p>
    <div>{list.map(({target,watch,label})=><button key={label} onClick={()=>load(target,{from:detail.id,target,label})}>
      <b>{label} <ArrowRight/></b><small>{watch}</small>
    </button>)}</div>
  </section>
}

function setting(s:Spec,key:string){
  switch(key){
    case 'size':return sizeLabel(s.size)
    case 'distribution':return s.distribution==='skewed'?'편중':'균등'
    case 'predicate':return predicates[s.predicate]
    case 'projection':return s.projection?'상품 번호 최댓값 포함':'기본 집계'
    case 'value':return choices[s.predicate]?.[s.value==='rare'?1:0]??'해당 없음'
    case 'sort':return s.sort==='NONE'?'정렬 없음':s.sort
    case 'repetitions':return s.repetitions+'회'
    case 'indexes':return s.indexes.map(cols=>'('+cols.join(', ')+')').join(' / ')||'보조 인덱스 없음'
    default:return s.operation
  }
}

export function AcrossRuns({details}:{details:Detail[]}){
  const [after,before]=details
  const attrs:Record<string,string>={size:'규모',distribution:'분포',operation:'SQL 유형',predicate:'조회 조건',projection:'집계 대상',sort:'정렬',value:'조건값',repetitions:'반복 횟수',indexes:'인덱스 구성'}
  const differences=Object.keys(attrs).filter(k=>JSON.stringify(after.spec[k as keyof Spec])!==JSON.stringify(before.spec[k as keyof Spec]))
  const rows=after.result!.variants.map((v,i)=>({v,other:before.result!.variants[i],i})).filter(r=>r.other)
  return <section className="panel analysis run-diff">
    <h2>두 실험에서 달라진 점</h2>
    {differences.map(k=><p key={k} className="muted"><strong>{attrs[k]}</strong> {setting(before.spec,k)} → {setting(after.spec,k)}</p>)}
    <p className="muted">{!differences.length?'측정 설정이 같아요.':''}
      {differences.length>1?' 여러 조건이 바뀌어 한 가지 원인으로 해석하기 어려워요.':''} 같은 위치의 설계끼리 ②에서 ①로 비교합니다.</p>
    <div className="table-wrap"><table><thead><tr><th>② → ①</th><th>접근 경로</th><th>처리 건수</th><th>논리적 읽기</th><th>평균 시간</th></tr></thead>
      <tbody>{rows.map(({v,other,i})=><tr key={i}>
        <th>{variantLabel(i)}<small>{other.columns.join(', ')||'보조 인덱스 없음'} → {v.columns.join(', ')||'보조 인덱스 없음'}</small></th>
        <td>{pathLabel(other)} → {pathLabel(v)}</td>
        <td>{number(other.metrics.rows)} → {number(v.metrics.rows)}</td>
        <td>{number(other.metrics.bufferGets)} → {number(v.metrics.bufferGets)}</td>
        <td>{format('wallMs',other.metrics.wallMs)} → {format('wallMs',v.metrics.wallMs)}</td></tr>)}</tbody>
    </table></div>
  </section>
}
