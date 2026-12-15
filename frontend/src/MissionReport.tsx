import {useId} from 'react'
import {Check, Flag, Target} from 'lucide-react'
import type {Detail, Variant} from './model'
import {explainComparison, observed} from './explain'
import {aimLabels, designName, designReason, findInsertVariant, goalFeedback, median, missionFacts, showMetric, type MissionAim} from './missionReportData'
import './mission-report.css'

type Props = {detail:Detail; write?:Detail; pick:number; aim:string;chosen?:number;onSelect:(n:number)=>void}

function medianDelta(v:Variant, base:Variant) {
  const reference = median(base), selected = median(v)
  if (reference===undefined || selected===undefined) return '기준과 비교 불가'
  if (reference===selected) return '기준과 같음'
  const direction = selected<reference?'감소':'증가'
  return '기준 대비 '+(reference===0 ? showMetric(Math.abs(selected-reference),'ms') :
    showMetric(Math.abs((selected/reference-1)*100),'%'))+' '+direction
}

export function MissionReport(props:Props) {
  if (!props.detail.result?.variants.length) return null
  return <Scorecard key={props.detail.id+'-'+props.pick+'-'+props.aim} {...props}/>
}

function Scorecard({detail,write,pick,aim,chosen,onSelect}:Props) {
  const variants = detail.result!.variants
  const facts = variants.map(v=>missionFacts(v,observed(v)))
  const goal:MissionAim = Object.hasOwn(aimLabels,aim) ? aim as MissionAim : 'speed'
  const predicted = variants[pick] ? pick : 0
  const choice = chosen!=null && Number.isInteger(chosen) && variants[chosen] ? chosen : predicted
  const name = designName(choice), selected = variants[choice]
  const comparedTo = choice===0 ? Math.min(1,variants.length-1) : 0
  const uncertainty = choice===comparedTo ? '' : explainComparison(detail,choice,comparedTo).certainty
  const inserts = write?.status==='COMPLETED' && write.spec.operation==='INSERT' ? write.result?.variants : undefined
  const insertChoice = inserts && findInsertVariant(inserts,selected)
  const insertBase = inserts && findInsertVariant(inserts,variants[0])
  const group = useId(), title = useId()
  const sameCount = variants.every(v=>Number.isFinite(v.metrics.rows) && v.metrics.rows===variants[0].metrics.rows)
  const returned = sameCount ? '각 설계의 반환 건수는 '+showMetric(variants[0].metrics.rows,'건')+'입니다.' : ''
  return <section className="panel learning-sheet mission-report" aria-labelledby={title}>
    <header className="mr-head">
      <div><Flag size={19} aria-hidden="true"/><h3 id={title}>최근 주문 조회 · 미션 결과</h3></div>
      <p>42번 고객의 최신 주문 최대 100건을 조회했습니다. 설계별로 {detail.spec.repetitions}회 측정했습니다. {returned}</p>
    </header>

    <div className="mr-prediction">
      <Target size={20} aria-hidden="true"/>
      <div><strong>실험 전 선택 · {designName(predicted)}</strong><span>목표 · {aimLabels[goal]}</span>
        <p>{goalFeedback(facts,predicted,goal)}</p></div>
    </div>

    <div className="mr-table-scroll" role="region" aria-label="설계별 조회 측정값" tabIndex={0}>
      <table className="mr-table" role="table">
        <caption>설계별 조회 측정값</caption>
        <thead><tr><th scope="col">설계와 키 순서</th><th scope="col">실행 시간 중앙값</th><th scope="col">논리적 읽기 / 실행</th>
          <th scope="col">별도 정렬</th><th scope="col">보조 인덱스 크기</th></tr></thead>
        <tbody>{variants.map((v,i)=>{
          const f = facts[i]
          return <tr key={i} className={i===choice?'mr-current':''}>
            <th scope="row">{designName(i)}<code>{v.columns.join(' → ')||'보조 인덱스 없음'}</code>
              {!sameCount&&<small>반환 · {showMetric(v.metrics.rows,'건')}</small>}</th>
            <td data-label="실행 시간 중앙값">{showMetric(f.speed,'ms')}<small>{i===0?'비교 기준':medianDelta(v,variants[0])}</small></td>
            <td data-label="논리적 읽기 / 실행">{showMetric(f.reads,'블록')}</td>
            <td data-label="별도 정렬">{f.actual ? f.sort?'있음':'생략' : '확인 불가'}
              {f.actual && f.limit && <small>STOPKEY 단계 있음</small>}
              {!f.actual && f.hasPlan && <small>예상 계획만 수집</small>}</td>
            <td data-label="보조 인덱스 크기">{showMetric(f.space,'MiB',1048576)}</td>
          </tr>
        })}</tbody>
      </table>
    </div>

    {facts.some(f=>f.actual&&f.limit)&&<p className="mr-stop">STOPKEY는 필요한 개수에서 결과를 제한하는 단계예요. 정렬이 있는 계획은 상위 100건을 고르기 위해 더 많은 후보를 확인할 수 있어요. 각 설계의 논리적 읽기도 살펴보세요.</p>}
    <section className="mr-write" aria-label="주문 추가 비용">
      <h4>주문을 추가할 때 드는 비용</h4>
      {inserts?.length ? <>
        <p>같은 키 구성에 주문 1,000건을 INSERT한 실측값입니다. 매회 롤백했고 롤백 시간은 제외했습니다.</p>
        <dl>{variants.map((v,i)=>{
          const measurement = findInsertVariant(inserts,v)
          return <div key={i}><dt>{designName(i)}</dt><dd>중앙값 {showMetric(measurement && median(measurement),'ms')}</dd>
            <dd>평균 리두 {showMetric(measurement?.metrics.redoBytes,'KiB',1024)}</dd></div>
        })}</dl>
      </> : <p>이번 결과에는 INSERT 측정값이 없습니다. 새 주문을 넣을 때 보조 인덱스가 있으면 키와 행 주소를 함께 기록해야 합니다.
        실제로 추가되는 시간과 리두 로그의 양은 같은 설계의 쓰기 실험에서 확인할 수 있습니다.</p>}
    </section>

    <fieldset className="mr-choice">
      <legend>측정값을 보고 최종 설계를 골라 보세요</legend>
      <div className="mr-options">{variants.map((v,i)=><label key={i} className={i===choice?'selected':''}>
        <input type="radio" name={group} value={i} checked={choice===i} onChange={()=>onSelect(i)}/>
        <span>{designName(i)}</span><small>{v.columns.join(' → ')||'보조 인덱스 없음'}</small>
      </label>)}</div>
    </fieldset>
    <div className="mr-feedback" role="status" aria-live="polite" aria-atomic="true">
      <h4><Check size={18} aria-hidden="true"/>{name} 선택 근거</h4>
      {choice!==predicted && <p>{goalFeedback(facts,choice,goal)}</p>}
      <p>{designReason(selected,facts[choice])}</p>
      {choice!==comparedTo && <p>이 선택의 실행당 논리적 읽기는 {showMetric(facts[choice].reads,'블록')}, 추가 할당 공간은 {showMetric(facts[choice].space,'MiB',1048576)}입니다.</p>}
      {choice>0 && insertChoice && insertBase && median(insertChoice)!==undefined && <p>
        같은 설계로 1,000건을 추가한 시간의 중앙값은 {showMetric(median(insertChoice),'ms')}입니다. INSERT {medianDelta(insertChoice,insertBase)}.
      </p>}
      {goal==='speed' && uncertainty && <small>{designName(comparedTo)}와 시간 비교 · {uncertainty}</small>}
    </div>
  </section>
}
