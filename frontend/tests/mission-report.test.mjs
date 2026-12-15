import test from 'node:test'
import assert from 'node:assert/strict'
import {missionFacts, goalFeedback, designReason, findInsertVariant, median} from '../src/missionReportData.ts'

const design = (columns=[],metrics={},operations=[]) => ({columns,metrics,samples:[],
  plan:operations.map(([operation,objectName],id)=>({id,parentId:id===0?null:id-1,operation,objectName})),planText:'',insights:[]})
const base=design([],{medianMs:7,bufferGets:14,indexBytes:0},[['SORT ORDER BY STOPKEY'],['TABLE ACCESS STORAGE FULL','LAB_GUEST_ORDERS']])
const a=design(['customer_id','order_date','amount'],{medianMs:8,bufferGets:3,indexBytes:1048576},[
  ['WINDOW NOSORT STOPKEY'],['INDEX RANGE SCAN DESCENDING','LAB_GUEST_IDX']])
const b=design(['customer_id'],{medianMs:6,bufferGets:5,indexBytes:undefined},[
  ['SORT ORDER BY STOPKEY'],['TABLE ACCESS BY INDEX ROWID BATCHED','LAB_GUEST_ORDERS'],['INDEX RANGE SCAN','LAB_GUEST_IDX']])

test('each goal reflects its measured outcome, including ties and missing sizes',()=>{
  const facts=[base,a,b].map(v=>missionFacts(v,true))
  assert.match(goalFeedback(facts,1,'reads'),/3 블록.*가장 작은/)
  assert.match(goalFeedback(facts,1,'speed'),/8 ms.*인덱스 B의 6 ms/)
  assert.match(goalFeedback(facts,0,'space'),/0 MiB.*수집한 설계 중/)
  assert.match(goalFeedback(facts,2,'space'),/측정값이 없어/)
  assert.match(goalFeedback(facts,1,'sort'),/별도 정렬 단계가 없습니다/)
  assert.match(goalFeedback(facts,2,'sort'),/정렬 단계가 있습니다.*인덱스 A/)
  assert.match(goalFeedback([facts[0],{...facts[1],speed:7.0002}],1,'speed'),/표시 정밀도에서 같/)
})

test('labels a covered plan and bounded order only with matching plan evidence',()=>{
  const facts=missionFacts(a,true)
  assert.ok(facts.limit)
  assert.ok(!facts.sort)
  assert.match(designReason(a,facts),/날짜.*거꾸로.*인덱스만/)
  assert.match(designReason(b,missionFacts(b,true)),/별도 정렬.*ROWID/)
  const guess=missionFacts(a,false)
  assert.match(goalFeedback([guess],0,'sort'),/실제 실행 계획을 확인할 수 없어/)
  assert.doesNotMatch(designReason(a,guess),/인덱스만 읽었/)
  assert.match(designReason(base,missionFacts(base,true)),/테이블 전체 스캔/)
  assert.doesNotMatch(designReason(b,missionFacts(b,true)),/인덱스만/)
})

test('paired INSERT lines match the same ordered keys and median tolerates unavailable data',()=>{
  const reverse=design(['amount','order_date','customer_id'])
  assert.equal(findInsertVariant([base,reverse,b,a],a),a)
  assert.equal(findInsertVariant([base,reverse,b],a),undefined)
  assert.equal(median({...a,metrics:{},samples:[5,2,1,4]}),3)
  assert.equal(median({...a,metrics:{},samples:[undefined,4]}),undefined)
  assert.equal(median({...a,metrics:{medianMs:0}}),0)
})
