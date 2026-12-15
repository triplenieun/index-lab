import {Fragment, useEffect, useMemo, useState} from 'react'
import {ArrowDown, ArrowLeftRight, ChevronLeft, ChevronRight, GitFork, Pause, Play, RotateCcw} from 'lucide-react'
import type {Spec} from './model'
import './traversal.css'

type Order = {order_id:number; customer_id:number; order_date:string; amount:number; region:string; status:string; product_id:number}
type Column = keyof Order
type Phase = 'ready'|'root'|'branch'|'leaf'|'table'|'sort'|'change'|'done'
type Event = {phase:Phase; title:string; text:string; node?:string; block?:number; hits?:number[]; writes?:number; candidates?:Order[]; fetched?:Order}
type Condition = {col:Column; exact:boolean; indexable:boolean; test:(r:Order)=>boolean}
type Path = {columns:string[]; route:string; steps:Event[]; leaves:Order[][]; field:Column; rows:Order[]; covering?:boolean}
type Props = {spec:Spec; focus?:number; reference?:number; operation?:string; onFocus?:(i:number)=>void; onReference?:(i:number)=>void}

const designName=(i:number)=>['기준','인덱스 A','인덱스 B'][i]
const block=(row:Order)=>Math.floor((row.order_id-1)/3)+1
const rid=(row:Order)=>'B'+block(row)+':'+((row.order_id-1)%3+1)
const names:Record<Column,string>={order_id:'주문',customer_id:'고객',order_date:'주문일',amount:'금액',region:'지역',status:'상태',product_id:'상품'}
function queryLabel(s:Spec){
  if(s.operation==='UPDATE')return 'amount + 100 · status 변경'
  if(s.operation==='INSERT')return '기존 주문을 복사해 새 주문 추가'
  const rare=s.value==='rare',customer='customer_id = '+(rare?'7351':'42')
  const conditions:Record<string,string>={customer,customer_date:customer+' · 4월 1일 ≤ 주문일 < 7월 1일',date:'6월 15일 ≤ 주문일 < 6월 16일',
    date_function:'TRUNC(order_date) = 6월 15일',amount:(rare?'99,900':'10,000')+' ≤ amount < 100,000',status:"status = '"+(rare?'CANCELLED':'COMPLETE')+"'",
    region:"region = '"+(rare?'JEJU':'SEOUL')+"'"}
  return (conditions[s.predicate]||customer)+(s.sort==='NONE'?'':' · ORDER BY order_date '+s.sort)
}
function smallValue(value:string|number){
  if(typeof value==='number')return value>=10000?(value/1000)+'k':String(value)
  if(/^\d{4}-/.test(value))return value.slice(5,10).replace('-','/')
  return ({COMPLETE:'완료',CANCELLED:'취소',PENDING:'대기',SEOUL:'서울',BUSAN:'부산',JEJU:'제주'} as Record<string,string>)[value]||value
}
function orders(skew:boolean):Order[]{
  const customers=skew?[42,108,42,7351,42,42,305,42,330,42,111,607]:[42,108,305,7351,111,42,305,98,330,218,111,607]
  const dates=['05-12 09:20','06-15 08:12','08-21 14:10','04-19 19:22','02-08 08:10','08-14 10:20',
    '06-15 18:45','01-10 12:10','07-03 11:25','04-27 09:22','06-16 03:20','10-05 19:10']
  const amounts=[6800,14300,42800,99950,8700,29100,10200,73500,5900,18200,93600,3600]
  return customers.map((customer_id,i)=>({order_id:i+1,customer_id,order_date:'2025-'+dates[i],amount:amounts[i],
    product_id:[17,81,62,35,23][i%5],region:skew?(i===3?'JEJU':i%4===2?'BUSAN':'SEOUL'):['SEOUL','BUSAN','JEJU'][i%3],
    status:skew?(i===3?'CANCELLED':i%5===2?'PENDING':'COMPLETE'):['COMPLETE','PENDING','CANCELLED'][i%3]}))
}
function filters(spec:Spec):Condition[]{
  const rare=spec.value==='rare'
  const customer:Condition={col:'customer_id',exact:true,indexable:true,test:r=>r.customer_id===(rare?7351:42)}
  const date:Condition={col:'order_date',exact:false,indexable:true,test:r=>r.order_date>='2025-04-01'&&r.order_date<'2025-07-01'}
  switch(spec.predicate){
    case 'customer_date':return [customer,date]
    case 'date':case 'date_function':return [{...date,indexable:spec.predicate==='date',test:r=>r.order_date.slice(0,10)==='2025-06-15'}]
    case 'amount':return [{col:'amount',exact:false,indexable:true,test:r=>r.amount>=(rare?99900:10000)&&r.amount<100000}]
    case 'region':return [{col:'region',exact:true,indexable:true,test:r=>r.region===(rare?'JEJU':'SEOUL')}]
    case 'status':return [{col:'status',exact:true,indexable:true,test:r=>r.status===(rare?'CANCELLED':'COMPLETE')}]
    default:return [customer]
  }
}
function compare(a:Order,b:Order,columns:Column[]){
  for(const field of columns){
    if(a[field]<b[field])return -1
    if(a[field]>b[field])return 1
  }
  return a.order_id-b.order_id
}
function buildPath(spec:Spec,rawCols:string[],base:Order[],operation=''):Path{
  const cols=rawCols as Column[]
  const predicates=filters(spec)
  const field=spec.operation==='SELECT'?predicates[0].col:spec.operation==='INSERT'?'order_id':'amount'
  const passes=(r:Order)=>predicates.every(p=>p.test(r))
  const ordered=[...base].sort((a,b)=>compare(a,b,cols))
  const leaves=[0,3,6,9].map(i=>ordered.slice(i,i+3))
  const rows=[...base]
  const steps:Event[]=[{phase:'ready',title:'시작 전',text:cols.length?'정렬된 인덱스 키와 테이블 블록을 따라가세요.':'주문이 저장된 순서와 조건값의 위치를 확인하세요.'}]
  const path:Path={columns:rawCols,steps,leaves,field,rows,route:''}
  const descend=(i:number)=>{
    steps.push({phase:'root',node:'R',title:'루트 읽기',text:'경계 키를 비교해 탐색할 브랜치를 고릅니다.'},
      {phase:'branch',node:'N'+(1+Math.floor(i/2)),title:'브랜치 읽기',text:'첫 후보 키가 있는 리프 L'+(i+1)+'로 내려갑니다.'})
  }
  if(spec.operation!=='SELECT'){
    const insert=spec.operation==='INSERT'
    const old=base[0]
    const changed=insert?{...old,order_id:13,order_date:old.order_date.replace('2025','2026')}:
      {...old,amount:old.amount+100,status:old.status==='COMPLETE'?'PENDING':'COMPLETE'}
    if(insert)rows.push(changed)
    const affected=cols.length>0&&(insert||cols.includes('amount')||cols.includes('status'))
    path.route=insert?'행 삽입':'행 갱신'
    steps.push({phase:'change',block:block(changed),title:insert?'주문 한 건 추가':'주문 한 건 변경',
      text:insert?'새 주문을 B5에 넣습니다.':'B1의 첫 주문 금액을 100 올리고 상태를 바꿉니다.',hits:[changed.order_id]})
    if(affected){
      function mutation(row:Order,remove:boolean){
        const pos=ordered.findIndex(r=>compare(r,row,cols)>=0)
        const leaf=pos<0?3:Math.floor(pos/3)
        descend(leaf)
        steps.push({phase:'leaf',node:'L'+(leaf+1),title:remove?'이전 키 삭제':'새 키 삽입',writes:1,
          text:cols.map(c=>smallValue(row[c])).join(' · ')+' 키와 ROWID '+rid(changed)+' 항목을 '+(remove?'삭제합니다.':'기록합니다.')})
      }
      if(!insert)mutation(old,true)
      mutation(changed,false)
    }
    steps.push({phase:'done',title:'변경 완료',text:affected?'행 변경과 함께 보조 인덱스 항목도 갱신됐습니다.':cols.length?'변경한 값이 인덱스 컬럼에 없어 키를 유지합니다.':'유지할 보조 인덱스가 없습니다.'})
    return path
  }
  const prefix:Condition[]=[]
  const fastFull=operation.includes('INDEX FAST FULL SCAN')
  const allKeys=fastFull||operation.includes('INDEX FULL SCAN')
  for(const col of allKeys?[]:cols){
    const part=predicates.find(p=>p.col===col&&p.indexable)
    if(!part)break
    prefix.push(part)
    if(!part.exact)break
  }
  const fullTable=!cols.length||isFullTable(operation)
  const covering=[...predicates.map(p=>p.col),'amount',...(spec.sort==='NONE'?[]:['customer_id','order_date'])].every(c=>rawCols.includes(c))
  if(!fullTable)path.covering=covering
  const datePos=cols.indexOf('order_date')
  const indexOrder=!fullTable&&!fastFull&&datePos>=0&&cols.slice(0,datePos).every(c=>predicates.some(p=>p.col===c&&p.exact))
  if(fullTable){
    path.route='테이블 전체 스캔'
    for(let b=1;b<=4;b++){
      const hits=base.filter(r=>block(r)===b&&passes(r)).map(r=>r.order_id)
      steps.push({phase:'table',block:b,hits,title:'테이블 B'+b+' 읽기',text:'블록의 주문 3건에 조건을 적용해 '+hits.length+'건을 찾습니다.'})
    }
  }else{
    const candidates=ordered.filter(r=>prefix.every(p=>p.test(r)))
    const seenLeaves=fastFull?[1,3,0,2]:[...new Set(candidates.map(r=>Math.floor(ordered.indexOf(r)/3)))]
    if(indexOrder&&spec.sort==='DESC')seenLeaves.reverse()
    path.route=fastFull?'빠른 인덱스 전체 스캔':prefix.length?'인덱스 범위 스캔':'인덱스 전체 스캔'
    if(fastFull){
      for(const node of ['R','N1','N2'])steps.push({phase:node==='R'?'root':'branch',node,title:'인덱스 블록 읽기',
        text:'인덱스 전체를 읽습니다. 루트와 브랜치의 분기 키는 결과 집계에 쓰지 않습니다.'})
    }else descend(seenLeaves[0]??0)
    for(const i of seenLeaves){
      const leafCandidates=leaves[i].filter(r=>candidates.includes(r)&&predicates.filter(p=>cols.includes(p.col)).every(p=>p.test(r)))
      if(indexOrder&&spec.sort==='DESC')leafCandidates.reverse()
      steps.push({phase:'leaf',node:'L'+(i+1),candidates:leafCandidates,hits:covering?leafCandidates.map(r=>r.order_id):[],
        title:'리프 L'+(i+1)+' 읽기',
        text:fastFull?'물리적 블록 순서로 읽을 수 있어 결과의 키 정렬 순서를 보장하지 않습니다.':
          allKeys?'정렬된 리프를 따라 전체 키를 확인합니다.':!prefix.length?'선두 키로 범위를 좁히기 어려워 리프를 차례로 살펴봅니다.':
          '이 블록에서 조건을 만족하는 키 '+leafCandidates.length+'개를 찾습니다.'})
      if(!covering)for(const r of leafCandidates){
        steps.push({phase:'table',block:block(r),fetched:r,hits:passes(r)?[r.order_id]:[],title:'ROWID로 원본 행 읽기',
          text:passes(r)?'이 행에서 조회에 필요한 컬럼을 읽습니다.':'남은 조건을 검사해 이 행을 제외합니다.'})
      }
    }
  }
  if(spec.sort!=='NONE'){
    steps.push({phase:'sort',title:indexOrder?'인덱스 순서 이용':'주문일로 정렬',
      text:indexOrder?'리프를 '+(spec.sort==='DESC'?'역방향':'순방향')+'으로 읽으면 주문일 순서를 얻습니다.':'조건에 맞는 주문을 날짜 '+(spec.sort==='DESC'?'내림차순':'오름차순')+'으로 모읍니다.'})
  }
  const matches=base.filter(passes)
  steps.push({phase:'done',title:'결과 반환',text:spec.sort==='NONE'?
    '일치 '+matches.length+'건 · 금액 합계 '+matches.reduce((sum,r)=>sum+r.amount,0).toLocaleString('ko-KR')+'원':
    '조건에 맞는 주문 '+matches.length+'건을 날짜 순서대로 반환합니다.'})
  return path
}

function isFullTable(operation:string){return operation.startsWith('TABLE ACCESS')&&operation.includes('FULL')}
function traceStage(path:Path,op:string){
  if(op.includes('ROWID'))return path.steps.findIndex(s=>s.fetched!==undefined)
  if(op.includes('SKIP SCAN')||op.includes('UNIQUE SCAN'))return -1
  const phase:Phase|undefined=isFullTable(op)?'table':op.includes('INDEX')?'leaf':
    op.includes('SORT')&&!op.includes('AGGREGATE')?'sort':op.includes('UPDATE')||op.includes('LOAD')?'change':
    op.includes('AGGREGATE')||op.includes('SELECT STATEMENT')?'done':undefined
  return phase===undefined?-1:path.steps.findIndex(s=>s.phase===phase)
}
function LeafExample({path,event,visited}:{path:Path;event:Event;visited:Event[]}){
  if(path.covering===undefined)return null
  const leaf=[...visited].reverse().find(s=>s.candidates)??path.steps.find(s=>s.candidates?.length)
  if(!leaf?.node)return null
  const candidates=leaf.candidates??[]
  const row=event.fetched??candidates[0]
  if(!row)return <div className="tv-example"><b>{leaf.node} 리프</b><p>이 리프에서 조건에 맞는 키를 찾지 못했습니다.</p></div>
  const fetched=visited.some(s=>s.fetched?.order_id===row.order_id)
  const price=row.amount.toLocaleString('ko-KR')+'원'
  return <div className="tv-example">
    <div className="tv-example-head"><b>{leaf.node} 리프의 {path.columns.length>1?'복합 키':'키'}</b><span>ROWID <code>{rid(row)}</code></span></div>
    <div className="tv-example-key" aria-label="인덱스에 저장된 키 값">
      {path.columns.map((c,i)=><Fragment key={c}>{i>0&&<span className="tv-key-next" aria-hidden="true">→</span>}
        <span>{names[c as Column]} <b>{c==='amount'?price:row[c as Column]}</b></span></Fragment>)}
    </div>
    <p>{path.covering?'조회에 필요한 값이 모두 이 키에 있어 테이블 접근을 생략합니다.':
      fetched?'원본 행에서 확인한 금액은 '+price+'입니다.':
      path.columns.includes('amount')?'나머지 조회 컬럼을 확인하려면 ROWID로 테이블 행을 찾아갑니다.':
      '금액은 테이블에 있습니다. 이 주소를 따라 B'+block(row)+' 블록으로 이동합니다.'}</p>
  </div>
}
function Lane({path,index,tick,designs,onSelect,label,playing}:{path:Path;index:number;tick:number;designs:number[];onSelect:(i:number)=>void;label:string;playing:boolean}){
  const visited=path.steps.slice(0,tick+1)
  const event=visited[visited.length-1]
  const nodes=new Set(visited.map(v=>v.node).filter(Boolean))
  const blocks=new Set(visited.map(v=>v.block).filter(Boolean))
  const hits=new Set(visited.flatMap(v=>v.hits??[]))
  const write=path.steps.some(s=>s.phase==='change')
  const writes=visited.reduce((sum,s)=>sum+(s.writes??0),0)
  function mark(key:string){return event.node===key?' now':nodes.has(key)?' seen':''}
  function indexNode(key:string,label:string,sub:string,hint:string){
    return <div key={key} className={'tv-node'+mark(key)} title={hint}><b>{label}</b><span>{sub}</span></div>
  }
  const first=path.columns[0] as Column
  return <div className={'tv-lane '+(index===0?'tv-base':index===2?'tv-alternative':'tv-index')}>
    <div className="tv-lane-head">
      <label><span className="tv-dot"/><select aria-label={label+'의 인덱스 선택'} value={index} onChange={e=>onSelect(+e.target.value)} disabled={designs.length<2}>
        {designs.map(i=><option key={i} value={i}>{designName(i)}</option>)}
      </select></label><span>{path.route}</span>
    </div>
    <div className="tv-design"><code>{path.columns.join(' → ')||'보조 인덱스 없음'}</code></div>
    {path.columns.length>0?<div className="tv-tree" aria-label="예시 인덱스의 루트, 브랜치, 리프">
      <div className="tv-tier tv-root">{indexNode('R','루트',smallValue(path.leaves[2][0][first]),'두 하위 브랜치를 나누는 첫 키')}</div>
      <div className="tv-tier tv-branches">{[0,1].map(i=>indexNode('N'+(i+1),'분기 '+(i+1),smallValue(path.leaves[i*2+1][0][first]),'브랜치의 경계 키'))}</div>
      <div className="tv-tier tv-leaves">{path.leaves.map((leaf,i)=>indexNode('L'+(i+1),'L'+(i+1),
        smallValue(leaf[0][first]),leaf.map(r=>path.columns.map(c=>r[c as Column]).join(', ')+' → '+rid(r)).join('\n')))}</div>
      <small className="tv-tree-note">L1~L4에는 각 리프의 첫 {names[first]} 값을 표시합니다.</small>
    </div>:<div className="tv-linear"><span>{write?'테이블 행 변경':'스캔 순서'}</span>
      <div className="tv-order-list">{(write?[path.steps[1].block!]:[1,2,3,4]).map((b,i)=><Fragment key={b}>
        {i>0&&<ChevronRight/>}<b className={'tv-order'+(event.block===b?' now':blocks.has(b)?' seen':'')}>B{b}</b>
      </Fragment>)}</div></div>}
    <LeafExample path={path} event={event} visited={visited}/>
    <div className="tv-block-label"><span>테이블 블록</span><span>칸마다 주문 1건 · {names[path.field]} 표시</span></div>
    <div className="tv-blocks">{Array.from({length:Math.ceil(path.rows.length/3)},(_,i)=>{
      const b=i+1
      return <div key={b} className={'tv-block'+(event.block===b?' now':blocks.has(b)?' seen':'')}><b>B{b}</b>
        <div>{path.rows.slice(i*3,i*3+3).map(r=>{
          const hit=hits.has(r.order_id)
          const value=write&&path.field==='amount'&&hit?r.amount+100:r[path.field]
          return <span key={r.order_id} className={hit?'hit':''}
            title={'주문 '+r.order_id+' · '+rid(r)+' · '+names[path.field]+' '+value}>{r.order_id===13&&!hit?'·':smallValue(value)}</span>
        })}</div>
      </div>
    })}</div>
    <div className="tv-stage" aria-live={playing?'off':'polite'} aria-atomic="true"><span className="tv-dot"/><div><strong>{event.title}</strong><p>{event.text}</p></div></div>
    <dl className="tv-counts">
      <div><dt>테이블 블록</dt><dd>{blocks.size}</dd></div><div><dt>인덱스 블록</dt><dd>{nodes.size}</dd></div>
      <div><dt>{write?'키 변경':'일치 행'}</dt><dd>{write?writes:hits.size}</dd></div>
    </dl>
  </div>
}
function Player({spec,left,right,changeLeft,changeRight,operation}:{spec:Spec;left:number;right:number;changeLeft:(i:number)=>void;changeRight:(i:number)=>void;operation:string}){
  const data=useMemo(()=>orders(spec.distribution==='skewed'),[spec.distribution])
  const paths=useMemo(()=>[buildPath(spec,spec.indexes[left-1]||[],data),buildPath(spec,spec.indexes[right-1]||[],data,operation)],[spec,left,right,data,operation])
  const compare=spec.indexes.length>0
  const last=Math.max(compare?paths[0].steps.length:0,paths[1].steps.length)-1
  const anchor=operation?traceStage(paths[1],operation):-1
  const [tick,setTick]=useState(Math.max(anchor,0))
  const [playing,play]=useState(false)
  const [speed,setSpeed]=useState(1)
  const seek=(step:number)=>{play(false);setTick(Math.max(0,Math.min(step,last)))}
  useEffect(()=>{
    if(!playing)return
    if(tick>=last){play(false);return}
    const timer=window.setTimeout(()=>setTick(n=>Math.min(n+1,last)),1250/speed)
    return ()=>window.clearTimeout(timer)
  },[playing,tick,last,speed])
  const options=Array.from({length:spec.indexes.length+1},(_,i)=>i)
  return <>
    <div className="tv-condition"><b>{spec.operation==='SELECT'?'조회 조건':'변경 내용'}</b><code>{queryLabel(spec)}</code></div>
    {operation&&<div className="tv-op"><code>{operation}</code><span>{anchor>=0?'선택한 연산에 해당하는 예시 단계를 표시합니다.':'이 연산의 세부 동작은 아래 예시 범위를 벗어납니다.'}</span>
      {anchor>=0&&<button onClick={()=>seek(anchor)}>해당 단계 보기</button>}</div>}
    <div className={'tv-lanes'+(compare?'':' solo')}>
      {compare&&<Lane path={paths[0]} index={left} tick={tick} designs={options} onSelect={changeLeft} label="첫 번째 경로" playing={playing}/>}
      <Lane path={paths[1]} index={right} tick={tick} designs={options} onSelect={changeRight} label={compare?'두 번째 경로':'탐색 경로'} playing={playing}/>
    </div>
    <div className="tv-legend" aria-label="범례"><span><i/>현재 블록</span><span><i/>방문한 블록</span><span><i/>{spec.operation==='SELECT'?'일치 행':'변경 행'}</span></div>
    <div className="tv-controls">
      <button className="tv-play" onClick={()=>{if(tick===last)setTick(0);play(!playing)}}>{playing?<Pause/>:<Play/>}{playing?'일시정지':tick===last?'다시 재생':'재생'}</button>
      <div className="tv-steppers">
        <button title="처음으로" aria-label="처음으로" disabled={tick===0} onClick={()=>seek(0)}><RotateCcw/></button>
        <button title="이전 단계" aria-label="이전 단계" disabled={!tick} onClick={()=>seek(tick-1)}><ChevronLeft/></button>
        <button title="다음 단계" aria-label="다음 단계" disabled={tick>=last} onClick={()=>seek(tick+1)}><ChevronRight/></button>
      </div>
      <input type="range" min={0} max={last} value={tick} aria-label="탐색 단계" aria-valuetext={tick+' / '+last+' 단계'} onChange={e=>seek(+e.target.value)}/>
      <span className="tv-position">{tick} / {last}</span>
      <select aria-label="재생 속도" value={speed} onChange={e=>setSpeed(+e.target.value)}>{[0.5,1,2].map(s=><option key={s} value={s}>{s}×</option>)}</select>
    </div>
    <details className="tv-source"><summary>예시 주문 {data.length}건 보기</summary>
      <p>각 행의 ROWID를 블록과 칸 번호로 줄여 표시합니다. B2:1은 두 번째 블록의 첫 번째 행입니다.</p>
      <div><table><thead><tr>{['ROWID','고객','주문일','금액','상태','지역','상품'].map(h=><th key={h}>{h}</th>)}</tr></thead>
        <tbody>{data.map(r=><tr key={r.order_id}><th>{rid(r)}</th><td>{r.customer_id}</td><td>{r.order_date}</td><td>{r.amount.toLocaleString('ko-KR')}</td><td>{r.status}</td><td>{r.region}</td><td>{r.product_id}</td></tr>)}</tbody></table></div>
    </details>
  </>
}
export function Traversal({spec,focus,reference,operation='',onFocus,onReference}:Props){
  const max=spec.indexes.length
  const [target,choose]=useState(focus??1)
  const [localReference,setReference]=useState(reference??0)
  useEffect(()=>{if(focus!==undefined)choose(focus)},[focus])
  useEffect(()=>{if(reference!==undefined)setReference(reference)},[reference])
  const right=Math.min(max,Math.max(0,onFocus&&focus!==undefined?focus:target))
  const availableReference=Math.min(max,Math.max(0,onReference&&reference!==undefined?reference:localReference))
  const left=right===availableReference?(right===0?Math.min(1,max):0):availableReference
  function selectPair(nextLeft:number,nextRight:number){
    setReference(nextLeft)
    choose(nextRight)
    if(nextLeft!==left)onReference?.(nextLeft)
    if(nextRight!==right)onFocus?.(nextRight)
  }
  const changeRight=(i:number)=>selectPair(i===left?right:left,i)
  const changeLeft=(i:number)=>selectPair(i,i===right?left:right)
  return <section className="panel tv" aria-label="주문 탐색 시뮬레이션">
    <div className="tv-heading"><h2><GitFork/>블록 탐색 시뮬레이션</h2><span>{max>0?<ArrowLeftRight/>:<ArrowDown/>}단계별 {max>0?'비교':'탐색'}</span></div>
    <p className="tv-intro">{spec.operation==='SELECT'?'같은 예시 주문 12건에서 조건에 맞는 행을 찾아보세요.':'예시 주문 한 건을 변경할 때 보조 인덱스에 생기는 작업을 살펴보세요.'} 블록 수는 예시에서 방문한 서로 다른 블록을 셉니다. 실제 Oracle 측정값은 결과 비교에서 확인하세요.</p>
    <Player key={JSON.stringify([spec,left,right,operation])} spec={spec} left={left} right={right} changeLeft={changeLeft} changeRight={changeRight} operation={operation.toUpperCase()}/>
  </section>
}
