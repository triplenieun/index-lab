import type {Detail, Spec, Step, Variant} from './model'

const number = (n: number) => n.toLocaleString('ko-KR', n > 0 && n < 0.001 ?
  {maximumSignificantDigits: 3} : {maximumFractionDigits: 3})
const valid = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0
const label = (i: number) => ['기준', '인덱스 A', '인덱스 B'][i] ?? '선택한 구성'
const op = (s: Step) => s.operation.toUpperCase()
const full = (s: Step) => op(s).startsWith('TABLE ACCESS') && op(s).includes('FULL')
const rowid = (s: Step) => op(s).startsWith('TABLE ACCESS') && op(s).includes('INDEX ROWID')
const indexScan = (s: Step) => op(s).startsWith('INDEX ') && op(s).includes('SCAN')
const trial = (s: Step) => indexScan(s) && /^(LAB_TRIAL_IDX|LAB_GUEST_IDX)$/.test(s.objectName?.toUpperCase() ?? '')
const sortsRows = (s: Step) => /^(SORT ORDER BY|WINDOW SORT)\b/.test(op(s))
const estimated = (v: Variant) => v.planText?.trimStart().startsWith('[EXPLAIN PLAN]') === true

export function observed(v: Variant): boolean {
  return v.plan.length > 0 && !estimated(v)
}

// Data flows from children to parents. Siblings retain Oracle's plan ID order.
export function orderedPlan(plan: Step[]): Step[] {
  const sorted = [...plan].sort((a, b) => a.id - b.id)
  const ids = new Set(sorted.map(s => s.id))
  const children = new Map<number, Step[]>()
  const roots: Step[] = []
  for (const step of sorted) {
    if (step.parentId == null || step.id === step.parentId || !ids.has(step.parentId)) roots.push(step)
    else {
      const siblings = children.get(step.parentId) ?? []
      siblings.push(step)
      children.set(step.parentId, siblings)
    }
  }
  const seen = new Set<number>()
  const result: Step[] = []
  function visit(step: Step) {
    if (seen.has(step.id)) return
    seen.add(step.id)
    children.get(step.id)?.forEach(visit)
    result.push(step)
  }
  roots.forEach(visit)
  sorted.forEach(visit)
  return result
}

function scanLabel(s: Step): string {
  const name = op(s)
  if (name.includes('SKIP SCAN')) return '인덱스 스킵 스캔'
  if (name.includes('FAST FULL')) return '인덱스 빠른 전체 스캔'
  if (name.includes('FULL')) return '인덱스 전체 스캔'
  if (name.includes('RANGE')) return '인덱스 범위 탐색'
  if (name.includes('UNIQUE')) return '인덱스 고유 키 탐색'
  return '인덱스 탐색'
}

export function pathLabel(v: Variant): string {
  if (!v.plan.length) return '경로 측정 불가'
  const paths = new Set<string>()
  for (const s of orderedPlan(v.plan)) {
    if (indexScan(s)) paths.add(scanLabel(s))
    else if (rowid(s)) paths.add('ROWID로 테이블 접근')
    else if (full(s)) paths.add('테이블 전체 스캔')
  }
  const path = [...paths].join(' · ') || '기타 접근 경로'
  return estimated(v) ? '예상 · ' + path : path
}

function stepMeaning(s: Step, spec: Spec, v: Variant): string {
  const name = op(s)
  if (full(s)) return '주문 테이블의 블록을 훑으며 조건에 맞는 행을 찾는 단계입니다.'
  if (rowid(s)) return '인덱스에서 찾은 행의 주소(ROWID)를 따라 주문 테이블에서 필요한 값을 가져오는 단계입니다.'
  if (indexScan(s)) {
    const target = trial(s) && v.columns.length ? '(' + v.columns.join(', ') + ') 인덱스' : '인덱스'
    if (name.includes('SKIP SCAN')) return target + '를 선두 컬럼의 값별로 나누어 뒤쪽 컬럼의 값을 찾는 단계입니다.'
    if (name.includes('FAST FULL')) return target + '의 블록 전체를 키 순서와 관계없이 훑는 단계입니다.'
    if (name.includes('FULL')) return target + '의 항목을 키 순서대로 훑는 단계입니다.'
    if (name.includes('UNIQUE')) return target + '에서 고유 키와 일치하는 항목을 최대 한 개 찾는 단계입니다.'
    if (name.includes('RANGE')) return target + '에서 조건에 맞는 키 범위를 ' + (name.includes('DESCENDING') ? '역순으로 ' : '') + '읽는 단계입니다.'
    return target + '를 읽는 단계입니다.'
  }
  if (sortsRows(s)) return spec.sort === 'ASC' || spec.sort === 'DESC'
    ? '조회 결과를 주문일 ' + (spec.sort === 'ASC' ? '오름차순' : '내림차순') + '으로 정렬하는 단계입니다.'
    : '앞 단계에서 읽은 행의 순서를 정하는 단계입니다.'
  if (name.includes('NOSORT') && name.includes('STOPKEY')) return '이미 정렬된 입력을 이용해 필요한 순위까지 읽는 단계입니다.'
  if (name.includes('STOPKEY')) return '요청한 개수까지만 결과를 넘기는 단계입니다.'
  if (name.includes('AGGREGATE')) return spec.projection === 'product'
    ? '조건을 통과한 주문의 건수, 금액 합계, 가장 큰 상품 번호를 계산하는 단계입니다.'
    : '조건을 통과한 주문의 건수와 금액 합계를 계산하는 단계입니다.'
  if (name.startsWith('FILTER')) return '입력 행이 조건을 만족하는지 검사하는 단계입니다.'
  if (name.startsWith('SELECT STATEMENT')) return '하위 단계에서 얻은 최종 결과를 요청한 쪽에 돌려주는 단계입니다.'
  if (name.startsWith('UPDATE')) return '대상 주문의 금액과 상태를 변경하는 단계입니다.'
  if (name.startsWith('INSERT') || name.startsWith('LOAD TABLE')) return '새 주문을 테이블에 추가하는 단계입니다.'
  if (name === 'VIEW') return '하위 쿼리의 결과를 상위 단계에 전달합니다.'
  return 'Oracle 계획의 ' + s.operation + ' 단계입니다.'
}

export function explainStep(step: Step, spec: Spec, variant: Variant): string {
  const meaning = stepMeaning(step, spec, variant)
  if (estimated(variant)) {
    const rows = valid(step.estimatedRows) ? ' 예상 행 수는 ' + number(step.estimatedRows) + '건입니다.' : ''
    return '예상 계획에 표시된 단계입니다. ' + meaning + rows
  }
  if (observed(variant) && valid(step.actualRows)) {
    return meaning + ' 마지막 실행에서 이 단계가 내보낸 행은 ' + number(step.actualRows) + '건입니다.'
  }
  return meaning
}

function quantile(sorted: number[], q: number) {
  const pos = (sorted.length - 1) * q
  const lo = Math.floor(pos)
  return sorted[lo] + (sorted[Math.ceil(pos)] - sorted[lo]) * (pos - lo)
}

// All current SELECTs return or aggregate amount. A sorted SELECT also returns
// customer_id and order_date. Check those columns before attributing coverage.
function suppliesQueryColumns(spec: Spec, v: Variant): boolean {
  const fields: Record<string,string[]> = {
    customer:['customer_id'], customer_date:['customer_id','order_date'], date:['order_date'],
    date_function:['order_date'], amount:['amount'], status:['status'], region:['region'],
  }
  const filter = fields[spec.predicate]
  if (!filter) return false
  const projected = spec.sort === 'NONE' ? ['amount'] : ['amount','customer_id','order_date']
  if (spec.sort === 'NONE' && spec.projection === 'product') projected.push('product_id')
  return [...filter,...projected].every(field => v.columns.includes(field))
}

function selectReason(v: Variant, base: Variant, spec: Spec, comparing: boolean): string {
  const text: string[] = []
  if (observed(v)) {
    const key = '(' + v.columns.join(', ') + ')'
    if (v.plan.some(trial)) {
      const allReadsFromTrial = !v.plan.some(s => op(s).startsWith('TABLE ACCESS') || (indexScan(s) && !trial(s)))
      if (allReadsFromTrial && suppliesQueryColumns(spec, v)) text.push(key + ' 인덱스에서 필요한 값을 모두 읽는 커버링 인덱스 경로입니다. 테이블 접근 단계가 없습니다.')
      else if (allReadsFromTrial) text.push(key + ' 인덱스에서 읽는 단계가 보이고, 수집한 계획에는 테이블 접근 단계가 없습니다.')
      else if (v.plan.some(rowid)) text.push(key + ' 인덱스로 위치를 찾은 뒤 ROWID를 따라 테이블에서 값을 읽었습니다.')
      else text.push(key + ' 인덱스를 읽는 단계가 있습니다.')
      if (comparing && observed(base) && base.plan.some(rowid) && allReadsFromTrial) text.push('비교 대상에 있던 ROWID 접근이 사라졌습니다.')
      if (comparing && observed(base) && base.plan.some(full) && !v.plan.some(full)) text.push('비교 대상에 있던 테이블 전체 스캔을 생략했습니다.')
      const first = v.columns[0]?.toLowerCase()
      if (spec.predicate === 'customer_date' && v.columns.length > 1) {
        if (first === 'customer_id') text.push('같은 고객의 키가 모여 있어 그 안에서 주문일 범위를 찾을 수 있는 순서입니다.')
        if (first === 'order_date') text.push('날짜가 먼저여서 같은 고객의 주문도 날짜에 따라 다른 위치에 저장됩니다.')
      }
    } else if (v.plan.some(full)) {
      text.push(v.columns.length ? key + ' 보조 인덱스의 탐색 단계가 없고 테이블 전체 스캔이 보입니다.' : '주문 테이블을 전체 스캔했습니다.')
    } else if (v.columns.length) text.push(key + ' 보조 인덱스에서 읽는 단계가 보이지 않습니다.')
    else text.push('실제 접근 경로는 ' + pathLabel(v) + '입니다.')

    if (comparing && observed(base) && spec.sort !== 'NONE') {
      const before = base.plan.some(sortsRows), after = v.plan.some(sortsRows)
      if (before && !after) text.push('비교 대상에서 수행했던 별도 정렬 단계도 사라졌습니다.')
      if (!before && after) text.push('비교 대상에 없던 별도 정렬 단계가 생겼습니다.')
    }
  } else {
    text.push(estimated(v) ? 'Oracle이 예상한 접근 경로는 ' + pathLabel(v).replace(/^예상 · /, '') + '입니다.'
      : '실제 실행 계획을 수집하지 못해 어떤 경로로 읽었는지 확인하기 어렵습니다.')
  }
  const selectivity = v.metrics.selectivity
  if (valid(selectivity) && selectivity <= 100) {
    text.push('전체 주문 중 조건에 맞는 비율은 ' + number(selectivity) + '%입니다.')
    if (selectivity >= 50 && observed(v) && v.plan.some(full)) {
      text.push('절반 이상의 행이 필요하면 각각의 주소를 따라가는 것보다 테이블을 한 번 훑는 편이 유리할 수 있습니다.')
    }
  }
  return text.join(' ')
}

function writeReason(v: Variant, spec: Spec): string {
  const method = spec.operation === 'INSERT' ? '추가' : '수정'
  let note = '주문 1,000건을 ' + method + '하는 시간을 측정했으며 롤백 시간은 제외했습니다.'
  if (v.columns.length) {
    const affected = spec.operation === 'INSERT' || v.columns.some(c => ['amount', 'status'].includes(c.toLowerCase()))
    note += affected ? ' (' + v.columns.join(', ') + ') 인덱스의 키도 갱신해야 합니다.'
      : ' 이 UPDATE가 바꾸는 금액과 상태는 선택한 인덱스 키에 들어 있지 않습니다.'
  }
  return note
}

function numericChange(left: number, right: number, name: string, unit: string) {
  if (left === right) return name + ' 두 구성 모두 ' + number(left) + unit + '입니다.'
  const suffix = unit === '블록' ? '으로' : '로'
  return name + ' ' + number(left) + unit + '에서 ' + number(right) + unit + suffix + (right < left ? ' 줄었습니다.' : ' 늘었습니다.')
}

export function explainComparison(detail: Detail, focus: number, reference: number) {
  const v = detail.result?.variants[focus], base = detail.result?.variants[reference]
  if (!v || !base) return {headline:'비교할 측정 결과가 없습니다.', reason:'', tradeoff:'', certainty:''}
  const comparing = focus !== reference
  const samples = [base, v].map(x => x.samples.filter(valid).sort((a,b) => a-b))
  const medians = [base, v].map((x,i) => valid(x.metrics.medianMs) ? x.metrics.medianMs :
    samples[i].length ? quantile(samples[i], 0.5) : undefined)
  const hasMedian = medians.every(valid)
  const [a, b] = hasMedian ? medians : [base.metrics.wallMs, v.metrics.wallMs]
  const timing = hasMedian ? '실행 시간 중앙값' : '평균 실행 시간'
  let headline = '두 구성의 실행 시간을 같은 지표로 비교할 수 없습니다.'
  if (valid(a) && valid(b)) {
    headline = label(focus) + '의 ' + timing + '은 ' + number(b) + ' ms입니다.'
    if (comparing) {
      let change = '같았습니다.'
      if (a !== b) {
        const amount = a > 0 ? number(Math.abs((b-a)/a)*100) + '%' : number(Math.abs(b-a)) + ' ms'
        change = amount + (b < a ? ' 짧았습니다.' : ' 길었습니다.')
      }
      headline = label(reference) + ' ' + number(a) + ' ms → ' + label(focus) + ' ' + number(b) + ' ms. ' + timing + '은 ' + change
    }
  }
  const select = detail.spec.operation === 'SELECT'
  const reason = select ? selectReason(v, base, detail.spec, comparing) : writeReason(v, detail.spec)
  const tradeoffs: string[] = []
  if (comparing) {
    const key = select ? 'bufferGets' : 'redoBytes', scale = select ? 1 : 1024
    const left = base.metrics[key], right = v.metrics[key]
    if (valid(left) && valid(right)) tradeoffs.push(numericChange(left/scale, right/scale,
      select ? '실행당 논리적 읽기는' : '변경 기록(리두 로그)의 양은', select ? '블록' : ' KiB'))
    if (select && valid(left) && valid(right) && right < left && valid(a) && valid(b) && b >= a) {
      tradeoffs.push('읽기 작업은 줄었지만 응답 시간은 단축되지 않았습니다. 응답 시간에는 DB 계산 외에 통신과 대기도 포함됩니다. 회차별 시간에 얼마나 차이가 나는지 확인해 보세요.')
    }
  }
  const bytes = v.metrics.indexBytes, referenceBytes = base.metrics.indexBytes
  if (valid(bytes) && (v.columns.length || comparing && valid(referenceBytes) && referenceBytes > 0)) {
    if (comparing && valid(referenceBytes)) tradeoffs.push(numericChange(referenceBytes/1048576, bytes/1048576, '보조 인덱스 할당 공간은', ' MiB'))
    else tradeoffs.push('이 보조 인덱스에는 ' + number(bytes/1048576) + ' MiB가 할당됐습니다.')
  }
  const certainty: string[] = []
  if (!observed(v) || (comparing && !observed(base))) certainty.push('실제 실행 계획이 없는 구성은 속도 차이의 원인을 확인할 수 없습니다.')
  if (comparing && samples.every(s => s.length >= 4)) {
    const [left,right] = samples
    if (quantile(left,.25) <= quantile(right,.75) && quantile(right,.25) <= quantile(left,.75)) {
      certainty.push('반복 측정 시간의 가운데 50% 구간이 겹칩니다. 중앙값 차이는 실행할 때마다 달라질 수 있습니다.')
    } else certainty.push('각 구성의 반복 측정 시간 가운데 50% 구간은 겹치지 않았습니다.')
  } else if (comparing) certainty.push('반복 측정값이 충분하지 않아 시간 편차를 비교하기 어렵습니다.')
  return {headline, reason, tradeoff:tradeoffs.join(' '), certainty:certainty.join(' ')}
}

/** Answer the prediction in a particular lesson using this run's evidence. */
export function lessonObservation(detail: Detail, lessonIndex: number): string {
  const variants = detail.result?.variants
  if (!variants?.length) return '이 수업의 예측을 확인할 측정 결과가 아직 없습니다.'
  const [base, a, b] = variants
  const spec = detail.spec

  // Keep an unavailable statistic distinct from a measured zero, including when
  // just one of the two designs has permission to report the statistic.
  function pair(first: number, second: number, key: string, subject: string, unit: string, divisor = 1) {
    const amount = (i: number) => {
      const n = variants![i]?.metrics[key]
      return label(i) + ' ' + (valid(n) ? number(n/divisor) + unit : '측정 불가')
    }
    return subject + ' ' + amount(first) + ', ' + amount(second) + '입니다.'
  }
  function path(i: number, describe?: (v: Variant) => string) {
    const v = variants![i], prefix = label(i)
    if (!v || !v.plan.length) return prefix + '의 실제 접근 경로는 측정하지 못했습니다.'
    if (!observed(v)) return prefix + '의 예상 경로는 ' + pathLabel(v).replace(/^예상 · /, '') + '입니다. 실제 접근 경로는 확인할 수 없습니다.'
    return prefix + '의 실제 계획에는 ' + (describe?.(v) || pathLabel(v) + ' 경로가 표시됩니다.')
  }
  function tableRead(v: Variant): string {
    const scan = v.plan.find(trial)
    if (v.plan.some(rowid)) return scan ? scanLabel(scan) + ' 후 ROWID로 테이블에서 값을 읽는 단계가 있습니다.' :
      'ROWID로 테이블을 읽는 단계가 있습니다. 추가한 보조 인덱스를 읽는 단계는 보이지 않습니다.'
    if (v.plan.some(full)) return '테이블 전체 스캔이 있습니다.' + (v.columns.length && !scan ? ' 추가한 인덱스를 읽는 단계는 보이지 않습니다.' : '')
    if (scan && suppliesQueryColumns(spec,v) && !v.plan.some(s => op(s).startsWith('TABLE ACCESS') || indexScan(s) && !trial(s))) {
      return '필요한 컬럼을 모두 담은 보조 인덱스만 읽는 커버링 경로가 있습니다. 테이블 접근 단계는 없습니다.'
    }
    return ''
  }
  function selectivity() {
    const n = base.metrics.selectivity ?? a?.metrics.selectivity
    return valid(n) && n <= 100 ? '조건에 맞는 주문은 전체의 ' + number(n) + '%였습니다.' :
      '조건에 맞는 주문의 비율은 측정하지 못했습니다.'
  }
  const reads = () => pair(1,2,'bufferGets','실행당 논리적 읽기는','블록')
  const sortStep = (v: Variant) => {
    const sort = v.plan.some(sortsRows) ? '결과를 따로 정렬하는 단계가 있습니다.' : '결과를 따로 정렬하는 단계가 보이지 않습니다.'
    return sort + (v.plan.some(s => op(s).includes('STOPKEY')) ? ' 상위 건수를 제한하는 STOPKEY 단계가 있습니다.' : '')
  }
  const reading = (v: Variant, key: string, unit: string) => valid(v.metrics[key]) ? number(v.metrics[key]) + unit : '측정 불가'
  switch (lessonIndex) {
    case 0: { // SQL and result rows
      if (spec.sort !== 'NONE') return '주문일 순서로 최대 100건을 반환하는 SQL입니다. 기준 설계의 실제 반환 건수는 ' + reading(base,'rows','건') + '입니다.'
      return 'WHERE 조건에 해당한 주문은 ' + reading(base,'rows','건') + '입니다. SQL은 이 주문들을 집계해 ' +
        (spec.projection === 'product' ? '건수, 금액 합계, 가장 큰 상품 번호' : '건수와 금액 합계') + '를 결과 한 행에 담습니다.'
    }
    case 1: // blocks
      return '기준 설계에서 조건에 맞는 주문은 ' + reading(base,'rows','건') + '이고, 실행당 논리적 읽기는 ' +
        reading(base,'bufferGets','블록') + '입니다. 같은 블록을 여러 번 요청하면 읽기 횟수에 각각 포함됩니다.'
    case 2: // full scan
      return [path(0,tableRead),path(1,tableRead)].join(' ')
    case 3: // adding an index
      return pair(0,1,'rows','조건에 맞는 주문 수는','건') + ' ' + pair(0,1,'indexBytes','보조 인덱스에 할당된 공간은',' MiB',1048576)
    case 4: { // plan
      const i = a ? 1 : 0
      const v = variants[i]
      const cost = v.plan.find(s => s.parentId == null || s.parentId === s.id)?.cost ?? v.metrics.cost
      const annotation = valid(cost) ? ' 계획의 최상위 예상 비용은 ' + number(cost) + '이며, 옵티마이저가 계산한 상대값입니다.' : ''
      return path(i,item => {
        const scan = item.plan.find(trial)
        return scan ? '보조 인덱스 ' + scan.objectName + '을 읽는 ' + op(scan) + ' 연산이 있습니다.' : tableRead(item)
      }) + annotation
    }
    case 5: { // B-tree
      const leaf = a?.metrics.leafBlocks, level = a?.metrics.blevel
      const structure = [valid(level) ? '루트에서 리프까지의 브랜치 단계 수는 ' + number(level) + '입니다.' : '',
        valid(leaf) ? '이 인덱스 전체의 리프 블록은 ' + number(leaf) + '개입니다.' : ''].filter(Boolean)
      return [path(1,v => {
        const scan = v.plan.find(trial)
        return scan ? '추가한 보조 인덱스를 읽는 ' + op(scan) + ' 단계가 있습니다.' : tableRead(v)
      }),...structure].join(' ')
    }
    case 6: // ROWID lookup
      return path(1,tableRead)
    case 7: { // buffer cache
      const v = a ?? base
      return label(a ? 1 : 0) + '의 실행당 평균 논리적 읽기는 ' + reading(v,'bufferGets','블록') +
        '이고 물리적 읽기는 ' + reading(v,'diskReads','회') + '입니다. 두 번의 준비 실행을 끝낸 뒤 측정했습니다. 비어 있는 캐시에서의 첫 실행 비용은 별도로 측정해야 합니다.'
    }
    case 8: { // measurement units and variation
      if (!a) return '기준 설계만 측정해 인덱스 A와 실행 시간을 비교할 수 없습니다.'
      const comparison = explainComparison(detail,1,0)
      return [comparison.headline,comparison.tradeoff,'A의 실행당 평균 CPU 시간은 ' + reading(a,'cpuMs',' ms') +
        '이고, 응답 시간의 P95는 ' + reading(a,'p95Ms',' ms') + '입니다.'].filter(Boolean).join(' ')
    }
    case 9: { // selectivity
      const rare = spec.value === 'rare'
      return '이번 실험의 금액 하한은 ' + (rare ? '99,900' : '10,000') + '입니다. ' + selectivity() +
        ' ' + path(1,tableRead) + ' 하한을 ' + (rare ? '10,000' : '99,900') + '으로 바꾼 실험과 비교해야 두 구간의 차이를 확인할 수 있습니다.'
    }
    case 10: { // clustering factor
      const indexes = variants.slice(1).map((v, i) => label(i+1) + '의 클러스터링 팩터는 ' + reading(v,'clusteringFactor','') +
        '이고 실행당 논리적 읽기는 ' + reading(v,'bufferGets','블록') + '입니다.')
      return [...indexes,'이 통계는 인덱스 키 순서로 행을 찾을 때 테이블 블록이 얼마나 자주 바뀌는지 나타냅니다. 이번 실험은 같은 테이블 배치에서 측정했습니다.'].join(' ')
    }
    case 11: // composite keys
      return [reads(),path(1),path(2)].join(' ')
    case 12: // covering index
      return [path(1,tableRead),path(2,tableRead),pair(1,2,'indexBytes','보조 인덱스 할당 공간은',' MiB',1048576)].join(' ')
    case 13: // sort
      return [path(1,sortStep),path(2,sortStep),pair(1,2,'rows','반환된 주문 수는','건')].join(' ')
    case 14: { // function vs date range
      const usesFunction = spec.predicate === 'date_function'
      return '이번 실험은 ' + (usesFunction ? 'TRUNC 함수 조건' : '날짜 범위 조건') + '을 사용했습니다. ' + path(1) +
        ' 같은 하루를 ' + (usesFunction ? '날짜 범위' : 'TRUNC 함수') + ' 조건으로 측정해야 두 접근 경로를 비교할 수 있습니다.'
    }
    case 15: { // skew
      const rare = spec.value === 'rare'
      return (rare ? '제주' : '서울') + '로 조회했습니다. ' + selectivity() + ' ' + path(1) +
        ' ' + (rare ? '서울' : '제주') + '로도 측정하면 지역별 후보의 비율을 비교할 수 있습니다.'
    }
    case 16: { // optimizer cardinality estimates
      // The aggregate emits one row. Compare the filter's access step with its
      // own last output, never with the aggregate or the final SQL result.
      const candidates = [1,0,2].flatMap(i => {
        const v = variants[i]
        if (!v) return []
        const steps = v.plan.filter(s => full(s) || rowid(s) || trial(s))
        return steps.map(step => ({i,step,actual:observed(v) && valid(step.actualRows)}))
      })
      const sample = candidates.find(x => x.actual && valid(x.step.estimatedRows)) ??
        candidates.find(x => x.actual || valid(x.step.estimatedRows))
      if (!sample) return '집계 전 행을 읽는 단계의 예상 행 수와 실제 행 수를 함께 확인할 수 없습니다.'
      const {i,step,actual} = sample
      const estimate = valid(step.estimatedRows) ? number(step.estimatedRows) + '건' : '측정 불가'
      const output = actual ? number(step.actualRows!) + '건' : '측정 불가'
      return label(i) + '의 ' + step.operation + ' 단계에서 예상한 출력은 ' + estimate + '이고, 마지막 실행의 실제 출력은 ' +
        output + '입니다.' + (observed(variants[i]) ? '' : ' 이 단계는 예상 계획에서 가져왔습니다.')
    }
    case 17: // optimizer choice
      return [selectivity(),path(1,tableRead),path(2,tableRead),reads()].join(' ')
    case 18: { // writes
      const before = base.metrics.redoBytes, after = b?.metrics.redoBytes
      const change = valid(before) && valid(after) ? after === before ? ' 두 구성의 리두 크기가 같았습니다.' :
        ' B에서 리두가 ' + (after > before ? '늘었습니다.' : '줄었습니다.') : ''
      return pair(0,2,'redoBytes',spec.operation + '의 평균 리두 로그는',' KiB',1024) +
        change + ' ' + pair(0,2,'wallMs','평균 실행 시간은',' ms')
    }
    case 19: // final design exercise
      return variants.map((v,i) => label(i) + '의 평균 시간은 ' + reading(v,'wallMs',' ms') + '이고, 반환된 주문은 ' +
        reading(v,'rows','건') + '입니다. ' + path(i,sortStep)).join(' ')
    default:
      return '이 수업에 대응하는 측정 항목을 확인할 수 없습니다.'
  }
}
