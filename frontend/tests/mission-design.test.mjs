import test from 'node:test'
import assert from 'node:assert/strict'
import {blank, designAdvice, designError, editDesign, missionSpec, restoreMission, sameConditions, saveMission} from '../src/missionDesign.ts'
import {completed, lessonReference, progressKey} from '../src/learning.ts'
import {lessons} from '../src/lessons.ts'

test('migrates only recognizable completions, by topic, without counting a lesson twice',()=>{
  const topics=lessons.map(t=>t.slug)
  const saved=new Map([['index-lab.learn.completed.v1','[0,3,6,10,11,23,"2"]'],[progressKey,'["covering","sql","mission","x"]']])
  assert.deepEqual(completed(topics,k=>saved.get(k)).map(i=>topics[i]),['sql','blocks','rowid','covering','optimizer','write','mission'])
  assert.deepEqual(completed(topics,()=>{throw new Error()}),[])
  for(const [i,lesson] of lessons.entries()){
    assert.equal(lessonReference(i,2),['composite','covering','sort','optimizer'].includes(lesson.slug)?1:0)
    assert.equal(lessonReference(i,1),0)
  }
})

test('missions bind a read and optional insert to the same design and role',()=>{
  const {indexes}=blank()
  const guest=missionSpec({},false,indexes)
  assert.equal(guest.size,100000)
  assert.equal(guest.repetitions,5)
  assert.equal(guest.sort,'DESC')
  assert.throws(()=>missionSpec({},false,indexes,true))
  const read=missionSpec({},true,indexes),write=missionSpec({},true,indexes,true)
  assert.equal(read.size,1000000)
  assert.equal(read.repetitions,10)
  assert.equal(write.operation,'INSERT')
  assert.equal(write.sort,'NONE')
  assert.equal(sameConditions(read,write),false)
  assert.equal(sameConditions(read,guest),false)
  assert.equal(sameConditions({...read,indexes:[...indexes].reverse()},read),false)
  assert.equal(sameConditions({...write,sort:read.sort,operation:read.operation},read),true)
})

test('editing invalidates measurements, selection and notes. Design hints distinguish different orders',()=>{
  const before={...blank(),pick:2,read:{id:'abc'},write:{id:'abc'},chosen:2,review:'메모'}
  const after=editDesign(before,[['customer_id']])
  assert.equal(after.pick,1)
  assert(!after.read&&!after.write&&!after.review&&after.chosen==null)
  assert(designError([]))
  assert(designError([['order_id']]))
  assert(designError([['amount'],['amount']]))
  assert(!designError(after.indexes))
  assert.match(designAdvice(['customer_id','order_date','amount']),/인덱스만/)
  assert.match(designAdvice(['order_date','customer_id']),/다른 고객/)
})

test('keeps admin and guest drafts separate and tolerates blocked storage',t=>{
  const cache=new Map()
  t.after(()=>delete globalThis.sessionStorage)
  globalThis.sessionStorage={getItem:k=>cache.get(k),setItem:(k,v)=>cache.set(k,v)}
  const d={...blank(),reason:'고객부터',chosen:0,review:'비교 완료'}
  assert(saveMission(d,true))
  const allowed=d.indexes.flat()
  assert.deepEqual(restoreMission(true,allowed),d)
  assert.deepEqual(restoreMission(false,allowed),blank())
  assert.deepEqual(restoreMission(true,['order_date']),blank())
  delete globalThis.sessionStorage
  assert.equal(saveMission(d,false),false)
  assert.deepEqual(restoreMission(false,allowed),blank())
})
