import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight, GitFork, Play, RotateCcw } from 'lucide-react'
import { Spec } from './model'

const exampleKeys:Record<string, string[]> = {
  customer_id: ['03','08','15','18','24','27','33','38','42','48','51','54','62','68','72','78','89','96'],
  order_date: ['1/2','1/4','1/6','2/4','2/6','2/8','3/4','4/1','6/15','6/17','7/3','8/9','9/4','9/8','9/9','10/3','11/2','12/8'],
  amount:['1k','2k','3k','4k','5k','6k','8k','9k','10k','20k','30k','40k','50k','60k','70k','80k','90k','99.9k'],
  region:['B','B','B','B','B','J','J','J','S','S','S','S','S','S','S','S','S','S'],
  status:['CA','CO','CO','CO','CO','CO','CO','CO','CO','CO','CO','CO','P','P','P','P','P','P']
}

// A deliberately small illustrative tree. It is separate from the measured execution plan.
function IndexTree({spec,cols}:{spec:Spec;cols:string[]}) {
  const field=cols[0]
  const linear=!field
  const rare=spec.value==='rare'
  const data=exampleKeys[field] || exampleKeys.customer_id
  const keys=rare && field==='customer_id' ? data.map((_,i)=>String(7351+(i-8)*9)) : data
  const blocks=Array.from({length:6},(_,i)=>keys.slice(i*3,i*3+3))
  const predicateColumn:Record<string,string>={customer:'customer_id',customer_date:'customer_id',date:'order_date',amount:'amount',status:'status',region:'region'}
  const eligible=spec.operation==='SELECT' && (predicateColumn[spec.predicate]===field || spec.predicate==='customer_date'&&field==='order_date')
  const target=field==='region'?(rare?5:8):field==='status'?(rare?0:1):field==='amount'&&rare?17:field==='order_date'&&spec.predicate==='customer_date'?7:8
  const leaf=Math.floor(target/3)
  const branch=Math.floor(leaf/2)
  const [stage,setStage]=useState(3)
  useEffect(()=>{
    if(stage>=3) return
    const timer=setTimeout(()=>setStage(stage+1),550)
    return ()=>clearTimeout(timer)
  },[stage])
  const centers=[58,158,258,358,458,558]
  const mid=[108,308,508]
  const east=spec.operation!=='SELECT'
  const caption=linear?'보조 인덱스 없이 기본키만 유지한 상태를 기준으로 비교합니다.':
    east?'쓰기 작업은 데이터 변경과 함께 관련 인덱스도 갱신합니다.':
    eligible&&field==='status'?'CA는 CANCELLED, CO는 COMPLETE입니다. 같은 상태의 첫 키를 찾는 예시입니다.':
    eligible&&field==='region'?'J는 JEJU, S는 SEOUL입니다. 같은 지역의 첫 키를 찾는 예시입니다.':
    eligible?`${field} 키를 따라 루트에서 리프 블록까지 내려가는 예시입니다.`:
    '선두 컬럼에 직접 적용되는 조건이 없어 넓은 범위를 읽을 수 있어요.'
  function node(x:number,y:number,values:string[],active:boolean,terminal=false){
    const w=terminal?88:values.length===1?74:106
    const cell=w/values.length
    return <g key={x+'-'+y} transform={`translate(${x-w/2} ${y-16})`} className={active?'tree-active':'tree-quiet'}>
      <rect width={w} height="32" rx="7" className="node"/>
      {values.map((v,i)=><g key={i}>
        {i!==0&&<path d={`M ${cell*i} 5 V 27`} className="divider"/>}
        {active&&terminal&&target%3===i&&eligible&&<rect x={cell*i+1} y="1" width={cell-2} height="30" rx="5" fill="#593cf0"/>}
        <text x={cell*(i+.5)} y="21" textAnchor="middle" style={{fontSize: v.length>3?10.6:13,fill:active&&terminal&&target%3===i&&eligible?'white':undefined}}>{v}</text>
      </g>)}
    </g>
  }
  function edge(x:number,y:number,to:number,end:number,on:boolean){
    const bend=(end+y)/2
    return <path key={to+'-'+end} d={`M${x} ${y} V${bend} H${to} V${end}`} className={on?'branch on':'branch'}/>
  }
  const scan=linear||!eligible
  const activeLast=(coords:number[],index:number)=>coords.map((x,i)=>({x,i}))
    .sort((a,b)=>Number(a.i===index)-Number(b.i===index))
  return <>
    <div className="tree-canvas">
      <div className="tree-meta"><span><b/>{linear?'테이블 블록':'B-Tree 구조 예시'}</span>
        <button className="replay" disabled={stage<3} onClick={()=>setStage(0)}>{stage===3?<Play size={13} fill="currentColor"/>:<RotateCcw size={13}/>} {stage===3?'다시 재생':'탐색 중'}</button>
      </div>
      <svg className="tree" viewBox="0 0 616 201" role="img" aria-label={caption}>
        {linear?Array.from({length:24},(_,i)=>{
          const x=(i%8)*73+19, y=16+Math.floor(i/8)*62
          return <g transform={`translate(${x} ${y})`} key={i} className={i<stage*8?'tree-active':'tree-quiet'}>
            <rect width="62" height="45" className="node" rx="6"/>
            {[12,22,32].map(h=><path key={h} d={`M11 ${h} h40`} className="divider" strokeWidth="3"/>)}
          </g>
        }):<>
          {activeLast(mid,branch).map(({x,i})=>edge(308,42,x,86,stage>=2&&(scan||i===branch)))}
          {activeLast(centers,leaf).map(({x,i})=>edge(mid[Math.floor(i/2)],116,x,159,stage>=3&&(scan||i===leaf)))}
          {centers.slice(0,-1).map(x=><path key={x} d={`M${x+45} 175 h9 l-3 -3 m3 3 l-3 3`} className="sibling"/>)}
          {node(308,27,[keys[6],keys[12]],stage>=1)}
          {mid.map((x,i)=>node(x,101,[keys[i*6+3]],stage>=2&&(scan||i===branch)))}
          {blocks.map((b,i)=>node(centers[i],175,b,stage>=3&&(scan||i===leaf),true))}
        </>}
      </svg>
    </div>
    <p className="tree-caption" aria-live="polite">{caption}</p>
  </>
}

export function Diagram({spec}:{spec:Spec}) {
  const [which,choose]=useState(1)
  const selected=Math.min(which,spec.indexes.length)
  const designs=[[],...spec.indexes]
  return <section className="panel diagram">
    <div className="panel-head"><h2><GitFork className="tree-icon"/>인덱스 구조</h2>
      <div className="mini-tabs">
        {designs.map((_,i)=><button key={i} aria-pressed={selected===i} onClick={()=>choose(i)}>{i===0?'기준':i===1?'인덱스 A':'인덱스 B'}</button>)}
      </div>
    </div>
    <div className="design-line">
      <code>{selected?designs[selected].join('  →  '):'PRIMARY KEY (order_id)'}</code>
      <div className="step-buttons">
        <button aria-label="이전 구조" onClick={()=>choose((selected+designs.length-1)%designs.length)}><ChevronLeft/></button>
        <button aria-label="다음 구조" onClick={()=>choose((selected+1)%designs.length)}><ChevronRight/></button>
      </div>
    </div>
    <IndexTree key={designs[selected].join()+spec.value+spec.predicate+spec.operation} cols={designs[selected]} spec={spec}/>
  </section>
}
