import type {Variant} from './model'

export type MissionAim = 'speed'|'reads'|'sort'|'space'
export const aimLabels: Record<MissionAim,string> = {
  speed:'실행 시간 줄이기', reads:'논리적 읽기 줄이기', sort:'별도 정렬 생략하기', space:'추가 공간 줄이기'
}
export const designName = (index:number) => ['기준','인덱스 A','인덱스 B'][index]
const valid = (n:unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0
const number = (n:number) => n.toLocaleString('ko-KR', {maximumFractionDigits:n > 0 && n < 0.01 ? 6 : 3})

export function median(v:Variant):number|undefined {
  if (valid(v.metrics.medianMs)) return v.metrics.medianMs
  if (!v.samples.length || !v.samples.every(valid)) return undefined
  const sorted = [...v.samples].sort((a,b)=>a-b)
  const mid = Math.floor(sorted.length/2)
  return sorted.length%2 ? sorted[mid] : (sorted[mid-1]+sorted[mid])/2
}

export function missionFacts(v:Variant, actualPlan:boolean) {
  const ops = v.plan.map(s=>s.operation.toUpperCase())
  const positions = ops.flatMap((op,i)=>op.startsWith('INDEX ') && op.includes('SCAN') ? [i] : [])
  const readTrial = positions.some(i=>/^(LAB_TRIAL_IDX|LAB_GUEST_IDX)$/i.test(v.plan[i].objectName??''))
  const indexOnly = readTrial && positions.length === 1 && !ops.some(op=>op.startsWith('TABLE ACCESS'))
  const sort = ops.some(op=>/^(WINDOW SORT|SORT ORDER BY)\b/.test(op))
  const limit = ops.some(op=>op.includes('STOPKEY'))
  return {
    speed:median(v), reads:v.metrics.bufferGets, space:v.metrics.indexBytes,
    sort, limit, actual:actualPlan, hasPlan:ops.length>0,
    readTrial, indexOnly,
    lookup:ops.some(op=>op.startsWith('TABLE ACCESS') && op.includes('INDEX ROWID')),
    full:ops.some(op=>op.startsWith('TABLE ACCESS') && op.includes('FULL'))
  }
}

type Facts = ReturnType<typeof missionFacts>
export function showMetric(value:number|undefined, unit:string, divisor=1) {
  return valid(value) ? number(value/divisor)+' '+unit : '측정 불가'
}

export function goalFeedback(facts:Facts[], chosen:number, aim:MissionAim):string {
  const row = facts[chosen], name = designName(chosen)
  if (aim==='sort') {
    if (!row.actual) return name+'의 실제 실행 계획을 확인할 수 없어 별도 정렬을 생략했는지 판단하기 어렵습니다.'
    const avoided = facts.flatMap((f,i)=>f.actual && !f.sort ? [designName(i)] : [])
    if (!row.sort) return name+'의 실제 계획에는 별도 정렬 단계가 없습니다.' +
      (avoided.length>1 ? ' 이 조건을 함께 만족한 설계는 '+avoided.filter(n=>n!==name).join(', ')+'입니다.' : '')
    return name+'의 실제 계획에는 별도 정렬 단계가 있습니다.' +
      (avoided.length ? ' '+avoided.join(', ')+'의 실제 계획에서는 이 단계가 생략됐습니다.' : '')
  }
  const quantity = {speed:'실행 시간 중앙값',reads:'실행당 논리적 읽기',space:'추가 할당 공간'}[aim]
  const unit = {speed:'ms',reads:'블록',space:'MiB'}[aim]
  const divisor = aim==='space' ? 1048576 : 1
  const amount = row[aim]
  if (!valid(amount)) return name+'의 '+quantity+' 측정값이 없어 목표 달성 여부를 비교하기 어렵습니다.'
  const measured = facts.flatMap((f,i)=>valid(f[aim]) ? [{i,value:f[aim]}] : [])
  const smallest = Math.min(...measured.map(entry=>entry.value))
  const bestText = showMetric(smallest,unit,divisor)
  const chosenText = showMetric(amount,unit,divisor)
  const best = measured.filter(entry=>showMetric(entry.value,unit,divisor)===bestText)
  const scope = measured.length===facts.length ? '이번 실험에서' : '값을 수집한 설계 중에서'
  const chosenFact = name+'의 '+quantity+(aim==='reads'?'는 ':'은 ')+chosenText+'입니다.'
  if (measured.length<2) return chosenFact+' 이 지표로 비교할 다른 측정값이 없습니다.'
  if (best.some(entry=>entry.i===chosen)) {
    return chosenFact+' '+scope+' '+(best.length>1 ? best.map(e=>designName(e.i)).join(', ')+'의 최솟값이 표시 정밀도에서 같습니다.' : '가장 작은 값입니다.')
  }
  return chosenFact+' '+scope+' 최솟값은 '+best.map(e=>designName(e.i)).join(', ')+'의 '+bestText+'입니다.'
}

export function designReason(v:Variant, f:Facts):string {
  const cols = v.columns
  const order = !cols.length ? '기준 설계에는 주문 번호 기본키만 있습니다.' :
    cols[0]==='customer_id' && cols[1]==='order_date' ? '같은 고객의 주문이 모이고 그 안에서 날짜가 이어집니다. 이 키 순서라면 42번 고객의 가장 최근 날짜부터 거꾸로 읽을 수 있습니다.' :
    cols[0]==='order_date' ? '날짜부터 역순으로 읽을 수 있지만, 여러 고객의 주문이 섞여 있어 42번 고객인지 확인해야 합니다.' :
    cols[0]==='customer_id' ? '고객 번호로 범위를 좁힐 수 있습니다. 같은 고객의 주문을 날짜순으로 내보내려면 별도 정렬이 필요할 수 있습니다.' :
    '첫 키는 '+cols[0]+'입니다. 첫 키를 고정하는 조건이 없어 42번 고객의 주문만 한 구간으로 좁히기 어렵습니다.'
  const covers = ['customer_id','order_date','amount'].every(col=>cols.includes(col))
  const projection = covers ? ' 조회에 필요한 고객 번호·날짜·금액을 모두 담아 테이블 접근을 생략할 수 있는 구성입니다.' :
    cols.length && !cols.includes('amount') ? ' 금액은 이 보조 인덱스에 들어 있지 않습니다.' : ''
  if (!f.actual) return order+projection+' 실제 접근 경로는 확인되지 않았습니다.'
  if (f.readTrial && f.indexOnly && covers) {
    return order+' 이번에는 필요한 값이 모두 들어 있어 인덱스만 읽었고, 테이블 접근 단계가 없습니다.'
  }
  if (f.lookup) return order+projection+' 실제 계획에서는 ROWID로 테이블의 주문 행을 다시 읽었습니다.'
  if (f.full) return order+projection+' 실제 계획에는 테이블 전체 스캔이 있습니다.'
  return order+projection
}

export function findInsertVariant(variants:Variant[], wanted:Variant) {
  return variants.find(v=>v.columns.length===wanted.columns.length && v.columns.every((col,i)=>col===wanted.columns[i]))
}
