/* DawnUI · Web Widgets. One def per export. Shared helpers must stay above the first def.
   The collection uses ID 11 to leave workbench set 10 (Dimensions) available. */
{
const def = UIM.addSet({
  id: '11', no: '07', previewOnly: true,
  name: { en: 'Web Widgets', zh: '网页组件' },
  sub: { en: '17 Components', zh: '17 个组件' },
  tag: { en: 'WEB WIDGETS', zh: '网页组件' },
  credit: { en: 'DawnUI Web · Web Widgets', zh: 'DawnUI Web · 网页组件' },
});

function card(stage, cls, html, color) {
  const c = $('div', 'w11 ' + cls, html);
  if (color) c.style.setProperty('--accent', color);
  stage.append(c);
  return c;
}
const svg = (w, h, body) => `<svg viewBox="0 0 ${w} ${h}" aria-hidden="true">${body}</svg>`;
const button = (label, content, cls = '') =>
  `<button type="button" class="${cls}" aria-label="${esc(label)}">${content}</button>`;
const row = (...parts) => `<div class="w11-row">${parts.join('')}</div>`;
const pill = text => `<span class="w11-pill">${text}</span>`;
const num = text => `<strong class="w11-number">${text}</strong>`;
const dots = (n, fn) => Array.from({length:n}, (_, i) => fn(i)).join('');
const polar = (x, y, r, deg) => [x + r*Math.cos(deg*Math.PI/180), y + r*Math.sin(deg*Math.PI/180)];
function press(c, k, fn) {
  c.querySelectorAll(k).forEach((el, i) => el.onclick = () => fn(i, el));
}
function select(c, k, active) {
  c.querySelectorAll(k).forEach((el,i) => el.setAttribute('aria-pressed', String(i === active)));
}
function reveal(el) {
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches)
    el.animate([{opacity:.35, transform:'translateY(3px)'}, {}], {duration:260, easing:'ease-out'});
}

// Home
def('Thermostat', '智能温控器',
  'Adjust the thermostat in half degrees. The illuminated dial follows the set point.',
  '以半度为单位调节空调，环形刻度随目标温度逐格点亮。',
  s => {
    const dial = svg(126,73,dots(47,i => {
      const a = 150 + i*240/46;
      return `<path transform="rotate(${a} 63 52)" d="M102 52h${i%5?5:8}"/>`;
    }));
    const c = card(s,'w11-heat',row(T('Climate','空调'),button('Power',icon('bolt',11),'w11-power')) +
      dial + '<output></output>' + row(button('−','−'),button('+','+')), '#ffaf32');
    let t = 22, on = true;
    function draw(){
      c.querySelector('output').innerHTML = on ? t.toFixed(1)+'°' : T('Off','关闭');
      c.querySelector('.w11-power').setAttribute('aria-pressed',on);
      c.querySelectorAll('path[transform]').forEach((p,i) => p.style.stroke = on && i <= (t-16)*46/14 ? 'var(--accent)' : '#433d33');
      c.querySelectorAll('.w11-row:last-child button').forEach((b,i) => b.disabled = !on || t === (i ? 30 : 16));
    }
    press(c,'button',i=>{ if(!i) on=!on; else t+=i===1?-.5:.5; draw(); });
    draw();
  }, ['Use − or + to set 16–30 °C. The bolt switches power.', '点减号或加号调节 16–30°C，闪电键控制电源。']);

def('Energy Bars', '用电柱状图',
  'Compare seven days of electricity usage and inspect the exact reading for a day.',
  '比较连续七天的用电量，点选柱形查看读数。',
  s=>{
    const data=[14,21,12,26,19,16,23];
    const c=card(s,'w11-energy',row(T('Power use','用电量'),pill('kWh'))+num('')+
      '<div class="w11-bars">'+data.map((v,i)=>button(v+' kWh','<i style="height:'+v*1.5+'px"></i>'+T('MTWTFSS'[i],'一二三四五六日'[i]))).join('')+'</div>','#ffb13d');
    function show(i){select(c,'button',i);c.querySelector('strong').textContent=data[i]+'.0';}
    press(c,'button',show);show(3);
  },['Select a day to see its energy use.', '点选任意一天查看用电量。']);

// Subscriptions
def('Dot Revenue', '点阵收入图',
  'Inspect daily totals on a matrix of dots. A guide follows the active column.',
  '点阵柱展示收入，参考线跟随所选日期。',
  s=>{
    const data=[3,5,4,6,3,4,7,6,8,5,3,6];
    const c=card(s,'w11-dots',row(T('Revenue','收入'),'<output></output>')+
      '<div>'+data.map((v,i)=>button('06/'+(i+10),dots(8,j=>'<i class="'+(8-j<=v?'lit':'')+'"></i>'))).join('')+'</div>'+row('Jun 10','Jun 21'),'#ff663d');
    function read(i){select(c,'button',i);c.querySelector('output').textContent='06/'+(i+10)+'   $'+(data[i]*250);}
    press(c,'button',read);read(6);
  },['Choose a column to read that day’s revenue.', '选择一列查看当天收入。']);

def('Plan Picker', '套餐选择卡片',
  'Compare monthly and yearly billing, then select a subscription locally.',
  '切换月付与年付，比较费用并在本地勾选套餐。',
  s=>{
    const c=card(s,'w11-plan',row('<b>Studio</b>',button('Billing cycle','','w11-cycle'))+
      '<div></div>'+button('Choose Studio','','w11-cta'),'#ff744d');
    let annual=false,picked=false;
    function draw(){
      const cycle=c.querySelector('button'),cta=c.querySelector('.w11-cta');
      cycle.setAttribute('aria-pressed',annual);
      cycle.innerHTML=T(annual?'Yearly':'Monthly',annual?'年付':'月付')+icon('chevron',9);
      c.children[1].innerHTML=num(annual?'$290':'$29')+T(annual?' / yr':' / mo',annual?' / 年':' / 月');
      cta.innerHTML=picked?icon('check',11)+T('Selected','已选择'):T('Choose Studio','选择套餐');
      cta.setAttribute('aria-pressed',picked);
    }
    press(c,'button',i=>{if(i)picked=!picked;else{annual=!annual;picked=false;}draw();});draw();
  },['Switch billing periods, then select or deselect the plan. No checkout.', '切换计费周期后选择或取消，不会产生费用。']);

// Finance
def('Spending Donut', '支出分布环形图',
  'Link a donut chart to its legend. Each selection highlights one expense category.',
  '环形图与图例双向联动，查看每类开支的占比。',
  s=>{
    const data=[['Food','餐饮',42,'#c6fa48'],['Travel','出行',28,'#8ddfbd'],['Home','居住',20,'#93a0ff'],['Other','其他',10,'#feb67c']];
    let offset=0;
    const rings=data.map(([,,v,col])=>{
      const arc=`<circle cx="36" cy="36" r="27" fill="none" stroke="${col}" pathLength="100" stroke-dasharray="${v-1} 100" stroke-dashoffset="${-offset}" transform="rotate(-90 36 36)"/>`;
      offset+=v;return arc;
    }).join('');
    const c=card(s,'w11-donut',T('Spending','支出分布')+'<div>'+svg(72,72,rings)+'<output></output><div>'+data.map(([en,zh,,col])=>button(en,'<i style="background:'+col+'"></i>'+T(en,zh))).join('')+'</div></div>');
    function show(i){
      select(c,'button',i);c.querySelector('output').textContent=data[i][2]+'%';
      c.querySelectorAll('circle').forEach((r,j)=>{r.style.strokeWidth=i===j?14:9;r.style.opacity=i===j?1:.52;});
    }
    press(c,'button',show);press(c,'circle',show);show(0);
  },['Select a legend label or ring segment.', '点选图例或环形区段查看占比。']);

def('Savings Goals', '储蓄目标',
  'Add a deposit to either goal. Progress and remaining balances update together.',
  '为两个目标分别存入金额，进度与剩余金额同步更新。',
  s=>{
    const goals=[['Trip','旅行',800,1200],['Camera','相机',300,1000]];
    const c=card(s,'w11-goals',row(T('Savings','储蓄'),button('Reset',T('Reset','重置')))+
      goals.map(([en,zh])=>'<section><div>'+row(T(en,zh),'<output></output>')+'<div><i></i></div></div>'+button('+100','+')+'</section>').join(''),'#c2ef57');
    const total=goals.map(g=>g[2]);
    function draw(){
      c.querySelectorAll('section').forEach((el,i)=>{
        const need=goals[i][3]-total[i];
        el.querySelector('output').innerHTML=need?T('$'+need+' left','还差 $'+need):T('Done','达成');
        el.querySelector('i').style.width=100*total[i]/goals[i][3]+'%';
        el.querySelector('button').disabled=!need;
      });
    }
    press(c,'button',i=>{if(i)total[i-1]+=100;else goals.forEach((g,k)=>total[k]=g[2]);draw();});draw();
  },['Add $100 at a time. Reset to start again.', '每次点加号存入 100，点重置重新开始。']);

def('Private Balance', '隐私账户卡片',
  'Mask a sample balance and account suffix together with one privacy control.',
  '用同一个隐私开关遮住账户余额和尾号。',
  s=>{
    const eye=svg(16,16,'<g stroke="currentColor" fill="none" stroke-width="1.4"><path d="M1 8Q8 -2 15 8Q8 18 1 8Z"/><circle cx="8" cy="8" r="2"/><path d="M2 2L14 14"/></g>');
    const c=card(s,'w11-account',row('DawnUI',button('Show balance',eye))+num('')+row('<output></output>','<i></i>'));
    let open=false;
    function draw(){
      c.querySelector('strong').textContent=open?'$5,420.30':'$ ••••••';
      c.querySelector('output').textContent='••••  ••••  '+(open?'4587':'••••');
      c.querySelector('button').setAttribute('aria-pressed',open);reveal(c.querySelector('strong'));
    }
    press(c,'button',()=>{open=!open;draw();});draw();
  },['Toggle the eye to show or hide the sample data.', '点击眼睛切换示例账户信息的显隐。']);

// Workspace
def('Matrix Digits', '点阵数字',
  'A pair of LED digits switches between dashboard readings.',
  '点阵屏逐点刷新，在两个面板读数之间切换。',
  s=>{
    const glyphs=[[14,17,19,21,25,17,14],[4,12,4,4,4,4,14],[14,17,1,2,4,8,31],[30,1,1,14,1,1,30],[2,6,10,18,31,2,2],[31,16,16,30,1,1,30],[14,16,16,30,17,17,14],[31,1,2,4,8,8,8],[14,17,17,14,17,17,14],[14,17,17,15,1,1,14]];
    const c=card(s,'w11-matrix',button('Switch metric',row('<b></b>',icon('arrow',12))+
      '<div>'+dots(70,i=>'<i style="transition-delay:'+((i%7)*22)+'ms"></i>')+'</div><small></small>'));
    let second=false;
    function draw(){
      const value=second?'14':'82';
      c.classList.toggle('warm',second);
      c.querySelector('b').innerHTML=second?T('Runway','可用周期'):T('Health','健康度');
      c.querySelector('small').innerHTML=second?T('Months left','剩余月数'):T('+4 this week','本周 +4');
      c.querySelector('button').setAttribute('aria-label',value+' · '+L('Switch metric','切换指标'));
      c.querySelectorAll('i').forEach((el,i)=>{
        const col=i%10, bits=glyphs[value[col<5?0:1]][Math.floor(i/10)];
        el.classList.toggle('on',!!(bits & (16 >> (col%5))));
      });
    }
    press(c,'button',()=>{second=!second;draw();});draw();
  },['Press the display to change metrics.', '点击屏幕切换指标。']);

def('Day Timeline', '日程时间轴',
  'Move between appointments and mark each meeting complete once.',
  '切换时间轴上的会议，单独标记和撤销完成状态。',
  s=>{
    const meetings=[['10:00','Call','通话'],['13:30','Review','评审'],['16:00','Sync','同步']];
    const c=card(s,'w11-day',row(T('Schedule','日程'),'<output></output>')+'<div class="w11-track">'+
      meetings.map(([time],i)=>button(time,time,'event'+i)).join('')+'</div>'+row('<b></b>',button('Complete','','w11-done')));
    let current=1;const done=new Set([0]);
    function draw(){
      select(c,'.w11-track button',current);
      c.querySelector('output').textContent=done.size+' / 3';
      c.querySelector('b').innerHTML=T(...meetings[current].slice(1));
      const b=c.querySelector('.w11-done');b.innerHTML=done.has(current)?icon('check',10)+T('Done','完成'):T('Mark done','标记完成');
      b.setAttribute('aria-pressed',done.has(current));
    }
    press(c,'button',i=>{if(i<3)current=i;else if(done.has(current))done.delete(current);else done.add(current);draw();});draw();
  },['Pick a time and toggle its completion status.', '选择一个时间，再点击下方完成按钮。']);

// Health
def('Paired Ranges', '双序列区间图',
  'Compare two data series for each weekday with a linked crosshair and readout.',
  '在同一天的两组区间之间比较，标签跟随选中日期。',
  s=>{
    const data=[[14,18],[20,30],[38,22],[32,43],[45,36],[24,18],[22,30]];
    const c=card(s,'w11-range',row(T('In / Out','流入 / 流出'),'<output></output>')+
      '<div>'+data.map(([a,b],i)=>button(a+' / '+b,`<i style="bottom:${a+8}px"></i><i style="bottom:${b+8}px"></i>`+T('MTWTFSS'[i],'一二三四五六日'[i]))).join('')+'</div>');
    function pickDay(i){select(c,'button',i);const [a,b]=data[i];c.querySelector('output').innerHTML='<b>'+a+'</b> / '+b;}
    press(c,'button',pickDay);pickDay(3);
  },['Choose a weekday to compare the two tracks.', '点星期标签或列，比较当天两组数据。']);

def('Scan Pulse', '扫描状态环',
  'A rotating sweep, expanding pulse and progress ring share one scan state.',
  '扫描扇面、扩散脉冲和外圈进度同步，支持暂停和重新扫描。',
  s=>{
    const c=card(s,'w11-scan',button('Scan',svg(84,84,
      '<circle cx="42" cy="42" r="38" fill="none" stroke="currentColor" stroke-width="2" pathLength="100" transform="rotate(-90 42 42)"/>')+
      '<i></i><b></b>')+'<output></output>');
    const reduce=matchMedia('(prefers-reduced-motion: reduce)').matches;
    let v=36, running=!reduce;
    function draw(){
      c.querySelector('b').textContent=Math.floor(v)+'%';
      c.querySelector('circle').setAttribute('stroke-dasharray',v+' 100');
      c.classList.toggle('running',running);
      c.querySelector('output').innerHTML=v===100?T('Rescan','重新扫描'):running?T('Scanning','扫描中'):T('Resume','继续');
    }
    press(c,'button',()=>{if(v===100)v=0;running=!running;draw();});
    let last = 0;
    tick(t=>{
      if(!running || t-last < .125 || !s.isConnected) return;
      last = t;
      const box = c.getBoundingClientRect();
      if(!box.width || box.bottom < 0 || box.top > innerHeight) return;
      v = Math.min(100,v+1);
      if(v===100) running=false;
      draw();
    });
    draw();
  },['Tap to pause, resume or restart at 100%.', '点圆环暂停或继续，完成后可重新扫描。']);

def('Signal Monitor', '多通道波形',
  'Switch synthetic signal channels and freeze the trace for inspection.',
  '切换三条模拟波形，暂停后可查看信号细节。',
  s=>{
    const c=card(s,'w11-signal',row(T('Signal','信号'),button('Pause / Resume','','w11-freeze'))+
      svg(124,43,'<path fill="none" stroke="#ff7754" stroke-width="1.35"/>')+'<div>'+['I','II','V'].map(x=>button(x,x)).join('')+'</div>');
    let channel=1,phase=0,running=!matchMedia('(prefers-reduced-motion: reduce)').matches;
    function plot(){
      const wave = x=>Math.exp(-x*x);
      const pts=dots(249,i=>{
        const x=i/2,t=(x+phase)%42-16;
        const y=[9,16,-13][channel]*(wave(t/1.1)-.5*wave((t-2)/1.2)+.26*wave((t-9)/3)+.12*wave((t+7)/2));
        return (i?'L':'M')+x+' '+(21-y).toFixed(1);
      });
      c.querySelector('path').setAttribute('d',pts);
    }
    function draw(){select(c,':scope > div:last-child button',channel);c.querySelector('.w11-freeze').textContent=running?'Ⅱ':'▶';plot();}
    press(c,'button',i=>{if(!i)running=!running;else channel=i-1;draw();});draw();
    let last=0;
    tick(t=>{
      if(!running||t-last<.04||!s.isConnected)return;
      last=t;
      const box=c.getBoundingClientRect();
      if(box.bottom<0||box.top>innerHeight||!box.width)return;
      phase=(phase+1)%42;plot();
    });
  },['Select I, II or V. Pause to hold the trace.', '选择 I、II 或 V 通道，点右上角暂停。']);

def('Forecast Band', '预测区间图',
  'A solid history line continues into a dotted projection with a variable range.',
  '历史实线延展为预测虚线，预测区间随天数变化。',
  s=>{
    const c=card(s,'w11-forecast',row(T('Forecast','预测'),button('Horizon','','w11-horizon'))+num('')+svg(124,45,''));
    const series=[[[25,19,17,14,16,13],'+12%'],[[25,22,17,19,16,10],'+18%'],[[25,28,30,26,31,32],'−8%']];
    let k=1;
    function draw(){
      const [ys,delta]=series[k], points=ys.map((y,i)=>[63+12*i,y]),chart=c.querySelector('svg');
      const edge=sign=>points.map(([x,y],i)=>x+','+(y+sign*i*(k+2)*.52));
      c.querySelector('button').innerHTML=T([3,7,14][k]+' days ↻',[3,7,14][k]+' 天 ↻');
      c.querySelector('strong').textContent=delta;
      chart.innerHTML='<path d="M0 36L10 32L20 34L29 23L40 29L55 22L63 25" stroke="currentColor" fill="none"/>'+
        '<path stroke="#aaa" stroke-dasharray="1 2" d="M63 0v45"/>'+
        '<polygon fill="#ff704835" points="'+edge(-1).concat(edge(1).reverse()).join(' ')+'"/>'+
        '<polyline points="'+edge(0).join(' ')+'" stroke="#f36236" stroke-width="1.7" stroke-dasharray="2 2" fill="none"/><circle cx="63" cy="25" r="2" fill="#e95d37"/>';
      reveal(chart);
    }
    press(c,'button',()=>{k=(k+1)%3;draw();});draw();
  },['Switch between 3, 7 and 14 days.', '点击右上角切换 3、7、14 天。']);

// Local actions. Each panel owns its records and runs without a backend.
def('Command Search', '命令搜索',
  'Filter a command palette, then run a local command by name or keyboard.',
  '输入关键词筛选命令，按方向键选择并回车执行。',
  s=>{
    const commands=[['Toggle theme','切换主题','◐'],['Bold text','加粗文字','B'],['Reset style','重置样式','↺']];
    const c=card(s,'w11-command','<label>'+icon('search',12)+'<input aria-label="Search commands" autocomplete="off" placeholder="Search / 搜索"></label><div></div><output aria-live="polite"></output>');
    const input=c.querySelector('input'),list=c.querySelector('div'),out=c.querySelector('output');
    let selected=0,results=[];
    function run(i){
      if(i===undefined)return;
      if(i===0)c.classList.toggle('light');
      else if(i===1)c.classList.toggle('bold');
      else c.classList.remove('light','bold');
      out.innerHTML=[T('Theme changed','主题已切换'),T('Weight changed','字重已切换'),T('Style reset','样式已重置')][i];
      input.value='';filter();input.focus();
    }
    function filter(){
      results=commands.map((_,i)=>i).filter(i=>commands[i].join(' ').toLowerCase().includes(input.value.trim().toLowerCase()));
      selected=0;
      list.innerHTML=results.map(i=>{const [en,zh,glyph]=commands[i];return button(en,'<i>'+glyph+'</i>'+T(en,zh));}).join('')||T('No results','没有匹配项');
      press(list,'button',i=>run(results[i]));
      select(list,'button',selected);
    }
    input.oninput=filter;
    input.onkeydown=e=>{
      if(e.isComposing)return;
      if(e.key==='Enter'){e.preventDefault();run(results[selected]);}
      if(results.length&&['ArrowUp','ArrowDown'].includes(e.key)){
        e.preventDefault();selected=(selected+(e.key==='ArrowDown'?1:-1)+results.length)%results.length;select(list,'button',selected);
      }
    };
    filter();
  }, ['Type to filter, then use ↑ ↓ and Enter or select a row.', '输入关键词，用上下键和回车执行，也可直接点选。']);

def('Approval Queue', '审批队列',
  'Review an item in a sliding detail panel and approve it or return it for edits.',
  '展开审批抽屉查看明细，可通过、退回或重置本地队列。',
  s=>{
    const jobs=[['Illustration','插画',240],['Sound mix','混音',120],['Colour grade','调色',360]];
    const c=card(s,'w11-approval',row(T('Review','审批'),'<output></output>')+'<div></div><section hidden></section>');
    const list=c.children[1],panel=c.querySelector('section');
    const resolved=new Map();
    function render(){
      c.querySelector('output').textContent=(jobs.length-resolved.size)+' / '+jobs.length;
      list.innerHTML=jobs.map(([en,zh,sum],i)=>button(en,T(en,zh)+'<b>'+(resolved.get(i)||'$'+sum)+'</b>')).join('');
      press(list,'button',i=>open(i));
      resolved.forEach((_,i)=>list.children[i].disabled=true);
      if(resolved.size===jobs.length){
        list.innerHTML='<p>'+T('Queue cleared','已全部处理')+'</p>'+button('Reset',T('Reset','重置'));
        list.querySelector('button').onclick=()=>{resolved.clear();render();};
      }
    }
    function open(i){
      if(resolved.has(i))return;
      const [en,zh,sum]=jobs[i];
      panel.hidden=false;list.inert=true;
      panel.innerHTML=row(T(en,zh),button('Close',icon('close',10)))+num('$'+sum)+
        row(button('Return',T('Return','退回')),button('Approve',T('Approve','通过')));
      press(panel,'button',k=>{
        if(k){resolved.set(i,k===2?'✓':'↩');render();}
        panel.hidden=true;list.inert=false;
        (list.children[i]?.matches('button:enabled')?list.children[i]:list.querySelector('button:enabled')).focus();
      });
      panel.querySelector('button').focus();
    }
    render();
  }, ['Open any row to review it. Resolve all three to reset.', '打开任意一项查看并处理，三项完成后可重置。']);

def('Export Panel', '导出面板',
  'Choose fields, switch CSV or JSON, and download a real file of sample data.',
  '选择数据字段和文件格式，下载真实的 CSV 或 JSON 示例文件。',
  s=>{
    const data=[{day:'Mon',visits:124,orders:16},{day:'Tue',visits:138,orders:21}];
    const c=card(s,'w11-export',row(T('Export','导出'),button('Format','CSV ↻'))+
      '<label><input type="checkbox" checked>'+T('Visits','访问量')+'</label><label><input type="checkbox" checked>'+T('Orders','订单数')+'</label>'+
      button('Download',icon('download',11)+T('Download','下载'),'w11-cta'));
    const file=c.querySelector('.w11-cta'), fields=()=>['visits','orders'].filter((_,i)=>c.querySelectorAll('input')[i].checked);
    let json=false;
    c.onchange=()=>file.disabled=!fields().length;
    c.querySelector('button').onclick=e=>{json=!json;e.currentTarget.textContent=json?'JSON ↻':'CSV ↻';};
    file.onclick=()=>{
      const keys=['day',...fields()];
      const text=json?JSON.stringify(data,keys,2):[keys.join(','),...data.map(r=>keys.map(k=>r[k]).join(','))].join('\r\n');
      const link=document.createElement('a');
      link.href=URL.createObjectURL(new Blob([text],{type:json?'application/json':'text/csv;charset=utf-8'}));
      link.download='DawnUI-sample.'+(json?'json':'csv');link.click();
      setTimeout(()=>URL.revokeObjectURL(link.href),3000);
    };
  },['Switch formats and select one or both fields to download.', '切换格式，至少勾选一项后下载。']);

def('Acrylic Orbit', '亚克力环形卡片',
  'Twelve translucent folders orbit a reading collection. Select one to bring it forward and check its progress.',
  '十二张半透明的亚克力卡片环绕排列，选中一张，查看对应的阅读进度。',
  function mountOrbit(stage) {
    // Adapted from https://github.com/csuyincs-creator/3D-card-acrylic
    const params = {
      color:'#ffffff', shadow:'#787e89', background:'#0b0b0d',
      width:134, height:190, radius:341, depth:151, scale:61,
      opacity:82, frost:100, glow:0, speed:0.18
    };
    const notes = [
      ['收件箱','Inbox',186,12], ['工作项目','Projects',76,56], ['领域知识','Knowledge',142,12],
      ['内容工坊','Studio',63,56], ['阅读管理','Reading',826,56], ['日记复盘','Journal',38,100],
      ['资源素材','Assets',92,12], ['待审处理','Review',41,56], ['归档','Archive',74,100],
      ['系统','System',28,100], ['长期未读','Backlog',43,12], ['待沉淀','Ideas',86,12]
    ];
    const root = document.createElement('div');
    root.className = 'w11-orbit';
    const icon = d => `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${d}"/></svg>`;
    root.innerHTML = `
      <div class="ao-head"><span class="ao-label"></span><span class="ao-count"></span><span class="ao-progress"></span></div>
      <div class="folder-stage" tabindex="0" role="group">
        <div class="ao-plane"><div class="stack-ambient"></div><div class="folder-deck"></div></div>
      </div>
      <div class="ao-controls">
        <button type="button" data-action="prev">${icon('M15 5l-7 7 7 7')}</button>
        <button type="button" data-action="play"></button>
        <button type="button" data-action="next">${icon('M9 5l7 7-7 7')}</button>
        <span class="ao-number"></span>
        <button type="button" data-action="reset">${icon('M4 4v6h6M4 10a8 8 0 1 1 1 7')}</button>
      </div>`;
    stage.append(root);
    const $ = q => root.querySelector(q);
    const surface = $('.folder-stage'), deck = $('.folder-deck'), plane = $('.ao-plane');
    const play = $('[data-action="play"]'), prev = $('[data-action="prev"]');
    const next = $('[data-action="next"]'), reset = $('[data-action="reset"]');
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const clamp = (v,lo,hi) => Math.min(hi,Math.max(lo,v));
    const step = Math.PI*2 / notes.length;
    const wrap = n => (n%notes.length+notes.length)%notes.length;
    const pad = n => String(n).padStart(2,'0');
    let index=4, angle=-index*step, speed=0, zoom=1, tiltX=0, tiltY=0;
    let playing=!reduced.matches, glide=null, drag=null, last=0, frame=0, visible=false;
    const cards=notes.map((note,i)=>{
      const card=document.createElement('div');
      card.className='folder-card';
      card.dataset.index=i;
      card.setAttribute('aria-hidden','true');
      card.innerHTML=`<div class="folder-card-art"><div class="card-side left"></div><div class="card-side right"></div><div class="card-top-edge"></div><div class="acrylic-shell"><div class="folder-core"></div><div class="folder-paper"></div></div><div class="folder-rim"></div></div>
        <div class="folder-text-layer"><div class="folder-code">MD · ${pad(i+1)}</div>
        <div class="folder-meta"></div><div class="folder-name"></div></div>`;
      deck.append(card);
      return card;
    });
    const zh=()=>document.documentElement.lang.startsWith('zh');
    const title=(el,s)=>{el.title=s; el.setAttribute('aria-label',s)};
    function syncPlay(){
      play.innerHTML=playing ? icon('M8 5v14M16 5v14') : icon('M7 4l12 8-12 8z');
      title(play,playing?(zh()?'暂停巡航':'Pause rotation'):(zh()?'自动巡航':'Play rotation'));
    }
    function select(i){
      index=wrap(i);
      const [cn,en,count,pct]=notes[index];
      cards.forEach((card,j)=>card.classList.toggle('active',j===index));
      $('.ao-label').textContent=zh()?cn:en;
      $('.ao-count').textContent=zh()?count+' 篇笔记':count+' notes';
      $('.ao-progress').textContent=pct+'%';
      $('.ao-progress').style.setProperty('--pct',pct+'%');
      $('.ao-number').textContent=pad(index+1)+' / '+notes.length;
      surface.setAttribute('aria-label',(zh()?'阅读进度 '+cn:'Reading progress '+en)+' '+pct+'%');
    }
    function language(){
      cards.forEach((card,i)=>{
        const [cn,en,count,pct]=notes[i];
        card.querySelector('.folder-name').textContent=zh()?cn:en;
        card.querySelector('.folder-meta').textContent=zh()?count+' 篇 · '+(pct===100?'已读':pct===56?'在读':'未读'):count+' notes · '+pct+'%';
      });
      title(prev,zh()?'上一张':'Previous card');title(next,zh()?'下一张':'Next card');
      title(reset,zh()?'复位视角':'Reset view');
      syncPlay();select(index);
    }
    language();
    document.addEventListener('langchange',language);
    function resize(){
      plane.style.transform=`translate(-50%,-50%) scale(${Math.min(surface.clientWidth/544,surface.clientHeight/254)})`;
    }
    new ResizeObserver(resize).observe(surface);
    resize();
    function draw(now){
      const breath=reduced.matches?0:(1+Math.sin(now/6800*Math.PI*2))/2;
      deck.style.transform=`translateY(${-4*breath}px) rotateX(${tiltX}deg) rotateY(${tiltY}deg) scale(${params.scale/100*zoom*(1+.008*breath)})`;
      cards.forEach((card,i)=>{
        const a=angle+i*step, sin=Math.sin(a), cos=Math.cos(a), depth=(1+cos)/2;
        const front=i===index;
        const x=params.radius*sin, y=Math.sin(2*a)*9+(1-depth)*8-4-(front?1.5*breath:0);
        const z=params.depth*cos+(front?4*breath:0);
        const scale=(.70+.30*depth)*(front?1.04*(1+.018*breath):1);
        const st=card.style;
        st.transform=`translate3d(${x.toFixed(2)}px,${y.toFixed(2)}px,${z.toFixed(2)}px) rotateY(${-sin*19}deg) rotateZ(${-sin*2.2}deg) scale(${scale})`;
        st.zIndex=100+Math.round(depth*300)+(front?3:0);
        st.setProperty('--material-opacity',((.25+depth*.75)*params.opacity/100).toFixed(3));
        st.setProperty('--vector-text-opacity',clamp((depth-.54)/.33,0,1).toFixed(3));
        st.setProperty('--material-filter',`brightness(${(.61+depth*.49+(front ? .045 : 0)).toFixed(3)}) blur(${front?0:((1-depth)*1.55).toFixed(2)}px) drop-shadow(0 24px 28px #000a)`);
      });
    }
    function stop(){
      if(playing){playing=false;syncPlay()}
      speed=0;glide=null;
    }
    function center(i,duration=520){
      stop();
      const to=angle+Math.atan2(Math.sin(-i*step-angle),Math.cos(-i*step-angle));
      select(i);
      if(reduced.matches)angle=to;
      else glide={from:angle,to,start:performance.now(),duration};
      draw(performance.now());wake();
    }
    function wake(){if(visible&&!frame&&!document.hidden)frame=requestAnimationFrame(tick)}
    function tick(now){
      frame=0;
      const dt=Math.min(.05,Math.max(0,(now-last)/1000));
      last=now;
      if(!visible||document.hidden||drag)return;
      if(glide){
        const t=clamp((now-glide.start)/glide.duration,0,1);
        angle=glide.from+(glide.to-glide.from)*t*t*(3-2*t);
        if(t===1)glide=null;
      }else if(playing||speed){
        angle+=(playing ? params.speed : speed)*dt;
        const nearest=Math.round(-angle/step);
        if(wrap(nearest)!==index)select(nearest);
        if(speed){
          speed*=Math.pow(.94,dt*60);
          if(Math.abs(speed)<.26)center(nearest,360);
        }
      }
      draw(now);
      if(playing||glide||speed||!reduced.matches)wake();
    }
    new IntersectionObserver(([entry])=>{
      visible=entry.isIntersecting;
      root.classList.toggle('ao-sleep',!visible);
      wake();
    }).observe(root);
    document.addEventListener('visibilitychange',wake);
    reduced.addEventListener('change',()=>{if(reduced.matches)center(index);else wake()});
    prev.onclick=()=>center(index-1);
    next.onclick=()=>center(index+1);
    play.onclick=()=>{
      if(playing)center(index,360);
      else{stop();playing=true;syncPlay();wake()}
    };
    reset.onclick=()=>{zoom=1;tiltX=tiltY=0;center(4)};
    root.onkeydown=e=>{
      if(e.key==='ArrowLeft'||e.key==='ArrowRight'){
        e.preventDefault();center(index+(e.key==='ArrowRight'?1:-1));
      }else if(e.target===surface&&(e.key===' '||e.key==='Enter')){
        e.preventDefault();play.click();
      }
    };
    surface.onpointerdown=e=>{
      if(e.button!==0||drag)return;
      stop();
      drag={id:e.pointerId,x:e.clientX,start:e.clientX,t:performance.now(),moved:false,card:e.target.closest('.folder-card')};
      surface.setPointerCapture(e.pointerId);
      surface.classList.add('is-dragging');
    };
    surface.onpointermove=e=>{
      const r=surface.getBoundingClientRect();
      if(drag){
        if(e.pointerId!==drag.id)return;
        drag.moved ||= Math.abs(e.clientX-drag.start)>4;
        const now=performance.now(),delta=(e.clientX-drag.x)*3.6/r.width;
        speed=clamp(speed*.52+delta*.48/Math.max(.008,(now-drag.t)/1000),-5,5);
        angle+=delta;drag.x=e.clientX;drag.t=now;
        const front=wrap(Math.round(-angle/step));
        if(front!==index)select(front);
      }else if(!reduced.matches){
        tiltX=(.5-(e.clientY-r.top)/r.height)*2.1;
        tiltY=((e.clientX-r.left)/r.width-.5)*2.72;
      }
      draw(performance.now());
    };
    function release(e){
      if(!drag||e.pointerId!==drag.id)return;
      const d=drag; drag=null;
      surface.classList.remove('is-dragging');
      if(!d.moved&&d.card&&e.type==='pointerup')center(+d.card.dataset.index);
      else if(!d.moved||reduced.matches||performance.now()-d.t>90||Math.abs(speed)<.26||e.type!=='pointerup')center(index,360);
      else wake();
    }
    surface.onpointerup=surface.onpointercancel=surface.onlostpointercapture=release;
    surface.onpointerleave=()=>{tiltX=tiltY=0};
    surface.addEventListener('wheel',e=>{
      if(e.ctrlKey||e.metaKey)return;
      e.preventDefault();
      zoom=clamp(zoom*Math.exp(-e.deltaY*.0012),.72,1.24);
      draw(performance.now());
    },{passive:false});
    const vars = {
      'card-accent':params.color, 'card-accent-shadow':params.shadow,
      'orbit-bg':params.background, 'orbit-glow':params.glow/100,
      'folder-card-width':params.width, 'folder-card-height':params.height,
      'frost-strength':params.frost/100
    };
    for(const [k,v] of Object.entries(vars))root.style.setProperty('--'+k,v);
    draw(performance.now());
  },['Drag to rotate, click to centre, scroll to zoom.','拖动旋转，点选居中，滚轮缩放。']);

const orbit=UIM.sets.find(s=>s.id==='11').items.at(-1);
orbit.searchAliases='3D-card-acrylic 3d card acrylic 亚克力卡片 3D卡片 环绕 轮播';
orbit.standalone=async (_,read)=>{
  const css=(await read('set-11.css')).split('/* 17 Acrylic Orbit */')[1];
  return `<!doctype html>
<html lang="${LANG==='zh'?'zh-CN':'en'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>DawnUI · Acrylic Orbit</title>
<!-- Adapted from https://github.com/csuyincs-creator/3D-card-acrylic -->
<style>
body{margin:0;display:grid;place-items:center;min-height:100svh;background:#0b0b0d}
#slot{width:min(100%,820px);height:min(92svh,540px);min-height:330px}
${css}
</style>
</head>
<body>
<main id="slot"></main>
<script>(${orbit.build.toString()})(document.getElementById('slot'));</script>
</body>
</html>`;
};
}
