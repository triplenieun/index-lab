import {useEffect, useRef} from 'react'
import {BarChart,LineChart} from 'echarts/charts'
import {GridComponent,TooltipComponent,MarkAreaComponent} from 'echarts/components'
import {CanvasRenderer} from 'echarts/renderers'
import * as echarts from 'echarts/core'
import {Detail} from './model'
import {format, variantLabel} from './metrics'

echarts.use([GridComponent,TooltipComponent,BarChart,LineChart,CanvasRenderer,MarkAreaComponent])

function Plot({option,height,title}:{option:echarts.EChartsCoreOption;height:number;title:string}){
  const element=useRef<HTMLDivElement>(null)
  useEffect(()=>{
    const graph=echarts.init(element.current!)
    graph.setOption(option)
    const observer=new ResizeObserver(()=>graph.resize())
    observer.observe(element.current!)
    return ()=>{observer.disconnect();graph.dispose()}
  },[option])
  return <div role="img" aria-label={title} ref={element} style={{width:'100%',height}}/>
}
export function Bars({values,labels,format}:{values:(number|undefined)[];labels:string[];format:(value?:number)=>string}){
  const colors=['#a2acc3','#6355ed','#17a893','#9fa7c0','#877bef','#64bcaa']
  return <Plot title={labels.map((n,i)=>n+' '+format(values[i])).join(', ')} height={54+labels.length*45} option={{
    animationDuration:280,
    grid:{top:5,bottom:34,right:104,left:86},
    xAxis:{type:'value',splitNumber:4,axisLabel:{color:'#778399'},splitLine:{lineStyle:{type:'dashed',color:'#e0e5ef'}}},
    yAxis:{type:'category',inverse:true,data:labels,axisTick:{show:false},axisLine:{show:false},axisLabel:{color:'#38415a',fontWeight:600}},
    series:[{type:'bar',barWidth:20,data:values.map((v,i)=>({
      value:v??0,itemStyle:{borderRadius:[0,5,5,0],color:colors[i]},
      label:{show:true,position:'right',distance:8,formatter:()=>format(v),fontWeight:600,color:'#374158'}
    }))}]
  }}/>
}

export function CPU({detail,admin}:{detail:Detail;admin:boolean}){
  if(!admin&&detail.guest&&!detail.published)return <section className="panel analysis">
    <h2>SQL별 CPU 시간</h2>
    <p className="muted">Oracle이 해당 SQL에 사용한 실행당 평균 CPU 시간입니다.</p>
    <dl className="guest-cpu">{detail.result?.variants.map((v,i)=><div key={i}>
      <dt>{variantLabel(i)}</dt><dd>{format('cpuMs',v.metrics.cpuMs)}</dd>
    </div>)}</dl>
    {detail.cpuStatus&&<p className="muted">{detail.cpuStatus}</p>}
  </section>
  const time=(v:number)=>new Date(v).toLocaleTimeString('ko-KR',{hour12:false,hour:'2-digit',minute:'2-digit'})
  const start=Date.parse(detail.createdAt), end=Date.parse(detail.finishedAt!)
  return <section className="panel analysis">
    <h2>DB 전체 CPU 사용률</h2>
    <p className="muted">OCI Monitoring · 1분 평균 · 같은 DB의 다른 작업 포함</p>
    {detail.cpu?.length ? <Plot height={220} title="DB CPU 사용률. 음영은 실험 시간입니다." option={{
      grid:{top:20,right:24,left:52,bottom:35},
      tooltip:{trigger:'axis',valueFormatter:(n:number)=>n.toFixed(2)+'%'},
      xAxis:{type:'time',minInterval:60000,axisLabel:{formatter:time,hideOverlap:true},min:Math.min(start-30000,Date.parse(detail.cpu[0].at)),max:Math.max(end+30000,Date.parse(detail.cpu[detail.cpu.length-1].at))},
      yAxis:{type:'value',min:0,max:100,axisLabel:{formatter:'{value}%'},splitLine:{lineStyle:{color:'#eef1f7'}}},
      series:[{type:'line',showSymbol:true,symbolSize:7,color:'#6150e8',
        markArea:{silent:true,itemStyle:{color:'#6a52eb24'},data:[[{xAxis:start},{xAxis:end}]]},
        data:detail.cpu.map(c=>[Date.parse(c.at),c.value])}]
    }}/>:<p className="unavailable">{detail.cpuStatus || '측정 불가'}</p>}
    <small>실험 구간　{new Date(start).toLocaleTimeString()} – {new Date(end).toLocaleTimeString()}</small>
    {!!detail.cpu?.length&&<p className="muted plot-note">음영은 실험 구간입니다. 각 점은 표시된 시각 직전 1분의 평균입니다.</p>}
  </section>
}
