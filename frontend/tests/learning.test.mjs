import assert from 'node:assert/strict'
import test from 'node:test'
import {isDeepStrictEqual} from 'node:util'
import {lessons} from '../src/lessons.ts'
import {attemptFor, followUps, predictionFor, rememberAttempt, savePrediction} from '../src/learning.ts'

const select = {
  scenario:'customer', size:100000, distribution:'uniform', operation:'SELECT',
  predicate:'customer', sort:'NONE', value:'common', repetitions:5, indexes:[['customer_id']]
}
const columns = new Set(['order_id','customer_id','product_id','status','order_date','amount','region'])

function checkIndexes(indexes) {
  assert.ok(indexes.length <= 2, 'at most two candidate designs')
  assert.equal(new Set(indexes.map(index => index.join(','))).size, indexes.length, 'distinct designs')
  for (const index of indexes) {
    assert.ok(index.length >= 1 && index.length <= 4)
    assert.equal(new Set(index).size, index.length, 'distinct columns in a design')
    assert.ok(index.every(c => columns.has(c)))
    assert.notDeepEqual(index, ['order_id'], 'the primary key is already indexed')
  }
}

test('the twelve lessons each connect a prediction and concept quiz to the intended topic', () => {
  // Check the selected answers as well as the bounds. A reordered list can leave an index in range.
  const topics = [
    [/행과 블록/, /공간/, /여러 건/],
    [/전체 테이블 스캔/, /테이블을 훑/, /조건에 맞는 주문/],
    [/B-Tree/, /구간/, /같은 깊이/],
    [/ROWID/, /테이블에서/, /행이 저장된 위치/],
    [/선택도/, /비율이 커/, /^5%$/],
    [/복합 인덱스/, /고객 번호 → 날짜/, /한 지역 안/],
    [/커버링/, /고객 번호와 금액/, /테이블 접근/],
    [/정렬/, /고객 번호와 주문 날짜/, /더 많이 읽고/],
    [/날짜 함수/, /범위 조건/, /16일 자정보다 작다/],
    [/편중/, /드문 제주/, /값별 분포/],
    [/쓰기/, /리두가 늘/, /같은 원래 값/],
    [/옵티마이저/, /전체 스캔/, /비용을 12로 추정/]
  ]
  assert.equal(lessons.length, topics.length)
  for (const [i, lesson] of lessons.entries()) {
    const [title, prediction, quiz] = topics[i]
    assert.match(lesson.title, title)
    for (const field of ['concept','question','why','feedback','watch']) {
      assert.ok(lesson[field].trim(), lesson.title + ' · ' + field)
    }
    assert.ok(lesson.terms.length > 0 && lesson.terms.every(([word, meaning]) => word && meaning))
    assert.notEqual(lesson.predict, lesson.quiz)
    for (const [items, answer, expected] of [
      [lesson.options, lesson.answer, prediction], [lesson.choices, lesson.correct, quiz]
    ]) {
      assert.ok(items.length >= 2 && new Set(items).size === items.length)
      assert.ok(Number.isInteger(answer) && answer >= 0 && answer < items.length)
      assert.match(items[answer], expected, lesson.title)
    }
    if (lesson.settings.indexes) checkIndexes(lesson.settings.indexes)
    assert.equal(lesson.settings.operation ?? 'SELECT', i === 10 ? 'UPDATE' : 'SELECT')
  }
  assert.equal(lessons[8].scenario, 'function')
  assert.equal(lessons[10].scenario, 'write')
})

function checkedFollowUps(spec) {
  const before = structuredClone(spec)
  const links = followUps(spec)
  assert.ok(links.length > 0)
  const distinct = new Set()
  for (const {target, label, watch} of links) {
    assert.ok(label.trim() && watch.trim())
    assert.deepEqual(Object.keys(target).sort(), Object.keys(before).sort())
    const changed = Object.keys(target).filter(key => !isDeepStrictEqual(target[key], before[key]))
    assert.equal(changed.length, 1, label)
    assert.ok(['indexes','value','distribution','predicate','operation'].includes(changed[0]), label)
    checkIndexes(target.indexes)
    if (changed[0] === 'indexes' && before.indexes.length) {
      assert.equal(target.indexes.length, before.indexes.length)
      assert.equal(target.indexes.filter((idx,i) => !isDeepStrictEqual(idx,before.indexes[i])).length, 1)
    }
    distinct.add(JSON.stringify(target))
  }
  assert.equal(distinct.size, links.length, 'duplicate suggestions')
  assert.deepEqual(spec, before, 'keeps the source experiment intact')
  return links.map(link => link.target)
}

test('suggestions change one setting and keep index designs distinct, editable and within Oracle limits', () => {
  const designs = [
    [], [['region']], [['amount']], [['customer_id'],['customer_id','amount']],
    [['customer_id','order_date'],['order_date','customer_id']],
    [['region','status','order_date','order_id'],['customer_id','amount']]
  ]
  for (const predicate of ['customer','customer_date','status','region','amount','date','date_function']) {
    for (const value of ['common','rare']) {
      for (const indexes of designs) checkedFollowUps({...select,predicate,value,indexes})
    }
  }
})

test('date suggestions compare the same day in both directions and avoid inactive value controls', () => {
  for (const [from,to] of [['date','date_function'],['date_function','date']]) {
    const spec = {...select,scenario:'function',predicate:from,indexes:[['order_date']]}
    const next = checkedFollowUps(spec)
    assert.ok(next.some(target => isDeepStrictEqual(target,{...spec,predicate:to})))
    assert.ok(next.every(target => target.value === spec.value))
  }
})

test('write suggestions can switch between INSERT and UPDATE without modifying any SELECT-only filter', () => {
  for (const [from,to] of [['UPDATE','INSERT'],['INSERT','UPDATE']]) {
    const spec = {...select,scenario:'write',operation:from,indexes:[['status'],['status','amount']]}
    const next = checkedFollowUps(spec)
    assert.ok(next.some(target => isDeepStrictEqual(target,{...spec,operation:to})))
    assert.ok(next.every(target =>
      target.predicate === spec.predicate && target.distribution === spec.distribution &&
      target.sort === spec.sort && target.value === spec.value))
  }
})

function replaceStorage(t, storage) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage')
  Object.defineProperty(globalThis, 'sessionStorage', {configurable:true, value:storage})
  t.after(() => {
    if (descriptor) Object.defineProperty(globalThis, 'sessionStorage', descriptor)
    else delete globalThis.sessionStorage
  })
}

test('blocked storage still keeps independent predictions and the latest lesson attempt for this tab', t => {
  const denied = () => { throw new Error('storage disabled') }
  replaceStorage(t, {getItem:denied, setItem:denied})
  const first = '50000000-0000-4000-8000-000000000001'
  const second = '50000000-0000-4000-8000-000000000002'
  const prediction = {lesson:2, pick:'구간', prompt:'어느 경로?', hint:'리프 블록'}
  savePrediction(first, prediction)
  const attempt = {id:first, reused:false, pick:1}
  rememberAttempt(2, attempt)
  assert.deepEqual(predictionFor(first), prediction)
  savePrediction(first,{...prediction,lesson:3,pick:'테이블 접근'})
  assert.deepEqual(predictionFor(first,2),prediction)
  assert.equal(predictionFor(first,3).pick,'테이블 접근')
  assert.equal(predictionFor(first,4),undefined)
  assert.deepEqual(attemptFor(2), attempt)
  assert.equal(predictionFor(second), undefined)
  rememberAttempt(2, {id:second, reused:true, pick:0})
  assert.deepEqual(attemptFor(2), {id:second, reused:true, pick:0})
  savePrediction(first)
  assert.equal(predictionFor(first), undefined)
})

test('a quota error cannot resurrect a previously stored prediction after editing or clearing it', t => {
  const id = '50000000-0000-4000-8000-000000000003'
  const values = new Map()
  let full = false
  replaceStorage(t, {
    getItem:key => values.get(key) ?? null,
    setItem(key, value) {
      if (full) throw new Error('quota exceeded')
      values.set(key, value)
    }
  })
  const prediction = {pick:'기준', prompt:'어느 쪽이 빠를까요?'}
  savePrediction(id, prediction)
  assert.deepEqual(predictionFor(id), prediction)
  full = true
  savePrediction(id, {...prediction,pick:'A'})
  assert.equal(predictionFor(id).pick, 'A')
  savePrediction(id)
  assert.equal(predictionFor(id), undefined)
})
