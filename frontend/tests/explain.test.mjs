import assert from 'node:assert/strict'
import test from 'node:test'
import {explainComparison, explainStep, lessonObservation, observed, orderedPlan, pathLabel} from '../src/explain.ts'

const step = (id, parentId, operation, objectName, extra = {}) => ({id,parentId,operation,objectName,...extra})
const root = step(0, null, 'SELECT STATEMENT')
const orders = 'LAB_GUEST_ORDERS'
const index = 'LAB_GUEST_IDX'
const full = step(1,0,'TABLE ACCESS STORAGE FULL',orders)
const spec = {operation:'SELECT',predicate:'customer',sort:'DESC'}
const variant = (fields = {}) => ({columns:[],metrics:{},plan:[],planText:'',samples:[],insights:[],...fields})
const run = (variants, fields = {}) => ({spec:{...spec,...fields},result:{variants}})

test('fewer logical reads do not guarantee a faster response', () => {
  const a=variant({metrics:{medianMs:1.9,bufferGets:7}})
  const b=variant({metrics:{medianMs:2.2,bufferGets:2}})
  assert.match(explainComparison(run([a,b]),1,0).tradeoff,/응답 시간은 단축되지 않았습니다/)
  assert.doesNotMatch(explainComparison(run([a,b]),0,1).tradeoff,/단축되지/)
})

test('compares index B against index A using their median, sort and table access', () => {
  const a = variant({columns:['customer_id'],plan:[root,step(1,0,'WINDOW SORT PUSHED RANK'),
    step(2,1,'TABLE ACCESS BY INDEX ROWID BATCHED',orders),step(3,2,'INDEX RANGE SCAN',index)],
    samples:[12,10,9,11,10],metrics:{medianMs:10,bufferGets:70,indexBytes:2**20}})
  const b = variant({columns:['customer_id','order_date','amount'],plan:[root,
    step(1,0,'WINDOW NOSORT STOPKEY'),step(2,1,'INDEX RANGE SCAN DESCENDING',index)],
    samples:[2,2,2,2,3],metrics:{medianMs:2,bufferGets:4,indexBytes:2**21}})
  const detail = run([variant({metrics:{medianMs:0.3}}),a,b])
  const {headline,reason,tradeoff,certainty} = explainComparison(detail,2,1)
  assert.match(headline,/인덱스 A 10 ms → 인덱스 B 2 ms/)
  assert.match(headline,/80% 짧/)
  assert.match(reason,/커버링/)
  assert.match(reason,/ROWID 접근이 사라/)
  assert.match(reason,/별도 정렬 단계도 사라/)
  assert.match(tradeoff,/70블록에서 4블록/)
  assert.match(tradeoff,/1 MiB에서 2 MiB/)
  assert.match(certainty,/겹치지 않았/)
  const reverse = explainComparison(detail,1,2)
  assert.match(reverse.headline,/400% 길/)
  assert.match(reverse.reason,/ROWID를 따라/)
  assert.match(reverse.reason,/별도 정렬 단계가 생/)
})

test('separates an unused secondary index from skip scan and a different index', () => {
  const base = variant({plan:[root,full]})
  const unused = variant({columns:['region','status'],metrics:{selectivity:81},plan:[root,full]})
  const skipped = step(1,0,'INDEX SKIP SCAN',index)
  const used = variant({columns:['region','status'],plan:[root,skipped]})
  const other = variant({columns:['region','status'],plan:[root,step(1,0,'INDEX UNIQUE SCAN','SYS_PK')]})
  assert.match(explainComparison(run([base,unused]),1,0).reason,/탐색 단계가 없고 테이블 전체 스캔/)
  assert.match(explainComparison(run([base,unused]),1,0).reason,/81%/)
  assert.match(pathLabel(used),/스킵 스캔/)
  assert.doesNotMatch(explainComparison(run([base,used]),1,0).reason,/커버링/)
  assert.match(explainStep(skipped,spec,used),/선두 컬럼의 값별로/)
  assert.match(explainComparison(run([base,other]),1,0).reason,/보조 인덱스에서 읽는 단계가 보이지/)
})

test('never reports an estimated plan or an unknown metric as an observation', () => {
  const estimated = variant({plan:[root,{...full,estimatedRows:123456}],planText:'[EXPLAIN PLAN] session estimate'})
  const missing = variant()
  assert.equal(observed(estimated),false)
  assert.equal(observed(missing),false)
  assert.equal(observed(variant({plan:[root,full]})),true)
  assert.match(pathLabel(estimated),/^예상 · 테이블 전체/)
  assert.match(pathLabel(missing),/측정 불가/)
  const result = explainComparison(run([missing,estimated]),1,0)
  assert.match(result.headline,/비교할 수 없/)
  assert.match(result.reason,/예상한 접근 경로/)
  assert.match(result.certainty,/원인을 확인할 수 없/)
  assert.equal(result.tradeoff,'')
  assert.match(explainStep(estimated.plan[1],spec,estimated),/예상 행 수는 123,456건/)
  assert.doesNotMatch([result.headline,result.reason,result.tradeoff].join(' '),/NaN|Infinity|0 ms/)
  assert.doesNotThrow(() => explainComparison({spec},0,0))
})

test('explains the observed median while acknowledging overlapping repetitions and missing averages', () => {
  const a = variant({samples:[12,13,10,14,11]})
  const b = variant({samples:[10,12,11,9,13]})
  const noisy = explainComparison(run([a,b]),1,0)
  assert.match(noisy.headline,/12 ms → 인덱스 A 11 ms/)
  assert.match(noisy.certainty,/가운데 50% 구간이 겹칩니다/)
  assert.deepEqual(a.samples,[12,13,10,14,11])
  const meanOnly = explainComparison(run([variant({metrics:{wallMs:0}}),variant({metrics:{wallMs:2}})]),1,0)
  assert.match(meanOnly.headline,/평균 실행 시간은 2 ms 길/)
  assert.doesNotMatch(meanOnly.headline,/Infinity|NaN/)
})

test('DML describes only the changed index keys and measured write cost', () => {
  const base = variant({metrics:{redoBytes:2048}})
  const extra = variant({columns:['status','order_date'],metrics:{redoBytes:4096}})
  const payload = run([base,extra],{operation:'UPDATE'})
  const changed = explainComparison(payload,1,0)
  assert.match(changed.reason,/1,000건을 수정/)
  assert.match(changed.reason,/키도 갱신/)
  assert.match(changed.tradeoff,/2 KiB에서 4 KiB/)
  const unaffected = variant({columns:['customer_id']})
  assert.match(explainComparison(run([base,unaffected],{operation:'UPDATE'}),1,0).reason,/키에 들어 있지/)
  assert.match(explainComparison(run([base,unaffected],{operation:'INSERT'}),1,0).reason,/키도 갱신/)
})

test('orders plan children before parents and handles duplicate roots and malformed links', () => {
  const steps = [root,step(3,1,'FILTER'),step(1,0,'VIEW'),step(2,1,'INDEX RANGE SCAN',index),step(4,99,'FILTER')]
  assert.deepEqual(orderedPlan(steps).map(s=>s.id),[2,3,1,0,4])
  assert.deepEqual(steps.map(s=>s.id),[0,3,1,2,4])
  const cycle = [step(1,2,'FILTER'),step(2,1,'FILTER'),step(3,3,'VIEW')]
  assert.deepEqual(new Set(orderedPlan(cycle).map(s=>s.id)),new Set([1,2,3]))
  assert.match(explainStep({...full,actualRows:0},spec,variant({plan:[root,full]})),/내보낸 행은 0건/)
  assert.doesNotMatch(explainStep(step(1,0,'INDEX FAST FULL SCAN',index),spec,variant()),/키 순서대로/)
})

test('lessons on rows, full scans, B-trees and ROWIDs answer from their respective observations', () => {
  const base = variant({plan:[root,full],metrics:{rows:7,indexBytes:0}})
  const a = variant({columns:['customer_id'],plan:[root,step(1,0,'TABLE ACCESS BY INDEX ROWID BATCHED',orders),
    step(2,1,'INDEX RANGE SCAN',index)],metrics:{rows:7,indexBytes:2**21,blevel:1,leafBlocks:123}})
  const detail = run([base,a],{sort:'NONE'})
  assert.match(lessonObservation(detail,3),/기준 7건, 인덱스 A 7건.*기준 0 MiB, 인덱스 A 2 MiB/)
  const unused = variant({columns:['product_id'],plan:[root,full]})
  assert.match(lessonObservation(run([base,unused]),2),/테이블 전체 스캔.*인덱스를 읽는 단계는 보이지/)
  assert.match(lessonObservation(detail,5),/INDEX RANGE SCAN.*브랜치 단계 수는 1.*인덱스 전체의 리프 블록은 123개/)
  assert.match(lessonObservation(detail,6),/ROWID로 테이블에서 값을 읽는/)
})

test('selectivity, date-condition and skew lessons report only the measured member of each pair', () => {
  const detail = run([variant({metrics:{selectivity:0}}),variant({plan:[root,full]})],
    {value:'rare',predicate:'date_function'})
  assert.match(lessonObservation(detail,9),/하한은 99,900.*0%.*10,000으로 바꾼 실험과 비교/)
  assert.match(lessonObservation(detail,14),/TRUNC 함수 조건.*테이블 전체 스캔.*날짜 범위 조건으로 측정/)
  assert.match(lessonObservation(detail,15),/제주로 조회.*0%.*서울로도 측정/)
  assert.match(lessonObservation(run([variant(),variant()],{value:'common'}),15),/서울로 조회.*비율은 측정하지 못/)
})

test('joint lessons distinguish measured reads, coverage, sorting, and unavailable cursor plans', () => {
  const a = variant({columns:['customer_id'],plan:[root,step(1,0,'WINDOW SORT PUSHED RANK'),
    step(2,1,'TABLE ACCESS BY INDEX ROWID',orders),step(3,2,'INDEX RANGE SCAN',index)],
    metrics:{bufferGets:56, rows:98}})
  const b = variant({columns:['customer_id','order_date','amount'],plan:[root,step(1,0,'WINDOW NOSORT STOPKEY'),
    step(2,1,'INDEX RANGE SCAN DESCENDING',index)],metrics:{bufferGets:6, rows:98}})
  const detail = run([variant({metrics:{selectivity:82}}),a,b])
  assert.match(lessonObservation(detail,11),/인덱스 A 56블록, 인덱스 B 6블록/)
  assert.match(lessonObservation(detail,12),/인덱스 A의 실제 계획.*ROWID.*인덱스 B의 실제 계획.*커버링/)
  assert.match(lessonObservation(detail,13),/인덱스 A의 실제 계획.*정렬하는 단계가 있습니다.*인덱스 B의 실제 계획.*정렬하는 단계가 보이지.*98건/)
  assert.match(lessonObservation(detail,17),/전체의 82%.*ROWID.*커버링.*56블록/)
  const estimate = run([variant(),a,{...b,planText:'[EXPLAIN PLAN]'}])
  const result = lessonObservation(estimate,13)
  assert.match(result,/인덱스 B의 예상 경로.*실제 접근 경로는 확인할 수 없/)
  assert.doesNotMatch(result,/정렬하는 단계가 보이지/)
})

test('the writing lesson compares B with baseline including contrary results and missing redo', () => {
  const a = variant({metrics:{redoBytes:32*1024}})
  const b = variant({metrics:{redoBytes:2*1024,wallMs:12}})
  const detail = run([variant({metrics:{redoBytes:3*1024,wallMs:8}}),a,b],{operation:'UPDATE'})
  assert.match(lessonObservation(detail,18),/기준 3 KiB, 인덱스 B 2 KiB.*리두가 줄었습니다.*기준 8 ms, 인덱스 B 12 ms/)
  const missing = run([variant({metrics:{redoBytes:0}}),a],{operation:'UPDATE'})
  assert.match(lessonObservation(missing,18),/기준 0 KiB, 인덱스 B 측정 불가/)
  assert.doesNotMatch(lessonObservation(missing,18),/리두가 늘었습니다|리두가 줄었습니다/)
  for (let i=0;i<20;i++) {
    assert.ok(lessonObservation({spec},i).includes('아직'))
    assert.doesNotMatch(lessonObservation(missing,i),/undefined|NaN|Infinity/)
  }
})

test('SQL, blocks, and plan lessons distinguish source rows, reads, and estimated cost', () => {
  const base = variant({metrics:{rows:35,bufferGets:12},plan:[{...root,cost:8},full]})
  const detail = run([base],{sort:'NONE',projection:'product'})
  assert.match(lessonObservation(detail,0),/조건에 해당한 주문은 35건.*건수, 금액 합계, 가장 큰 상품 번호.*한 행/)
  assert.match(lessonObservation(detail,1),/35건.*12블록.*같은 블록을 여러 번/)
  assert.match(lessonObservation(detail,4),/실제 계획.*전체 스캔.*예상 비용은 8.*상대값/)
  const top = run([variant({metrics:{rows:100}})],{sort:'DESC'})
  assert.match(lessonObservation(top,0),/최대 100건.*실제 반환 건수는 100건/)
})

test('cache and metric observations preserve measured zero, units, and warm-run boundaries', () => {
  const detail = run([variant({metrics:{bufferGets:250,medianMs:8}}),variant({metrics:{bufferGets:125,diskReads:0,cpuMs:0,wallMs:12,medianMs:10,p95Ms:22}})])
  assert.match(lessonObservation(detail,7),/125블록.*물리적 읽기는 0회.*준비 실행/)
  assert.doesNotMatch(lessonObservation(detail,7),/적중률|100%/)
  assert.match(lessonObservation(detail,8),/기준 8 ms → 인덱스 A 10 ms.*응답 시간은 단축되지 않았습니다.*CPU 시간은 0 ms.*P95는 22 ms/)
  assert.match(lessonObservation(run([variant()]),7),/물리적 읽기는 측정 불가/)
})

test('adding MAX(product_id) prevents a false claim of coverage by the amount index', () => {
  const indexPlan = [root,step(1,0,'INDEX RANGE SCAN',index)]
  const base = variant({plan:[root,full],metrics:{selectivity:0.01}})
  const incomplete = variant({columns:['amount'],plan:indexPlan})
  const spec = {sort:'NONE',predicate:'amount',value:'rare',projection:'product'}
  const detail = run([base,incomplete],spec)
  assert.doesNotMatch(lessonObservation(detail,9),/커버링/)
  assert.doesNotMatch(explainComparison(detail,1,0).reason,/커버링/)
  const covered = variant({columns:['amount','product_id'],plan:indexPlan})
  assert.match(explainComparison(run([base,covered],spec),1,0).reason,/커버링/)
  const aggregate = step(1,0,'SORT AGGREGATE')
  assert.match(explainStep(aggregate,spec,incomplete),/가장 큰 상품 번호/)
  const backToTable = variant({columns:['amount'],plan:[root,step(1,0,'TABLE ACCESS BY INDEX ROWID',orders),step(2,1,'INDEX RANGE SCAN',index)]})
  assert.match(lessonObservation(run([base,backToTable],spec),9),/0\.01%.*ROWID.*10,000/)
})

test('clustering reports each measured statistic without inventing a reordered table', () => {
  const detail = run([variant(),variant({metrics:{clusteringFactor:23456}}),variant()])
  assert.match(lessonObservation(detail,10),/인덱스 A의 클러스터링 팩터는 23,456.*인덱스 B의 클러스터링 팩터는 측정 불가.*같은 테이블 배치/)
})

test('cardinality comparisons use estimated and last actual rows from the same non-aggregate access step', () => {
  const aggregate = step(1,0,'SORT AGGREGATE',undefined,{estimatedRows:1,actualRows:1})
  const scan = step(2,1,'TABLE ACCESS STORAGE FULL',orders,{estimatedRows:10,actualRows:830})
  const a = variant({plan:[root,aggregate,scan],metrics:{rows:1234}})
  const info = lessonObservation(run([variant(),a],{predicate:'region'}),16)
  assert.match(info,/TABLE ACCESS STORAGE FULL.*10건.*830건/)
  assert.doesNotMatch(info,/1,234건|AGGREGATE/)
  assert.match(lessonObservation(run([variant(),{...a,planText:'[EXPLAIN PLAN]'}]),16),/10건.*실제 출력은 측정 불가.*예상 계획/)
  assert.match(lessonObservation(run([variant({plan:[root,aggregate]})]),16),/집계 전.*확인할 수 없/)
})

test('mission compares only submitted designs and measured timings; expected sorts stay unconfirmed', () => {
  const b = variant({plan:[root,step(1,0,'WINDOW NOSORT STOPKEY')],metrics:{rows:100,wallMs:5}})
  const a = variant({plan:[root,step(1,0,'WINDOW SORT PUSHED RANK')],planText:'[EXPLAIN PLAN]',metrics:{rows:100}})
  const info = lessonObservation(run([variant(),a,b]),19)
  assert.match(info,/인덱스 A의 평균 시간은 측정 불가.*실제 접근 경로는 확인할 수 없/)
  assert.match(info,/인덱스 B의 평균 시간은 5 ms.*100건.*따로 정렬하는 단계가 보이지/)
  assert.doesNotMatch(lessonObservation(run([variant(),a]),19),/인덱스 B/)
})
